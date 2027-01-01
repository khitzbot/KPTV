// Guide controls for the KPTV hybrid prototype. Only six channel rows are rendered.
(function () {
  "use strict";
  var filters = ["all", "fav", "recent", "group"];
  var names = ["All channels", "Favourites", "Recently watched", "Categories"];
  var page = 6;

  function text(value) {
    return String(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
  function ids(app) {
    if (app.filter === "fav") return app.fav;
    if (app.filter === "recent") return app.recent;
    if (app.filter === "group") return app.liveGroup ? app.liveGroup.ids : [];
    return app.channels.map(function (ch) {
      return ch.id;
    });
  }
  function align(app, list) {
    var row = list.indexOf(app.channel);
    if (row < 0 && list.length) {
      row = 0;
      app.channel = list[0];
    }
    app.liveTop = Math.max(
      0,
      Math.min(
        row,
        list.length - page,
        Math.max(app.liveTop || 0, row - page + 1)
      )
    );
    return row;
  }
  function selectFilter(app, idx) {
    if (filters[idx] === "group") {
      app.liveTab = idx;
      app.openGroups();
      return;
    }
    if (idx === 0) app.resetLiveGroup();
    if (app.filter !== filters[idx]) {
      app.filter = filters[idx];
      app.liveTop = 0;
      var list = ids(app);
      if (list.length) app.channel = list[0];
    }
    app.liveTab = undefined;
    app.liveCol = 0;
    app.draw();
  }
  function toggle(app) {
    var id = app.channel;
    var list = ids(app),
      i = list.indexOf(id);
    if (i < 0) return;
    if (app.filter === "fav" && list.length > 1) {
      app.channel = list[i + 1] === undefined ? list[i - 1] : list[i + 1];
    }
    app.toggle(id);
  }
  // Server listings may omit either event, have gaps, or span multiple hours.
  // Only the static offline fixtures use the synthetic hourly schedule.
  function schedule(app, channel) {
    var stamp = Date.now(), ev = channel.event, next = channel.upcoming;
    if (!window.gateway && !ev && !next && !channel.number) {
      var now = new Date(stamp), hour = 3600000;
      var start = stamp - (now.getMinutes()*60000 + now.getSeconds()*1000 + now.getMilliseconds());
      ev = { start:start, end:start+hour, title:channel.title };
      if(channel.next) next = { start:ev.end, end:ev.end+hour, title:channel.next };
    }
    if (next && next.start <= stamp) { ev = next; next = null; }
    if (ev && !(ev.start <= stamp && ev.end > stamp)) ev = null;
    if (next && !(next.start > stamp && next.end > next.start)) next = null;
    function at(ms) { return app.time(new Date(ms)); }
    function range(event) {
      if(!event) return "";
      var end = new Date(event.end), start = new Date(event.start);
      return at(event.start)+" – "+at(event.end)+(end.toDateString()!==start.toDateString()?" (+1 day)":"");
    }
    var continuous = ev && ev.end - ev.start >= 86400000;
    return {
      title: ev ? ev.title || channel.name : channel.name,
      status: !ev ? "No listings" : continuous ? "Continuous broadcast" :
        Math.ceil((ev.end-stamp)/60000)+" min left",
      pct: !ev || continuous ? null : 100*(stamp-ev.start)/(ev.end-ev.start),
      currentTime: continuous ? "" : range(ev),
      nextTime: range(next),
      nextTitle: next && next.title,
      nextStatus: next ? "Starts in "+Math.ceil((next.start-stamp)/60000)+" min" : "",
      today: next && new Date(next.start).toDateString() === new Date(stamp).toDateString(),
      currentLabel: ev && !continuous ? at(ev.start) : "",
      nextLabel: next ? at(next.start) : ""
    };
  }
  window.liveSchedule = schedule;
  function button(value, cls, label, title) {
    return (
      '<button type="button" class="' +
      cls +
      '" data-live="' +
      value +
      '" aria-label="' +
      text(title) +
      '">' +
      label +
      "</button>"
    );
  }
  function upcoming(app) {
    var ch = app.channels[app.channel], slot = schedule(app,ch);
    if(!slot.nextTitle) return app.notice("No upcoming listing");
    app.detail(slot.nextTitle, [ch.name,ch.genre,
      (slot.today ? "Today " : "Tomorrow ") + slot.nextTime,slot.nextStatus]
      .filter(Boolean).join(" · "));
  }
  window.liveView = function (app) {
    var list = ids(app),
      row = align(app, list);
    var tab = filters.indexOf(app.filter),
      hasTab = typeof app.liveTab === "number";
    var active = !app.inNav && !hasTab,
      col = app.liveCol || 0;
    var html =
      '<div class="lv' +
      (app.prefs.large ? " lv-large" : "") +
      '">' +
      '<div class="lv-head"><h2>Live TV</h2>';
    var i,
      cls,
      grouped = app.filter === "group";
    var groupName =
      grouped && app.liveGroup ? app.liveGroup.name : "Categories";
    for (i = 0; i < filters.length; i++) {
      cls =
        "lv-tab" +
        (tab === i ? " lv-current" : "") +
        (!app.inNav && app.liveTab === i ? " lv-focus" : "");
      if (filters[i] === "group") {
        html += button(
          "tab:" + i,
          cls + " lv-categories",
          '<span class="lv-category-name">' +
            text(groupName) +
            "</span>" +
            '<span class="lv-chevron" aria-hidden="true"></span>',
          grouped
            ? "Categories, " + groupName + ", " + list.length + " channels"
            : names[i]
        );
      } else html += button("tab:" + i, cls, names[i], names[i]);
    }
    html += "</div>";
    if (!app.channels.length) {
      return html + '<div class="lv-empty"><h3>No live channels available</h3>' +
        '<p>Check your subscription or return to the menu.</p>' +
        button("menu", "lv-tab" + (active ? " lv-focus" : ""), "Back to menu", "Back to menu") +
        "</div></div>";
    }
    if (!list.length) {
      var recovery = grouped ? "Choose another category" : "Show all channels";
      var empty = grouped
        ? "There are no channels in this category."
        : app.filter === "fav"
          ? "Select a channel star in All channels to save it here."
          : "Watch a live channel to see it here.";
      return (
        html +
        '<div class="lv-empty"><h3>' +
        text(grouped ? groupName : names[tab]) +
        "</h3><p>" +
        empty +
        "</p>" +
        button(
          grouped ? "tab:3" : "tab:0",
          "lv-tab" + (active ? " lv-focus" : ""),
          recovery,
          recovery
        ) +
        "</div></div>"
      );
    }
    var item = app.channels[app.channel], slot = schedule(app, item);
    if (col === 1 && !slot.nextTitle) col = app.liveCol = 0;
    var future = col === 1;
    var meta = [future ? slot.nextTime : slot.currentTime, item.genre,
      future ? slot.nextStatus : slot.status].filter(Boolean).join("  •  ");
    html += '<div class="lv-info"><span class="lv-art" ' +
      (item.img ? 'style="background-image:url(&quot;' + text(item.img) + '&quot;)"' : '') +
      '></span><div class="lv-copy"><div class="lv-meta">' +
      text(item.displayNumber || 101 + item.id) + " &nbsp; / &nbsp; " + text(item.name) +
      "</div><h3>" + text(future ? slot.nextTitle : slot.title) +
      "</h3><div>" + text(meta) + "</div></div></div>";
    html += '<div class="lv-line lv-ruler"><div>Today</div><div>Now &nbsp; ' +
      slot.currentLabel + "</div><div>" +
      (slot.nextLabel && !slot.today ? "Tomorrow" : "Next") + " &nbsp; " +
      slot.nextLabel + "</div></div>";
    for (i = app.liveTop; i < Math.min(app.liveTop + page, list.length); i++) {
      var ch = app.channels[list[i]],
        focused = active && i === row;
      var fav = app.fav.indexOf(ch.id) >= 0,
        name = /^wild earth$/i.test(ch.name) ? "WILD" : text(ch.name);
      var star =
        '<span class="lv-star' +
        (fav ? " lv-saved" : "") +
        '">' +
        (fav ? "★" : "☆") +
        "</span>";
      var channel =
        '<span class="lv-num">' +
        text(ch.displayNumber || 101 + ch.id) +
        "</span>" +
        '<span class="lv-station lv-s' +
        (ch.number ? "Provider" : ch.id % 6) +
        '">' +
        name +
        "</span>" +
        star;
      var times = schedule(app,ch);
      var bar = times.pct===null ? "" :
        '<span class="lv-track"><span style="width:' +
        times.pct +
        '%"></span></span>';
      html +=
        '<div class="lv-line">' +
        button(
          "star:" + ch.id,
          "lv-channel" + (focused && col === -1 ? " lv-focus" : ""),
          channel,
          (fav ? "Remove " : "Add ") +
            ch.name +
            (fav ? " from favourites" : " to favourites")
        ) +
        button(
          "now:" + ch.id,
          "lv-program" + (focused && !col ? " lv-focus" : ""),
          text(ch.event && ch.event.continuous ? ch.event.description : times.title) + bar,
          "Watch " + times.title
        ) +
        (times.nextTitle ? button(
          "next:" + ch.id,
          "lv-program" + (focused && col === 1 ? " lv-focus" : ""),
          text(times.nextTitle),
          "Details for " + times.nextTitle
        ) : '<span class="lv-nodata">No upcoming listing</span>') +
        "</div>";
    }
    var ok = hasTab
      ? "Open"
      : col === 1
        ? "Details"
        : col === -1
          ? "Toggle favourite"
          : "Watch live";
    var toggleLabel =
      app.fav.indexOf(item.id) < 0 ? "Add favourite" : "Remove favourite";
    html +=
      '<div class="lv-footer"><span>' +
      (row + 1) +
      " / " +
      list.length +
      (list.length === 1 ? " channel" : " channels") +
      "</span>" +
      button("ok", "lv-hint", "<kbd>OK</kbd>" + ok, ok) +
      button("fav", "lv-hint", "<kbd>F</kbd>" + toggleLabel, toggleLabel) +
      button("reset", "lv-hint", "<kbd>N</kbd>Now", "Return to now") +
      "</div>";
    return html + "</div>";
  };
  window.liveKey = function (app, key) {
    var list = ids(app),
      row = align(app, list);
    var tab = typeof app.liveTab === "number",
      col = app.liveCol || 0;
    if (key === "f" || key === "F3") {
      if (list.length) toggle(app);
      return true;
    }
    if (key === "n") {
      app.liveTab = undefined;
      app.liveCol = 0;
    } else if (key === "Escape") {
      if (!tab && !col) {
        app.sidebar();
        return true;
      }
      app.liveTab = undefined;
      app.liveCol = 0;
    } else if (tab) {
      if (key === "ArrowLeft" && !app.liveTab) {
        app.liveTab = undefined;
        app.sidebar();
        return true;
      }
      if (key === "ArrowRight")
        app.liveTab = Math.min(filters.length - 1, app.liveTab + 1);
      else if (key === "ArrowLeft") app.liveTab--;
      else if (key === "Enter" || key === "ArrowDown") {
        selectFilter(app, app.liveTab);
        return true;
      } else if (key !== "ArrowUp") return false;
    } else if (key === "ArrowUp" && row <= 0) {
      app.liveTab = filters.indexOf(app.filter);
    } else if (!list.length) {
      if (key === "Enter" && !app.channels.length) app.sidebar();
      else if (key === "Enter") selectFilter(app, app.filter === "group" ? 3 : 0);
      else if (key === "ArrowLeft") app.sidebar();
      else return false;
      return true;
    } else if (key === "Enter") {
      if (col === -1) toggle(app);
      else if (col === 1) upcoming(app);
      else app.playTV(app.channel);
      return true;
    } else if (key === "ArrowLeft") {
      if (col === -1) {
        app.liveCol = 0;
        app.sidebar();
        return true;
      }
      app.liveCol = col - 1;
    } else if (key === "ArrowRight") {
      if (col === 0 && !schedule(app,app.channels[app.channel]).nextTitle) return true;
      app.liveCol = Math.min(col + 1, 1);
    } else {
      var offset = { ArrowUp: -1, ArrowDown: 1, PageDown: page, PageUp: -page }[
        key
      ];
      if (!offset) return false;
      app.channel = list[Math.max(0, Math.min(row + offset, list.length - 1))];
    }
    app.draw();
    return true;
  };
  window.liveClick = function (app, value) {
    var parts = value.split(":"),
      act = parts[0],
      id = +parts[1];
    app.inNav = false;
    if (act === "menu") return app.sidebar();
    if (act === "tab") return selectFilter(app, id);
    if (act === "ok") return window.liveKey(app, "Enter");
    if (act === "fav") return toggle(app);
    if (act === "reset") return window.liveKey(app, "n");
    app.liveTab = undefined;
    app.channel = id;
    app.liveCol = act === "next" ? 1 : 0;
    if (act === "star") return toggle(app);
    app.draw();
    if (act === "next") upcoming(app);
    else app.playTV(id);
  };
})();
