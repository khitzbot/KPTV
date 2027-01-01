"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { openAds } = require("./ads");

test("selection is read only, balances impressions and respects independent caps", (t) => {
  const ads = openAds(":memory:");
  t.after(() => ads.close());
  const first = ads.pick("demo", "home");
  assert.deepEqual(Object.keys(first), ["id", "brand", "headline", "body"]);
  assert.equal(first.id, "ridge-pine");
  assert.deepEqual(ads.pick("demo", "home"), first);
  assert.equal(ads.stats("demo").views, 0);
  assert.equal(ads.record("demo", "home", first.id, "open"), false);
  for (const [slot, impressions] of [
    ["home", 12],
    ["pause", 6]
  ]) {
    for (let i = 0; i < impressions; i++) {
      const ad = ads.pick("demo", slot);
      assert.equal(ad.id, i % 2 ? "reel-pop" : "ridge-pine");
      assert.equal(ads.record("demo", slot, ad.id, "view"), true);
      assert.equal(ads.record("demo", slot, ad.id, "open"), true);
      assert.equal(ads.record("demo", slot, ad.id, "open"), false);
    }
    assert.equal(ads.pick("demo", slot), null);
    assert.equal(ads.record("demo", slot, first.id, "view"), false);
  }
  assert.equal(ads.stats("demo").views, 18);
  assert.equal(ads.stats("demo").opens, 18);
  assert.equal(ads.stats("second").views, 0);
  assert.deepEqual(ads.pick("second", "home"), first);
});

test("disabled, malformed, invalid and out-of-window placements cannot accrue events", (t) => {
  let ms = Date.parse("2026-01-01T08:00:00Z");
  const base = {
    id: "demo",
    enabled: true,
    dailyCaps: { home: 1 },
    startsAt: "2026-01-01T09:00:00Z",
    endsAt: "2026-01-01T10:00:00Z"
  };
  const campaigns = [
    { ...base, id: "invalid", startsAt: "bad" },
    { ...base, id: "disabled", enabled: false },
    { ...base, id: "zero", dailyCaps: { home: 0 } },
    base
  ];
  const ads = openAds(":memory:", { campaigns, now: () => ms });
  t.after(() => ads.close());
  assert.equal(ads.pick("viewer", "home"), null);
  assert.equal(ads.record("viewer", "home", "demo", "view"), false);
  ms += 3600000;
  assert.equal(ads.pick("viewer", "home").id, "demo");
  assert.equal(ads.pick("viewer", "pause"), null);
  assert.equal(ads.pick("viewer", "unknown"), null);
  assert.equal(ads.record("viewer", "home", "demo", "click"), false);
  for (const id of ["invalid", "zero", "disabled", "missing"]) {
    assert.equal(ads.record("viewer", "home", id, "view"), false);
  }
  assert.equal(ads.record("viewer", "home", "demo", "view"), true);
  ms += 3600000;
  assert.equal(ads.record("viewer", "home", "demo", "open"), false);
  assert.equal(ads.pick("other", "home"), null);
  assert.equal(ads.stats("viewer").views, 1);
});

test("last impression is enforced across handles and resets at UTC midnight", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kptv-ads-"));
  const filename = path.join(dir, "test.sqlite");
  let ms = Date.parse("2026-01-01T23:59:59Z");
  const connect = () => openAds(filename, { now: () => ms });
  const first = connect(),
    second = connect();
  t.after(() => {
    first.close();
    second.close();
    fs.unlinkSync(filename);
    fs.rmdirSync(dir);
  });
  for (let i = 0; i < 3; i++)
    assert.ok(first.record("a", "pause", "ridge-pine", "view"));
  assert.equal(second.record("a", "pause", "ridge-pine", "view"), false);
  const third = connect();
  try {
    assert.equal(third.stats("a").views, 3);
  } finally {
    third.close();
  }
  ms += 1000;
  assert.equal(second.stats("a").views, 0);
  assert.ok(second.record("a", "pause", "ridge-pine", "view"));
  assert.deepEqual(first.stats("a").campaigns["ridge-pine"].pause, {
    views: 1,
    opens: 0
  });
});
