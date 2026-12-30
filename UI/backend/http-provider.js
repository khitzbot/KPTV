"use strict";
// Normalized staging contract. The upstream must recognize the two synthetic
// viewer IDs. The lab never sends subscriber credentials or browser headers.
function httpProvider(base) {
  const url = new URL(base);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" &&
        ["localhost", "127.0.0.1"].includes(url.hostname))
    )
  )
    throw new Error("Use an HTTPS staging base URL or local HTTP");
  if (!url.pathname.endsWith("/")) url.pathname += "/";
  async function call(action, viewer, params = {}) {
    const response = await fetch(new URL(action, url), {
      method: "POST",
      headers: { "content-type": "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(5000),
      body: JSON.stringify({ viewerId: viewer.id, ...params })
    });
    if (action === "resolve" && [403, 404].includes(response.status))
      return null;
    if (!response.ok) throw new Error("Staging provider unavailable");
    return response.json();
  }
  function check(t) {
    if (!t) throw new Error("Unexpected staging schema");
  }
  function key(k) {
    check(typeof k === "string" && k.trim() && k.length <= 256);
  }
  function media(src) {
    check(typeof src === "string" && !/[\s"'()<>\\]/.test(src));
    if (
      /^\/(media|live|previews)\/|^\/?[0-9]\.jpg$|^(media|previews)\//.test(src)
    )
      return;
    const parsed = new URL(src);
    check(
      !parsed.username &&
        !parsed.password &&
        (parsed.protocol === "https:" ||
          (parsed.protocol === "http:" &&
            ["127.0.0.1", "localhost"].includes(parsed.hostname)))
    );
  }
  return {
    name: "staging-http",
    async catalogue(viewer) {
      const data = await call("catalogue", viewer);
      for (const [kind, items] of [
        ["live", data.channels],
        ["vod", data.movies]
      ]) {
        check(Array.isArray(items) && Array.isArray(data.categories[kind]));
        const seen = new Set();
        items.forEach((item, id) => {
          key(item.key);
          check(!seen.has(item.key) && Array.isArray(item.categoryIds));
          seen.add(item.key);
          item.id = id;
          if (kind === "live") media(item.img);
          else {
            media(item.poster);
            media(item.art);
          }
        });
      }
      return data;
    },
    async series(viewer) {
      const shows = await call("series", viewer);
      check(Array.isArray(shows));
      for (const s of shows) {
        key(s.key);
        media(s.art);
        media(s.poster);
        for (const season of s.seasons)
          for (const ep of season.episodes) {
            key(ep.key);
            media(ep.art);
          }
      }
      return shows;
    },
    async schedule(viewer, keys, fromMs, toMs) {
      const events = await call("schedule", viewer, { keys, fromMs, toMs });
      const allowed = new Set(keys);
      check(Array.isArray(events));
      return events
        .filter(
          (ev) =>
            allowed.has(ev.key) &&
            Number.isSafeInteger(ev.start) &&
            Number.isSafeInteger(ev.end) &&
            ev.start < ev.end &&
            ev.start < toMs &&
            ev.end > fromMs
        )
        .sort((a, b) => a.start - b.start);
    },
    async resolve(viewer, kind, key, format) {
      const item = await call("resolve", viewer, { kind, key, format });
      if (!item) return null;
      check(item.format === format);
      media(item.url);
      return { url: item.url, format, loop: item.loop === true };
    }
  };
}
module.exports = { httpProvider };
