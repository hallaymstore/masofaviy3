/* ES5 Legacy Compatibility Helper for Android 4.1+ / Old Browsers */
(function () {
  function byId(id) {
    return document.getElementById(id);
  }

  function refreshSnapshot() {
    var img = byId('legacySnapshotImg');
    if (!img) return;
    var baseSrc = img.getAttribute('data-src');
    if (!baseSrc) return;
    img.src = baseSrc + (baseSrc.indexOf('?') >= 0 ? '&' : '?') + 't=' + new Date().getTime();
  }

  function pollLegacyRoom() {
    var box = byId('legacyRoomRoot');
    if (!box || !window.XMLHttpRequest) return;
    var apiUrl = box.getAttribute('data-poll-url');
    if (!apiUrl) return;
    var xhr = new XMLHttpRequest();
    xhr.open('GET', apiUrl, true);
    xhr.onreadystatechange = function () {
      if (xhr.readyState === 4 && xhr.status === 200) {
        try {
          var res = JSON.parse(xhr.responseText);
          if (res && res.hasSnapshot) {
            refreshSnapshot();
          }
          var chatEl = byId('legacyChatLog');
          if (chatEl && res && res.messages) {
            var html = '';
            for (var i = 0; i < res.messages.length; i++) {
              var m = res.messages[i];
              html += '<div style="margin-bottom:4px"><b>' +
                String(m.sender_name || '').replace(/</g, '&lt;') +
                ':</b> ' +
                String(m.body || '').replace(/</g, '&lt;') +
                '</div>';
            }
            chatEl.innerHTML = html || '<small>Hozircha xabarlar yo‘q.</small>';
          }
        } catch (e) {}
      }
    };
    xhr.send();
  }

  var btn = byId('legacyRefreshBtn');
  if (btn) {
    btn.onclick = function () {
      pollLegacyRoom();
      return false;
    };
  }

  if (byId('legacyRoomRoot')) {
    setInterval(pollLegacyRoom, 6000);
  }
})();
