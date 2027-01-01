"use strict";

const { DatabaseSync } = require("node:sqlite");
const { mkdirSync } = require("node:fs");
const { dirname } = require("node:path");

const booleanPrefs = new Set([
  "artwork",
  "autoplay",
  "clock24",
  "muted",
  "large",
  "offers"
]);
const listLimits = { fav: 1000, recent: 10, saved: 1000 };
const maxProgress = 5000;

function check(condition, message, status = 400) {
  if (!condition) throw Object.assign(new Error(message), { status });
}

function validKey(s) {
  return (
    typeof s === "string" &&
    s.length <= 256 &&
    s.trim() !== "" &&
    s.isWellFormed() &&
    !/[\u0000-\u001f\u007f]/.test(s)
  );
}

function fields(value, label) {
  check(
    value &&
      typeof value === "object" &&
      [Object.prototype, null].includes(Object.getPrototypeOf(value)),
    label + " must be an object"
  );
  return Object.entries(value);
}

// Lists replace in display order. Nested maps merge so that updating a single
// movie or setting never clears unrelated values from another device.
function applyPatch(state, patch) {
  const changes = fields(patch, "State patch");
  check(changes.length, "State patch is empty");
  for (const [key, value] of changes) {
    if (Object.hasOwn(listLimits, key)) {
      check(
        Array.isArray(value) &&
          value.length <= listLimits[key] &&
          value.every(validKey) &&
          new Set(value).size === value.length &&
          !value.includes(undefined),
        "Invalid or duplicate entries in " + key
      );
      state[key] = value.slice();
    } else if (key === "liveGroup" || key === "vodGroup") {
      check(value === null || validKey(value), "Invalid category ID");
      state[key] = value;
    } else if (key === "prefs") {
      const prefs = (state.prefs ||= {});
      for (const [name, setting] of fields(value, "Preferences")) {
        check(
          name === "start"
            ? ["home", "live"].includes(setting)
            : booleanPrefs.has(name) && typeof setting === "boolean",
          "Invalid preference"
        );
        prefs[name] = setting;
      }
    } else if (key === "progress") {
      const entries = fields(value, "Playback progress");
      check(entries.length <= maxProgress, "Too many progress updates");
      const progress = new Map(Object.entries(state.progress || {}));
      for (const [title, fraction] of entries) {
        check(
          validKey(title) &&
            Number.isFinite(fraction) &&
            fraction >= 0 &&
            fraction <= 1,
          "Invalid playback progress"
        );
        if (fraction === 0) progress.delete(title);
        else progress.set(title, fraction);
      }
      check(progress.size <= maxProgress, "Too many saved positions");
      state.progress = Object.fromEntries(progress);
    } else {
      check(false, "Unknown viewer state field");
    }
  }
}

function openStore(filename) {
  if (filename !== ":memory:")
    mkdirSync(dirname(filename), { recursive: true });
  const db = new DatabaseSync(filename, { timeout: 2000 });
  let select, write;
  try {
    db.exec(`
      PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS viewer_state (
        viewer TEXT PRIMARY KEY,
        revision INTEGER NOT NULL CHECK (revision > 0),
        data TEXT NOT NULL CHECK (json_valid(data))
      ) STRICT;
    `);
    select = db.prepare(
      "SELECT revision, data FROM viewer_state WHERE viewer = ?"
    );
    write = db.prepare(`
      INSERT INTO viewer_state(viewer, revision, data) VALUES (?, ?, ?)
      ON CONFLICT(viewer) DO UPDATE SET revision=excluded.revision, data=excluded.data
    `);
  } catch (err) {
    db.close();
    throw err;
  }

  function read(viewerId) {
    check(validKey(viewerId), "Invalid viewer ID");
    const row = select.get(viewerId);
    return row
      ? { revision: row.revision, state: JSON.parse(row.data) }
      : { revision: 0, state: {} };
  }

  function update(viewerId, patch, expectedRevision) {
    check(
      Number.isSafeInteger(expectedRevision) && expectedRevision >= 0,
      "A non-negative revision is required"
    );
    // Lock before reading to serialize the revision comparison across processes.
    db.exec("BEGIN IMMEDIATE");
    try {
      const { revision, state } = read(viewerId);
      check(
        revision === expectedRevision,
        "Viewer state changed. Reload it and retry.",
        409
      );
      applyPatch(state, patch);
      write.run(viewerId, revision + 1, JSON.stringify(state));
      db.exec("COMMIT");
      return { revision: revision + 1, state };
    } catch (err) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw err;
    }
  }

  return { read, update, close: () => db.close() };
}

module.exports = { openStore };
