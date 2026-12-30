(function () {
  "use strict";

  // Keep stable provider keys at the API boundary. Never persist an array
  // index from the menu: the next catalogue may have a different order.
  window.viewerSync = function (snapshot, catalogue, request, notify) {
    var pending = {},
      previous = {},
      busy = false,
      retryTimer,
      retryMs = 1000;
    var channels = catalogue.channels,
      movies = catalogue.movies;
    var channelIds = index(channels),
      movieIds = index(movies);
    var warned = false,
      conflicts = 0;

    function index(items) {
      var ids = Object.create(null);
      items.forEach(function (item) {
        ids[item.key] = item.id;
      });
      return ids;
    }
    function has(obj, key) {
      return Object.prototype.hasOwnProperty.call(obj, key);
    }
    function copy(value) {
      return value == null ? value : JSON.parse(JSON.stringify(value));
    }
    function list(key) {
      return key === "fav" || key === "saved" || key === "recent";
    }
    function translate(key, value, toServer) {
      var ids = key === "saved" ? movieIds : channelIds;
      var items = key === "saved" ? movies : channels;
      if (list(key)) {
        return value
          .filter(function (id) {
            return toServer ? !!items[id] : has(ids, id);
          })
          .map(function (id) {
            return toServer ? items[id].key : ids[id];
          });
      }
      if (key === "progress") {
        var progress = Object.create(null);
        Object.keys(value).forEach(function (id) {
          var target = id;
          if (toServer && /^\d+$/.test(id) && movies[id])
            target = movies[id].key;
          if (!toServer && has(movieIds, id)) target = movieIds[id];
          // Episodes already use stable strings in the browser.
          progress[target] = value[id];
        });
        return progress;
      }
      return copy(value);
    }

    function read(key, fallback) {
      var value = has(snapshot.state, key)
        ? translate(key, snapshot.state[key], false)
        : copy(fallback);
      if (key === "prefs" && fallback) {
        Object.keys(fallback).forEach(function (name) {
          if (!has(value, name)) value[name] = fallback[name];
        });
      }
      // The UI mutates its lists and maps in-place, so retain a detached
      // baseline for the next save, including any initial display defaults.
      previous[key] = translate(key, value, true);
      return value;
    }

    function save(key, value) {
      var next = translate(key, value, true);
      var before = has(previous, key) ? previous[key] : snapshot.state[key];
      if (!has(pending, key)) pending[key] = { before: before };
      pending[key].after = next;
      previous[key] = next;
      if (!retryTimer) flush();
    }

    function change(key, before, after) {
      var current = snapshot.state[key];
      if (list(key)) {
        if (!current || !before) return after;
        // Keep additions from other devices and replay only local removals.
        if (key === "recent") {
          if (!after.length) return [];
          var moved = [];
          for (var i = 0; i < after.length && after[i] !== before[0]; i++) {
            moved.push(after[i]);
          }
          if (!moved.length) moved.push(after[0]);
          return moved
            .concat(
              current.filter(function (id) {
                return moved.indexOf(id) === -1;
              })
            )
            .slice(0, 10);
        }
        var kept = current.filter(function (id) {
          return before.indexOf(id) === -1 || after.indexOf(id) !== -1;
        });
        return kept.concat(
          after.filter(function (id) {
            return before.indexOf(id) === -1 && current.indexOf(id) === -1;
          })
        );
      }
      if (key === "prefs" || key === "progress") {
        var delta = Object.create(null);
        Object.keys(after).forEach(function (id) {
          if (!before || before[id] !== after[id]) delta[id] = after[id];
        });
        if (key === "progress" && before) {
          Object.keys(before).forEach(function (id) {
            if (!has(after, id)) delta[id] = 0;
          });
        }
        return delta;
      }
      return after;
    }

    function retry(batch, status) {
      Object.keys(batch).forEach(function (key) {
        if (pending[key]) pending[key].before = batch[key].before;
        else pending[key] = batch[key];
      });
      busy = false;
      if (status === 409 && ++conflicts <= 3) return flush();
      var transient =
        !status || status >= 500 || status === 409 || status === 429;
      if (!warned) {
        notify(
          transient
            ? "Changes not synced. Retrying while this page is open."
            : "Changes not saved. Check your profile and reload."
        );
        warned = true;
      }
      if (transient) {
        retryTimer = setTimeout(flush, retryMs);
        retryMs = Math.min(retryMs * 2, 30000);
      }
    }

    function flush() {
      clearTimeout(retryTimer);
      retryTimer = null;
      if (busy || !Object.keys(pending).length) return;
      busy = true;
      var batch = pending,
        patch = {};
      pending = {};
      Object.keys(batch).forEach(function (key) {
        patch[key] = change(key, batch[key].before, batch[key].after);
      });
      request(
        "PATCH",
        "state",
        { revision: snapshot.revision, patch: patch },
        function (status, data) {
          if (status === 409) {
            if (!conflicts)
              notify("Profile changed elsewhere. Merging your changes.");
            if (data && data.state && typeof data.revision === "number") {
              snapshot = data;
              return retry(batch, 409);
            }
            request("GET", "state", null, function (code, latest) {
              if (code !== 200 || !latest || !latest.state)
                return retry(batch, code || 0);
              snapshot = latest;
              retry(batch, 409);
            });
            return;
          }
          if (status !== 200 || !data || !data.state)
            return retry(batch, status || 0);
          snapshot = data;
          busy = false;
          conflicts = 0;
          retryMs = 1000;
          if (warned) notify("Profile changes synced.");
          warned = false;
          flush();
        }
      );
    }

    if (window.addEventListener) window.addEventListener("online", flush);
    return { read: read, save: save, flush: flush };
  };
})();
