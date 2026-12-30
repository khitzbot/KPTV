"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { createProvider } = require("./provider");
const { httpProvider } = require("./http-provider");
const { once } = require("node:events");
test("local HTTP stand-in matches the provider interface", async (t) => {
  const fixture = createProvider();
  const viewer = { id: "demo-basic", plan: "basic" };
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    if (body.viewerId !== viewer.id) {
      res.writeHead(403);
      return res.end();
    }
    const action = req.url.split("/").pop();
    const args =
      action === "schedule"
        ? [body.keys, body.fromMs, body.toMs]
        : action === "resolve"
          ? [body.kind, body.key, body.format]
          : [];
    const result = await fixture[action](viewer, ...args);
    res.writeHead(result ? 200 : 404, { "content-type": "application/json" });
    res.end(JSON.stringify(result));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const provider = httpProvider(
    "http://127.0.0.1:" + server.address().port + "/gateway"
  );
  for (const action of ["catalogue", "series"])
    assert.deepEqual(
      await provider[action](viewer),
      await fixture[action](viewer)
    );
  const from = Date.now();
  const events = await provider.schedule(
    viewer,
    ["ch-wild"],
    from,
    from + 3600000
  );
  assert.ok(events.length);
  assert.equal(
    (await provider.resolve(viewer, "live", "ch-wild", "hls")).url,
    "/live/1.m3u8"
  );
  assert.equal(
    await provider.resolve(viewer, "vod", "film-night-shift", "mp4"),
    null
  );
});
