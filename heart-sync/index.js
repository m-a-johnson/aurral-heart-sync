// Heart Sync: asks Aurral for each song hearted in Music Assistant or Navidrome.
// No dependencies, so this file is the whole plugin.
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

const PAGE_SIZE = 500;
const REQUEST_TIMEOUT_MS = 20_000;
// Stops one bad answer from a server turning into hundreds of downloads.
const MAX_PER_RUN = 25;
const MAX_ATTEMPTS = 5;
const STATE_FILE = "state.json";

const clean = (value) => String(value ?? "").trim();
const baseUrl = (value) => clean(value).replace(/\/+$/, "");
const label = (song) => `${song.artist} - ${song.title}`;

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

// ── Music Assistant ─────────────────────────────────────────────────────────

// Music Assistant keeps "Live" or "Acoustic" apart from the title.
function fullTitle(name, version) {
  const title = clean(name);
  const extra = clean(version);
  if (!extra || title.toLowerCase().includes(extra.toLowerCase())) return title;
  return `${title} (${extra})`;
}

export function songFromMusicAssistant(item) {
  const mappings = item?.provider_mappings ?? [];
  // A song Navidrome also has gets its star there, so the Navidrome side handles it.
  if (mappings.some((mapping) => mapping.provider_domain === "opensubsonic")) return null;
  const spotify = mappings.find((mapping) => mapping.provider_domain === "spotify");
  const artist = clean(item?.artists?.[0]?.name);
  const title = fullTitle(item?.name, item?.version);
  if (!spotify || !artist || !title) return null;
  const seconds = Number(item.duration);
  return {
    key: `spotify:${spotify.item_id}`,
    artist,
    title,
    album: clean(item.album?.name) || null,
    durationMs: seconds > 0 ? Math.round(seconds * 1000) : null,
  };
}

async function maFavourites(settings, limit = PAGE_SIZE) {
  const items = [];
  for (let offset = 0; ; offset += limit) {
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
          command: "music/tracks/library_items",
          args: { favorite: true, limit, offset, order_by: "timestamp_added", summary: false },
        }),
      },
    );
    if (status === 401) throw new Error("Music Assistant rejected the token");
    if (status === 403) throw new Error("This Music Assistant user can't read the library");
    if (!ok || !Array.isArray(body)) throw new Error(`Music Assistant answered ${status}`);
    items.push(...body);
    if (body.length < limit) return items;
  }
}

// ── Navidrome ───────────────────────────────────────────────────────────────

export function songFromNavidrome(item) {
  const title = clean(item?.title);
  // Navidrome joins several artists with a bullet. Aurral expects the main one.
  const artist = clean(item?.artist).split(" • ")[0];
  if (!item?.id || !artist || !title) return null;
  const seconds = Number(item.duration);
  return {
    key: `navidrome:${item.id}`,
    artist,
    title,
    album: clean(item.album) || null,
    durationMs: seconds > 0 ? Math.round(seconds * 1000) : null,
  };
}

async function navidromeStars(settings) {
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
  return answer.starred2?.song ?? [];
}

// ── Sources ─────────────────────────────────────────────────────────────────

const SOURCES = [
  {
    id: "musicAssistant",
    name: "Music Assistant",
    counts: "hearted Spotify song(s)",
    isOn: (settings) => Boolean(clean(settings.maUrl)),
    read: async (settings) => (await maFavourites(settings)).map(songFromMusicAssistant),
  },
  {
    id: "navidrome",
    name: "Navidrome",
    counts: "starred song(s)",
    isOn: (settings) => Boolean(clean(settings.navidromeUrl)),
    read: async (settings) => (await navidromeStars(settings)).map(songFromNavidrome),
  },
];

const activeSources = (settings) => {
  const sources = SOURCES.filter((source) => source.isOn(settings));
  if (!sources.length) throw new Error("Add a Music Assistant or Navidrome URL first");
  return sources;
};

const readSongs = async (source, settings) => (await source.read(settings)).filter(Boolean);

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

async function saveState(dataFolder, state) {
  await mkdir(dataFolder, { recursive: true });
  const target = path.join(dataFolder, STATE_FILE);
  await writeFile(`${target}.tmp`, JSON.stringify(state, null, 2));
  await rename(`${target}.tmp`, target);
}

// ── Aurral ──────────────────────────────────────────────────────────────────

// Aurral's download request only counts a song as owned on the same album. This
// lookup finds it on any album, and leaves out temporary flow files.
async function isOwned(api, song) {
  const query = new URLSearchParams({ artistName: song.artist, trackName: song.title });
  if (song.album) query.set("albumName", song.album);
  if (song.durationMs) query.set("durationMs", String(song.durationMs));
  const { ok, body } = await request("Aurral", `${api.url}/library/downloads/track?${query}`, {
    headers: { "X-Api-Key": api.key },
  });
  return ok && Boolean(body?.owned);
}

async function askAurral(api, song) {
  if (await isOwned(api, song)) return { result: "owned" };
  const { status, body } = await request("Aurral", `${api.url}/library/downloads/track`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Api-Key": api.key },
    body: JSON.stringify({
      artistName: song.artist,
      trackName: song.title,
      albumName: song.album,
      durationMs: song.durationMs,
    }),
  });
  if (status === 401 || status === 403)
    throw new Error("Aurral refused the request. Turn on Admin access for this plugin");
  if (status === 200 || status === 202)
    return { result: body?.alreadyOwned ? "owned" : "requested" };
  return { error: clean(body?.message || body?.error) || `Aurral answered ${status}` };
}

const isDone = (entry) => entry && !["retry", "preview"].includes(entry.status);

async function handleSong(song, { state, api, dryRun }) {
  const previous = state.songs[song.key];
  const entry = { artist: song.artist, title: song.title, at: new Date().toISOString() };
  if (dryRun) {
    if (previous?.status === "preview") return;
    const owned = api ? await isOwned(api, song) : false;
    console.log(`[dry run] Would ${owned ? "skip, already owned" : "request"}: ${label(song)}`);
    state.songs[song.key] = { ...previous, ...entry, status: previous?.status ?? "preview" };
    return;
  }
  const { result, error } = await askAurral(api, song);
  if (result) {
    console.log(result === "owned" ? `Already owned: ${label(song)}` : `Requested ${label(song)}`);
    state.songs[song.key] = { ...entry, status: result };
    return;
  }
  const attempts = (previous?.attempts ?? 0) + 1;
  const status = attempts >= MAX_ATTEMPTS ? "failed" : "retry";
  console.warn(`${label(song)}: ${error} (attempt ${attempts} of ${MAX_ATTEMPTS})`);
  state.songs[song.key] = { ...entry, status, attempts, error };
}

async function syncSource(source, context) {
  const { settings, state, dataFolder } = context;
  const songs = await readSongs(source, settings);
  if (!state.sources[source.id]) {
    for (const song of songs)
      state.songs[song.key] ??= { artist: song.artist, title: song.title, status: "existing" };
    state.sources[source.id] = { startedAt: new Date().toISOString() };
    await saveState(dataFolder, state);
    console.log(`${source.name}: noted ${songs.length} existing hearts, nothing requested`);
    return;
  }
  const waiting = songs.filter((song) => !isDone(state.songs[song.key]));
  for (const song of waiting) {
    if (context.left <= 0) {
      console.warn(`Reached ${MAX_PER_RUN} songs for this run. The rest wait for the next one`);
      return;
    }
    // Songs already previewed cost nothing, so they don't use up the run.
    if (!(context.dryRun && state.songs[song.key]?.status === "preview")) context.left -= 1;
    await handleSong(song, context);
    // Saved after every song, so a crash never asks for one twice.
    await saveState(dataFolder, state);
  }
}

export default {
  async test({ settings }) {
    const found = [];
    for (const source of activeSources(settings)) {
      const songs = await readSongs(source, settings);
      found.push(`${source.name}: ${songs.length} ${source.counts}`);
    }
    return { message: `Connected. ${found.join(", ")}` };
  },

  async scheduled({ settings, dataFolder, api }) {
    const dryRun = settings.dryRun !== false;
    if (!dryRun && !api) throw new Error("Turn on Admin access for this plugin");
    const context = {
      settings,
      dataFolder,
      api,
      dryRun,
      left: MAX_PER_RUN,
      state: await loadState(dataFolder),
    };
    const problems = [];
    // One service being down doesn't hold up the other.
    for (const source of activeSources(settings)) {
      try {
        await syncSource(source, context);
      } catch (error) {
        problems.push(error.message);
      }
    }
    if (problems.length) throw new Error(problems.join(". "));
  },
};
