(function () {
  'use strict';
  var form = document.getElementById('camera-create-form');
  if (form) {
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      var button = document.getElementById('camera-create-submit');
      var status = document.getElementById('camera-create-status');
      var data = new FormData(form);
      var schedules = Array.prototype.map.call(form.querySelector('[name="scheduleIds"]').selectedOptions, function (option) {
        return Number(option.value);
      }).filter(function (value) { return Number.isSafeInteger(value) && value > 0; });
      var payload = {
        code: String(data.get('code') || '').trim(),
        name: String(data.get('name') || '').trim(),
        building: String(data.get('building') || '').trim(),
        room: String(data.get('room') || '').trim(),
        streamType: String(data.get('streamType') || 'hls'),
        streamUrl: String(data.get('streamUrl') || '').trim(),
        scheduleIds: schedules,
        notes: String(data.get('notes') || '').trim()
      };
      if (!schedules.length) {
        status.textContent = 'Kamida bitta faol dars jadvalini tanlang.';
        return;
      }
      button.disabled = true;
      button.textContent = 'Saqlanmoqda...';
      status.textContent = 'Kamera sozlamalari saqlanmoqda.';
      fetch(form.dataset.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': form.dataset.csrf || '' },
        credentials: 'same-origin',
        body: JSON.stringify(payload)
      }).then(function (response) {
        return response.json().then(function (result) {
          if (!response.ok || !result.ok) throw new Error(result.message || 'Kamera saqlanmadi.');
          return result;
        });
      }).then(function (result) {
        status.textContent = result.message || 'Kamera saqlandi.';
        status.classList.add('is-success');
        window.location.reload();
      }).catch(function (error) {
        status.textContent = error && error.message ? error.message : 'Kamera saqlanmadi.';
        status.classList.add('is-error');
        button.disabled = false;
        button.textContent = 'Kamerani saqlash';
      });
    });

    document.querySelectorAll('[data-camera-disable]').forEach(function (button) {
      button.addEventListener('click', function () {
        var id = button.getAttribute('data-camera-disable');
        if (!id || !window.confirm('Ushbu kamerani vaqtincha o‘chirishni tasdiqlaysizmi?')) return;
        button.disabled = true;
        fetch(form.dataset.endpoint + '/' + encodeURIComponent(id) + '/disable', {
          method: 'POST',
          headers: { 'X-CSRF-Token': form.dataset.csrf || '' },
          credentials: 'same-origin'
        }).then(function (response) {
          return response.json().then(function (result) {
            if (!response.ok || !result.ok) throw new Error(result.message || 'Kamerani o‘chirib bo‘lmadi.');
            return result;
          });
        }).then(function () {
          window.location.reload();
        }).catch(function (error) {
          window.alert(error && error.message ? error.message : 'Kamerani o‘chirib bo‘lmadi.');
          button.disabled = false;
        });
      });
    });
  }

  document.querySelectorAll('video.camera-video').forEach(function (video) {
    var supported = video.canPlayType('application/vnd.apple.mpegurl') || video.canPlayType('application/x-mpegURL');
    if (!supported) {
      var note = document.createElement('p');
      note.className = 'camera-playback-note';
      note.textContent = 'Ushbu brauzer HLS oqimini bevosita qo‘llamasligi mumkin. Android/desktop uchun kamera manbasini WebRTC player sifatida sozlang.';
      video.parentNode.insertBefore(note, video.nextSibling);
    }
  });
})();