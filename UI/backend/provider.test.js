"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createProvider } = require("./provider");

const full = { id: "demo", plan: "full" };
const basic = { id: "family", plan: "basic" };
const HOUR = 3600000;

test("catalogue returns independent copies with scoped categories and stable keys", async () => {
  const provider = createProvider();
  const all = await provider.catalogue(full);
  const subset = await provider.catalogue(basic);
  assert.deepEqual([all.channels.length, all.movies.length], [12, 6]);
  assert.deepEqual([subset.channels.length, subset.movies.length], [8, 4]);
  for (const [field, kind] of [
    ["channels", "live"],
    ["movies", "vod"]
  ]) {
    const items = subset[field];
    const groups = subset.categories[kind];
    assert.deepEqual(
      items.map((item) => item.id),
      items.map((_, n) => n)
    );
    assert.deepEqual(
      new Set(items.flatMap((item) => item.categoryIds)),
      new Set(groups.map((g) => g.id))
    );
    assert.equal(new Set(items.map((item) => item.key)).size, items.length);
    for (const item of items) {
      const master = all[field].find((row) => row.key === item.key);
      assert.deepEqual({ ...master, id: item.id }, item);
    }
  }
  assert.ok(!subset.categories.vod.some((g) => g.id === "thrillers"));
  assert.ok(!subset.categories.live.some((g) => g.id === "movies"));
  const fresh = structuredClone(all);
  all.movies[0].categoryIds.length = 0;
  all.categories.live[0].name = "test";
  assert.deepEqual(await provider.catalogue(full), fresh);
});

test("guide handles hour rollover, midnight, half-open windows and entitlement filtering", async () => {
  const first = Date.UTC(2026, 11, 31, 23);
  let clock = first + HOUR - 1;
  const provider = createProvider({ now: () => clock });
  const [station] = (await provider.catalogue(basic)).channels;
  const keys = [station.key, station.key, "ch-cinema", "absent"];
  const events = await provider.schedule(basic, keys, clock, first + 2 * HOUR);
  assert.deepEqual(
    events.map((e) => e.title),
    [station.title, station.next]
  );
  assert.deepEqual(
    events.map((e) => e.key),
    [station.key, station.key]
  );
  assert.equal(events[0].start, first);
  assert.equal(events[0].end, events[1].start);
  assert.equal(events[1].end, first + 2 * HOUR);
  clock++;
  const [next] = (await provider.catalogue(full)).channels;
  assert.equal(next.title, events[1].title);
  assert.equal(next.desc, events[1].description);
  assert.deepEqual(await provider.schedule(basic, keys, clock, clock + 1), [
    events[1]
  ]);
  assert.deepEqual(await provider.schedule(basic, [], clock, clock + 1), []);
  await assert.rejects(provider.schedule(full, keys, clock, clock), RangeError);
  await assert.rejects(
    provider.schedule(full, keys, first, first + 32 * 24 * HOUR),
    RangeError
  );
});

test("each advertised item resolves to an existing clip and keeps its source after reindexing", async () => {
  const provider = createProvider();
  for (const viewer of [basic, full]) {
    const catalogue = await provider.catalogue(viewer);
    const series = await provider.series(viewer);
    assert.equal(series.length, viewer === full ? 2 : 1);
    const episodes = series.flatMap((show) =>
      show.seasons.flatMap((season) => season.episodes)
    );
    assert.equal(episodes.length, catalogue.movies.length);
    for (const [kind, list] of [
      ["live", catalogue.channels],
      ["vod", catalogue.movies],
      ["episode", episodes]
    ]) {
      for (const item of list) {
        const media = await provider.resolve(viewer, kind, item.key, "mp4");
        assert.equal(media.format, "mp4");
        assert.equal(media.loop, kind === "live");
        assert.deepEqual(
          media,
          await provider.resolve(full, kind, item.key, "mp4")
        );
        assert.ok(
          fs.statSync(path.join(__dirname, "../mag-lab", media.url)).size > 0
        );
        const hls = await provider.resolve(viewer, kind, item.key, "hls");
        if (kind === "live") assert.match(hls.url, /^\/live\/[1-4]\.m3u8$/);
        else assert.equal(hls, null);
      }
    }
  }
  assert.equal(
    (await provider.resolve(basic, "vod", "film-orbit", "mp4")).url,
    "/media/film3.mp4"
  );
});

test("playback checks plans, asset kinds, episode rights and formats independently", async () => {
  const provider = createProvider();
  const shows = await provider.series(full);
  const restricted = shows[1].seasons[0].episodes[0];
  assert.equal(
    await provider.resolve(basic, "episode", restricted.key, "mp4"),
    null
  );
  assert.equal(
    await provider.resolve(basic, "vod", "film-night-shift", "mp4"),
    null
  );
  assert.equal(await provider.resolve(basic, "live", "ch-cinema", "hls"), null);
  assert.equal(await provider.resolve(full, "live", "film-orbit", "mp4"), null);
  assert.equal(
    await provider.resolve(full, "live", "ch-wild", "unknown"),
    null
  );
  assert.equal(await provider.resolve(full, "unknown", "ch-wild", "mp4"), null);
  shows[0].seasons[0].episodes.length = 0;
  assert.equal((await provider.series(full))[0].seasons[0].episodes.length, 2);
  await assert.rejects(provider.catalogue({ id: "test" }), TypeError);
  await assert.rejects(
    provider.resolve(null, "live", "ch-wild", "mp4"),
    TypeError
  );
});
