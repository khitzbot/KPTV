(function () {
  "use strict";
  var show, season, episode, level;
  function reset() {
    show = season = episode = level = 0;
  }
  function text(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
  function button(action, cls, label, focused) {
    return (
      '<button type="button" data-series="' +
      action +
      '" class="sr-' +
      cls +
      (focused ? " sr-on" : "") +
      '">' +
      label +
      "</button>"
    );
  }
  function bound(i, length) {
    return Math.max(0, Math.min(i, length - 1));
  }
  function pageStart(index, length) {
    return Math.max(0, Math.min(index - 1, length - 3));
  }
  function current(app) {
    var shows = app.series || [];
    show = bound(show, shows.length);
    var active = shows[show],
      seasons = active ? active.seasons : [];
    season = bound(season, seasons.length);
    var part = seasons[season],
      episodes = part ? part.episodes : [];
    episode = bound(episode, episodes.length);
    level = Math.min(level, episodes.length ? 2 : seasons.length ? 1 : 0);
    return {
      shows: shows,
      active: active,
      seasons: seasons,
      part: part,
      episodes: episodes
    };
  }
  function rail(values, selected, row) {
    var start = pageStart(selected, values.length);
    var result = '<div class="sr-rail">';
    if (start) result += button("prev:" + row, "edge", "‹", false);
    for (var i = start; i < Math.min(values.length, start + 3); i++) {
      var label = row
        ? "Season " + text(values[i].number)
        : text(values[i].title);
      result += button(
        (row ? "season:" : "show:") + i,
        "tab" + (selected === i ? " sr-selected" : ""),
        label,
        level === row && selected === i
      );
    }
    if (values.length > start + 3)
      result += button("next:" + row, "edge", "›", false);
    return result + "</div>";
  }
  function view(app) {
    var selection = current(app),
      active = selection.active,
      episodes = selection.episodes;
    var html =
      '<section class="sr-page"><header>' +
      button("back", "back", "← &nbsp; Back to VOD", level < 0 || !active) +
      "<h1>Series</h1></header>";
    if (!active) return html + "<p>No series are available yet.</p></section>";
    html += rail(selection.shows, show, 0);
    var focus = level === 2 ? episodes[episode] : active;
    var meta =
      level === 2
        ? "Season " +
          text(selection.part.number) +
          " &nbsp; / &nbsp; Episode " +
          text(focus.number)
        : text(active.genre) +
          " &nbsp; / &nbsp; " +
          selection.seasons.length +
          (selection.seasons.length === 1 ? " season" : " seasons");
    html +=
      '<div class="sr-art"><img alt="" src="' +
      text(focus.art || active.art) +
      '">' +
      "<div><b>" +
      meta +
      "</b><h2>" +
      text(focus.title) +
      "</h2><p>" +
      text(focus.desc) +
      "</p></div></div>" +
      rail(selection.seasons, season, 1);
    if (!episodes.length)
      return html + "<p>No episodes available.</p></section>";
    var start = pageStart(episode, episodes.length);
    html +=
      '<div class="sr-heading"><span>' +
      (episode + 1) +
      " / " +
      episodes.length +
      "</span>" +
      text(selection.part.title || "Episodes") +
      "</div>";
    for (var i = start; i < Math.min(start + 3, episodes.length); i++) {
      var item = episodes[i],
        progress = Number(app.progress[item.key]) || 0;
      var action =
        progress >= 1
          ? "Replay"
          : progress > 0
            ? "Resume " + Math.round(progress * 100) + "%"
            : "Play";
      html += button(
        "episode:" + i,
        "item",
        "<span>" +
          text(item.duration) +
          " &nbsp; &nbsp; ▶ &nbsp; " +
          action +
          "</span><b>" +
          text(item.number) +
          "</b>" +
          text(item.title),
        level === 2 && i === episode
      );
    }
    html +=
      "<footer>↑ ↓ &nbsp; Browse &nbsp; &nbsp; ← → &nbsp; Choose series or season &nbsp; &nbsp; OK &nbsp; " +
      (level === 2 ? "Play" : "Select");
    if (episodes.length > 3) {
      html +=
        button("page:-1", "edge", "Previous", false) +
        button("page:1", "edge", "Next", false);
    }
    return html + "</footer></section>";
  }
  function choose(row, index) {
    level = row;
    if (!row) {
      if (show !== index) season = episode = 0;
      show = index;
    } else if (row === 1) {
      if (season !== index) episode = 0;
      season = index;
    } else episode = index;
  }
  function key(app, k) {
    var selection = current(app);
    if (k === "Escape") {
      if (level <= 0) return app.exitSeries();
      level--;
    } else if (!selection.active || (level < 0 && k === "Enter")) {
      if (k === "Enter" || k === "ArrowLeft") return app.exitSeries();
      return;
    } else if (k === "Enter") {
      if (level === 2) return app.playEpisode(selection.episodes[episode]);
      level++;
    } else if (k === "ArrowUp") {
      if (level === 2 && episode) episode--;
      else level = Math.max(-1, level - 1);
    } else if (k === "ArrowDown") {
      if (level === 2) episode++;
      else level++;
    } else if (k === "ArrowRight" || k === "ArrowLeft") {
      var step = k === "ArrowRight" ? 1 : -1;
      if (level === 2 && step < 0) level--;
      else if (level === 1)
        choose(1, bound(season + step, selection.seasons.length));
      else if (!level && !show && step < 0) return app.exitSeries();
      else if (!level) choose(0, bound(show + step, selection.shows.length));
    } else if (k === "PageDown" || k === "PageUp") {
      level = 2;
      episode += k === "PageDown" ? 3 : -3;
    } else return;
    app.draw();
  }
  function click(app, value) {
    var parts = value.split(":"),
      n = +parts[1];
    if (value === "back") return app.exitSeries();
    if (parts[0] === "page") return key(app, n < 0 ? "PageUp" : "PageDown");
    if (parts[0] === "prev" || parts[0] === "next") {
      level = n;
      return key(app, parts[0] === "prev" ? "ArrowLeft" : "ArrowRight");
    }
    if (parts[0] === "show") choose(0, n);
    else if (parts[0] === "season") choose(1, n);
    else if (parts[0] === "episode") {
      choose(2, n);
      return key(app, "Enter");
    }
    app.draw();
  }
  reset();
  window.seriesReset = reset;
  window.seriesView = view;
  window.seriesKey = key;
  window.seriesClick = click;
})();
