"use strict";
const path = require("node:path");
const fs = require("node:fs");
const { createLabServer } = require("../mag-lab/server");
const { createProvider } = require("./provider");
const { openStore } = require("./store");
const { openAds } = require("./ads");

const hour = 3600000;
const portal = path.resolve(__dirname, "../portal");
const shell = fs.readFileSync(path.join(portal, "index.html"), "utf8");
const assets = new Set(fs.readdirSync(portal).filter(name => /\.(css|js)$/.test(name)));
const labBridge = fs.readFileSync(path.join(portal, "bridge.js"), "utf8")
  .replace('var profile = "me";', 'var profile = /[?&]profile=basic(&|$)/.test(location.search) ? "basic" : "full";');
const fault = (status, message) =>
  Object.assign(new Error(message), { status });
const profiles = {
  full: { id: "demo-full", plan: "full" },
  basic: { id: "demo-basic", plan: "basic" }
};
function int(value, def, max = Number.MAX_SAFE_INTEGER) {
  if (value === null) return def;
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n > max)
    throw fault(400, "Invalid number");
  return n;
}
async function body(req) {
  if (req.headers["content-type"]?.split(";")[0] !== "application/json")
    throw fault(415, "Expected JSON");
  let size = 0,
    parts = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 256 * 1024) throw fault(413, "Request too large");
    parts.push(chunk);
  }
  let value;
  try {
    value = JSON.parse(Buffer.concat(parts).toString());
  } catch {}
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw fault(400, "Invalid JSON object");
  return value;
}
async function deadline(task) {
  let t;
  try {
    return await Promise.race([
      task,
      new Promise((_, reject) => {
        t = setTimeout(() => reject(fault(504, "Provider timeout")), 6000);
      })
    ]);
  } finally {
    clearTimeout(t);
  }
}
function createBackend({
  port = 8755,
  provider = createProvider(),
  media = null,
  database = path.join(__dirname, "data", "lab.sqlite")
} = {}) {
  const store = openStore(database),
    ads = openAds(database),
    started = Date.now();
  const cache = new Map();
  function catalog(v) {
    const key = v.id,
      entry = cache.get(key);
    if (entry && Date.now() < entry.until) return entry.data;
    const data = deadline(
      Promise.all([provider.catalogue(v), provider.series(v)])
    ).then(([catalogue, series]) => {
      const keys = {
        live: new Set(catalogue.channels.map((c) => c.key)),
        vod: new Set(catalogue.movies.map((m) => m.key)),
        episode: new Set()
      };
      for (const show of series)
        for (const season of show.seasons)
          for (const item of season.episodes) keys.episode.add(item.key);
      return { catalogue, series, keys };
    });
    cache.set(key, {
      data,
      until: Math.min(
        Date.now() + 30000,
        (Math.floor(Date.now() / hour) + 1) * hour
      )
    });
    data.catch(() => {
      if (cache.get(key)?.data === data) cache.delete(key);
    });
    return data;
  }
  const server = createLabServer(port, async (req, res, route) => {
    const query = new URL(req.url, "http://localhost").searchParams;
    const send = (
      data,
      status = 200,
      type = "application/json; charset=utf-8"
    ) => {
      res.writeHead(status, { "Content-Type": type });
      res.end(
        req.method === "HEAD"
          ? undefined
          : typeof data === "string"
            ? data
            : JSON.stringify(data)
      );
      return true;
    };
    const get = req.method === "GET" || req.method === "HEAD";
    try {
      if (route === "/health")
        return send({
          status: "ok",
          provider: provider.name,
          uptime: Math.floor((Date.now() - started) / 1000)
        });
      const boxLanding = /^\/stalker_portal\/c(?:\/index\.php|\/)?$/.test(route);
      if (route === "/" || route === "/portal.html" || boxLanding) {
        if (!get) throw fault(405, "GET required");
        // The portal shell and API share one origin. Resolve the UI assets
        // from the root even when the box boots into the nested entry point.
        return send(boxLanding ? shell.replace("<head>", '<head><base href="/">') : shell, 200, "text/html; charset=utf-8");
      }
      if (media && (route.startsWith("/stream/") || route.startsWith("/art/"))) {
        if (!get) throw fault(405, "GET required");
        if (await media.handle(req, res, route)) return true;
        throw fault(404, "Unknown mock asset");
      }
      if (get && route === "/access.html")
        return send(fs.readFileSync(path.join(portal, "access.html"), "utf8"), 200, "text/html; charset=utf-8");
      if (get && assets.has(route.slice(1))) {
        const file = route.slice(1);
        const source = file === "bridge.js" ? labBridge : fs.readFileSync(path.join(portal, file), "utf8");
        return send(source, 200, file.endsWith(".css") ? "text/css" : "application/javascript");
      }
      if (!route.startsWith("/api/")) {
        if (
          route === "/catalogue.js" ||
          route === "/ads.js" ||
          route === "/index.html" ||
          route === "/guide.js"
        )
          throw fault(404, "Use the standalone lab on port 8754");
        if (/\.(jpg|png|css|js)$/.test(route))
          res.setHeader("Cache-Control", "private, max-age=60");
        return false;
      }
      const match = /^\/api\/v1\/(full|basic)\/([a-z-]+)$/.exec(route);
      if (!match) throw fault(404, "Unknown endpoint");
      const [, profile, action] = match,
        viewer = profiles[profile],
        id = viewer.id;
      if (
        !get &&
        req.headers.origin &&
        req.headers.origin !== "http://" + req.headers.host
      )
        throw fault(403, "Origin mismatch");
      const state = () => store.read(id);
      const offers = () => state().state.prefs?.offers !== false;
      const inventory = () =>
        offers()
          ? { home: ads.pick(id, "home"), pause: ads.pick(id, "pause") }
          : { home: null, pause: null };
      if (action === "state" && get) return send(state());
      if (action === "ads" && get)
        return send({ slots: inventory(), stats: ads.stats(id) });
      if (action === "ads" && req.method === "POST") {
        const { slot, campaign, event } = await body(req);
        if (
          !["home", "pause"].includes(slot) ||
          !["view", "open"].includes(event) ||
          typeof campaign !== "string"
        )
          throw fault(400, "Invalid ad event");
        const accepted = offers() && ads.record(id, slot, campaign, event);
        return send({ accepted, slots: inventory(), stats: ads.stats(id) });
      }
      if (
        !get &&
        !(
          (action === "state" && req.method === "PATCH") ||
          (action === "playback" && req.method === "POST")
        )
      )
        throw fault(405, "Unsupported method");
      const { catalogue, keys, series } = await catalog(viewer);
      if (action === "state") {
        const { patch, revision } = await body(req);
        if (!patch || typeof patch !== "object")
          throw fault(400, "Missing patch");
        for (const field of ["fav", "recent", "saved"]) {
          if (
            Array.isArray(patch[field]) &&
            patch[field].some(
              (k) => !keys[field === "saved" ? "vod" : "live"].has(k)
            )
          )
            throw fault(400, "Unknown item");
        }
        if (
          patch.progress &&
          Object.keys(patch.progress).some(
            (k) => !keys.vod.has(k) && !keys.episode.has(k)
          )
        )
          throw fault(400, "Unknown title");
        return send(store.update(id, patch, revision));
      }
      if (action === "playback") {
        if (get) throw fault(405, "POST required");
        const { kind, key, format = "mp4" } = await body(req);
        if (!Object.hasOwn(keys, kind) || !keys[kind].has(key))
          throw fault(404, "Unavailable item");
        if (format !== "mp4" && !(kind === "live" && format === "hls"))
          throw fault(400, "Unsupported format");
        // Never cache playback decisions. Provider rechecks availability at tune time.
        const decision = await deadline(
          provider.resolve(viewer, kind, key, format)
        );
        if (!decision) throw fault(404, "Unavailable item");
        return send(decision);
      }
      if (action === "catalogue") return send(catalogue);
      if (action === "series") return send(series);
      if (action === "browse") {
        const kind = query.get("kind") || "live",
          group = query.get("group"),
          q = (query.get("q") || "").trim().toLowerCase();
        if (!["live", "vod", "series"].includes(kind))
          throw fault(400, "Invalid kind");
        const offset = int(query.get("offset"), 0),
          limit = int(query.get("limit"), 24, 100);
        if (!limit) throw fault(400, "Minimum limit is 1");
        const all =
          kind === "series"
            ? series
            : kind === "vod"
              ? catalogue.movies
              : catalogue.channels;
        const found = all.filter(
          (item) =>
            (!group || item.categoryIds?.includes(group)) &&
            [item.name, item.title, item.genre].some((x) =>
              x?.toLowerCase().includes(q)
            )
        );
        return send({
          offset,
          limit,
          total: found.length,
          items: found.slice(offset, offset + limit)
        });
      }
      if (action === "bootstrap" || action === "epg") {
        const now = Date.now(),
          first = Math.floor(now / hour) * hour;
        const from = int(query.get("from"), first),
          to = int(query.get("to"), from + 2 * hour);
        if (to <= from || to - from > 7 * 24 * hour)
          throw fault(400, "Use an interval up to seven days");
        const wanted = query.getAll("key");
        const list = wanted.length
          ? [...new Set(wanted)].filter((k) => keys.live.has(k))
          : [...keys.live];
        let events, delayed = false;
        try {
          events = await deadline(provider.schedule(viewer, list, from, to));
        } catch (error) {
          if (action !== "bootstrap") throw error;
          // A listings outage should not block tuning or on-demand playback.
          delayed = true;
          events = [];
        }
        const epg = { from, to, events, delayed };
        if (action === "epg") return send(epg);
        return send({
          profile,
          catalogue,
          series,
          epg,
          viewerState: state(),
          ads: { slots: inventory(), stats: ads.stats(id) }
        });
      }
      throw fault(404, "Unknown endpoint");
    } catch (e) {
      if (e.status === 409 && route.endsWith("/state"))
        return send(store.read(profiles[route.split("/")[3]].id), 409);
      if (!e.status) console.warn("Backend request failed:", e.name);
      return send(
        { error: e.status ? e.message : "Service unavailable" },
        e.status || 503
      );
    }
  });
  server.on("close", () => {
    store.close();
    ads.close();
  });
  return server;
}
module.exports = { createBackend };
if (require.main === module) {
  const port = Number(process.env.KPTV_PORT || 8755);
  const provider = process.env.KPTV_GATEWAY_URL
    ? require("./http-provider").httpProvider(process.env.KPTV_GATEWAY_URL)
    : createProvider();
  const server = createBackend({
    port,
    database: process.env.KPTV_DB,
    provider
  });
  if (process.env.KPTV_TEST_STDIN === "1")
    process.stdin.once("data", () => {
      server.close();
      server.closeAllConnections();
    });
  for(const signal of ["SIGINT","SIGTERM"])process.once(signal,()=>{
    server.close();
    server.closeAllConnections();
  });
  server.listen(port, "127.0.0.1", () =>
    console.log("KPTV server http://127.0.0.1:" + port + "/")
  );
}
