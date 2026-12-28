import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import plugin, { songFromMusicAssistant, songFromNavidrome } from "../heart-sync/index.js";
import { LOGIN, maTrack, star, startFakes } from "./fakes.mjs";

let hearts, services, aurral, input;
const quiet = { log: console.log, warn: console.warn };
const titles = () => aurral.requests.map((track) => track.trackName);
const state = async () => JSON.parse(await readFile(path.join(input.dataFolder, "state.json")));
const run = () => plugin.scheduled(input);

async function startAurral() {
  const fake = { requests: [], owned: new Set(), status: 202 };
  const server = http.createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const reply = (status, body) => {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(body));
    };
    if (request.headers["x-api-key"] !== "key") return reply(401, {});
    if (request.method === "GET") {
      const title = new URL(request.url, "http://localhost").searchParams.get("trackName");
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
  assert.match(message, /Music Assistant: 501/);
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
