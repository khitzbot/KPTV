"use strict";
// Mount on the portal origin after gateway verification, before generic routing.
// Deliberately no dependency on the demo server or its device profiles.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { openStore } = require("../backend/store");

const buildGroups = require("../portal/groups");
const root = "/stalker_portal/c/";
const api = "/api/v1/me/";
const methods = { bootstrap: "GET", epg: "GET", playback: "POST", state: "GET PATCH", ads: "GET POST" };
const errors = {
  400: "Invalid request", 401: "Authentication required", 403: "Access denied",
  404: "Unavailable", 405: "Method not allowed", 413: "Request too large",
  415: "Expected JSON", 503: "Service unavailable"
};
function fail(status) {
  throw Object.assign(new Error(errors[status]), { status });
}
function check(condition, status = 400) {
  if (!condition) fail(status);
}
function scope(ctx) {
  check(ctx, 401);
  const ids = ["tenantId", "accountId", "profileId", "deviceId", "bindingId"].map(k => ctx[k]);
  check(ids.every(v => typeof v === "string" && v.trim()), 403);
  return createHash("sha256").update(JSON.stringify(ids)).digest("hex");
}
async function jsonBody(req, allowed) {
  check(req.headers["content-type"]?.split(";")[0].trim() === "application/json", 415);
  const parts = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    check(size <= 262144, 413);
    parts.push(chunk);
  }
  let value;
  try { value = JSON.parse(Buffer.concat(parts).toString("utf8")); }
  catch { fail(400); }
  check(value && typeof value === "object" && !Array.isArray(value));
  check(Object.keys(value).every(k => allowed.includes(k)));
  return value;
}

// Copy only UI fields. The provider must return authorised, browser-safe metadata.
function pick(obj, fields) {
  const out = {};
  for (const key of fields.split(" ")) {
    const value = obj[key];
    if (value != null && ["string", "number", "boolean"].includes(typeof value)) out[key] = value;
  }
  return out;
}
function normalise(source, shows) {
  const keys = { live: new Set(), vod: new Set(), episode: new Set() };
  const categories = {};
  for (const kind of ["live", "vod"]) {
    categories[kind] = (source.categories?.[kind] || []).map(item => pick(item, "id name"));
  }
  function item(row, kind) {
    check(typeof row.key === "string" && row.key.trim() && row.key.length <= 256 &&
      !keys[kind].has(row.key), 503);
    keys[kind].add(row.key);
    const data = pick(row, "key number name title next genre desc img art poster duration durationSeconds year imdb rt");
    data.categoryIds = (row.categoryIds || []).filter(v => typeof v === "string");
    return data;
  }
  const channels = source.channels.map((row, id) => ({ ...item(row, "live"), id }));
  const movies = source.movies.map((row, id) => ({ ...item(row, "vod"), id }));
  const series = shows.map(show => ({
    ...pick(show, "key title genre desc poster art year"),
    seasons: show.seasons.map(season => ({
      ...pick(season, "key number title"),
      episodes: season.episodes.map(ep => item(ep, "episode"))
    })).filter(s => s.episodes.length)
  })).filter(s => s.seasons.length);
  check(![...keys.episode].some(k => keys.vod.has(k)), 503);
  return { catalogue: { channels, movies, categories }, series, keys };
}

// Redact old references after a downgrade, including conflict snapshots.
function visible(state, { keys, catalogue }, writing = false) {
  const out = { ...state };
  function keep(ok) {
    if (writing) check(ok);
    return ok;
  }
  for (const field of ["fav", "recent", "saved"]) {
    if (!Object.hasOwn(out, field)) continue;
    check(Array.isArray(out[field]));
    out[field] = out[field].filter(k => keep((field === "saved" ? keys.vod : keys.live).has(k)));
  }
  if (Object.hasOwn(out, "progress")) {
    check(out.progress && typeof out.progress === "object" && !Array.isArray(out.progress));
    out.progress = Object.fromEntries(Object.entries(out.progress)
      .filter(([k]) => keep(keys.vod.has(k) || keys.episode.has(k))));
  }
  for (const kind of ["live", "vod"]) {
    const field = kind + "Group";
    if (out[field] != null && !keep(buildGroups(catalogue, kind).some(c => c.id === out[field])))
      out[field] = null;
  }
  return out;
}

function createPortal({ authorize, provider, database, origin }) {
  check(typeof authorize === "function" && typeof database === "string" && database.length);
  check(new URL(origin).protocol === "https:" && new URL(origin).origin === origin);
  for (const key of ["catalogue", "series", "schedule", "resolve"])
    check(typeof provider?.[key] === "function");
  const folder = path.join(__dirname, "../portal");
  const assets = new Map();
  const types = { ".js": "application/javascript", ".css": "text/css", ".html": "text/html" };
  for (const file of fs.readdirSync(folder)) {
    const type = types[path.extname(file)];
    if (type) assets.set(root + file, { type, body: fs.readFileSync(path.join(folder, file)) });
  }
  const store = openStore(database);
  async function handle(req, res) {
    const route = req.url.split("?")[0];
    if (route !== root.slice(0, -1) && !route.startsWith(root) && !route.startsWith("/api/v1/"))
      return false;
    function send(status, value, type = "application/json") {
      res.writeHead(status, {
        "Content-Type": type + "; charset=utf-8", "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer"
      });
      res.end(req.method === "HEAD" ? undefined : Buffer.isBuffer(value) ? value : JSON.stringify(value));
      return true;
    }
    const end = Date.now() + 8000;
    async function timed(task, limit = 8000) {
      const budget = Math.min(end - Date.now(), limit);
      check(budget > 0, 503);
      let timer;
      try {
        return await Promise.race([task(), new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("Timeout")), budget);
        })]);
      } finally { clearTimeout(timer); }
    }
    try {
      if (route.startsWith(root) || route === root.slice(0, -1)) {
        check(["GET", "HEAD"].includes(req.method), 405);
        if (route === root.slice(0, -1)) {
          res.setHeader("Location", root);
          return send(302, {});
        }
        const asset = assets.get(route === root || route === root + "index.php" ? root + "index.html" : route);
        check(asset, 404);
        return send(200, asset.body, asset.type);
      }
      const action = route.slice(api.length);
      check(route.startsWith(api) && Object.hasOwn(methods, action), 404);
      check(methods[action].split(" ").includes(req.method), 405);
      if (req.method !== "GET") check(req.headers.origin === origin, 403);
      const ctx = await timed(() => authorize(req));
      const id = scope(ctx);
      const ads = { slots: { home: null, pause: null },
        stats: { date: new Date().toISOString().slice(0, 10), views: 0, opens: 0, campaigns: {} } };
      if (action === "ads") {
        if (req.method === "POST") {
          await jsonBody(req, ["slot", "campaign", "event"]);
          return send(200, { ...ads, accepted: false });
        }
        return send(200, ads);
      }
      const input = req.method === "GET" ? null : await jsonBody(req,
        action === "state" ? ["revision", "patch"] : ["kind", "key", "format"]);
      const bundle = normalise(...await timed(() => Promise.all([
        provider.catalogue(ctx), provider.series(ctx)
      ])));
      const { keys, catalogue, series } = bundle;
      function snapshot() {
        const { revision, state } = store.read(id);
        return { revision, state: visible(state, bundle) };
      }
      if (action === "state") {
        if (input) {
          check(input.patch && typeof input.patch === "object" && !Array.isArray(input.patch));
          try { store.update(id, visible(input.patch, bundle, true), input.revision); }
          catch (err) {
            if (err.status === 409) return send(409, snapshot());
            throw err;
          }
        }
        return send(200, snapshot());
      }
      if (action === "playback") {
        const { kind, key, format } = input;
        check(typeof kind === "string" && Object.hasOwn(keys, kind) && keys[kind].has(key), 404);
        check(format === "mp4" || (kind === "live" && format === "hls"));
        const grant = await timed(() => provider.resolve(ctx, kind, key, format));
        check(grant, 404);
        check(typeof grant.url === "string" && grant.url && grant.format === format, 503);
        const url = new URL(grant.url, origin);
        check(url.protocol === "https:" && !url.username && !url.password, 503);
        return send(200, { url: grant.url, format, loop: false });
      }
      const from = Math.floor(Date.now() / 3600000) * 3600000;
      const to = from + 7200000;
      const epg = { from, to, events: [], delayed: false };
      if (keys.live.size) {
        try {
          const events = await timed(() => provider.schedule(ctx, [...keys.live], from, to), 2000);
          epg.events = events.filter(e => keys.live.has(e.key) && Number.isSafeInteger(e.start) &&
            Number.isSafeInteger(e.end) && e.start < e.end && e.start < to && e.end > from)
            .map(e => pick(e, "key title description start end continuous"));
        } catch (err) {
          if (action === "epg" || [401, 403].includes(err.status)) throw err;
          epg.delayed = true;
        }
      }
      if (action === "epg") return send(200, epg);
      return send(200, { profile: "me", catalogue, series, epg, viewerState: snapshot(), ads });
    } catch (err) {
      const status = Number.isInteger(err?.status) && Object.hasOwn(errors, err.status) ? err.status : 503;
      return send(status, { error: errors[status] });
    }
  }
  return { handle, close: () => store.close() };
}
module.exports = { createPortal };
