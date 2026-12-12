(function () {
  var hub = document.getElementById('liveHub');
  if (!hub) return;
  var ms = Number(hub.getAttribute('data-refresh-after'));
  if (!isFinite(ms) || ms < 0) return;
  function refresh() {
    if (document.hidden) {
      function onShow() {
        if (!document.hidden) {
          document.removeEventListener('visibilitychange', onShow);
          window.setTimeout(refresh, 250 + Math.floor(Math.random() * 3500));
        }
      }
      document.addEventListener('visibilitychange', onShow);
      return;
    }
    if (document.activeElement && /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement.tagName)) {
      window.setTimeout(refresh, 15 * 1000);
      return;
    }
    window.location.reload();
  }
  window.setTimeout(refresh, ms + 350 + Math.floor(Math.random() * 5000));
})();
