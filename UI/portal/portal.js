(function () {
  "use strict";
  function $(id) {
    return document.getElementById(id);
  }
  function escapeLabel(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
  function fit() {
    var s = Math.min(innerWidth / 1280, innerHeight / 720),
      tv = $("tv");
    tv.style.webkitTransform = tv.style.transform = "scale(" + s + ")";
    tv.style.left = (innerWidth - 1280 * s) / 2 + "px";
    tv.style.top = (innerHeight - 720 * s) / 2 + "px";
  }
  window.onresize = fit;
  fit();
  var timer,
    keys = "",
    digitTimer,
    player = null,
    serial = 0,
    osdTimer;
  function notice(t) {
    clearTimeout(timer);
    $("notice").textContent = t;
    $("notice").hidden = false;
    timer = setTimeout(function () {
      $("notice").hidden = true;
    }, 1700);
  }
  function read(k, def) {
    if (window.gateway) return gateway.read(k, def);
    try {
      return JSON.parse(localStorage.getItem("hybrid." + k)) || def;
    } catch (e) {
      return def;
    }
  }
  function save(k, v) {
    if (window.gateway) return gateway.save(k, v);
    try {
      localStorage.setItem("hybrid." + k, JSON.stringify(v));
    } catch (e) {
      notice("Saved for this session only");
    }
  }
  function pad(i) {
    return ("0" + i).slice(-2);
  }
  function time(d) {
    var h = d.getHours();
    return (
      (a.prefs.clock24 ? pad(h) : h % 12 || 12) +
      ":" +
      pad(d.getMinutes()) +
      (a.prefs.clock24 ? "" : h < 12 ? " AM" : " PM")
    );
  }
  function detail(title, body) {
    $("modal").innerHTML =
      '<h2></h2><p></p><button data-act="dismiss">OK &nbsp; Back</button>';
    $("modal").firstChild.textContent = title;
    $("modal").children[1].textContent = body;
    $("modal").hidden = false;
    $("screen").setAttribute("inert", "");
    $("player").setAttribute("inert", "");
  }
  function asset(src) {
    return window.offlineFiles ? window.offlineFiles[src] : src;
  }
  var a = window.catalogue,
    connected = window.gateway && window.gateway.profile === "me";
  // Keep provider channel numbers separate from array positions. Only tune
  // immediately when the digits cannot be the start of a longer number.
  var direct = Object.create(null), prefixes = Object.create(null);
  var contiguous = true;
  a.channels.forEach(function (c) {
    c.img = c.img ? asset(c.img) : "";
    var number = /^[1-9][0-9]*$/.test(c.number) ? String(c.number) : String(101 + c.id);
    c.displayNumber = number;
    if (direct[number] === undefined) direct[number] = c.id;
    for (var n = 1; n < number.length; n++) prefixes[number.slice(0, n)] = true;
    if (Number(number) !== Number(a.channels[0].displayNumber) + c.id) contiguous = false;
  });
  a.channelHint = contiguous && a.channels.length
    ? a.channels[0].displayNumber + (a.channels.length > 1 ? "–" + a.channels[a.channels.length-1].displayNumber : "")
    : "Channel #";
  a.movies.forEach(function (m) {
    m.art = asset(m.art);
    m.poster = asset(m.poster);
  });
  a.prefs = read("prefs", {
    artwork: true,
    autoplay: false,
    clock24: false,
    muted: false,
    large: false,
    start: "home"
  });
  a.fav = read("fav", window.gateway ? [] : [1, 4]).filter(function(id){return !!a.channels[id];});
  if (a.prefs.offers === undefined) a.prefs.offers = true;
  a.saved = read("saved", []);
  a.recent = read("recent", []).filter(function(id){return !!a.channels[id];});
  a.progress = read("progress", {});
  a.channel = 0;
  a.filter = "all";
  a.draw = draw;
  a.notice = notice;
  a.time = time;
  a.detail = detail;
  a.clearRecent = function () {
    a.recent = [];
    save("recent", []);
    notice("Recently watched cleared");
  };
  a.savePrefs = function () {
    save("prefs", a.prefs);
  };
  function toggle(k, id) {
    var arr = a[k],
      idx = arr.indexOf(id),
      suffix = k === "fav" ? "favourites" : "my list";
    if (idx < 0) arr.push(id);
    else arr.splice(idx, 1);
    notice((idx < 0 ? "Added to " : "Removed from ") + suffix);
    save(k, arr);
    draw();
  }
  a.toggle = function (id) {
    toggle("fav", id);
  };
  a.toggleList = function (id) {
    toggle("saved", id);
  };
  a.sidebar = function () {
    a.inNav = true;
    nav = active();
    draw();
  };
  var labels = [
      "Dashboard",
      "Live TV",
      "VOD",
      "Settings",
      "Recent",
      "Favourites"
    ],
    icons = [
      "M3 10L12 3L21 10V21H15V14H9V21H3Z",
      "M3 5H21V18H3Z M8 21H16",
      "M3 5H21V20H3Z M3 10H21 M6 10L10 5 M13 10L17 5",
      "M10 3H14L15 6L18 7L21 6L23 10L20 12L20 14L22 16L20 19L17 18L15 19L14 22H10L9 19L6 18L3 19L1 16L4 14V11L1 9L3 6L6 7L9 6Z M15 12A3 3 0 1 1 9 12A3 3 0 1 1 15 12",
      "M3 12A9 9 0 1 1 5 18 M3 5V12H9 M12 7V12L16 15",
      "M12 2L15 9L22 9L17 14L18 21L12 18L6 21L7 14L2 9L9 9Z"
    ],
    page = "home",
    nav = 0,
    row = 0,
    col = 0,
    category = 0,
    movieStack = [],
    origin,
    originFocus;
  function menuFor(kind, items, label) {
    var all = {
      id: null,
      name: label,
      ids: items.map(function (item) {
        return item.id;
      })
    };
    var menu = [all].concat(buildGroups(a, kind));
    var previous = read(kind + "Group", null);
    return {
      groups: menu,
      current:
        menu.filter(function (entry) {
          return entry.id === previous;
        })[0] || all
    };
  }
  var menus = {
    live: menuFor("live", a.channels, "All channels"),
    vod: menuFor("vod", a.movies, "All movies")
  };
  function setGroup(kind, group) {
    if (menus[kind].current !== group) {
      menus[kind].current = group;
      save(kind + "Group", group.id);
    }
  }
  a.resetLiveGroup = function () {
    setGroup("live", menus.live.groups[0]);
  };
  a.openGroups = function () {
    clearTimeout(digitTimer);
    keys = "";
    $("notice").hidden = true;
    var live = page === "live",
      menu = menus[page];
    a.inNav = false;
    groupPicker.open(
      menu.groups,
      menu.current,
      live ? a.channels : a.movies,
      live,
      function (group) {
        if (group) {
          setGroup(page, group);
          if (live) {
            a.liveGroup = group;
            a.filter = group.id === null ? "all" : "group";
            a.channel = group.ids[0] || 0;
            a.liveTop = a.liveCol = 0;
            a.liveTab = undefined;
          } else {
            category = group.id === null ? 0 : 1;
            row = group.ids.length ? 1 : 0;
            col = row ? 0 : category;
          }
        }
        draw();
      }
    );
  };
  function icon(i) {
    return (
      '<svg class="ico" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round"><path d="' +
      icons[i] +
      '"/></svg>'
    );
  }
  function active() {
    return page === "live"
      ? a.filter === "fav"
        ? 5
        : a.filter === "recent"
          ? 4
          : 1
      : page === "vod" || page === "series"
        ? 2
        : page === "settings"
          ? 3
          : 0;
  }
  function goto(n, direct) {
    a.inNav = false;
    nav = n;
    row = col = category = 0;
    movieStack = [];
    page = ["home", "live", "vod", "settings", "live", "live"][n];
    if (page === "live") {
      a.filter = n === 4 ? "recent" : n === 5 ? "fav" : "all";
      a.liveCol = 0;
      a.liveTop = 0;
      a.liveTab = undefined;
      a.channel = n === 4 ? a.recent[0] || 0 : n === 5 ? a.fav[0] || 0 : 0;
    }
    if (n === 1 && !direct && menus.live.current.id !== null) {
      a.filter = "group";
      a.liveGroup = menus.live.current;
      a.channel = a.liveGroup.ids[0] || 0;
    }
    if (n === 2 && menus.vod.current.id !== null) category = col = 1;
    if (page === "settings") window.settingsReset();
    draw();
  }
  function btn(act, content, cls) {
    return (
      '<button type="button" data-act="' +
      act +
      '" class="' +
      (cls || "") +
      '">' +
      content +
      "</button>"
    );
  }
  function sidebar() {
    return (
      '<aside id="sidebar"><div id="brand"><svg width="34" height="34" viewBox="0 0 38 35"><path d="M3 4L23 17.5 3 31M16 4L36 17.5 16 31" stroke="#79f2de" stroke-width="5" fill="none"/></svg>KP<span>TV</span></div>' +
      labels
        .map(function (l, i) {
          return (
            (i === 4 ? "<hr>" : "") +
            btn(
              "nav:" + i,
              icon(i) + l,
              (active() === i ? "current " : "") +
                (a.inNav && nav === i ? "kfocus" : "")
            )
          );
        })
        .join("") +
      '<div id="bottom">' +
      btn("help", "ⓘ") +
      time(new Date()) +
      "</div></aside>"
    );
  }
  function focus(r, c) {
    return !a.inNav && r === row && c === col ? " kfocus" : "";
  }
  function meter(p) {
    return (
      '<span class="meter"><i style="width:' +
      Math.round(p * 100) +
      '%"></i></span>'
    );
  }
  function recents() {
    return a.recent.length
      ? a.recent.slice(0, 4)
      : a.channels.slice(a.channels.length > 4 ? 1 : 0, a.channels.length > 4 ? 5 : 4).map(function (c) {
          return c.id;
        });
  }
  var offer, placement, counted, viewTimer;
  function selectOffer(slot) {
    if (!a.prefs.offers || !window.portalAds) slot = null;
    if (placement === slot) return;
    clearTimeout(viewTimer);
    viewTimer = null;
    placement = slot;
    counted = false;
    offer = slot ? window.portalAds.pick(slot) : null;
    var old = $("sponsor");
    if (old) old.parentNode.removeChild(old);
  }
  function countView() {
    if (!offer || counted || document.hidden || !$("modal").hidden) return;
    counted = true;
    window.portalAds.record(offer, placement, "view");
  }
  function trackVisibility() {
    clearTimeout(viewTimer);
    if (offer && !counted && !document.hidden && $("modal").hidden)
      viewTimer = setTimeout(countView, 1000);
  }
  document.addEventListener("visibilitychange", trackVisibility);
  function renderOffer() {
    if (!offer || $("sponsor")) return;
    var pause = placement === "pause";
    var card = document.createElement("button");
    card.id = "sponsor";
    card.className = pause ? "paused" : focus(0, 2);
    card.setAttribute("data-act", "offer");
    card.innerHTML =
      "<span>Sponsored</span><strong></strong><span></span><b></b>";
    card.children[1].textContent = offer.brand;
    card.children[2].textContent = offer.headline;
    card.children[3].textContent = pause ? "↑  View offer" : "View offer  ›";
    (pause ? $("player") : document.querySelector(".feature")).appendChild(
      card
    );
    if (!viewTimer) trackVisibility();
  }
  function openOffer() {
    if (!offer) return;
    countView();
    window.portalAds.record(offer, placement, "open");
    detail(
      offer.brand,
      "Sponsored  ·  " + offer.headline + "\n\n" + offer.body
    );
  }
  function onDemandHome() {
    var movie = a.movies[0], seriesOnly = !movie && a.series && a.series.length;
    var heading = movie ? movie.title : seriesOnly ? "TV series" : "No titles available";
    var summary = movie ? [movie.genre, movie.year, movie.duration].filter(Boolean).join("  •  ")
      : seriesOnly ? "Choose a series to browse episodes." : "Check your subscription or try again later.";
    return '<div class="hub"><section class="feature">' +
      '<div class="eyebrow">KPTV &nbsp; / &nbsp; DASHBOARD</div>' +
      '<h1 style="max-width:640px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' +
      escapeLabel(heading) + "</h1><p>" + escapeLabel(summary) + "</p>" +
      btn("cell:0:0", movie ? "Movie details" : seriesOnly ? "Browse series" : "Retry", "pill" + focus(0, 0)) +
      btn("cell:0:1", movie ? "Browse VOD" : "Settings", "pill" + focus(0, 1)) +
      "</section>" + movieStrip(1) + "</div>";
  }
  function home() {
    if (!a.channels.length) return onDemandHome();
    var ch = a.channels[0],
      slot = liveSchedule(a, ch),
      star = a.fav.indexOf(0) >= 0;
    return (
      '<div class="hub"><section class="feature" ' +
      (a.prefs.artwork && ch.img
        ? 'style="background-image:linear-gradient(90deg,#111d22 22%,#111d22ad 43%,transparent 75%),url(' +
          escapeLabel(ch.img) +
          ')"'
        : "") +
      '><div class="eyebrow">● &nbsp;LIVE TV &nbsp; / &nbsp; ' +
      escapeLabel(ch.name === slot.title ? "Channel " + ch.displayNumber : ch.name) +
      "</div><h1>" +
      escapeLabel(slot.title) +
      "</h1><p>" +
      escapeLabel([ch.genre, slot.status].filter(Boolean).join("  •  ") || "Live TV") +
      "</p>" +
      btn("cell:0:0", "▶ &nbsp; Watch live", "pill" + focus(0, 0)) +
      btn(
        "cell:0:1",
        star ? "★ &nbsp; Favourited" : "☆ &nbsp; Favourite",
        "pill" + focus(0, 1)
      ) +
      "</section><h2>" +
      btn(a.recent.length ? "nav:4" : "nav:1", "View all &nbsp; ›") +
      (a.recent.length ? "Recently watched" : "On now") +
      '</h2><div class="rail">' +
      recents()
        .map(function (id, i) {
          var c = a.channels[id], times = liveSchedule(a,c);
          return btn(
            "cell:1:" + i,
            '<span class="thumb" style="background-image:linear-gradient(transparent 25%,#030613d9)' +
              (c.img ? ',url(' + escapeLabel(c.img) + ')' : '') +
              '"><strong class="ch' +
              (c.number ? "Provider" : id) +
              '">' +
              escapeLabel(c.name === times.title ? c.displayNumber + " · " + c.genre : c.name) +
              "</strong>" +
              (a.fav.indexOf(id) >= 0 ? "<em>★</em>" : "") +
              (times.pct === null ? "" : meter(times.pct / 100)) +
              '</span><span class="caption">' +
              escapeLabel(times.title) +
              "</span>",
            "channel" + focus(1, i)
          );
        })
        .join("") +
      "</div>" + movieStrip(2) + "</div>"
    );
  }
  function movieStrip(railRow) {
    if (!a.movies.length) return "";
    return (
      "<h2>" +
      btn("nav:2", "Browse VOD &nbsp; ›") +
      'Top picks on VOD</h2><div class="rail strip">' +
      a.movies
        .slice(0, 6)
        .map(function (m, i) {
          return btn(
            "cell:" + railRow + ":" + i,
            '<span class="filmArt" style="background-image:url(' +
              escapeLabel(m.poster) +
              ')"></span><span class="caption">' +
              escapeLabel(m.title) +
              "</span>",
            "pick" + focus(railRow, i)
          );
        })
        .join("") +
      "</div>"
    );
  }
  var cats = ["All movies", "Categories ▾", "Continue watching", "My list"];
  if (a.series && a.series.length) cats.push("Series");
  a.exitSeries = function () {
    page = "vod";
    row = 0;
    col = 4;
    draw();
  };
  a.playEpisode = function (episode) {
    start(episode.key, false, episode);
  };
  function openSeries() {
    page = "series";
    a.inNav = false;
    seriesReset();
    draw();
  }
  function library() {
    if (category === 0) return a.movies;
    if (category === 1) {
      var group = menus.vod.current;
      if (!group.titles)
        group.titles = group.ids.map(function (id) {
          return a.movies[id];
        });
      return group.titles;
    }
    return a.movies.filter(function (m) {
      return (
        (category === 2 && a.progress[m.id] > 0 && a.progress[m.id] < 1) ||
        (category === 3 && a.saved.indexOf(m.id) >= 0)
      );
    });
  }
  function vod() {
    var list = library(),
      start = row === 1 ? Math.max(0, col - 4) : 0,
      m = list[row === 1 ? col : 0];
    return (
      '<div class="hub catalog"><h1>Video on demand</h1>' +
      cats
        .map(function (l, i) {
          if (i === 1 && menus.vod.current.id !== null) {
            var label = document.createElement("span");
            label.textContent = menus.vod.current.name;
            l = label.innerHTML + " ▾";
          }
          return btn(
            "cell:0:" + i,
            l,
            "chip " + (category === i ? "chosen" : "") + focus(0, i)
          );
        })
        .join("") +
      (m
        ? '<div class="rail collection">' +
          list
            .slice(start, start + 5)
            .map(function (f, i) {
              var p = a.progress[f.id];
              return btn(
                "cell:1:" + (i + start),
                '<img alt="' +
                  escapeLabel(f.title) +
                  '" src="' +
                  escapeLabel(f.poster) +
                  '">' +
                  (p && p < 1 ? meter(p) : ""),
                "poster" + focus(1, i + start)
              );
            })
            .join("") +
          '</div><div class="synopsis"><div class="pager">' +
          (list.length > 5 ? btn("vodPrev", "‹") : "") +
          (row === 1 ? col + 1 : 1) +
          " / " +
          list.length +
          (list.length > 5 ? btn("vodNext", "›") : "") +
          "</div><h2>" +
          escapeLabel(m.title) +
          "</h2><small>" +
          escapeLabel(m.genre) +
          " &nbsp; • &nbsp; " +
          escapeLabel(m.year) +
          " &nbsp; • &nbsp; " +
          escapeLabel(m.duration) +
          "</small><p>" +
          escapeLabel(m.desc) +
          '</p><strong class="mint">OK &nbsp; Movie details</strong></div>'
        : '<div class="empty">' +
          (category === 2
            ? "Pause a movie and return here to resume it."
            : category === 3
              ? "Choose “My list” on a movie to save it here."
              : !a.movies.length
                ? (cats.length > 4 ? "Select Series to browse episodes." : "No movies are available on your subscription.")
                : "No movies here yet. Open Categories to choose another group.") +
          "</div>") +
      "</div>"
    );
  }
  function draw() {
    if (player) return;
    selectOffer(page === "home" ? "home" : null);
    if (page === "home" && !row && !offer) col = Math.min(col, 1);
    document.title =
      "KPTV • " +
      (page === "movie" ? a.movies[a.movie].title : labels[active()]);
    $("screen").innerHTML =
      page === "movie"
        ? movieView(a)
        : sidebar() +
          "<main>" +
          (page === "home"
            ? home()
            : page === "vod"
              ? vod()
              : page === "series"
                ? seriesView(a)
                : page === "settings"
                  ? settingsView(a)
                  : liveView(a)) +
          "</main>";
    renderOffer();
  }
  a.openMovie = function (id) {
    if (page === "movie") movieStack.push(a.movie);
    else {
      origin = page;
      originFocus = [row, col];
      movieStack = [];
    }
    a.movie = id;
    page = "movie";
    a.inNav = false;
    movieReset();
    draw();
  };
  a.back = function () {
    if (movieStack.length) a.movie = movieStack.pop();
    else {
      page = origin;
      row = originFocus[0];
      col = originFocus[1];
      if (page === "vod" && row) {
        col = Math.min(col, library().length - 1);
        if (col < 0) {
          row = 0;
          col = category;
        }
      }
    }
    movieReset();
    draw();
  };
  function enter() {
    if (page === "home") {
      if (row === 2) return a.openMovie(col);
      if (row === 0 && col === 2) return openOffer();
      if (!a.channels.length) {
        if (row) return a.openMovie(col);
        if (col === 1) return goto(a.movies.length ? 2 : 3);
        if (a.movies.length) return a.openMovie(0);
        if (a.series && a.series.length) return openSeries();
        return location.reload();
      }
      if (row === 0 && col === 1) return a.toggle(0);
      return a.playTV(row === 1 ? recents()[col] : 0);
    }
    if (row === 1) return a.openMovie(library()[col].id);
    if (col === 4) return openSeries();
    if (col === 1) return a.openGroups();
    category = col;
    if (!category) setGroup("vod", menus.vod.groups[0]);
    if (library().length) {
      row = 1;
      col = 0;
    }
    draw();
  }
  function move(k) {
    var lengths =
      page === "home"
        ? a.channels.length
          ? [offer ? 3 : 2, recents().length, Math.min(6, a.movies.length)]
          : [offer ? 3 : 2, Math.min(6, a.movies.length)]
        : [cats.length, library().length];
    if (k === "Enter") return enter();
    if (
      page === "vod" &&
      (k === "PageUp" || k === "PageDown") &&
      library().length
    ) {
      col = Math.min(
        library().length - 1,
        Math.max(0, (row ? col : 0) + (k === "PageDown" ? 5 : -5))
      );
      row = 1;
      return draw();
    }
    if (page === "vod" && !row && k === "ArrowDown") {
      if (col === 4) return openSeries();
      if (col === 1 && menus.vod.current.id === null) return a.openGroups();
      category = col;
      if (!category) setGroup("vod", menus.vod.groups[0]);
      if (library().length) {
        row = 1;
        col = 0;
      }
      return draw();
    }
    if (k === "Escape" || (k === "ArrowLeft" && col === 0)) return a.sidebar();
    if (k === "ArrowLeft") col--;
    if (k === "ArrowRight") col = Math.min(col + 1, lengths[row] - 1);
    if (k === "ArrowUp" && row) {
      row--;
      col = page === "vod" ? category : Math.min(col, lengths[row] - 1);
    }
    if (k === "ArrowDown" && lengths[row + 1]) {
      row++;
      col = page === "vod" ? 0 : Math.min(col, lengths[row] - 1);
    }

    draw();
  }

  var video = $("media");
  function remember() {
    if (
      player &&
      !player.pending &&
      !player.live &&
      video.duration &&
      video.currentTime > 0
    ) {
      a.progress[player.id] = video.ended
        ? 1
        : video.currentTime / video.duration;
      save("progress", a.progress);
    }
  }
  function stop() {
    $("screen").removeAttribute("inert");
    remember();
    serial++;
    player = null;
    video.pause();
    video.onloadedmetadata =
      video.onerror =
      video.onplaying =
      video.onended =
        null;
    video.removeAttribute("src");
    video.load();
    $("player").hidden = true;
    clearTimeout(osdTimer);
    if (page === "home" && row === 1) col = 0;
    draw();
  }
  function showOSD() {
    if (!player) return;
    clearTimeout(osdTimer);
    var id = player.id,
      live = player.live,
      info = live ? a.channels[id] : player.episode || a.movies[id];
    $("osd").hidden = false;
    $("osd").innerHTML =
      '<div class="eyebrow">' +
      (live
        ? "● LIVE &nbsp; " +
          info.displayNumber +
          " &nbsp; / &nbsp; " +
          escapeLabel(info.name)
        : connected ? "VIDEO ON DEMAND" : "VOD &nbsp; / &nbsp; 24 SECOND SAMPLE") +
      "</div><h2>" +
      escapeLabel(live ? liveSchedule(a,info).title : info.title) +
      "</h2>" +
      (live
        ? btn("stop", "Back") +
          btn("prev", "− Channel") +
          btn("next", "＋ Channel") +
          btn("star", a.fav.indexOf(id) >= 0 ? "★ Favourited" : "☆ Favourite") +
          btn("recent", "Recent")
        : btn("pause", video.paused ? "▶ Play" : "Ⅱ Pause") +
          '<input id="seek" aria-label="Seek" type="range" min="0" max="100" value="' +
          Math.round((100 * video.currentTime) / (video.duration || 24)) +
          '">' +
          btn("stop", "Back")) +
      "<small>" +
      (live ? (connected ? "↑ / ↓ &nbsp; Change channel" : "Test signal") : "← / → &nbsp; Seek") +
      "</small>";
    if (!video.paused)
      osdTimer = setTimeout(function () {
        $("osd").hidden = true;
      }, 3600);
  }
  function start(id, live, episode) {
    selectOffer(null);
    if (player) remember();
    var token = ++serial;
    if (window.gateway) {
      video.onplaying =
        video.onerror =
        video.onended =
        video.onloadedmetadata =
          null;
      video.pause();
      video.removeAttribute("src");
      video.load();
    }
    player = {
      id: id,
      live: live,
      episode: episode,
      pending: !!window.gateway
    };
    $("screen").setAttribute("inert", "");
    $("player").hidden = false;
    $("notice").hidden = true;
    video.loop = live;
    video.muted = a.prefs.muted;
    var failed = function () {
      if (token !== serial) return;
      stop();
      notice(connected ? "Playback unavailable. Please try again." : "Sample unavailable. Choose another title.");
    };
    var retryMp4 = false;
    function loadDecision(decision) {
      if (token !== serial) return;
      if (!decision) return failed();
      player.pending = false;
      retryMp4 = decision.format === "hls";
      video.loop = decision.loop;
      video.src = decision.url;
      playVideo();
      showOSD();
    }
    video.onerror = function () {
      if (token !== serial) return;
      if (retryMp4) {
        retryMp4 = false;
        player.pending = true;
        gateway.resolve("live", a.channels[id].key, loadDecision, "mp4");
      } else failed();
    };
    video.onloadedmetadata = function () {
      if (token !== serial) return;
      if (!live && a.progress[id] && a.progress[id] < 1)
        video.currentTime = video.duration * a.progress[id];
    };
    video.onplaying = function () {
      if (token !== serial) return;
      if (live) {
        a.recent = a.recent.filter(function (j) {
          return j !== id;
        });
        a.recent.unshift(id);
        a.recent.length = Math.min(10, a.recent.length);
        save("recent", a.recent);
        a.channel = id;
      }
      showOSD();
    };
    video.onended = function () {
      if (token !== serial || live) return;
      remember();
      if (a.prefs.autoplay && !episode) {
        var sequence =
          origin === "vod" && category === 1
            ? menus.vod.current.ids
            : menus.vod.groups[0].ids;
        if (sequence.length < 2 || sequence.indexOf(id) < 0) return stop();
        a.movie = sequence[(sequence.indexOf(id) + 1) % sequence.length];
        movieReset();
        start(a.movie, false);
      } else stop();
    };
    if (window.gateway) {
      var item = live ? a.channels[id] : episode || a.movies[id];
      $("osd").hidden = false;
      $("osd").textContent = "Loading " + item.title + "…";
      clearTimeout(osdTimer);
      gateway.resolve(
        live ? "live" : episode ? "episode" : "vod",
        item.key,
        loadDecision
      );
      return;
    }
    video.src = asset("media/" + (live ? (id % 4) + 1 : "film" + id) + ".mp4");
    playVideo();
    showOSD();
  }
  function playVideo() {
    var token = serial,
      failed = video.onerror;
    var promise = video.play();
    if (promise && promise.catch)
      promise.catch(function (error) {
        if (
          token !== serial ||
          (player && player.pending) ||
          error.name === "AbortError"
        )
          return;
        failed();
      });
  }
  video.ontimeupdate = function () {
    if ($("seek") && video.duration)
      $("seek").value = Math.round((100 * video.currentTime) / video.duration);
  };
  window.addEventListener("pagehide", remember);
  if (window.gateway)
    setInterval(function () {
      if (player && !player.live && !player.pending && !video.paused)
        remember();
    }, 5000);
  a.playTV = function (id) {
    start(id, true);
  };
  a.playMovie = function (id) {
    start(id, false);
  };
  function playerKey(k) {
    if (k === "Escape") return stop();
    if (player.pending && !player.live) return;
    if (player.live) {
      if (k === "Enter") return stop();
      if (k === "ArrowUp" || k === "ArrowDown") {
        var order =
          page === "live" && a.filter === "group"
            ? a.liveGroup.ids
            : menus.live.groups[0].ids;
        if (order.length === 1) return notice("Only channel in this category");
        return a.playTV(
          order[
            (order.indexOf(player.id) +
              (k === "ArrowUp" ? 1 : -1) +
              order.length) %
              order.length
          ]
        );
      }
      if (k === "f") a.toggle(player.id);
    } else {
      if (k === "Enter" || k === " ") {
        if (video.paused) {
          selectOffer(null);
          playVideo();
        } else {
          video.pause();
          remember();
          selectOffer("pause");
          renderOffer();
        }
      }
      if (video.paused && k === "ArrowUp") return openOffer();
      if (video.duration && (k === "ArrowLeft" || k === "ArrowRight"))
        video.currentTime = Math.max(
          0,
          Math.min(
            video.duration,
            video.currentTime + (k === "ArrowLeft" ? -5 : 5)
          )
        );
    }
    showOSD();
  }
  function recent() {
    var previous =
      player && player.live && a.recent[0] === player.id && a.recent.length > 1;
    if (player) stop();
    goto(4);
    if (previous) {
      a.channel = a.recent[1];
      draw();
    }
  }
  function dismiss() {
    $("modal").hidden = true;
    trackVisibility();
    $("player").removeAttribute("inert");
    if (!player) $("screen").removeAttribute("inert");
  }
  function help() {
    detail(
      "Remote controls",
      "↑ ↓ ← →     Move between items\nOK / Enter     Select or play     ·     Esc     Back\nF / F3     Favourite channel     ·     R     Recent\n" +
        a.channelHint +
        "     Tune a channel     ·     N     Now in guide\nC     Categories     ·     Page Up / Down     Jump a page\nSpace     Pause a movie     ·     ← →     Seek five seconds"
    );
  }
  function tuneDigits() {
    var id = direct[keys];
    keys = "";
    if (id === undefined) return notice("Channel unavailable");
    if (player) stop();
    goto(1, true);
    a.channel = id;
    a.playTV(id);
  }
  function key(k) {
    if (!$("modal").hidden) {
      if (k === "Escape" || k === "Enter" || k === "?") dismiss();
      return;
    }
    clearTimeout(digitTimer);
    if (/^[0-9]$/.test(k)) {
      keys += k;
      notice(keys);
      if (!prefixes[keys])
        tuneDigits();
      else digitTimer = setTimeout(tuneDigits, 1600);
      return;
    }
    if (keys && k === "Enter") return tuneDigits();
    if (keys && k === "Escape") {
      keys = "";
      $("notice").hidden = true;
      return;
    }
    keys = "";
    if (k === "?") return help();
    if (k === "r") return recent();
    if (player) return playerKey(k);
    if (k === "c" && (page === "live" || page === "vod")) return a.openGroups();
    if (page === "movie") return movieKey(a, k);
    if (page === "series") return seriesKey(a, k);
    if (a.inNav) {
      if (k === "ArrowUp") nav = Math.max(0, nav - 1);
      if (k === "ArrowDown") nav = Math.min(5, nav + 1);
      if (k === "Escape") {
        a.inNav = false;
        draw();
        return;
      }
      if (k === "ArrowRight" || k === "Enter") {
        if (nav !== active()) return goto(nav);
        a.inNav = false;
      }
      return draw();
    }
    if (page === "live") return liveKey(a, k);
    if (page === "settings") return settingsKey(a, k);
    if (k === "f" && page === "home" && a.channels.length && row < 2)
      return a.toggle(row === 1 ? recents()[col] : 0);
    move(k);
  }
  document.onkeydown = function (e) {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    var k =
      e.key ||
      {
        37: "ArrowLeft",
        38: "ArrowUp",
        39: "ArrowRight",
        40: "ArrowDown",
        13: "Enter",
        27: "Escape",
        8: "Escape",
        405: "f"
      }[e.keyCode];
    if (!$("picker").hidden && k) {
      if (k === "Tab") return;
      e.preventDefault();
      if (e.target.tagName === "BUTTON" && k === "Enter") {
        e.target.click();
        return;
      }
      if (!e.repeat || k !== "Enter") groupPicker.key(k);
      return;
    }
    if (!k && e.keyCode >= 48 && e.keyCode <= 57) k = String(e.keyCode - 48);
    if (!k && e.keyCode >= 96 && e.keyCode <= 105) k = String(e.keyCode - 96);
    if (k === "Backspace") k = "Escape";
    if (k === "F3") k = "f";
    if (!k) return;
    if (k.length === 1) k = k.toLowerCase();
    if (
      !/^(ArrowLeft|ArrowDown|ArrowUp|ArrowRight|Enter|Escape|PageUp|PageDown|[0-9cfrn? ])$/.test(
        k
      )
    )
      return;
    e.preventDefault();
    if (e.repeat && ["Enter", "Escape", "f", "r", "?", " "].indexOf(k) >= 0)
      return;
    if (e.target.tagName === "BUTTON" && k === "Enter") {
      e.target.click();
      return;
    }
    if (e.target.tagName === "BUTTON") e.target.blur();
    key(k);
  };
  document.onmousemove = function () {
    if (player && $("osd").hidden) showOSD();
  };
  document.oninput = function (e) {
    if (e.target.id === "seek" && video.duration)
      video.currentTime = (video.duration * e.target.value) / 100;
  };
  document.onclick = function (e) {
    var t = e.target;
    if (t.id === "seek") return;
    while (t && t.tagName !== "BUTTON") t = t.parentNode;
    if (!t) {
      if (player) showOSD();
      return;
    }
    t.blur();
    if (t.hasAttribute("data-series"))
      return seriesClick(a, t.getAttribute("data-series"));
    if (t.hasAttribute("data-live"))
      return liveClick(a, t.getAttribute("data-live"));
    if (t.hasAttribute("data-settings")) {
      a.inNav = false;
      return settingsClick(a, t.getAttribute("data-settings"));
    }
    if (t.hasAttribute("data-movie"))
      return movieClick(a, t.getAttribute("data-movie"));
    var b = t.getAttribute("data-act").split(":"),
      act = b[0];
    if (act === "dismiss") dismiss();
    if (act === "offer") {
      if (!player) {
        a.inNav = false;
        row = 0;
        col = 2;
        draw();
      }
      return openOffer();
    }
    if (act === "nav") goto(+b[1]);
    if (act === "help") help();
    if (act === "cell") {
      a.inNav = false;
      row = +b[1];
      col = +b[2];
      enter();
    }
    if (act === "recent") recent();
    if (act === "vodNext" || act === "vodPrev") {
      a.inNav = false;
      move(act === "vodNext" ? "PageDown" : "PageUp");
    }
    var map = {
      prev: "ArrowDown",
      next: "ArrowUp",
      stop: "Escape",
      pause: " ",
      star: "f"
    };
    if (map[act]) playerKey(map[act]);
  };
  goto(a.prefs.start === "live" && a.channels.length ? 1 : 0);
  var minute = new Date().getMinutes();
  setInterval(function () {
    var m = new Date().getMinutes();
    if (m !== minute) {
      minute = m;
      if (!player && page !== "movie") draw();
    }
  }, 1000);
})();
