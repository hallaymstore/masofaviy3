(function () {
  'use strict';
  var host = document.querySelector('[data-lecture-voice-controls]');
  if (!host) return;
  var sources = Array.prototype.slice.call(document.querySelectorAll('[data-lecture-voice-source]'));
  if (!sources.length) return;

  var engine = window.speechSynthesis;
  var player = new Audio();
  var generation = 0;
  var objectUrl = '';
  var request = null;
  var clearCallbacks = null;
  var activeMode = '';
  var paused = false;
  var availableServer = [];
  var localVoices = [];
  var api = host.getAttribute('data-lecture-voice-api') || '';
  var csrf = host.getAttribute('data-lecture-voice-csrf') || '';
  if (api.charAt(0) !== '/' || api.slice(0, 2) === '//') api = '';

  function element(tag, content, parent) {
    var node = document.createElement(tag);
    if (content) node.textContent = content;
    (parent || host).appendChild(node);
    return node;
  }
  function button(content) {
    var b = element('button', content);
    b.type = 'button';
    b.className = 'btn btn-sm';
    return b;
  }
  function addOption(select, value, title) {
    var option = element('option', title, select);
    option.value = value;
  }
  function label(content) {
    var l = element('label', content);
    l.className = 'field';
    return l;
  }
  function status(content) { message.textContent = content; }

  element('h3', 'O‘zbekcha ovozli o‘qish');
  var voice = element('select', null, label('Ovoz'));
  var section = element('select', null, label('Bo‘lim'));
  addOption(section, 'all', 'Hammasi');
  sources.forEach(function (source, index) {
    addOption(section, String(index), source.getAttribute('data-lecture-voice-title') || ('Bo‘lim ' + (index + 1)));
  });
  var play = button('O‘qish');
  var pause = button('Pauza');
  var stop = button('To‘xtatish');
  pause.disabled = true;
  stop.disabled = true;
  var message = element('p', 'Mavjud o‘zbekcha ovozlar tekshirilmoqda…');
  message.className = 'section-sub';
  message.setAttribute('role', 'status');
  message.setAttribute('aria-live', 'polite');

  function refreshVoices() {
    var previous = voice.value;
    while (voice.firstChild) voice.removeChild(voice.firstChild);
    localVoices = engine && typeof engine.getVoices === 'function' ? engine.getVoices().filter(function (v) {
      return v.localService === true && /^uz(?:[-_]|$)/i.test(v.lang);
    }) : [];
    availableServer.forEach(function (v) { addOption(voice, v.id, v.name); });
    localVoices.forEach(function (v, i) { addOption(voice, 'device:' + i, v.name + ' (qurilma)'); });
    if (Array.prototype.some.call(voice.options, function (v) { return v.value === previous; })) voice.value = previous;
    if (!voice.options.length) addOption(voice, '', 'Tasdiqlangan o‘zbekcha ovoz yo‘q');
    voice.disabled = !voice.value;
    play.disabled = !voice.value;
    if (!activeMode) status(voice.value ? 'Ovoz va bo‘limni tanlang.' : 'Bu qurilmada mahalliy o‘zbekcha ovoz topilmadi. Universitet serverida ovoz xizmati sozlanishi kerak.');
  }
  refreshVoices();
  if (engine && engine.addEventListener) engine.addEventListener('voiceschanged', refreshVoices);
  if (api && csrf && window.fetch && window.URL && URL.createObjectURL) {
    fetch(api, { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(function (r) { if (r.ok) return r.json(); })
      .then(function (data) {
        if (!data || !Array.isArray(data.voices)) return;
        availableServer = data.voices.filter(function (v) { return v.id === 'ovozai-v1' && typeof v.name === 'string'; });
        refreshVoices();
      }).catch(function () {});
  }
  function chunks(text) {
    var words = text.trim().split(/\s+/);
    var result = [], current = '';
    words.forEach(function (word) {
      if (!word) return;
      var parts = word.match(/[\s\S]{1,200}/g) || [];
      parts.forEach(function (part) {
        if (current && current.length + part.length + 1 > 200) { result.push(current); current = ''; }
        current += (current ? ' ' : '') + part;
        if (/[.!?…]$/.test(part) && current.length >= 25) { result.push(current); current = ''; }
      });
    });
    if (current) result.push(current);
    return result.filter(function (item) { return /[0-9a-z\u0400-\u04ff]/i.test(item); });
  }
  function sourceText(node) {
    return typeof node.value === 'string' ? node.value : (node.innerText || node.textContent || '');
  }
  function clearPlayback(nextStatus) {
    generation++;
    if (request) { request.abort(); request = null; }
    if (clearCallbacks) { clearCallbacks(); clearCallbacks = null; }
    if (engine && activeMode === 'device') engine.cancel();
    player.pause();
    player.removeAttribute('src');
    if (objectUrl) { URL.revokeObjectURL(objectUrl); objectUrl = ''; }
    activeMode = '';
    paused = false;
    pause.textContent = 'Pauza';
    pause.disabled = true;
    stop.disabled = true;
    if (nextStatus) status(nextStatus);
  }
  function deviceSegment(text, deviceVoice) {
    return new Promise(function (resolve, reject) {
      var u = new SpeechSynthesisUtterance(text);
      u.voice = deviceVoice;
      u.lang = deviceVoice.lang;
      u.onend = resolve;
      u.onerror = function () { reject(new Error('device')); };
      clearCallbacks = function () {
        u.onend = null;
        u.onerror = null;
        resolve();
      };
      engine.speak(u);
    });
  }
  function serverSegment(text, id) {
    request = window.AbortController ? new AbortController() : null;
    return fetch(api, { method: 'POST', credentials: 'same-origin', signal: request ? request.signal : undefined,
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf, Accept: 'audio/wav' },
      body: JSON.stringify({ voice: 'ovozai-v1', text: text })
    }).then(function (r) {
      if (!r.ok || !/^audio\/wav\b/.test(r.headers.get('Content-Type') || '')) throw new Error(r.status === 429 ? 'busy' : 'server');
      return r.blob();
    }).then(function (audio) {
      if (generation !== id) return;
      request = null;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = URL.createObjectURL(audio);
      player.src = objectUrl;
      return new Promise(function (resolve, reject) {
        player.onended = resolve;
        player.onerror = function () { reject(new Error('audio')); };
        clearCallbacks = function () { player.onended = null; player.onerror = null; resolve(); };
        if (paused) return;
        var playback = player.play();
        if (playback && playback.catch) playback.catch(function () {
          if (generation !== id) return;
          paused = true;
          pause.textContent = 'Davom ettirish';
          status('Ovozni boshlash uchun “Davom ettirish”ni bosing.');
        });
      });
    });
  }
  play.addEventListener('click', function () {
    var selected = voice.value;
    if (!selected) return;
    clearPlayback();
    var id = generation;
    var mode = selected.indexOf('device:') === 0 ? 'device' : 'server';
    var device = mode === 'device' ? localVoices[Number(selected.slice(7))] : null;
    if (mode === 'device' && (!device || typeof window.SpeechSynthesisUtterance !== 'function')) {
      status('Qurilma ovozi ishlamadi. Boshqa mavjud o‘zbekcha ovozni tanlang.');
      return;
    }
    var selectedSources = section.value === 'all' ? sources : [sources[Number(section.value)]];
    var queue = [];
    selectedSources.forEach(function (source) {
      if (source) Array.prototype.push.apply(queue, chunks(sourceText(source)));
    });
    if (!queue.length) { status('Bu bo‘limda o‘qish uchun matn yo‘q.'); return; }
    activeMode = mode;
    pause.disabled = false;
    stop.disabled = false;
    function next(index) {
      if (id !== generation) return;
      if (index >= queue.length) { clearPlayback('O‘qish yakunlandi.'); return; }
      status('O‘qilmoqda: ' + (index + 1) + ' / ' + queue.length);
      var job = mode === 'device' ? deviceSegment(queue[index], device) : serverSegment(queue[index], id);
      job.then(function () {
        if (id !== generation) return;
        clearCallbacks = null;
        next(index + 1);
      }).catch(function (error) {
        if (id !== generation) return;
        clearPlayback(error.message === 'busy' ? 'Ovoz xizmati band. Birozdan keyin qayta urinib ko‘ring.' :
          'O‘qish to‘xtadi. Ovoz hozir ishlamayapti; mavjud boshqa o‘zbekcha ovozni tanlashingiz mumkin.');
      });
    }
    next(0);
  });
  pause.addEventListener('click', function () {
    if (!activeMode) return;
    paused = !paused;
    pause.textContent = paused ? 'Davom ettirish' : 'Pauza';
    if (activeMode === 'device') { if (paused) engine.pause(); else engine.resume(); }
    else if (paused) player.pause();
    else if (objectUrl && player.getAttribute('src')) {
      var resumed = player.play();
      if (resumed && resumed.catch) resumed.catch(function () {
        if (!activeMode) return;
        paused = true;
        pause.textContent = 'Davom ettirish';
      });
    }
    if (paused) status('O‘qish pauzada.');
  });
  stop.addEventListener('click', function () { clearPlayback('O‘qish to‘xtatildi.'); });
  voice.addEventListener('change', function () { if (activeMode) clearPlayback('Ovoz almashtirildi.'); });
  section.addEventListener('change', function () { if (activeMode) clearPlayback('Bo‘lim almashtirildi.'); });
  window.addEventListener('pagehide', function () { clearPlayback(); });
})();
