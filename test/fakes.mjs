// Stand-ins for Music Assistant and Navidrome. They check the login and the
// command the way the real servers do, and serve whatever hearts the test sets.
import { createHash } from "node:crypto";
import http from "node:http";

export const LOGIN = { maToken: "test-ma-token", user: "listener", password: "test-only" };

export const maTrack = (id, artist, name, album, { version = "", domain = "spotify", also = [] } = {}) => ({
  item_id: String(id),
  provider: "library",
  name,
  version,
  media_type: "track",
  duration: 20,
  favorite: true,
  artists: [{ name: artist }, { name: "Someone Else" }],
  album: album && { name: album },
  provider_mappings: [domain, ...also].map((entry) => ({
    item_id: `${entry}-${id}`,
    provider_domain: entry,
    provider_instance: `${entry}--abc`,
  })),
});

const mapped = (id, domain, also = []) =>
  [domain, ...also].map((entry) => ({
    item_id: `${entry}-${id}`,
    provider_domain: entry,
    provider_instance: `${entry}--abc`,
  }));

export const maAlbum = (id, artist, name, { version = "", also } = {}) => ({
  name,
  version,
  artists: [{ name: artist }],
  provider_mappings: mapped(id, "spotify", also),
});

export const maArtist = (id, name, { also } = {}) => ({
  name,
  provider_mappings: mapped(id, "spotify", also),
});

export const starredAlbum = (id, artist, name) => ({ id, name, title: name, album: name, artist });

export const starredArtist = (id, name, musicBrainzId = "") => ({ id, name, musicBrainzId });

export const star = (id, artist, title, album) => ({ id, artist, title, album, duration: 20 });

export async function startFakes(hearts, { port = 0 } = {}) {
  const server = http.createServer(async (request, response) => {
    const reply = (status, body) => {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(body));
    };
    const url = new URL(request.url, "http://localhost");
    if (hearts.down) return reply(503, { error: "down" });
    if (url.pathname === "/api" && request.method === "POST") {
      let raw = "";
      for await (const chunk of request) raw += chunk;
      if (request.headers.authorization !== `Bearer ${LOGIN.maToken}`) return reply(401, {});
      const { command, args } = JSON.parse(raw);
      const lists = {
        "music/tracks/library_items": hearts.ma,
        "music/albums/library_items": hearts.maAlbums,
        "music/artists/library_items": hearts.maArtists,
      };
      if (!(command in lists) || args.favorite !== true) return reply(400, {});
      return reply(200, (lists[command] ?? []).slice(args.offset, args.offset + args.limit));
    }
    if (url.pathname === "/rest/getStarred2.view") {
      const query = url.searchParams;
      const token = createHash("md5").update(LOGIN.password + query.get("s")).digest("hex");
      const body =
        query.get("u") === LOGIN.user && query.get("t") === token
          ? { status: "ok", starred2: {
                song: hearts.navidrome,
                album: hearts.navidromeAlbums,
                artist: hearts.navidromeArtists,
              },
            }
          : { status: "failed", error: { code: 40, message: "Wrong username or password" } };
      return reply(200, { "subsonic-response": body });
    }
    return reply(404, {});
  });
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}
