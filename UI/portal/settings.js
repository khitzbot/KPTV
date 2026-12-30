(function () {
  "use strict";
  var groups = [
    [
      "Playback",
      [
        [
          "Play next movie",
          "autoplay",
          "Start the next movie when the current one ends."
        ],
        ["Start muted", "muted", "Start live TV and movies with the sound off."]
      ]
    ],
    [
      "Dashboard",
      [
        [
          "Opening screen",
          "start",
          "Choose where KPTV opens the next time you launch it."
        ],
        [
          "Featured artwork",
          "artwork",
          "Show a background image for the featured programme."
        ],
        [
          "Sponsored offers",
          "offers",
          window.gateway ? "Show offers on the dashboard and during movie pauses. The server counts views and opens for this profile." : "Show offers on the dashboard and when you pause a movie. Views and opens are counted on this device only."
        ]
      ]
    ],
    [
      "TV guide",
      [
        ["Clock format", "clock24", "Choose how times appear in the guide."],
        [
          "Larger guide text",
          "large",
          "Increase the programme text size in the TV guide."
        ]
      ]
    ],
    [
      "Viewing history",
      [
        [
          "Recently watched",
          "clear",
          window.gateway ? "Clear recent channels for this profile. Your favourites will stay saved." : "Remove the recent channel list on this device. Your favourites will stay saved."
        ]
      ]
    ],
    ["Controls"],
    ["Device info"]
  ];
  var group, row, confirmation;
  function select(index) {
    group = index;
    row = -1;
    confirmation = -1;
  }
  function reset() {
    select(0);
  }
  reset();

  function info(app) {
    if (group === 4)
      return [
        ["Move focus", "Arrow keys"],
        ["Select", "OK / Enter"],
        ["Back", "Esc"],
        ["Return to sidebar", "Left from categories"],
        ["Favourite channel", "F"],
        ["Recent channels", "R"],
        ["Tune directly", app.channelHint || "Channel #"],
        ["Pause playback", "Space"],
        ["Help", "?"]
      ];
    var storage = "Session only";
    try {
      localStorage.setItem("kp.settingsProbe", "1");
      if (localStorage.getItem("kp.settingsProbe") === "1")
        storage = "Available";
      localStorage.removeItem("kp.settingsProbe");
    } catch (e) {}
    return [
      ["Portal", window.gateway ? "Server · "+gateway.profile : "KPTV prototype"],
      ["Window size", window.innerWidth + " × " + window.innerHeight],
      window.gateway ? ["Viewer data","Gateway"] : ["Local storage", storage],
      [
        "MAG player API",
        window.gSTB && typeof window.gSTB.Play === "function"
          ? "Detected"
          : "Not detected"
      ]
    ];
  }

  function value(app, key) {
    if (key === "clear") return app.recent.length ? "Clear list" : "Empty";
    var v = app.prefs[key];
    if (key === "clock24") return v ? "24-hour" : "12-hour";
    if (key === "start") return v === "live" ? "Live TV" : "Dashboard";
    return v ? "On" : "Off";
  }

  function btn(action, cls, html, focused) {
    return (
      '<button type="button" data-settings="' +
      action +
      '" class="' +
      cls +
      (focused ? " st-focus" : "") +
      '">' +
      html +
      "</button>"
    );
  }
  function view(app) {
    var active = groups[group],
      rows = active[1],
      i,
      panel = "",
      menu = "";
    for (i = 0; i < groups.length; i++) {
      menu += btn(
        "group:" + i,
        "st-category" + (group === i ? " st-active" : ""),
        groups[i][0],
        !app.inNav && group === i && row < 0
      );
    }
    if (confirmation >= 0) {
      panel =
        "<h3>Clear recently watched?</h3><p>" +
        rows[0][2] +
        "</p>" +
        btn("cancel", "st-choice", "Cancel", !app.inNav && confirmation === 0) +
        btn(
          "confirm",
          "st-choice",
          "Clear list",
          !app.inNav && confirmation === 1
        );
    } else if (rows) {
      for (i = 0; i < rows.length; i++) {
        panel += btn(
          "row:" + i,
          "st-row",
          "<span>" + value(app, rows[i][1]) + " &nbsp; ›</span>" + rows[i][0],
          !app.inNav && i === row
        );
      }
      panel += "<p>" + rows[Math.max(0, row)][2] + "</p>";
    } else {
      var details = info(app);
      for (i = 0; i < details.length; i++) {
        panel +=
          '<div class="st-row"><span>' +
          details[i][1] +
          "</span>" +
          details[i][0] +
          "</div>";
      }
    }
    var hint =
      confirmation >= 0
        ? "← →  Choose &nbsp; &nbsp; OK  Select &nbsp; &nbsp; Back  Cancel"
        : row >= 0
          ? "OK  Change &nbsp; &nbsp; ←  Categories"
          : "↑ ↓  Categories &nbsp; &nbsp; " +
            (rows ? "→  Options &nbsp; &nbsp; " : "") +
            "←  Sidebar";
    return (
      '<div class="st-page"><h2>Settings</h2><div class="st-menu">' +
      menu +
      '</div><div class="st-panel' +
      (group === 4 ? " st-controls" : "") +
      '"><h2>' +
      active[0] +
      "</h2>" +
      panel +
      '</div><div class="st-hint">' +
      hint +
      "</div></div>"
    );
  }

  function change(app) {
    var key = groups[group][1][row][1];
    if (key === "clear") {
      if (app.recent.length) confirmation = 0;
      else app.notice("Your recent channel list is empty.");
    } else {
      app.prefs[key] =
        key === "start"
          ? app.prefs.start === "live"
            ? "home"
            : "live"
          : !app.prefs[key];
      app.savePrefs();
    }
  }

  function click(app, action) {
    var parts = action.split(":"),
      n = +parts[1];
    if (parts[0] === "group") select(n);
    else if (action === "cancel") confirmation = -1;
    else if (action === "confirm" && confirmation >= 0) {
      confirmation = -1;
      app.clearRecent();
    } else if (parts[0] === "row" && confirmation < 0) {
      row = n;
      change(app);
    }
    app.draw();
    return true;
  }

  function key(app, k) {
    var rows = groups[group][1],
      dir = k === "ArrowDown" ? 1 : k === "ArrowUp" ? -1 : 0;
    if (confirmation >= 0) {
      if (k === "Enter") return click(app, confirmation ? "confirm" : "cancel");
      if (k === "Escape") confirmation = -1;
      if (k === "ArrowLeft") confirmation = 0;
      if (k === "ArrowRight") confirmation = 1;
    } else if (k === "Escape" || k === "ArrowLeft") {
      if (row < 0) {
        app.sidebar();
        return true;
      }
      row = -1;
    } else if (dir) {
      if (row < 0)
        select(Math.max(0, Math.min(group + dir, groups.length - 1)));
      else row = Math.max(0, Math.min(row + dir, rows.length - 1));
    } else if (k === "ArrowRight" || k === "Enter") {
      if (row < 0 && rows) row = 0;
      else if (row >= 0 && k === "Enter") change(app);
    } else return false;
    app.draw();
    return true;
  }
  window.settingsReset = reset;
  window.settingsView = view;
  window.settingsClick = click;
  window.settingsKey = key;
})();
