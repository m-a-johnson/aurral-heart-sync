// Heart Sync: a hearted song or album is downloaded, and a hearted artist is
// followed for new releases. Hearts come from Music Assistant and Navidrome.
// No dependencies, so this file is the whole plugin.
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

const PAGE_SIZE = 500;
const REQUEST_TIMEOUT_MS = 20_000;
// Stops one bad answer from a server turning into hundreds of downloads.
const MAX_PER_RUN = 25;
// Albums and artists each lead to many downloads, so fewer go through at once.
const MAX_BIG_PER_RUN = 5;
const MAX_ATTEMPTS = 5;
const STATE_FILE = "state.json";
const REPORT_FILE = "needs-attention.txt";
// About an hour. A restart or an update shouldn't send a notification.
const RUNS_BEFORE_ALERT = 4;
const MAX_LISTED = 10;
// Aurral calls every 15 minutes. A slower setting skips the calls in between.
const INTERVAL_MINUTES = { "15m": 0, "30m": 30, "1h": 60, "6h": 360, "24h": 1440 };
// Aurral's calls don't land exactly on time.
const SLACK_MINUTES = 5;
const MBID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const clean = (value) => String(value ?? "").trim();
const baseUrl = (value) => clean(value).replace(/\/+$/, "");
const label = (heart) =>
  heart.kind === "artist" ? heart.artist : `${heart.artist} - ${heart.title}`;

// Errors name the service, never the URL, because Navidrome puts its login there.
async function request(service, url, options = {}) {
  let response;
  try {
    response = await fetch(url, { ...options, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch (error) {
    throw new Error(`Couldn't reach ${service}: ${error.cause?.code || error.name}`);
  }
  const body = await response.json().catch(() => null);
  return { status: response.status, ok: response.ok, body };
}

// ── Names ───────────────────────────────────────────────────────────────────

const EDITION_WORDS = new Set(
  (
    "remaster remastered deluxe super expanded anniversary special limited bonus track tracks " +
    "edition version explicit clean digital original mono stereo reissue the and with"
  ).split(" "),
);

const words = (value) =>
  clean(value)
    .normalize("NFKD")
    .toLowerCase()
    .replace(/\p{M}/gu, "")
    .replace(/&/g, " and ")
    .replace(/['’‘`]/g, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

// "2011 Remaster" is the same album. "Taylor's Version" is a different one.
const isEdition = (text) => {
  const list = words(text);
  return (
    list.length > 0 &&
    list.every((word) => EDITION_WORDS.has(word) || /^\d+(st|nd|rd|th)?$/.test(word)) &&
    list.some((word) => EDITION_WORDS.has(word))
  );
};

const withoutEdition = (title) =>
  clean(title)
    .replace(/\s*[([]([^()[\]]*)[)\]]/g, (whole, inside) => (isEdition(inside) ? "" : whole))
    .trim() || clean(title);

// Titles written only in symbols keep their own spelling.
const nameKey = (value) => words(value).join(" ") || clean(value).toLowerCase();
const albumKey = (title) => nameKey(withoutEdition(title));
const artistKey = (name) => nameKey(name).replace(/^the /, "");

// ── Music Assistant ─────────────────────────────────────────────────────────

// Music Assistant keeps "Live" or "Acoustic" apart from the title.
function fullTitle(name, version) {
  const title = clean(name);
  const extra = clean(version);
  if (!extra || title.toLowerCase().includes(extra.toLowerCase())) return title;
  return `${title} (${extra})`;
}

// The Spotify ID of a heart, or null for one this plugin doesn't handle here.
function spotifyId(item) {
  const mappings = item?.provider_mappings ?? [];
  // Anything Navidrome also has gets its star there, so the Navidrome side handles it.
  if (mappings.some((mapping) => mapping.provider_domain === "opensubsonic")) return null;
  return mappings.find((mapping) => mapping.provider_domain === "spotify")?.item_id ?? null;
}

const milliseconds = (seconds) => (Number(seconds) > 0 ? Math.round(Number(seconds) * 1000) : null);

export function songFromMusicAssistant(item) {
  const id = spotifyId(item);
  const artist = clean(item?.artists?.[0]?.name);
  const title = fullTitle(item?.name, item?.version);
  if (!id || !artist || !title) return null;
  return {
    kind: "song",
    key: `spotify:${id}`,
    artist,
    title,
    album: clean(item.album?.name) || null,
    durationMs: milliseconds(item.duration),
  };
}

export function albumFromMusicAssistant(item) {
  const id = spotifyId(item);
  const artist = clean(item?.artists?.[0]?.name);
  const title = fullTitle(item?.name, item?.version);
  if (!id || !artist || !title) return null;
  return {
    kind: "album",
    key: `spotify:album:${id}`,
    artist,
    title,
    link: `https://open.spotify.com/album/${id}`,
  };
}

export function artistFromMusicAssistant(item) {
  const id = spotifyId(item);
  const artist = clean(item?.name);
  if (!id || !artist) return null;
  return {
    kind: "artist",
    key: `spotify:artist:${id}`,
    artist,
    link: `https://open.spotify.com/artist/${id}`,
  };
}

async function maFavourites(settings, list) {
  const items = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const { status, ok, body } = await request(
      "Music Assistant",
      `${baseUrl(settings.maUrl)}/api`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${clean(settings.maToken)}`,
        },
        body: JSON.stringify({
          message_id: "heart-sync",
          command: `music/${list}/library_items`,
          args: {
            favorite: true,
            limit: PAGE_SIZE,
            offset,
            order_by: "timestamp_added",
            summary: false,
          },
        }),
      },
    );
    if (status === 401) throw new Error("Music Assistant rejected the token");
    if (status === 403) throw new Error("This Music Assistant user can't read the library");
    if (!ok || !Array.isArray(body)) throw new Error(`Music Assistant answered ${status}`);
    items.push(...body);
    if (body.length < PAGE_SIZE) return items;
  }
}

// ── Navidrome ───────────────────────────────────────────────────────────────

// Navidrome joins several artists with a bullet. Aurral expects the main one.
const mainArtist = (name) => clean(name).split(" • ")[0];

export function songFromNavidrome(item) {
  const title = clean(item?.title);
  const artist = mainArtist(item?.artist);
  if (!item?.id || !artist || !title) return null;
  return {
    kind: "song",
    key: `navidrome:${item.id}`,
    artist,
    title,
    album: clean(item.album) || null,
    durationMs: milliseconds(item.duration),
  };
}

export function albumFromNavidrome(item) {
  const title = clean(item?.name || item?.album || item?.title);
  const artist = mainArtist(item?.displayArtist || item?.artist);
  if (!item?.id || !artist || !title) return null;
  return { kind: "album", key: `navidrome:album:${item.id}`, artist, title };
}

export function artistFromNavidrome(item) {
  const artist = clean(item?.name);
  if (!item?.id || !artist) return null;
  return {
    kind: "artist",
    key: `navidrome:artist:${item.id}`,
    artist,
    mbid: MBID.test(clean(item.musicBrainzId)) ? clean(item.musicBrainzId) : null,
  };
}

async function navidromeStars(settings) {
  if (!clean(settings.navidromeUser)) throw new Error("Add your Navidrome username");
  const salt = randomBytes(8).toString("hex");
  const query = new URLSearchParams({
    u: clean(settings.navidromeUser),
    t: createHash("md5").update(`${settings.navidromePassword ?? ""}${salt}`).digest("hex"),
    s: salt,
    v: "1.16.1",
    c: "aurral-heart-sync",
    f: "json",
  });
  const { status, ok, body } = await request(
    "Navidrome",
    `${baseUrl(settings.navidromeUrl)}/rest/getStarred2.view?${query}`,
  );
  const answer = body?.["subsonic-response"];
  if (!ok || !answer) throw new Error(`Navidrome answered ${status}`);
  if (answer.status !== "ok")
    throw new Error(`Navidrome said: ${answer.error?.message || "unknown error"}`);
  return answer.starred2 ?? {};
}

// ── Sources ─────────────────────────────────────────────────────────────────

const KINDS = ["song", "album", "artist"];

// Songs are always on. The other two have a switch.
const wantedKinds = (settings) =>
  KINDS.filter(
    (kind) =>
      kind === "song" ||
      (kind === "album" && settings.albums !== false) ||
      (kind === "artist" && settings.artists !== false),
  );

const SOURCES = [
  {
    id: "musicAssistant",
    prefix: "spotify",
    name: "Music Assistant",
    isOn: (settings) => Boolean(clean(settings.maUrl)),
    async read(settings, kinds) {
      const readers = {
        song: ["tracks", songFromMusicAssistant],
        album: ["albums", albumFromMusicAssistant],
        artist: ["artists", artistFromMusicAssistant],
      };
      const hearts = {};
      for (const kind of kinds) {
        const [list, read] = readers[kind];
        hearts[kind] = (await maFavourites(settings, list)).map(read).filter(Boolean);
      }
      return hearts;
    },
  },
  {
    id: "navidrome",
    prefix: "navidrome",
    name: "Navidrome",
    isOn: (settings) => Boolean(clean(settings.navidromeUrl)),
    async read(settings, kinds) {
      const stars = await navidromeStars(settings);
      const readers = {
        song: songFromNavidrome,
        album: albumFromNavidrome,
        artist: artistFromNavidrome,
      };
      return Object.fromEntries(
        kinds.map((kind) => [kind, (stars[kind] ?? []).map(readers[kind]).filter(Boolean)]),
      );
    },
  },
];

const activeSources = (settings) => {
  const sources = SOURCES.filter((source) => source.isOn(settings));
  if (!sources.length) throw new Error("Add a Music Assistant or Navidrome URL first");
  return sources;
};

const count = (number, kind) => `${number} ${kind}${number === 1 ? "" : "s"}`;

// ── State ───────────────────────────────────────────────────────────────────

async function loadState(dataFolder) {
  let raw;
  try {
    raw = await readFile(path.join(dataFolder, STATE_FILE), "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return { sources: {}, songs: {} };
  }
  // A damaged file stops the run. Starting over would forget what was handled.
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`${STATE_FILE} is damaged. Fix or delete it in ${dataFolder}`);
  }
}

async function replaceFile(dataFolder, name, text) {
  await mkdir(dataFolder, { recursive: true });
  const target = path.join(dataFolder, name);
  await writeFile(`${target}.tmp`, text);
  await rename(`${target}.tmp`, target);
}

const saveState = (dataFolder, state) =>
  replaceFile(dataFolder, STATE_FILE, JSON.stringify(state, null, 2));

// ── Needs attention ─────────────────────────────────────────────────────────

const needsAttention = (entry) => entry.status === "unmatched" || entry.status === "failed";

const describe = (entry) => {
  const name = entry.title ? `${entry.artist} - ${entry.title}` : `${entry.artist} (artist)`;
  return entry.status === "unmatched"
    ? `${name}: no certain match in Aurral`
    : `${name}: Aurral refused it ${entry.attempts} times. ${entry.error}`;
};

// Un-hearting something is how a listener clears it from the list.
function dismissUnhearted(source, kind, hearts, state) {
  const current = new Set(hearts.map((heart) => heart.key));
  const prefix = `${source.prefix}:${kind === "song" ? "" : `${kind}:`}`;
  for (const [key, entry] of Object.entries(state.songs)) {
    const sameList =
      key.startsWith(prefix) && (kind !== "song" || !/^\w+:(album|artist):/.test(key));
    if (sameList && needsAttention(entry) && !current.has(key)) entry.status = "dismissed";
  }
}

// Works with Apprise's saved configurations, such as http://apprise:8000/notify/home.
async function notify(settings, title, body, type) {
  const answer = await request("the notification server", clean(settings.notifyUrl), {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ title, body, type }),
  });
  // Some Apprise versions answer 204 when nothing is saved under the key.
  if (answer.status === 204 || answer.status === 404)
    throw new Error("Apprise has nothing saved under that key. Check the notification URL");
  if (answer.status === 424)
    throw new Error("Apprise couldn't deliver the notification. Check its own settings");
  if (!answer.ok) throw new Error(`The notification server answered ${answer.status}`);
}

async function report({ settings, dataFolder, state }, problems) {
  const problem = problems.join(". ");
  state.trouble = problem ? { ...state.trouble, runs: (state.trouble?.runs ?? 0) + 1 } : {};
  const stuck = state.trouble.runs >= RUNS_BEFORE_ALERT;
  const open = Object.values(state.songs).filter(needsAttention);

  const sections = [`Heart Sync, last checked ${new Date().toString()}`];
  if (problem) sections.push(`The last check had a problem:\n- ${problem}`);
  if (open.length)
    sections.push(
      `These hearts were not handled. Add them in Aurral yourself. Remove the heart to clear one from this list:\n${open
        .map((entry) => `- ${entry.at?.slice(0, 10) ?? ""} ${describe(entry)}`)
        .join("\n")}`,
    );
  if (sections.length === 1) sections.push("Nothing needs your attention.");
  await replaceFile(dataFolder, REPORT_FILE, `${sections.join("\n\n")}\n`);

  if (clean(settings.notifyUrl)) {
    // Marked only once sent, so a notification server that is down delays the news.
    try {
      const news = open.filter((entry) => !entry.notified);
      if (news.length) {
        const lines = news.slice(0, MAX_LISTED).map(describe);
        if (news.length > MAX_LISTED)
          lines.push(`And ${news.length - MAX_LISTED} more in ${REPORT_FILE}`);
        const title = `Heart Sync couldn't handle ${count(news.length, "heart")}`;
        await notify(settings, title, lines.join("\n"), "warning");
        for (const entry of news) entry.notified = true;
      }
      if (stuck && !state.trouble.notified) {
        await notify(settings, "Heart Sync has stopped working", problem, "failure");
        state.trouble.notified = true;
      }
    } catch (error) {
      console.warn(`Couldn't send a notification, trying again next run. ${error.message}`);
    }
  }
  await saveState(dataFolder, state);
}

// ── Aurral ──────────────────────────────────────────────────────────────────

const refused = (status) => status === 401 || status === 403;
const reason = ({ status, body }) =>
  clean(body?.message || body?.error) || `Aurral answered ${status}`;

async function aurral(api, route, { method = "GET", query, json } = {}) {
  const search = query ? `?${new URLSearchParams(query)}` : "";
  const answer = await request("Aurral", `${api.url}${route}${search}`, {
    method,
    headers: {
      "X-Api-Key": api.key,
      ...(json && { "Content-Type": "application/json" }),
    },
    ...(json && { body: JSON.stringify(json) }),
  });
  if (refused(answer.status))
    throw new Error("Aurral refused the request. Turn on Admin access for this plugin");
  return answer;
}

// Aurral's own lookups fail when MusicBrainz or its catalogue is busy. That says
// nothing about the heart, so it waits for the next run without using a try.
class Busy extends Error {}

async function lookup(api, route, query) {
  const answer = await aurral(api, route, { query });
  if (answer.status >= 500 || answer.status === 429) throw new Busy(reason(answer));
  return answer.ok ? answer.body : null;
}

// What Aurral makes of a Spotify link. It is only used to choose between results
// that already match by name.
async function linkedIds(api, heart) {
  if (!heart.link) return {};
  const answer = await aurral(api, "/search/link", { query: { url: heart.link } });
  return answer.ok ? { artist: answer.body?.artist?.mbid, album: answer.body?.album?.mbid } : {};
}

const chooseOne = async (matches, linked) => {
  if (matches.length < 2) return matches[0] ?? null;
  const id = await linked();
  return matches.find((match) => match.id === id) ?? null;
};

async function artistsNamed(api, name) {
  const found = await lookup(api, "/search", { scope: "artist", q: name, limit: "25" });
  return (found?.items ?? []).filter(
    (item) => MBID.test(item.id ?? "") && artistKey(item.name) === artistKey(name),
  );
}

async function findArtist(api, heart) {
  if (heart.mbid) return { id: heart.mbid, name: heart.artist };
  const matches = await artistsNamed(api, heart.artist);
  return chooseOne(matches, async () => (await linkedIds(api, heart)).artist);
}

const TYPE_ORDER = ["album", "ep", "single"];
const releaseType = (release) => clean(release["primary-type"]).toLowerCase();

async function releasesNamed(api, artist, title) {
  const sameTitle = (release) =>
    MBID.test(release.id ?? "") && albumKey(release.title) === albumKey(title);
  const page = await lookup(api, `/artists/${artist.id}`, { mode: "discography" });
  const releases = (page?.["release-groups"] ?? []).filter(sameTitle);
  if (releases.length) return releases;
  // Live albums, compilations and soundtracks are listed apart.
  const archive = await lookup(api, `/artists/${artist.id}/archive`, { q: withoutEdition(title) });
  return (archive?.items ?? []).filter(sameTitle);
}

// Goes through the artist, because Aurral's album search reads titles only. When
// several artists share a name, the one who made the album is the right one.
async function findAlbum(api, heart) {
  const matches = [];
  for (const artist of (await artistsNamed(api, heart.artist)).slice(0, 5)) {
    const releases = await releasesNamed(api, artist, heart.title);
    // An album often shares its name with a single from it.
    const type = TYPE_ORDER.find((wanted) => releases.some((entry) => releaseType(entry) === wanted));
    for (const { id, title } of releases.filter((entry) => !type || releaseType(entry) === type))
      matches.push({ id, title, artist });
  }
  return chooseOne(matches, async () => (await linkedIds(api, heart)).album);
}

// Each kind answers with a plan: { skip, note } to do nothing, or { will, did, run }.
const HANDLERS = {
  // Aurral's download request only counts a song as owned on the same album. This
  // lookup finds it on any album, and leaves out temporary flow files.
  async song(api, song) {
    const query = { artistName: song.artist, trackName: song.title };
    if (song.album) query.albumName = song.album;
    if (song.durationMs) query.durationMs = String(song.durationMs);
    const { ok, body } = await aurral(api, "/library/downloads/track", { query });
    if (ok && body?.owned) return { skip: "owned", note: "already owned" };
    return {
      will: "request",
      did: "Requested",
      run: () =>
        aurral(api, "/library/downloads/track", {
          method: "POST",
          json: {
            artistName: song.artist,
            trackName: song.title,
            albumName: song.album,
            durationMs: song.durationMs,
          },
        }),
    };
  },

  async album(api, heart) {
    const album = await findAlbum(api, heart);
    if (!album) return { skip: "unmatched", note: "no certain match for this album" };
    // Aurral only fetches the tracks that are missing, and says when none are.
    return {
      will: "download album",
      did: "Downloading album",
      run: () =>
        aurral(api, "/library/albums/request", {
          method: "POST",
          json: {
            albumMbid: album.id,
            albumName: album.title,
            artistMbid: album.artist.id,
            artistName: album.artist.name,
          },
        }),
    };
  },

  async artist(api, heart) {
    const artist = await findArtist(api, heart);
    if (!artist) return { skip: "unmatched", note: "no certain match for this artist" };
    const route = `/library/artists/${artist.id}`;
    const current = await lookup(api, `${route}/monitoring`);
    if (current?.monitored) return { skip: "owned", note: "already followed" };
    return {
      will: "follow, new releases only",
      did: "Following, new releases only",
      run: () =>
        aurral(api, route, {
          method: "PUT",
          json: {
            artistName: artist.name,
            monitoring: {
              monitored: true,
              useDefault: false,
              // Keeps the admin's release types and edition, but never the back catalogue.
              rules: {
                ...current?.defaultRules,
                catalog: "none",
                newReleases: true,
                topTracks: 0,
              },
            },
          },
        }),
    };
  },
};

function isDue(settings, state) {
  const minutes = INTERVAL_MINUTES[settings.interval] ?? 0;
  const passed = (Date.now() - Date.parse(state.checkedAt ?? 0)) / 60_000;
  // A clock that was set back must not stop the checks.
  return passed < 0 || passed >= minutes - SLACK_MINUTES;
}

const isDone = (entry) => entry && !["retry", "preview"].includes(entry.status);

async function attempt(heart, api) {
  const plan = await HANDLERS[heart.kind](api, heart);
  if (plan.skip) return plan;
  const answer = await plan.run();
  // Aurral uses 503 when it can't read the artist or album right now.
  if (answer.status === 503) throw new Busy(reason(answer));
  if (!answer.ok) return { error: reason(answer) };
  if (answer.body?.alreadyOwned) return { skip: "owned", note: "already owned" };
  if (heart.kind === "album" && answer.body?.status === "available")
    return { skip: "owned", note: "album already complete" };
  return { did: plan.did };
}

async function handleHeart(heart, { state, api, dryRun }) {
  const previous = state.songs[heart.key];
  const entry = {
    artist: heart.artist,
    ...(heart.title && { title: heart.title }),
    at: new Date().toISOString(),
  };
  if (dryRun) {
    if (previous?.status === "preview") return;
    const plan = await HANDLERS[heart.kind](api, heart);
    console.log(`[dry run] Would ${plan.skip ? `skip, ${plan.note}` : plan.will}: ${label(heart)}`);
    state.songs[heart.key] = { ...previous, ...entry, status: previous?.status ?? "preview" };
    return;
  }
  const { skip, note, did, error } = await attempt(heart, api);
  if (skip) {
    console[skip === "unmatched" ? "warn" : "log"](`Skipped, ${note}: ${label(heart)}`);
    state.songs[heart.key] = { ...entry, status: skip };
    return;
  }
  if (did) {
    console.log(`${did}: ${label(heart)}`);
    state.songs[heart.key] = { ...entry, status: "requested" };
    return;
  }
  const attempts = (previous?.attempts ?? 0) + 1;
  const status = attempts >= MAX_ATTEMPTS ? "failed" : "retry";
  console.warn(`${label(heart)}: ${error} (attempt ${attempts} of ${MAX_ATTEMPTS})`);
  state.songs[heart.key] = { ...entry, status, attempts, error };
}

// Songs keep the marker that version 0.1 wrote, so updating never starts over.
const marker = (source, kind) => (kind === "song" ? source.id : `${source.id}:${kind}`);

async function syncKind(source, kind, hearts, context) {
  const { state, dataFolder } = context;
  // The first look at each kind only notes what is there, also after an update
  // that adds one.
  if (!state.sources[marker(source, kind)]) {
    for (const heart of hearts)
      state.songs[heart.key] ??= {
        artist: heart.artist,
        ...(heart.title && { title: heart.title }),
        status: "existing",
      };
    state.sources[marker(source, kind)] = { startedAt: new Date().toISOString() };
    await saveState(dataFolder, state);
    console.log(
      `${source.name}: noted ${count(hearts.length, `existing hearted ${kind}`)}, nothing requested`,
    );
    return;
  }
  dismissUnhearted(source, kind, hearts, state);
  const budget = kind === "song" ? "songs" : "big";
  const waiting = hearts.filter((heart) => {
    const entry = state.songs[heart.key];
    return !isDone(entry) && !(context.dryRun && entry?.status === "preview");
  });
  for (const heart of waiting) {
    if (context.left[budget] <= 0) {
      context.unfinished = true;
      console.warn(`Reached the limit for this run. ${source.name} ${kind}s carry on next time`);
      return;
    }
    context.left[budget] -= 1;
    try {
      await handleHeart(heart, context);
    } catch (error) {
      if (!(error instanceof Busy)) throw error;
      context.unfinished = true;
      console.warn(`${label(heart)}: waiting for the next run. ${error.message}`);
      continue;
    }
    // Saved after every heart, so a crash never asks for one twice.
    await saveState(dataFolder, state);
  }
}

export default {
  async test({ settings }) {
    const kinds = wantedKinds(settings);
    const found = [];
    for (const source of activeSources(settings)) {
      const hearts = await source.read(settings, kinds);
      found.push(
        `${source.name}: ${kinds.map((kind) => count(hearts[kind].length, kind)).join(", ")}`,
      );
    }
    const sent = Boolean(clean(settings.notifyUrl));
    if (sent) await notify(settings, "Heart Sync test", "Notifications work.", "info");
    return {
      message: `Connected. Hearts found in ${found.join(". ")}${sent ? ". Test notification sent" : ""}`,
    };
  },

  async scheduled({ settings, dataFolder, api }) {
    if (!api) throw new Error("Turn on Admin access for this plugin");
    const startedAt = new Date().toISOString();
    const state = await loadState(dataFolder);
    if (!isDue(settings, state)) return;
    const context = {
      settings,
      dataFolder,
      api,
      dryRun: settings.dryRun !== false,
      left: { songs: MAX_PER_RUN, big: MAX_BIG_PER_RUN },
      state,
    };
    const kinds = wantedKinds(settings);
    const problems = [];
    // One service being down doesn't hold up the other.
    for (const source of activeSources(settings)) {
      try {
        const hearts = await source.read(settings, kinds);
        for (const kind of kinds) await syncKind(source, kind, hearts[kind], context);
      } catch (error) {
        problems.push(error.message);
      }
    }
    // Anything left over carries on at Aurral's next call, whatever the setting.
    if (!problems.length && !context.unfinished) state.checkedAt = startedAt;
    await report(context, problems);
    if (problems.length) throw new Error(problems.join(". "));
  },
};
