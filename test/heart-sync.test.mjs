import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import plugin, { songFromMusicAssistant, songFromNavidrome } from "../heart-sync/index.js";
import {
  LOGIN,
  maAlbum,
  maArtist,
  maTrack,
  star,
  starredAlbum,
  starredArtist,
  startFakes,
} from "./fakes.mjs";

let hearts, services, aurral, input;
const quiet = { log: console.log, warn: console.warn };
const titles = () => aurral.requests.map((track) => track.trackName);
const state = async () => JSON.parse(await readFile(path.join(input.dataFolder, "state.json")));
const run = () => plugin.scheduled(input);

async function startAurral() {
  const fake = {
    requests: [],
    albums: [],
    follows: [],
    owned: new Set(),
    status: 202,
    catalogue: { artist: [], album: [] },
    followed: new Set(),
    link: {},
    searchStatus: 200,
  };
  const server = http.createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const reply = (status, body) => {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(body));
    };
    if (request.headers["x-api-key"] !== "key") return reply(401, {});
    const url = new URL(request.url, "http://localhost");
    const [, mbid] = url.pathname.match(/^\/library\/artists\/([^/]+)/) ?? [];
    if (url.pathname === "/search/link") return reply(200, fake.link);
    if (url.pathname === "/search") {
      const makers = fake.catalogue.album.map(({ artist }) => artist);
      const artists = [...fake.catalogue.artist, ...makers].filter(
        (one, index, all) => all.findIndex((other) => other.id === one.id) === index,
      );
      return reply(fake.searchStatus, { items: artists });
    }
    const [, maker, archive] = url.pathname.match(/^\/artists\/([^/]+)(\/archive)?$/) ?? [];
    if (maker) {
      const releases = fake.catalogue.album.filter(
        (one) => one.artist.id === maker && one.archived === Boolean(archive),
      );
      return reply(200, { [archive ? "items" : "release-groups"]: releases });
    }
    if (url.pathname.endsWith("/monitoring"))
      return reply(200, {
        monitored: fake.followed.has(mbid),
        defaultRules: { catalog: "all", newReleases: true, types: ["album"], topTracks: 5 },
      });
    if (mbid && request.method === "PUT") {
      fake.follows.push({ mbid, ...JSON.parse(raw) });
      return reply(200, { monitored: true });
    }
    if (url.pathname === "/library/albums/request") {
      const wanted = JSON.parse(raw);
      fake.albums.push(wanted);
      return reply(201, { status: fake.owned.has(wanted.albumMbid) ? "available" : "queued" });
    }
    if (request.method === "GET") {
      const title = url.searchParams.get("trackName");
      return reply(200, { owned: fake.owned.has(title) ? { title } : null });
    }
    if (fake.status !== 202) return reply(fake.status, { error: "no" });
    fake.requests.push(JSON.parse(raw));
    return reply(202, { success: true, queued: true });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return Object.assign(fake, {
    api: { url: `http://127.0.0.1:${server.address().port}`, key: "key" },
    close: () => server.close(),
  });
}

beforeEach(async () => {
  console.log = console.warn = () => {};
  hearts = { ma: [maTrack(1, "Old", "Old Heart", "A")], navidrome: [star("a", "Old", "Old Star", "A")] };
  services = await startFakes(hearts);
  aurral = await startAurral();
  input = {
    dataFolder: await mkdtemp(path.join(tmpdir(), "heart-sync-")),
    api: aurral.api,
    settings: {
      dryRun: false,
      maUrl: `${services.url}/`,
      maToken: LOGIN.maToken,
      navidromeUrl: services.url,
      navidromeUser: LOGIN.user,
      navidromePassword: LOGIN.password,
    },
  };
});

afterEach(() => {
  Object.assign(console, quiet);
  services.close();
  aurral.close();
});

test("the first run notes existing hearts and requests nothing", async () => {
  await run();
  await run();
  assert.deepEqual(titles(), []);
  assert.equal((await state()).songs["spotify:spotify-1"].status, "existing");
});

test("a new heart from either service requests that one song, once", async () => {
  await run();
  hearts.ma.push(maTrack(2, "New", "Spotify Song", "B"));
  hearts.navidrome.push(star("b", "Flow", "Flow Song", "C"));
  await run();
  await run();
  assert.deepEqual(titles(), ["Spotify Song", "Flow Song"]);
  assert.deepEqual(aurral.requests[0], {
    artistName: "New",
    trackName: "Spotify Song",
    albumName: "B",
    durationMs: 20000,
  });
});

test("a song owned on any album is not requested", async () => {
  await run();
  aurral.owned.add("Have It");
  hearts.ma.push(maTrack(2, "New", "Have It", "Have It (Single)"));
  await run();
  assert.deepEqual(titles(), []);
  assert.equal((await state()).songs["spotify:spotify-2"].status, "owned");
});

test("dry run requests nothing, and turning it off then does", async () => {
  input.settings.dryRun = true;
  await run();
  hearts.ma.push(maTrack(2, "New", "Later", "B"));
  await run();
  assert.deepEqual(titles(), []);
  input.settings.dryRun = false;
  await run();
  assert.deepEqual(titles(), ["Later"]);
});

test("dry run stays on when the setting is missing", async () => {
  delete input.settings.dryRun;
  await run();
  hearts.ma.push(maTrack(2, "New", "Nope", "B"));
  await run();
  assert.deepEqual(titles(), []);
});

test("one service being down doesn't stop the other or lose its hearts", async () => {
  await run();
  hearts.navidrome.push(star("b", "Flow", "Still Works", "C"));
  hearts.ma.push(maTrack(2, "New", "Waits", "B"));
  input.settings.maToken = "wrong";
  await assert.rejects(run(), /Music Assistant rejected the token/);
  assert.deepEqual(titles(), ["Still Works"]);
  input.settings.maToken = LOGIN.maToken;
  await run();
  assert.deepEqual(titles(), ["Still Works", "Waits"]);
});

test("a service that is down on the first run is noted later, not downloaded", async () => {
  hearts.down = true;
  await assert.rejects(run());
  hearts.down = false;
  await run();
  await run();
  assert.deepEqual(titles(), []);
});

test("a song Aurral refuses is tried five times, then left alone", async () => {
  await run();
  hearts.ma.push(maTrack(2, "New", "Broken", "B"));
  aurral.status = 500;
  for (let attempt = 0; attempt < 5; attempt += 1) await run();
  assert.equal((await state()).songs["spotify:spotify-2"].status, "failed");
  aurral.status = 202;
  await run();
  assert.deepEqual(titles(), []);
});

test("a run stops at 25 songs and the next one carries on", async () => {
  await run();
  for (let id = 2; id < 32; id += 1) hearts.ma.push(maTrack(id, "New", `Song ${id}`, "B"));
  await run();
  assert.equal(titles().length, 25);
  await run();
  assert.equal(titles().length, 30);
});

test("more than one page of hearts is read", async () => {
  hearts.ma = Array.from({ length: 501 }, (_, id) => maTrack(id, "New", `Song ${id}`, "B"));
  const { message } = await plugin.test(input);
  assert.match(message, /Music Assistant: 501 songs/);
});

test("a damaged state file stops the run instead of starting over", async () => {
  await run();
  await writeFile(path.join(input.dataFolder, "state.json"), "{oops");
  await assert.rejects(run(), /damaged/);
});

test("errors never contain the login", async () => {
  input.settings.navidromePassword = "wrong-secret";
  await assert.rejects(plugin.test(input), (error) => {
    assert.match(error.message, /Wrong username or password/);
    assert.doesNotMatch(error.message, /wrong-secret|t=|s=/);
    return true;
  });
});

test("titles, artists and services are read correctly", () => {
  const live = maTrack(1, "A", "Song", "B", { version: "Live" });
  assert.equal(songFromMusicAssistant(live).title, "Song (Live)");
  const repeated = maTrack(1, "A", "Song (Live)", "B", { version: "Live" });
  assert.equal(songFromMusicAssistant(repeated).title, "Song (Live)");
  assert.equal(songFromMusicAssistant(maTrack(1, "A", "S", "B", { domain: "tidal" })), null);
  assert.equal(songFromMusicAssistant(maTrack(1, "A", "S", "B", { also: ["opensubsonic"] })), null);
  assert.equal(songFromNavidrome(star("x", "A • B", "S", "C")).artist, "A");
});

// ── Albums and artists ──────────────────────────────────────────────────────

const id = (number) => `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const album = (number, artistName, title, { type = "Album", artistId = 900, archived = false } = {}) => ({
  id: id(number),
  title,
  artist: { id: id(artistId), name: artistName },
  "primary-type": type,
  archived,
});
const heartAlbum = async (artist, name, options, catalogue) => {
  await run();
  aurral.catalogue.album = catalogue;
  hearts.maAlbums = [maAlbum(1, artist, name, options)];
  await run();
  return aurral.albums.map((entry) => entry.albumMbid);
};

test("a hearted album is downloaded once, from either service", async () => {
  await run();
  aurral.catalogue.album = [album(1, "Less Than Jake", "Sound the Alarm")];
  hearts.navidromeAlbums = [starredAlbum("x", "Less Than Jake", "Sound The Alarm")];
  await run();
  await run();
  assert.deepEqual(aurral.albums, [
    {
      albumMbid: id(1),
      albumName: "Sound the Alarm",
      artistMbid: id(900),
      artistName: "Less Than Jake",
    },
  ]);
});

test("an artist is followed for new releases only, keeping the default types", async () => {
  await run();
  aurral.catalogue.artist = [{ id: id(5), name: "Less Than Jake" }];
  hearts.maArtists = [maArtist(1, "Less Than Jake")];
  await run();
  await run();
  assert.equal(aurral.follows.length, 1);
  assert.equal(aurral.follows[0].mbid, id(5));
  assert.deepEqual(aurral.follows[0].monitoring, {
    monitored: true,
    useDefault: false,
    rules: { catalog: "none", newReleases: true, types: ["album"], topTracks: 0 },
  });
});

test("an artist who is already followed keeps their rules", async () => {
  await run();
  aurral.followed.add(id(5));
  hearts.navidromeArtists = [starredArtist("x", "Less Than Jake", id(5))];
  await run();
  assert.deepEqual(aurral.follows, []);
});

test("updating from 0.1 notes existing albums and artists without acting", async () => {
  const { writeFile: write } = await import("node:fs/promises");
  await write(
    path.join(input.dataFolder, "state.json"),
    JSON.stringify({ sources: { musicAssistant: {}, navidrome: {} }, songs: {} }),
  );
  hearts.ma.push(maTrack(2, "New", "Hearted After 0.1", "B"));
  aurral.catalogue.album = [album(1, "A", "Existing")];
  aurral.catalogue.artist = [{ id: id(5), name: "A" }];
  hearts.maAlbums = [maAlbum(1, "A", "Existing")];
  hearts.navidromeArtists = [starredArtist("x", "A", id(5))];
  await run();
  await run();
  assert.deepEqual([aurral.albums, aurral.follows], [[], []]);
  assert.ok(titles().includes("Hearted After 0.1"));
});

test("an album is chosen over the single that shares its name", async () => {
  const picked = await heartAlbum("A", "Same", {}, [
    album(1, "A", "Same", { type: "Single" }),
    album(2, "A", "Same"),
    album(3, "A", "Same", { archived: true }),
  ]);
  assert.deepEqual(picked, [id(2)]);
});

test("a remaster matches its album, a re-recording does not", async () => {
  const both = [album(1, "Taylor Swift", "1989")];
  assert.deepEqual(await heartAlbum("Taylor Swift", "1989", { version: "Taylor's Version" }, both), []);
  hearts.maAlbums.push(maAlbum(2, "Taylor Swift", "1989 (2024 Remastered Deluxe Edition)"));
  await run();
  assert.deepEqual(aurral.albums.map((entry) => entry.albumMbid), [id(1)]);
});

test("a similar title or another artist is never used", async () => {
  const picked = await heartAlbum("Gang of Youths", "Go Farther in Lightness", {}, [
    album(1, "Gang of Youths", "Go"),
    album(2, "Someone Else", "Go Farther in Lightness", { artistId: 901 }),
  ]);
  assert.deepEqual(picked, []);
  assert.equal((await state()).songs["spotify:album:spotify-1"].status, "unmatched");
});

test("a live album is found, and a shared artist name is settled by the album", async () => {
  const picked = await heartAlbum("Nirvana", "Live One", {}, [
    album(1, "Nirvana", "Something Else"),
    album(2, "Nirvana", "Live One", { artistId: 901, archived: true }),
  ]);
  assert.deepEqual(picked, [id(2)]);
  assert.equal(aurral.albums[0].artistMbid, id(901));
});

test("two artists with one name are told apart by the Spotify link, or skipped", async () => {
  await run();
  aurral.catalogue.artist = [
    { id: id(5), name: "Nirvana" },
    { id: id(6), name: "Nirvana" },
  ];
  hearts.navidromeArtists = [starredArtist("x", "Nirvana")];
  hearts.maArtists = [maArtist(1, "Nirvana")];
  aurral.link = { artist: { mbid: id(6) } };
  await run();
  assert.deepEqual(aurral.follows.map((entry) => entry.mbid), [id(6)]);
});

test("an album you have in full is asked about once and noted as owned", async () => {
  aurral.owned.add(id(1));
  await heartAlbum("A", "Owned", {}, [album(1, "A", "Owned")]);
  await run();
  assert.equal(aurral.albums.length, 1);
  assert.equal((await state()).songs["spotify:album:spotify-1"].status, "owned");
});

test("a busy catalogue delays an album without using up its tries", async () => {
  await run();
  hearts.maAlbums = [maAlbum(1, "A", "Later")];
  aurral.catalogue.album = [album(1, "A", "Later")];
  aurral.searchStatus = 503;
  for (let attempt = 0; attempt < 8; attempt += 1) await run();
  assert.deepEqual(aurral.albums, []);
  aurral.searchStatus = 200;
  await run();
  assert.equal(aurral.albums.length, 1);
});

test("a run handles at most five albums and artists", async () => {
  await run();
  aurral.catalogue.album = Array.from({ length: 8 }, (_, n) => album(n, "A", `Album ${n}`));
  hearts.maAlbums = Array.from({ length: 8 }, (_, n) => maAlbum(n, "A", `Album ${n}`));
  await run();
  assert.equal(aurral.albums.length, 5);
  await run();
  assert.equal(aurral.albums.length, 8);
});

test("dry run and the two switches hold albums and artists back", async () => {
  await run();
  aurral.catalogue.album = [album(1, "A", "One")];
  aurral.catalogue.artist = [{ id: id(5), name: "B" }];
  hearts.maAlbums = [maAlbum(1, "A", "One")];
  hearts.maArtists = [maArtist(1, "B")];
  input.settings.dryRun = true;
  await run();
  Object.assign(input.settings, { dryRun: false, albums: false, artists: false });
  await run();
  assert.deepEqual([aurral.albums, aurral.follows], [[], []]);
  Object.assign(input.settings, { albums: true, artists: true });
  await run();
  assert.deepEqual([aurral.albums.length, aurral.follows.length], [1, 1]);
});

test("a missing Navidrome username is named", async () => {
  input.settings.navidromeUser = "";
  await assert.rejects(plugin.test(input), /Add your Navidrome username/);
});

const listed = () => readFile(path.join(input.dataFolder, "needs-attention.txt"), "utf8");

async function startApprise() {
  const messages = [];
  const fake = { messages, status: 200 };
  const server = http.createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    if (fake.status === 200) messages.push(JSON.parse(raw));
    response.writeHead(fake.status).end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  input.settings.notifyUrl = `http://127.0.0.1:${server.address().port}/notify/home`;
  return Object.assign(fake, { close: () => server.close() });
}

test("an unmatched album is listed and notified once, until it is un-hearted", async (t) => {
  const apprise = await startApprise();
  t.after(apprise.close);
  await run();
  assert.match(await listed(), /Nothing needs your attention/);
  hearts.maAlbums = [maAlbum(1, "A", "Missing")];
  hearts.navidromeArtists = [starredArtist("x", "Nobody")];
  await run();
  await run();
  assert.equal(apprise.messages.length, 1);
  assert.equal(apprise.messages[0].title, "Heart Sync couldn't handle 2 hearts");
  assert.match(apprise.messages[0].body, /A - Missing: no certain match/);
  assert.match(await listed(), /A - Missing[^]*Nobody \(artist\)/);
  hearts.maAlbums = [];
  await run();
  assert.doesNotMatch(await listed(), /Missing/);
  assert.match(await listed(), /Nobody/);
  hearts.maAlbums = [maAlbum(1, "A", "Missing")];
  await run();
  assert.doesNotMatch(await listed(), /Missing/);
  assert.equal(apprise.messages.length, 1);
});

test("a notification that can't be sent goes out later", async (t) => {
  const apprise = await startApprise();
  t.after(apprise.close);
  await run();
  hearts.maAlbums = [maAlbum(1, "A", "Missing")];
  apprise.status = 424;
  await run();
  apprise.status = 200;
  await run();
  await run();
  assert.equal(apprise.messages.length, 1);
});

test("a service that stays down is notified once, and again after it recovered", async (t) => {
  const apprise = await startApprise();
  t.after(apprise.close);
  await run();
  for (const expected of [1, 2]) {
    input.settings.maToken = "wrong";
    for (let check = 0; check < 3; check += 1) await assert.rejects(run());
    assert.equal(apprise.messages.length, expected - 1);
    for (let check = 0; check < 3; check += 1) await assert.rejects(run());
    assert.equal(apprise.messages.length, expected);
    assert.match(await listed(), /Music Assistant rejected the token/);
    input.settings.maToken = LOGIN.maToken;
    await run();
    assert.doesNotMatch(await listed(), /rejected/);
  }
});

test("a song Aurral keeps refusing is listed without a notification URL too", async () => {
  await run();
  hearts.ma.push(maTrack(2, "New", "Broken", "B"));
  aurral.status = 500;
  for (let attempt = 0; attempt < 5; attempt += 1) await run();
  assert.match(await listed(), /New - Broken: Aurral refused it 5 times/);
});

test("Test sends a notification and names an empty Apprise key", async (t) => {
  const apprise = await startApprise();
  t.after(apprise.close);
  assert.match((await plugin.test(input)).message, /Test notification sent/);
  assert.equal(apprise.messages.length, 1);
  apprise.status = 204;
  await assert.rejects(plugin.test(input), /nothing saved under that key/);
});

const minutesPass = async (minutes) => {
  const file = path.join(input.dataFolder, "state.json");
  const saved = JSON.parse(await readFile(file));
  saved.checkedAt = new Date(Date.parse(saved.checkedAt) - minutes * 60_000).toISOString();
  await writeFile(file, JSON.stringify(saved));
};

test("a slower interval skips the calls in between", async () => {
  input.settings.interval = "1h";
  await run();
  hearts.ma.push(maTrack(2, "New", "Waits", "B"));
  for (let call = 0; call < 3; call += 1) {
    await minutesPass(15);
    await run();
  }
  assert.deepEqual(titles(), []);
  await minutesPass(14);
  await run();
  assert.deepEqual(titles(), ["Waits"]);
});

test("a problem or leftover hearts carry on at the next call, not the next interval", async () => {
  input.settings.interval = "24h";
  input.settings.maToken = "wrong";
  await assert.rejects(run());
  input.settings.maToken = LOGIN.maToken;
  await run();
  await minutesPass(1440);
  for (let id = 2; id < 32; id += 1) hearts.ma.push(maTrack(id, "New", `Song ${id}`, "B"));
  await run();
  await run();
  assert.equal(titles().length, 30);
  hearts.ma.push(maTrack(99, "New", "Tomorrow", "B"));
  await run();
  assert.equal(titles().length, 30);
});
