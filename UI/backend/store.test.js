"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { openStore } = require("./store");

test("state survives reopen, separates viewers and rejects stale writers", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "kptv-store-test-"));
  const file = join(dir, "db", "viewers.sqlite");
  const handles = new Set();
  t.after(() => {
    for (const handle of handles) handle.close();
    rmSync(dir, { recursive: true, force: true });
  });
  function connect() {
    const handle = openStore(file);
    handles.add(handle);
    return handle;
  }
  const a = connect(),
    b = connect();
  const baseline = { revision: 0, state: {} };
  assert.deepEqual(a.read("family"), baseline);
  const patch = {
    fav: ["sport", "news"],
    liveGroup: "club:42",
    saved: ["film:3"]
  };
  assert.deepEqual(a.update("family", patch, 0), { revision: 1, state: patch });
  assert.throws(() => b.update("family", { saved: [] }, 0), { status: 409 });
  assert.deepEqual(b.read("family"), { revision: 1, state: patch });
  assert.deepEqual(b.read("guests"), baseline);
  const updated = b.update("family", { liveGroup: null, fav: [] }, 1);
  assert.deepEqual(updated, {
    revision: 2,
    state: { saved: ["film:3"], liveGroup: null, fav: [] }
  });
  a.update("guests", { recent: ["sports"] }, 0);
  for (const handle of handles) handle.close();
  handles.clear();
  const reopened = connect();
  assert.deepEqual(reopened.read("family"), updated);
  assert.deepEqual(reopened.read("guests"), {
    revision: 1,
    state: { recent: ["sports"] }
  });
});

test("merge only touched preferences and positions, zero removes a position", (t) => {
  const store = openStore(":memory:");
  t.after(store.close);
  const prefs = {
    artwork: false,
    autoplay: true,
    clock24: true,
    muted: false,
    large: true,
    offers: true,
    start: "home"
  };
  store.update(
    "a",
    {
      prefs,
      progress: { one: 0.42, two: 0.1, three: 0.8 },
      recent: ["live:1", "live:2"],
      vodGroup: "Comédies"
    },
    0
  );
  const change = store.update(
    "a",
    {
      prefs: { start: "live", offers: false },
      recent: [],
      progress: { two: 1, three: 0 }
    },
    1
  );
  assert.deepEqual(change.state, {
    prefs: { ...prefs, start: "live", offers: false },
    progress: { one: 0.42, two: 1 },
    recent: [],
    vodGroup: "Comédies"
  });
  change.state.prefs.start = "home";
  assert.equal(store.read("a").state.prefs.start, "live");
});

test("reject malformed patches without partial changes or abandoned transactions", (t) => {
  const store = openStore(":memory:");
  t.after(store.close);
  const before = store.update("viewer", { fav: ["channel"] }, 0);
  const invalid = [
    null,
    {},
    [],
    { wrong: 1 },
    { fav: ["duplicate", "duplicate"] },
    { saved: [3] },
    { fav: [""] },
    { saved: new Array(1) },
    { saved: ["X".repeat(257)] },
    { recent: Array.from({ length: 11 }, (_, i) => String(i)) },
    { liveGroup: 1 },
    { vodGroup: {} },
    { prefs: { start: "guide" } },
    { prefs: { typo: true } },
    { prefs: { clock24: 1 } },
    { progress: null },
    { progress: { film: -1 } },
    { progress: { film: NaN } },
    { progress: { film: 1.1 } },
    { fav: [], progress: { film: "0.3" } }
  ];
  for (const input of invalid) {
    assert.throws(() => store.update("viewer", input, 1), { status: 400 });
    assert.deepEqual(store.read("viewer"), before);
  }
  for (const rev of [undefined, null, -1, "1", 1.2]) {
    assert.throws(() => store.update("viewer", { fav: [] }, rev), {
      status: 400
    });
  }
  assert.throws(() => store.update("", { saved: [] }, 0), { status: 400 });
  assert.equal(store.update("viewer", { fav: [] }, 1).revision, 2);
});
