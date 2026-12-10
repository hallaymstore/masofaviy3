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

  var script = document.currentScript;
  var bp = script.dataset.base || '';
  var loading;
  function loadHls() {
    if (!loading) loading = new Promise(function (resolve, reject) {
      var tag = document.createElement('script');
      tag.src = bp + '/public/vendor/hls.light.min.js';
      tag.onload = resolve;
      tag.onerror = reject;
      document.head.appendChild(tag);
    });
    return loading;
  }

  document.querySelectorAll('.camera-card').forEach(function (card) {
    var video = card.querySelector('video');
    var button = card.querySelector('[data-embed]');
    var status = card.querySelector('.camera-status');
    var timer, frame, player, lastPosition, expired = false;
    function closeStream() {
      if (expired) return;
      expired = true;
      clearInterval(timer);
      if (player) player.destroy();
      if (video) { video.pause(); video.removeAttribute('src'); video.load(); video.remove(); }
      if (frame) frame.remove();
      if (button) button.remove();
      status.textContent = 'Ulanish yakunlandi. Jadvalni yangilang.';
    }
    function report(stopped) {
      if (expired || !card.dataset.schedule) return;
      fetch(bp + '/api/classroom-viewing', {
        method:'POST', credentials:'same-origin', keepalive:stopped,
        headers:{ 'Content-Type':'application/json', 'X-CSRF-Token':script.dataset.csrf },
        body:JSON.stringify({ camera:Number(card.dataset.camera), schedule:Number(card.dataset.schedule), stopped:stopped })
      }).then(function (res) {
        if (res.status === 403 || res.status === 401 || res.redirected) return closeStream();
        if (!res.ok) throw Error();
        return res.json();
      }).then(function (data) {
        if (!data || expired) return;
        status.textContent = (video ? 'Ko‘rish' : 'Pleyer ochiq turgan vaqt') + ' · ' +
          Math.floor(Number(video ? data.played_seconds : data.embed_open_seconds) / 60) + ' daqiqa';
      }).catch(function () { status.textContent = 'Ko‘rish vaqti qayd etilmadi. Ulanishni tekshiring.'; });
    }
    function stop() {
      if (!timer) return;
      clearInterval(timer);
      timer = null;
      report(true);
    }
    function start() {
      if (expired || timer || !card.dataset.schedule || document.hidden) return;
      if (video) lastPosition = video.currentTime;
      report(false);
      timer = setInterval(function () {
        if (video && (video.paused || video.currentTime === lastPosition)) return stop();
        if (video) lastPosition = video.currentTime;
        report(false);
      }, 15000);
    }
    if (card.dataset.schedule) {
      setTimeout(closeStream, Math.max(0, Number(card.dataset.remaining)) * 1000);
      window.addEventListener('pagehide', stop);
      document.addEventListener('visibilitychange', function () {
        if (document.hidden) stop();
        else if (frame || (video && !video.paused && video.readyState >= 3)) start();
      });
    }
    if (button) button.onclick = function () {
      if (frame) {
        stop(); frame.remove(); frame = null;
        button.textContent = 'Oqimni ochish';
        return;
      }
      frame = document.createElement('iframe');
      frame.className = 'camera-embed';
      frame.title = 'Auditoriya';
      frame.referrerPolicy = 'no-referrer';
      frame.allowFullscreen = true;
      frame.setAttribute('sandbox','allow-scripts allow-same-origin allow-presentation');
      frame.src = button.dataset.embed;
      frame.onload = start;
      button.after(frame);
      button.textContent = 'Oqimni yopish';
    };
    if (!video) return;
    video.addEventListener('playing', start);
    ['pause','waiting','ended','seeking','error'].forEach(function (name) { video.addEventListener(name, stop); });
    var play = document.createElement('button');
    play.className = 'btn btn-teal';
    play.textContent = '▶ Tomosha qilish';
    video.hidden = true;
    video.before(play);
    play.onclick = function () {
      play.disabled = true;
      function failed() {
        if (expired) return;
        if (player) { player.destroy(); player = null; }
        stop();
        video.hidden = true;
        play.hidden = play.disabled = false;
        status.textContent = 'Oqimni ochib bo‘lmadi. Qayta urinib ko‘ring.';
      }
      function open() {
        play.hidden = true;
        video.hidden = false;
        status.textContent = '';
        video.play().catch(function () { if (!expired) status.textContent = 'Pleyerdagi ▶ tugmasini bosing.'; });
      }
      if (video.canPlayType('application/vnd.apple.mpegurl')) {
        video.onerror = failed;
        video.src = video.dataset.url;
        open();
      } else loadHls().then(function () {
        if (expired) return;
        if (!window.Hls.isSupported()) return failed();
        player = new window.Hls({ enableWorker:false, maxBufferLength:12 });
        player.on(window.Hls.Events.ERROR, function (_, e) { if (e.fatal) failed(); });
        player.on(window.Hls.Events.MANIFEST_PARSED, open);
        player.loadSource(video.dataset.url);
        player.attachMedia(video);
      }).catch(failed);
    };
  });
})();
