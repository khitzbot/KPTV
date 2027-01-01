(function () {
  "use strict";

  // Rebuild once per catalogue refresh. The gateway supplies ordered
  // categories.live and categories.vod arrays of {id, name}. Each channel
  // or movie has a numeric local id and categoryIds in its own namespace.
  // Category IDs are opaque strings. The same ID can occur in both feeds.
  function buildGroups(catalogue, kind) {
    if (kind !== "live" && kind !== "vod") return [];
    var definitions = (catalogue.categories || {})[kind] || [];
    var items = catalogue[kind === "live" ? "channels" : "movies"] || [];
    var groups = [];
    var byId = Object.create(null);
    var byName = Object.create(null);
    var members = Object.create(null);

    function add(id, name) {
      if (!byId[id]) {
        var group = { id: id, name: name, ids: [] };
        groups.push(group);
        byId[id] = group;
        members[id] = Object.create(null);
        var key = name.toLowerCase();
        if (!byName[key]) byName[key] = group;
      }
      return byId[id];
    }

    function include(group, itemId) {
      if (!members[group.id][itemId]) {
        members[group.id][itemId] = true;
        group.ids.push(itemId);
      }
    }

    definitions.forEach(function (definition) {
      if (!definition || definition.id == null) return;
      var id = String(definition.id);
      add(id, String(definition.name || "").trim() || id || "Other");
    });

    // Preserve the provider's channel or movie order within each category.
    items.forEach(function (item) {
      var ids = item.categoryIds,
        matched = false,
        i,
        group;
      if (Array.isArray(ids)) {
        for (i = 0; i < ids.length; i++) {
          if (ids[i] == null) continue;
          group = byId[String(ids[i])];
          if (group) {
            include(group, item.id);
            matched = true;
          }
        }
      }
      if (matched) return;

      // A feed may omit memberships or reference a category not yet loaded.
      var name = String(item.genre || "").trim() || "Other";
      var key = name.toLowerCase();
      group = byName[key];
      if (!group) {
        var fallback = "genre:" + key;
        while (byId[fallback]) fallback += ":";
        group = add(fallback, name);
      }
      include(group, item.id);
    });
    return groups;
  }
  if (typeof window !== "undefined") window.buildGroups = buildGroups;
  else module.exports = buildGroups;
})();
