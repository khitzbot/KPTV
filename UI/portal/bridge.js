(function () {
  "use strict";
  var profile = "me";
  var stopped = false;
  function endSession(status) {
    stopped = true;
    var video = document.getElementById("media");
    video.pause();
    video.removeAttribute("src");
    video.load();
    // Leave the document to discard timers, pending state and viewer data.
    location.replace("access.html#" + status);
  }
  var base = "/api/v1/" + profile + "/",
    screen = document.getElementById("screen");
  function request(method, path, body, callback) {
    if (stopped) return;
    var xhr = new XMLHttpRequest(),
      finished = false;
    function done() {
      if (finished || stopped) return;
      if (xhr.status === 401 || xhr.status === 403) return endSession(xhr.status);
      finished = true;
      var data;
      try {
        data = JSON.parse(xhr.responseText);
      } catch (e) {}
      callback(xhr.status, data);
    }
    xhr.open(method, base + path, true);
    xhr.timeout = 10000;
    xhr.onload = xhr.onerror = xhr.ontimeout = done;
    if (body) xhr.setRequestHeader("Content-Type", "application/json");
    xhr.send(body ? JSON.stringify(body) : null);
  }
  function notify(t) {
    if (window.catalogue && window.catalogue.notice) window.catalogue.notice(t);
  }
  function fail() {
    screen.innerHTML =
      '<div style="margin:120px"><h1>KPTV is unavailable</h1><p>Check your connection and try again.</p><button class="pill kfocus">Retry</button></div>';
    var b = screen.querySelector("button");
    b.onclick = function () {
      location.reload();
    };
    b.focus();
  }
  function schedule(catalogue, epg) {
    var byKey = Object.create(null),
      now = Date.now();
    epg.events.forEach(function (ev) {
      var slot = byKey[ev.key] || (byKey[ev.key] = {});
      if (ev.start <= now && ev.end > now) slot.now = ev;
      if (ev.start > now && (!slot.next || slot.next.start > ev.start))
        slot.next = ev;
    });
    catalogue.channels.forEach(function (c) {
      var info = byKey[c.key] || {};
      c.event = info.now;
      c.upcoming = info.now && info.now.continuous && info.next && info.next.continuous &&
        info.now.title === info.next.title ? null : info.next;
      c.title = info.now ? info.now.title : "No listings";
      c.next = c.upcoming ? c.upcoming.title : "No upcoming listing";
    });
  }
  function launch(data) {
    var a = (window.catalogue = data.catalogue);
    a.series = data.series;
    schedule(a, data.epg);
    function persist(method,path,body,callback) {
      request(method,path,body,function(status,result){
        callback(status,result);
        if(status===200 && body && body.patch && body.patch.prefs && body.patch.prefs.offers===true)
          window.gateway.refreshAds();
      });
    }
    var sync = viewerSync(data.viewerState, a, persist, notify);
    var inventory = data.ads,
      adQueue = [],
      busy = false;
    function track() {
      if (busy || !adQueue.length) return;
      busy = true;
      request("POST", "ads", adQueue.shift(), function (status, json) {
        if (status === 200) inventory = json;
        busy = false;
        track();
      });
    }
    window.portalAds = {
      stats: function () {
        return inventory.stats;
      },
      pick: function (slot) {
        return inventory.slots[slot];
      },
      record: function (ad, slot, event) {
        if (event === "view") inventory.slots[slot] = null;
        adQueue.push({ campaign: ad.id, slot: slot, event: event });
        track();
      }
    };
    window.gateway = {
      profile: profile,
      read: sync.read,
      save: sync.save,
      refreshAds: function () {
        request("GET", "ads", null, function (s, d) {
          if (s === 200) inventory = d;
        });
      },
      resolve: function (kind, key, callback, override) {
        var nativeHls = document
          .getElementById("media")
          .canPlayType("application/vnd.apple.mpegurl");
        var format = kind === "live" && nativeHls ? "hls" : "mp4";
        request(
          "POST",
          "playback",
          { kind: kind, key: key, format: override || format },
          function (status, d) {
            callback(status === 200 ? d : null);
          }
        );
      }
    };
    var script = document.createElement("script");
    script.src = "portal.js";
    script.onerror = fail;
    document.body.appendChild(script);
    function nextRefresh(epg) {
      var threshold = Date.now(), refresh = threshold + 900000;
      if(epg.delayed) return threshold + 30000;
      epg.events.forEach(function(event){
        if(event.start>threshold)refresh=Math.min(refresh,event.start);
        if(event.end>threshold)refresh=Math.min(refresh,event.end);
      });
      return refresh;
    }
    var next = nextRefresh(data.epg);
    setInterval(function () {
      if (Date.now() < next) return;
      next = Date.now() + 30000;
      request("GET", "epg", null, function (s, d) {
        if (s !== 200) {
          notify("Guide update delayed. Retrying…");
          return;
        }
        schedule(a, d);
        next = nextRefresh(d);
        if (a.draw) a.draw();
      });
    }, 15000);
  }
  screen.innerHTML =
    '<div style="margin:120px;color:#79f2de">Loading KPTV…</div>';
  request("GET", "bootstrap", null, function (status, data) {
    if (status !== 200 || !data || !data.catalogue ||
        !Array.isArray(data.catalogue.channels) || !Array.isArray(data.catalogue.movies) ||
        !Array.isArray(data.series) || !data.epg || !Array.isArray(data.epg.events) ||
        !data.viewerState || !data.viewerState.state || !data.ads || !data.ads.slots)
      return fail();
    launch(data);
  });
})();
