(function () {
  'use strict';
  var script = document.querySelector('script[src*="ai-assistant.js"]');
  if (!script || !window.fetch) return;
  var endpoint = script.getAttribute('data-endpoint') || '/api/ai/assistant';
  var csrf = script.getAttribute('data-csrf') || '';

  // This same-origin request only obtains a public menu after checking staff access.
  fetch(endpoint + '/topics', { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } })
    .then(function (response) { return response.ok ? response.json() : null; })
    .then(function (data) {
      if (!data || !data.ok || !Array.isArray(data.topics) || !data.topics.length) return;
      showAssistant(data.topics);
    })
    .catch(function () {});

  function showAssistant(topics) {
    var pending = false;
    var launcher = document.createElement('button');
    launcher.type = 'button';
    launcher.className = 'ai-launcher';
    launcher.setAttribute('aria-label', 'HALLAYM AI yordamchini ochish');
    launcher.setAttribute('aria-expanded', 'false');
    launcher.setAttribute('aria-controls', 'hallaym-ai-public-panel');
    launcher.innerHTML = '<span class="ai-launcher-mark">✦</span><span>AI yordamchi</span>';

    var panel = document.createElement('section');
    panel.id = 'hallaym-ai-public-panel';
    panel.className = 'ai-panel is-hidden';
    panel.setAttribute('aria-label', 'HALLAYM AI yordamchi oynasi');
    panel.innerHTML =
      '<header class="ai-panel-head"><div><b>HALLAYM AI</b><small>Ochiq o‘quv namunalari</small></div><button type="button" class="ai-close" aria-label="Yopish">×</button></header>' +
      '<div class="ai-chat-log" id="ai-chat-log" aria-live="polite"><div class="ai-welcome">Tayyor mavzuni tanlang. Fayl, erkin matn va shaxsiy ma’lumot yuborish o‘chirilgan.</div></div>' +
      '<form class="ai-compose" id="ai-compose">' +
      '<div class="ai-mode-row"><label for="ai-topic">Mavzu</label><select id="ai-topic" required></select></div>' +
      '<label><input type="checkbox" id="ai-public-consent" required> 18 yoshga to‘lganman va tanlangan ochiq namuna Google Gemini’da ishlanishini tushunaman.</label>' +
      '<div class="ai-compose-bottom"><button type="submit" id="ai-send">Namuna olish ↑</button></div></form>' +
      '<div class="ai-privacy">Google’ga faqat tayyor mavzu matni yuboriladi. Haqiqiy jadval, eslatma, hisob ma’lumotlari va fayllar yuborilmaydi.</div>';
    document.body.appendChild(launcher);
    document.body.appendChild(panel);

    var closeButton = panel.querySelector('.ai-close');
    var form = panel.querySelector('#ai-compose');
    var select = panel.querySelector('#ai-topic');
    var consent = panel.querySelector('#ai-public-consent');
    var sendButton = panel.querySelector('#ai-send');
    var log = panel.querySelector('#ai-chat-log');
    topics.forEach(function (topic) {
      var option = document.createElement('option');
      option.value = topic.id;
      option.textContent = topic.label;
      select.appendChild(option);
    });

    function addMessage(role, message) {
      var item = document.createElement('div');
      item.className = 'ai-message ' + (role === 'user' ? 'ai-user' : 'ai-model');
      item.textContent = message;
      log.appendChild(item);
      log.scrollTop = log.scrollHeight;
    }

    function close() {
      panel.classList.add('is-hidden');
      launcher.setAttribute('aria-expanded', 'false');
      launcher.focus();
    }
    launcher.addEventListener('click', function () {
      if (!panel.classList.contains('is-hidden')) { close(); return; }
      panel.classList.remove('is-hidden');
      launcher.setAttribute('aria-expanded', 'true');
      select.focus();
    });
    closeButton.addEventListener('click', close);
    panel.addEventListener('keydown', function (event) { if (event.key === 'Escape') close(); });

    form.addEventListener('submit', function (event) {
      event.preventDefault();
      if (pending || !consent.checked || !select.value) return;
      var chosen = select.options[select.selectedIndex];
      var topic = select.value;
      addMessage('user', chosen.textContent);
      pending = true;
      sendButton.disabled = true;
      fetch(endpoint, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrf, Accept: 'application/json' },
        body: JSON.stringify({ topic: topic, confirmAdultPublicUse: true })
      }).then(function (response) {
        return response.json().then(function (data) {
          if (!response.ok || !data.ok) throw new Error(data.message || 'Javob olinmadi.');
          addMessage('model', String(data.answer || 'Javob olinmadi.'));
        });
      }).catch(function (error) {
        addMessage('model', String(error.message || 'Javob olinmadi.'));
      }).then(function () {
        pending = false;
        sendButton.disabled = false;
      });
    });
  }
}());
