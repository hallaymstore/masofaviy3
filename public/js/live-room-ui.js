(function () {
  'use strict';
  var root = document.getElementById('webrtcRoomRoot');
  var stage = document.getElementById('stageBox');
  var button = document.getElementById('studioFullToggle');
  if (!root || !stage || !button) return;
  var fullLabel = button.querySelector('.studio-control-label') || button;
  var side = document.getElementById('studioSidePanel');
  var roster = document.getElementById('stageRosterGrid');
  var rosterButton = document.getElementById('studioRosterToggle');
  var hint = document.getElementById('studioRotateHint');
  var fallback = false;
  var pending = false;
  var locked = false;
  var attempt = 0;
  var narrow = window.matchMedia('(max-width: 900px)');
  var handheld = window.matchMedia('(pointer: coarse) and (max-width: 1024px)');
  function trackedFullscreen() { return document.fullscreenElement || document.webkitFullscreenElement; }
  function active() { return fallback || trackedFullscreen() === stage; }
  function setFallback(on) {
    fallback = on;
    stage.classList.toggle('studio-theater', on);
    document.body.classList.toggle('studio-locked', on);
  }
  function unlock() {
    if (!locked) return;
    locked = false;
    try { window.screen.orientation.unlock(); } catch (_) {}
  }
  function update() {
    var on = active();
    button.setAttribute('aria-pressed', String(on));
    fullLabel.textContent = on ? 'Chiqish' : 'To‘liq ekran';
    button.setAttribute('aria-label', on ? 'To‘liq ekrandan chiqish' : 'To‘liq ekranga o‘tish');
    if (hint) hint.hidden = !on || !handheld.matches || window.matchMedia('(orientation: landscape)').matches;
    if (!on) unlock();
  }
  function tryLandscape(cycle) {
    var o = window.screen && window.screen.orientation;
    if (!handheld.matches || !o || typeof o.lock !== 'function' || trackedFullscreen() !== stage) return;
    try {
      var job = o.lock('landscape');
      if (job && job.then) job.then(function () {
        if (cycle !== attempt || trackedFullscreen() !== stage) {
          try { o.unlock(); } catch (_) {}
          return;
        }
        locked = true;
        update();
      }, function () { update(); });
    } catch (_) {}
  }
  function exit() {
    attempt++;
    if (fallback) setFallback(false);
    else if (trackedFullscreen() === stage) {
      try {
        var close = document.exitFullscreen || document.webkitExitFullscreen;
        var result = close && close.call(document);
        if (result && result.catch) result.catch(update);
      } catch (_) {}
    }
    update();
    button.focus();
  }
  function enter() {
    if (pending || (trackedFullscreen() && trackedFullscreen() !== stage)) return;
    var cycle = ++attempt;
    var request = stage.requestFullscreen || stage.webkitRequestFullscreen;
    function failed() {
      pending = false;
      if (cycle !== attempt) return;
      setFallback(true);
      update();
    }
    if (!request) { failed(); return; }
    pending = true;
    try {
      var task = request.call(stage);
      if (task && task.then) task.then(function () {
        pending = false;
        if (cycle === attempt) { update(); tryLandscape(cycle); }
      }, failed);
      else window.setTimeout(function () {
        pending = false;
        if (cycle !== attempt) return;
        if (trackedFullscreen() !== stage) failed();
        else { update(); tryLandscape(cycle); }
      }, 240);
    } catch (_) { failed(); }
  }
  button.hidden = false;
  button.addEventListener('click', function () { if (active()) exit(); else enter(); });
  document.addEventListener('fullscreenchange', update);
  document.addEventListener('webkitfullscreenchange', update);
  document.addEventListener('keydown', function (e) {
    if (!fallback) return;
    if (e.key === 'Escape') { e.preventDefault(); exit(); return; }
    if (e.key !== 'Tab') return;
    var all = stage.querySelectorAll('button:not([disabled]), a[href], select:not([disabled]), input:not([disabled]), [tabindex="0"]');
    var visible = [];
    for (var i = 0; i < all.length; i++) if (all[i].getClientRects().length) visible.push(all[i]);
    if (!visible.length) return;
    var at = visible.indexOf(document.activeElement);
    if (at < 0 || (e.shiftKey && at === 0) || (!e.shiftKey && at === visible.length - 1)) {
      e.preventDefault();
      visible[e.shiftKey ? visible.length - 1 : 0].focus();
    }
  });
  window.addEventListener('resize', update);
  window.addEventListener('pagehide', function () { attempt++; unlock(); setFallback(false); });
  if (side) {
    side.open = !narrow.matches;
    var applySide = function (e) { side.open = !e.matches; };
    if (narrow.addEventListener) narrow.addEventListener('change', applySide);
    else if (narrow.addListener) narrow.addListener(applySide);
  }
  if (roster && rosterButton) {
    rosterButton.hidden = false;
    rosterButton.addEventListener('click', function () {
      var isHidden = !roster.hidden;
      roster.hidden = isHidden;
      rosterButton.setAttribute('aria-expanded', String(!isHidden));
      rosterButton.textContent = isHidden ? 'Tasmani ochish' : 'Tasmani yig‘ish';
    });
  }
  update();
}());
