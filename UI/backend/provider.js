"use strict";

// The demo shares catalogue metadata with the offline portal, without executing
// the browser bundle. The adapter alone knows the local clip-to-title mapping.
const fs = require("node:fs");
const path = require("node:path");

const HOUR = 3_600_000;
const BASIC = new Set([
  "ch-wild",
  "ch-sports",
  "ch-news",
  "ch-taste",
  "ch-orbit",
  "ch-terra",
  "ch-global",
  "ch-feast",
  "film-crossing",
  "film-deep-blue",
  "film-orbit",
  "film-amalfi"
]);

// Keys and source assignments survive changes to display order and plan filters.
const channels = new Map([
  ["WILD EARTH", ["ch-wild", 1]],
  ["SPORTS+", ["ch-sports", 2]],
  ["cinéma", ["ch-cinema", 3]],
  ["NEWS 24", ["ch-news", 4]],
  ["taste", ["ch-taste", 1]],
  ["ORBIT", ["ch-orbit", 2]],
  ["TERRA", ["ch-terra", 3]],
  ["ARENA", ["ch-arena", 4]],
  ["noir", ["ch-noir", 1]],
  ["GLOBAL", ["ch-global", 2]],
  ["feast", ["ch-feast", 3]],
  ["NOVA", ["ch-nova", 4]]
]);
const movies = new Map([
  ["The Crossing", ["film-crossing", 0]],
  ["Deep Blue", ["film-deep-blue", 1]],
  ["Night Shift", ["film-night-shift", 2]],
  ["Orbit", ["film-orbit", 3]],
  ["Amalfi", ["film-amalfi", 4]],
  ["The Pines", ["film-pines", 5]]
]);

function loadFixture() {
  const source = fs.readFileSync(
    path.join(__dirname, "../mag-lab/catalogue.js"),
    "utf8"
  );
  const match = /^\s*window\.catalogue\s*=\s*(\{[\s\S]*\})\s*;?\s*$/.exec(
    source
  );
  if (!match)
    throw new Error("Expected a JSON fixture assigned to window.catalogue");
  return JSON.parse(match[1]);
}

function createProvider({ now = Date.now } = {}) {
  const fixture = loadFixture();
  const firstHour = Math.floor(now() / HOUR);
  const clips = new Map();
  function register(item, definition) {
    if (!definition || clips.has(definition[0])) {
      throw new Error(
        "Missing or duplicate fixture mapping for " + (item.name || item.title)
      );
    }
    const [key, clip] = definition;
    clips.set(key, clip);
    return { ...item, key };
  }
  const stations = fixture.channels.map((item) =>
    register(item, channels.get(item.name))
  );
  const films = fixture.movies.map((item) =>
    register(item, movies.get(item.title))
  );
  const titles = new Map(films.map((film) => [film.key, film]));

  // Episodes are a second way to navigate the same 24-second demo clips.
  const seriesDefs = [
    {
      key: "series-journeys",
      title: "Extraordinary Journeys",
      genre: "Adventure",
      desc: "A collection of short previews from the desert to deep space.",
      seasons: [
        ["Land and sea", ["film-crossing", "film-deep-blue"]],
        ["New horizons", ["film-orbit", "film-amalfi"]]
      ]
    },
    {
      key: "series-dark",
      title: "After Dark",
      genre: "Thriller",
      desc: "Two suspense previews set in the city and the forest.",
      seasons: [["Strange signals", ["film-night-shift", "film-pines"]]]
    }
  ];

  function buildPlan(full) {
    const allowed = (item) => full || BASIC.has(item.key);
    const reindex = (item, id) => ({ ...item, id });
    const live = stations.filter(allowed).map(reindex);
    const vod = films.filter(allowed).map(reindex);
    function categories(kind, items) {
      const used = new Set(items.flatMap((item) => item.categoryIds));
      return fixture.categories[kind].filter(
        (group) => full || used.has(group.id)
      );
    }
    const sources = {
      live: new Map(live.map((item) => [item.key, clips.get(item.key)])),
      vod: new Map(vod.map((item) => [item.key, clips.get(item.key)])),
      episode: new Map()
    };
    const series = [];
    for (const definition of seriesDefs) {
      const seasons = [];
      let cover;
      definition.seasons.forEach(([title, keys], index) => {
        const number = index + 1;
        const key = definition.key + "-s" + number;
        const episodes = [];
        keys.forEach((filmKey, position) => {
          if (!sources.vod.has(filmKey)) return;
          const film = titles.get(filmKey);
          cover ??= film;
          const episodeKey = definition.key + "-" + filmKey;
          sources.episode.set(episodeKey, clips.get(filmKey));
          episodes.push({
            key: episodeKey,
            number: position + 1,
            title: film.title,
            art: film.art,
            desc: film.desc,
            duration: "24 sec",
            durationSeconds: 24
          });
        });
        if (episodes.length) seasons.push({ key, number, title, episodes });
      });
      if (cover)
        series.push({
          ...definition,
          poster: cover.poster,
          art: cover.art,
          seasons
        });
    }
    return {
      channels: live,
      movies: vod,
      sources,
      series,
      categories: {
        live: categories("live", live),
        vod: categories("vod", vod)
      }
    };
  }

  const plans = new Map([
    ["full", buildPlan(true)],
    ["basic", buildPlan(false)]
  ]);
  function planFor(viewer) {
    const plan = plans.get(viewer?.plan);
    if (!plan || typeof viewer.id !== "string" || !viewer.id.trim()) {
      throw new TypeError("Expected a resolved test viewer and plan");
    }
    return plan;
  }
  // A station alternates its two sample shows. A fixed reference hour keeps
  // overlapping queries consistent when the current programme rolls over.
  function programme(channel, hour) {
    const alternate = (hour - firstHour) % 2 !== 0;
    const title = alternate ? channel.next : channel.title;
    return {
      key: channel.key,
      title,
      start: hour * HOUR,
      end: (hour + 1) * HOUR,
      description: alternate
        ? title + " on " + channel.name + "."
        : channel.desc
    };
  }

  return {
    name: "fixture",
    async catalogue(viewer) {
      const { channels, movies, categories } = planFor(viewer);
      const currentHour = Math.floor(now() / HOUR);
      const current = channels.map((channel) => {
        const show = programme(channel, currentHour);
        return {
          ...channel,
          title: show.title,
          desc: show.description,
          next: programme(channel, currentHour + 1).title
        };
      });
      return structuredClone({ channels: current, movies, categories });
    },
    async series(viewer) {
      return structuredClone(planFor(viewer).series);
    },
    async schedule(viewer, keys, fromMs, toMs) {
      const plan = planFor(viewer);
      if (
        !Array.isArray(keys) ||
        !Number.isSafeInteger(fromMs) ||
        !Number.isSafeInteger(toMs) ||
        toMs <= fromMs ||
        toMs - fromMs > 31 * 24 * HOUR
      ) {
        throw new RangeError(
          "Expected channel keys and a positive interval of at most 31 days"
        );
      }
      const requested = new Set(keys);
      const selected = plan.channels.filter((item) => requested.has(item.key));
      const events = [];
      for (let hour = Math.floor(fromMs / HOUR); hour * HOUR < toMs; hour++) {
        for (const channel of selected) events.push(programme(channel, hour));
      }
      return events;
    },
    async resolve(viewer, kind, key, format) {
      const { sources } = planFor(viewer);
      if (!Object.hasOwn(sources, kind)) return null;
      const clip = sources[kind].get(key);
      if (clip === undefined) return null;
      if (kind === "live" && format === "hls") {
        return { url: "/live/" + clip + ".m3u8", format, loop: false };
      }
      if (format !== "mp4") return null;
      const live = kind === "live";
      return {
        url: "/media/" + (live ? "" : "film") + clip + ".mp4",
        format,
        loop: live
      };
    }
  };
}

module.exports = { createProvider };
