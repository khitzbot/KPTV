// ES5 for the Linux MAG WebKit portal. The server inserts its fixed channel list.
(function () {
  'use strict';
  var channels = /* MOCK_CHANNELS */[];
  var selected = 0, watching = false, nativeReady = false, hideTimer;
  var player = null, serial = 0;
  var box = window.gSTB;
  var nativeVideo = !!(box && box.Play && box.Stop);
  var base = window.location.protocol + '//' + window.location.host;
  function byId(id) { return document.getElementById(id); }
  var video = byId('video');
  function size() {
    var ratio = Math.min(window.innerWidth / 1280, window.innerHeight / 720);
    byId('canvas').style.webkitTransform = byId('canvas').style.transform = 'scale(' + ratio + ')';
  }
  function highlight(index) {
    selected = (index + channels.length) % channels.length;
    byId('name').textContent = channels[selected].name;
    byId('eyebrow').textContent = 'CHANNEL 0' + (selected + 1);
    byId('landscape').style.backgroundImage = 'url(' + channels[selected].poster + ')';
    for (var j = 0; j < channels.length; j++) {
      var card = byId('card' + j);
      card.className = j === selected ? 'card active' : 'card';
      card.tabIndex = j === selected ? 0 : -1;
    }
  }
  function addCard(channel, index) {
    var button = document.createElement('button');
    button.id = 'card' + index;
    var image = document.createElement('img');
    image.alt = '';
    image.src = channel.poster;
    button.appendChild(image);
    var fade = document.createElement('span');
    fade.className = 'fade';
    button.appendChild(fade);
    var label = document.createElement('span');
    label.className = 'caption';
    var number = document.createElement('span');
    number.className = 'number';
    number.textContent = '0' + (index + 1);
    label.appendChild(number);
    label.appendChild(document.createTextNode(channel.name));
    button.appendChild(label);
    button.onfocus = function () { highlight(index); };
    button.onclick = function () { play(index); };
    byId('cards').appendChild(button);
  }
  function controls() {
    if (!watching) return;
    var cls = nativeVideo ? 'watching native' : 'watching browser';
    document.body.className = cls + ' awake';
    clearTimeout(hideTimer);
    hideTimer = setTimeout(function () { if (watching) document.body.className = cls; }, 2500);
  }
  function stop() {
    serial++;
    clearTimeout(hideTimer);
    var wasPlaying = watching;
    watching = false;
    document.body.className = '';
    if (nativeVideo && nativeReady && wasPlaying) {
      try { box.Stop(); } catch (ignore) {}
    }
    if (player) { player.destroy(); player = null; }
    if (!nativeVideo && wasPlaying) { video.pause(); video.removeAttribute('src'); video.load(); }
  }
  function problem() {
    stop();
    byId('problem').textContent = 'Could not open the channel. Check the connection and try again.';
  }
  function browserPlay(url, current) {
    if (!watching || current !== serial) return;
    if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = url;
    } else if (window.Hls && window.Hls.isSupported()) {
      player = new window.Hls({liveSyncDurationCount: 3, enableWorker: false});
      player.on(window.Hls.Events.ERROR, function (event, data) {
        if (current === serial && data.fatal) problem();
      });
      player.loadSource(url);
      player.attachMedia(video);
    } else { problem(); return; }
    video.muted = true;
    var pending = video.play();
    if (pending && pending['catch']) pending['catch'](function () { if (current === serial) problem(); });
  }
  function play(index) {
    stop();
    highlight(index);
    var current = serial, url = base + '/live/' + channels[selected].id + '.m3u8';
    byId('problem').textContent = '';
    byId('tuned').textContent = '0' + (selected + 1) + '   ' + channels[selected].name;
    watching = true;
    controls();
    try {
      if (nativeVideo) {
        if (!nativeReady) {
          if (box.InitPlayer) box.InitPlayer();
          nativeReady = true;
          if (window.stbEvent) {
            window.stbEvent.onEvent = function (event) {
              if (watching && Number(event) === 5) problem();
            };
          }
        }
        if (box.SetLoop) box.SetLoop(1);
        box.Play('ffmpeg ' + url);
      } else if (window.Hls || video.canPlayType('application/vnd.apple.mpegurl')) {
        browserPlay(url, current);
      } else {
        var script = document.createElement('script');
        script.src = '/hls.js';
        script.onload = function () { browserPlay(url, current); };
        script.onerror = function () { if (current === serial) problem(); };
        document.body.appendChild(script);
      }
    } catch (err) { problem(); }
  }
  function move(delta) {
    if (watching) play(selected + delta);
    else { highlight(selected + delta); byId('card' + selected).focus(); }
  }
  document.onkeydown = function (e) {
    e = e || window.event;
    var k = e.keyCode || e.which;
    if (k >= 49 && k <= 51) play(k - 49);
    else if (k === 37 || k === 38 || k === 34 || k === 428 || (k === 9 && e.shiftKey)) move(-1);
    else if (k === 39 || k === 40 || k === 33 || k === 427 || k === 9) move(1);
    else if (k === 13 || k === 114) { if (watching) controls(); else play(selected); }
    else if (k === 8 || k === 27 || k === 115 || k === 461 || k === 10009) {
      if (!watching) return true;
      stop();
      byId('card' + selected).focus();
    } else return true;
    if (e.preventDefault) e.preventDefault();
    return false;
  };
  for (var i = 0; i < channels.length; i++) addCard(channels[i], i);
  byId('exit').onclick = stop;
  document.onmousemove = controls;
  window.onresize = size;
  if (nativeVideo && !('onpagehide' in window)) window.onunload = stop;
  window.onpagehide = stop;
  size();
  highlight(0);
}());
