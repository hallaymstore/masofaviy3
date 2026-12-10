(function () {
  'use strict';
  var script = document.getElementById('v3-session-page');
  if (!script || !window.addEventListener) return;
  var url = script.getAttribute('data-check');
  var contextKey = script.getAttribute('data-key');
  if (!url || !contextKey) return;
  var check = 0;
  var notice = null;

  function suspended() {
    if (document.body) document.body.style.visibility = 'hidden';
  }
  function showError() {
    if (notice) return;
    notice = document.createElement('p');
    notice.style.cssText = 'position:fixed;top:12px;left:12px;right:12px;z-index:10000;padding:12px;background:#fff;color:#0b1834';
    notice.appendChild(document.createTextNode('Hisobni qayta tekshirib bo‘lmadi. '));
    var retry = document.createElement('button');
    retry.type = 'button';
    retry.appendChild(document.createTextNode('Qayta tekshirish'));
    retry.addEventListener('click', validate);
    notice.appendChild(retry);
    document.documentElement.appendChild(notice);
  }
  function validate() {
    if (document.hidden) return;
    suspended();
    if (notice && notice.parentNode) { notice.parentNode.removeChild(notice); notice = null; }
    var current = ++check;
    try {
      var xhr = new XMLHttpRequest();
      xhr.open('GET', url, true);
      xhr.setRequestHeader('X-V3-Page-Context', contextKey);
      xhr.timeout = 6500;
      xhr.onreadystatechange = function () {
        if (xhr.readyState !== 4 || current !== check || document.hidden) return;
        if (xhr.status === 204) {
          document.body.style.visibility = '';
        } else if (xhr.status === 401 || xhr.status === 403 || xhr.status === 409) {
          window.location.reload();
        } else {
          showError();
        }
      };
      xhr.onerror = function () { if (current === check && !document.hidden) showError(); };
      xhr.ontimeout = xhr.onerror;
      xhr.send();
    } catch (_) {
      showError();
    }
  }
  window.addEventListener('pagehide', function () { check++; suspended(); });
  window.addEventListener('pageshow', function (event) { if (event.persisted) validate(); });
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { check++; suspended(); }
    else validate();
  });
}());
