"use strict";

const { DatabaseSync } = require("node:sqlite");

// Local demo inventory mirrors the offline portal. No tracking pixels or network
// calls. The viewer key is an opaque local profile ID supplied by the server.
const inventory = [
  {
    id: "ridge-pine",
    enabled: true,
    brand: "Ridge & Pine",
    headline: "Save 20% on daypacks",
    body: "Use code TRAIL20 for 20% off one full-price daypack.\n\nDemo offer only. This code has no cash value.",
    dailyCaps: { home: 6, pause: 3 }
  },
  {
    id: "reel-pop",
    enabled: true,
    brand: "Reel Pop",
    headline: "Two popcorns for one",
    body: "Pick two bags of popcorn and use code MOVIE2. The lower-priced bag is free.\n\nDemo offer only. This code has no cash value.",
    dailyCaps: { home: 6, pause: 3 }
  }
];

function cap(ad, slot, now) {
  if (!ad?.enabled || (slot !== "home" && slot !== "pause")) return 0;
  const limit = ad.dailyCaps?.[slot];
  if (!Number.isSafeInteger(limit) || limit < 1) return 0;
  // Half-open UTC window. Invalid scheduled dates fail closed.
  if (ad.startsAt != null && !(Date.parse(ad.startsAt) <= now)) return 0;
  if (ad.endsAt != null && !(now < Date.parse(ad.endsAt))) return 0;
  return limit;
}

function openAds(filename, { campaigns = inventory, now = Date.now } = {}) {
  const entries = new Map(campaigns.map((ad) => [ad.id, ad]));
  if (entries.size !== campaigns.length)
    throw new Error("Duplicate campaign ID");
  const db = new DatabaseSync(filename, { timeout: 3000 });
  // Retain only the last active day's counters per placement, never an event log.
  db.exec(`
    CREATE TABLE IF NOT EXISTS ad_counts (
      viewer TEXT NOT NULL,
      campaign TEXT NOT NULL,
      slot TEXT NOT NULL CHECK(slot IN ('home','pause')),
      day TEXT NOT NULL,
      views INTEGER NOT NULL CHECK(views > 0),
      opens INTEGER NOT NULL CHECK(opens BETWEEN 0 AND views),
      PRIMARY KEY(viewer, campaign, slot)
    ) STRICT;
  `);
  const totals = db.prepare(`
    SELECT campaign, slot, views, opens FROM ad_counts
    WHERE viewer = ? AND day = ?
  `);
  // Check caps in the write itself so two callers cannot both consume the last view.
  const view = db.prepare(`
    INSERT INTO ad_counts(viewer, campaign, slot, day, views, opens)
    VALUES(?, ?, ?, ?, 1, 0)
    ON CONFLICT(viewer, campaign, slot) DO UPDATE SET
      views = CASE WHEN day = excluded.day THEN views + 1 ELSE 1 END,
      opens = CASE WHEN day = excluded.day THEN opens ELSE 0 END,
      day = excluded.day
    WHERE day < excluded.day OR (day = excluded.day AND views < ?)
  `);
  const open = db.prepare(`
    UPDATE ad_counts SET opens = opens + 1
    WHERE viewer = ? AND campaign = ? AND slot = ? AND day = ? AND opens < views
  `);

  function day(ms) {
    return new Date(ms).toISOString().slice(0, 10);
  }
  function counts(viewer, date) {
    const result = { date, views: 0, opens: 0, campaigns: Object.create(null) };
    for (const id of entries.keys()) {
      result.campaigns[id] = {
        home: { views: 0, opens: 0 },
        pause: { views: 0, opens: 0 }
      };
    }
    for (const row of totals.all(viewer, date)) {
      if (!entries.has(row.campaign)) continue;
      const { views, opens } = row;
      result.campaigns[row.campaign][row.slot] = { views, opens };
      result.views += views;
      result.opens += opens;
    }
    return result;
  }
  function pick(viewer, slot) {
    const ms = now();
    const data = counts(viewer, day(ms));
    let choice = null,
      fewest = Infinity;
    for (const ad of entries.values()) {
      const limit = cap(ad, slot, ms);
      if (!limit) continue;
      const { views } = data.campaigns[ad.id][slot];
      if (views < fewest && views < limit) {
        const { id, brand, headline, body } = ad;
        choice = { id, brand, headline, body };
        fewest = views;
      }
    }
    return choice;
  }
  function record(viewer, slot, id, event) {
    const ms = now();
    const limit = cap(entries.get(id), slot, ms);
    if (!limit) return false;
    if (event === "view")
      return view.run(viewer, id, slot, day(ms), limit).changes === 1;
    if (event === "open")
      return open.run(viewer, id, slot, day(ms)).changes === 1;
    return false;
  }
  return {
    pick,
    record,
    stats: (viewer) => counts(viewer, day(now())),
    close: () => db.close()
  };
}

module.exports = { openAds };
