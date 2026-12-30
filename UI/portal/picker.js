(function () {
  "use strict";
  var box = document.getElementById("picker"),
    size = 7,
    state;
  function escapeText(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
  function show() {
    var result = state.matches,
      pos = state.pos,
      first = Math.max(0, Math.min(pos - 3, result.length - size)),
      item = result[pos],
      live = state.live;
    var html =
      '<header><button data-pick="close">← &nbsp; Back</button><div class="eyebrow">' +
      (live ? "LIVE TV" : "VIDEO ON DEMAND") +
      "</div><h1>Categories</h1></header>";
    html +=
      '<div class="pg-list"><div class="pg-search">' +
      (state.query
        ? "Search &nbsp; <b>" +
          escapeText(state.query) +
          '</b> <button data-pick="clear">Clear ×</button>'
        : "Type to find a category") +
      "</div>";
    if (!item)
      html +=
        '<p>No matching categories</p><button class="pg-active" data-pick="clear">Clear search</button>';
    for (var j = first; j < Math.min(first + size, result.length); j++) {
      var entry = result[j];
      html +=
        '<button data-pick="' +
        j +
        '" class="pg-row ' +
        (pos === j ? "pg-active" : "") +
        '" aria-current="' +
        (pos === j) +
        '"><span>' +
        escapeText(entry.name) +
        "</span><b>" +
        (entry === state.selected ? "✓ &nbsp; " : "") +
        entry.ids.length +
        "</b></button>";
    }
    html += "</div>";
    if (item) {
      var ids = item.ids,
        firstItem = state.items[ids[0]],
        count = ids.length;
      html += '<div class="pg-detail">';
      if (firstItem)
        html +=
          '<img alt="" src="' +
          escapeText(live ? firstItem.img : firstItem.art) +
          '">';
      html +=
        '<div class="pg-caption"><strong>' +
        escapeText(item.name) +
        "</strong><span>" +
        count +
        " " +
        (live ? "channel" : "movie") +
        (count !== 1 ? "s" : "") +
        "</span></div>";
      ids.slice(0, 4).forEach(function (id) {
        var x = state.items[id];
        html +=
          '<div class="pg-sample"><b>' +
          escapeText(live ? x.name : x.genre) +
          "</b><span>" +
          escapeText(x.title) +
          "</span></div>";
      });
      if (!count) html += "<p>Nothing is available here yet.</p>";
      html += "</div>";
    }
    box.innerHTML =
      html +
      '<footer><button data-pick="prev" aria-label="Previous page">‹</button> &nbsp; ' +
      (item ? pos + 1 : 0) +
      " / " +
      result.length +
      ' &nbsp; <button data-pick="next" aria-label="Next page">›</button><span>↑ ↓ &nbsp; Browse &nbsp; &nbsp; ← → &nbsp; Page &nbsp; &nbsp; OK &nbsp; Select</span></footer>';
  }
  function filter(q) {
    state.query = q;
    state.matches = state.groups.filter(function (g) {
      return g.name.toLowerCase().indexOf(q.toLowerCase()) !== -1;
    });
    state.pos = 0;
    show();
  }
  function choose(n) {
    var finish = state.done,
      group = state.matches[n];
    state = null;
    box.hidden = true;
    box.innerHTML = "";
    document.getElementById("screen").removeAttribute("inert");
    finish(group);
  }
  function move(step) {
    state.pos = Math.max(
      0,
      Math.min(state.pos + step, state.matches.length - 1)
    );
    show();
  }
  box.onclick = function (e) {
    e.stopPropagation();
    var b = e.target;
    while (b !== box && !b.hasAttribute("data-pick")) b = b.parentNode;
    if (b === box) return;
    var v = b.getAttribute("data-pick");
    if (v === "close") choose(-1);
    else if (v === "clear") filter("");
    else if (v === "prev" || v === "next") move(v === "prev" ? -size : size);
    else choose(+v);
  };
  box.onwheel = function (e) {
    e.preventDefault();
    move(e.deltaY > 0 ? 1 : -1);
  };
  window.groupPicker = {
    open: function (groups, selected, items, live, done) {
      state = {
        groups: groups,
        selected: selected,
        items: items,
        live: live,
        done: done,
        matches: groups,
        pos: Math.max(0, groups.indexOf(selected)),
        query: ""
      };
      document.getElementById("screen").setAttribute("inert", "");
      box.hidden = false;
      show();
    },
    key: function (k) {
      if (k === "Escape" || (k === "Backspace" && !state.query)) choose(-1);
      else if (k === "Backspace") filter(state.query.slice(0, -1));
      else if (k === "Enter") {
        if (state.matches.length) choose(state.pos);
        else filter("");
      } else if (k === "ArrowUp") move(-1);
      else if (k === "ArrowDown") move(1);
      else if (k === "PageUp" || k === "ArrowLeft") move(-size);
      else if (k === "PageDown" || k === "ArrowRight") move(size);
      else if (k === "Home") move(-state.matches.length);
      else if (k === "End") move(state.matches.length);
      else if (k.length === 1 && state.query.length < 36)
        filter(state.query + k);
    }
  };
})();
