"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const { createProvider } = require("./provider");
const { createPortal } = require("../integration/adapter");

const origin = "https://tv.example";
const me = "/api/v1/me/";
const A = {
  tenantId: "test", accountId: "family", profileId: "shared",
  deviceId: "A", bindingId: "binding-a", id: "A", plan: "full"
};
const B = { ...A, deviceId: "B", bindingId: "binding-b", id: "B", plan: "basic" };

async function setup(t) {
  // Only this fixture controls the verified principal, never the HTTP client.
  const fixture = { viewer: A, plays: [], scheduleError: 0 };
  const provider = createProvider();
  const schedule = provider.schedule.bind(provider);
  provider.schedule = async (...args) => {
    if (fixture.scheduleError)
      throw Object.assign(new Error("Private upstream error"), { status: fixture.scheduleError });
    return schedule(...args);
  };
  provider.resolve = async (ctx, kind, key, format) => {
    fixture.plays.push([ctx.deviceId, kind, key, format]);
    return { url: "/media/test.mp4", format, loop: false };
  };
  const portal = createPortal({
    database: ":memory:", origin, provider,
    async authorize() {
      if (fixture.revoked) throw Object.assign(new Error("Blocked"), { status: 403 });
      return fixture.viewer;
    }
  });
  const server = http.createServer(async (req, res) => {
    if (!(await portal.handle(req, res))) res.writeHead(418).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await portal.close();
  });
  const base = "http://127.0.0.1:" + server.address().port;
  fixture.get = path => fetch(base + path);
  fixture.write = (action, body, site = origin) => fetch(base + me + action, {
    method: action === "state" ? "PATCH" : "POST",
    headers: { Origin: site, "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  return fixture;
}

test("portal handles the nested shell and reserves its API without taking unrelated paths", async t => {
  const f = await setup(t);
  const shell = await f.get("/stalker_portal/c/");
  assert.equal(shell.status, 200);
  assert.match(await shell.text(), /bridge\.js/);
  assert.equal((await f.get("/unrelated")).status, 418);
  assert.equal((await f.get("/api/v1/full/bootstrap")).status, 404);
  f.viewer = null;
  assert.equal((await f.get(me + "bootstrap")).status, 401);
});

test("state, stale snapshots and replacement bindings stay isolated", async t => {
  const f = await setup(t);
  const patch = { revision: 0, patch: { fav: ["ch-wild"] } };
  assert.equal((await f.write("state", patch, "https://other.example")).status, 403);
  const saved = await f.write("state", patch);
  assert.equal(saved.status, 200);
  const snapshot = await saved.json();
  assert.equal(snapshot.revision, 1);
  assert.deepEqual(snapshot.state.fav, ["ch-wild"]);
  f.viewer = B;
  assert.equal((await (await f.get(me + "state")).json()).revision, 0);
  assert.equal((await f.write("state", { revision: 0, patch: { fav: ["ch-news"] } })).status, 200);
  f.viewer = A;
  const conflict = await f.write("state", patch);
  assert.equal(conflict.status, 409);
  assert.deepEqual(await conflict.json(), snapshot);
  f.viewer = { ...A, bindingId: "new-registration" };
  assert.equal((await (await f.get(me + "state")).json()).revision, 0);
});

test("live entitlement and revocation are checked at playback", async t => {
  const f = await setup(t);
  const play = { kind: "live", key: "ch-nova", format: "mp4" };
  const initial = await f.write("playback", play);
  assert.equal(initial.status, 200);
  assert.equal((await initial.json()).url, "/media/test.mp4");
  f.viewer = B;
  const boot = await (await f.get(me + "bootstrap")).json();
  assert.ok(!boot.catalogue.channels.some(c => c.key === play.key));
  assert.equal((await f.write("playback", play)).status, 404);
  f.viewer = A;
  f.revoked = true;
  assert.equal((await f.write("playback", play)).status, 403);
  assert.equal((await f.get(me + "state")).status, 403);
  assert.deepEqual(f.plays, [["A", "live", "ch-nova", "mp4"]]);
});

test("guide outage degrades bootstrap while authorisation loss ends access", async t => {
  const f = await setup(t);
  f.scheduleError = 503;
  const response = await f.get(me + "bootstrap");
  assert.equal(response.status, 200);
  const boot = await response.json();
  assert.equal(boot.epg.delayed, true);
  assert.deepEqual(boot.epg.events, []);
  assert.ok(boot.catalogue.channels.length);
  f.scheduleError = 403;
  const denied = await f.get(me + "bootstrap");
  assert.equal(denied.status, 403);
  assert.doesNotMatch(await denied.text(), /Private upstream error/);
});

test("plan changes filter saved items and conflicts without resetting preferences", async t => {
  const f = await setup(t);
  const patch = { revision: 0, patch: { fav: ["ch-nova", "ch-wild"], prefs: { muted: true } } };
  assert.equal((await f.write("state", patch)).status, 200);
  f.viewer = { ...A, plan: "basic" };
  const expected = { revision: 1, state: { fav: ["ch-wild"], prefs: { muted: true } } };
  assert.deepEqual(await (await f.get(me + "state")).json(), expected);
  const stale = await f.write("state", { revision: 0, patch: { fav: [] } });
  assert.equal(stale.status, 409);
  assert.deepEqual(await stale.json(), expected);
  assert.equal((await f.write("state", patch)).status, 400);
});

test("on-demand grants, disabled offers and explicit identity rejection", async t => {
  const f = await setup(t);
  const boot = await (await f.get(me + "bootstrap")).json();
  assert.deepEqual(boot.ads.slots, { home: null, pause: null });
  assert.equal((await f.get(me + "ads")).status, 200);
  assert.equal((await f.write("ads", { campaign: "demo", event: "view", slot: "home" }).then(r => r.json())).accepted, false);
  for (const [kind, key] of [["vod", boot.catalogue.movies[0].key],
    ["episode", boot.series[0].seasons[0].episodes[0].key]]) {
    const body = { kind, key, format: "mp4" };
    assert.equal((await f.write("playback", { ...body, deviceId: "B" })).status, 400);
    assert.equal((await f.write("playback", body)).status, 200);
  }
});
