(function () {
  "use strict";

  // Rows are the back button, the two title actions and the companion posters.
  var row, action, card;

  function reset() {
    row = 1;
    action = card = 0;
  }

  function text(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function otherTitles(app) {
    return app.movies
      .filter(function (movie) {
        return movie.id !== app.movie;
      })
      .slice(0, 5);
  }

  function button(value, inner, active, css, attrs) {
    return (
      '<button type="button" data-movie="' +
      value +
      '" class="mv-' +
      css +
      (active ? " mv-on" : "") +
      '" tabindex="' +
      (active ? "0" : "-1") +
      '" ' +
      (attrs || "") +
      ">" +
      inner +
      "</button>"
    );
  }

  function rating(movie) {
    var line = "";
    if (movie.imdb != null && movie.imdb !== "") {
      line +=
        '<b class="mv-imdb">IMDb</b> ' +
        text(movie.imdb).replace(/\/10$/, "") +
        "/10";
    }
    if (movie.rt != null && movie.rt !== "") {
      line +=
        '<b class="mv-rt">Rotten Tomatoes®</b> ' +
        text(movie.rt).replace(/%$/, "") +
        "%";
    }
    return line
      ? '<div class="mv-ratings">' + line +
        (window.gateway && window.gateway.profile === "me" ? "" : "<span>Sample scores</span>") +
        "</div>"
      : "";
  }

  function view(app) {
    var movie = app.movies[app.movie],
      titles = otherTitles(app);
    var saved = app.saved.indexOf(movie.id) !== -1;
    var fraction = app.progress[movie.id] || 0;
    var resume = fraction > 0 && fraction < 1;
    var posters = titles
      .map(function (item, i) {
        var position = app.progress[item.id] || 0;
        var bar =
          position > 0 && position < 1
            ? '<span class="mv-progress"><span style="width:' +
              Math.round(position * 100) +
              '%"></span></span>'
            : "";
        return button(
          "title-" + item.id,
          '<img alt="' +
            text(item.title) +
            '" src="' +
            text(item.poster) +
            '">' +
            bar,
          row === 2 && card === i,
          "poster"
        );
      })
      .join("");
    var next = titles[card];
    var section = next
      ? '<div class="mv-more"><div class="mv-copy">' +
        '<h2>More to watch</h2><div class="mv-line"></div>' +
        "<strong>" +
        text(next.title) +
        "</strong><p>" +
        text(next.genre) +
        " &nbsp;·&nbsp; " +
        text(next.year) +
        "</p><span>" +
        (row === 2 ? "OK &nbsp; View details" : "↓ &nbsp; Browse titles") +
        "</span></div>" +
        posters +
        "</div>"
      : "";
    return (
      '<div class="mv-page"><div class="mv-art" style="background-image:url(&quot;' +
      text(movie.art) +
      '&quot;)"></div><div class="mv-shade"></div>' +
      button("back", "← &nbsp; Back", row === 0, "back") +
      '<div class="mv-info"><div class="mv-meta">' +
      text(movie.genre) +
      " &nbsp; / &nbsp; " +
      text(movie.year) +
      " &nbsp; / &nbsp; " +
      text(movie.duration) +
      "</div>" +
      "<h1>" +
      text(movie.title) +
      "</h1>" +
      rating(movie) +
      "<p>" +
      text(movie.desc) +
      "</p></div>" +
      '<div class="mv-actions">' +
      button(
        "play",
        "▶ &nbsp; " + (resume ? "Resume" : "Play movie"),
        row === 1 && action === 0,
        "action"
      ) +
      button(
        "save",
        saved ? "✓ &nbsp; In my list" : "＋ &nbsp; My list",
        row === 1 && action === 1,
        "action",
        'aria-pressed="' + saved + '"'
      ) +
      (resume
        ? "<span>" + Math.round(fraction * 100) + "% watched</span>"
        : "") +
      "</div>" +
      section +
      "</div>"
    );
  }

  function click(app, value) {
    if (value === "back") app.back();
    else if (value === "play") {
      row = 1;
      action = 0;
      app.playMovie(app.movie);
    } else if (value === "save") {
      row = action = 1;
      app.toggleList(app.movie);
      app.draw();
    } else if (/^title-\d+$/.test(value)) app.openMovie(Number(value.slice(6)));
  }

  function key(app, name) {
    var titles = otherTitles(app);
    if (name === "Escape" || name === "Backspace") app.back();
    else if (name === "Enter") {
      click(
        app,
        row === 0
          ? "back"
          : row === 1
            ? action
              ? "save"
              : "play"
            : "title-" + titles[card].id
      );
    } else {
      if (name === "ArrowUp") row = Math.max(0, row - 1);
      else if (name === "ArrowDown")
        row = Math.min(titles.length ? 2 : 1, row + 1);
      else if (name === "ArrowLeft" || name === "ArrowRight") {
        var step = name === "ArrowLeft" ? -1 : 1;
        if (row === 1) action = Math.max(0, Math.min(1, action + step));
        if (row === 2)
          card = Math.max(0, Math.min(titles.length - 1, card + step));
      } else return false;
      app.draw();
    }
    return true;
  }

  reset();
  window.movieReset = reset;
  window.movieView = view;
  window.movieKey = key;
  window.movieClick = click;
})();
