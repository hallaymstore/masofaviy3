(function () {
  'use strict';
  var script = document.querySelector('script[src*="ai-assistant.js"]');
  if (!script) return;
  var endpoint = script.getAttribute('data-endpoint') || '/api/ai/assistant';
  var csrf = script.getAttribute('data-csrf') || '';
  var history = [];
  var pending = false;

  var launcher = document.createElement('button');
  launcher.type = 'button';
  launcher.className = 'ai-launcher';
  launcher.setAttribute('aria-label', 'HALLAYM AI yordamchini ochish');
  launcher.innerHTML = '<span class="ai-launcher-mark">✦</span><span>AI yordamchi</span>';

  var panel = document.createElement('section');
  panel.className = 'ai-panel is-hidden';
  panel.setAttribute('aria-label', 'HALLAYM AI yordamchi oynasi');
  panel.innerHTML =
    '<header class="ai-panel-head"><div><b>HALLAYM AI</b><small>Universitet yordamchisi</small></div><button type="button" class="ai-close" aria-label="Yopish">×</button></header>' +
    '<div class="ai-mode-row"><label for="ai-mode">Vazifa turi</label><select id="ai-mode"><option value="general">Umumiy yordam</option><option value="schedule">Dars jadvalini tahlil qilish</option><option value="reminder">Vazifa / eslatma tayyorlash</option><option value="admin">Dekanat / rektorat vazifasi</option></select></div>' +
    '<div class="ai-chat-log" id="ai-chat-log"><div class="ai-welcome">Assalomu alaykum! Savol bering yoki PDF, Word, Excel, CSV yoxud rasm biriktirib tahlil qildiring.</div></div>' +
    '<form class="ai-compose" id="ai-compose"><textarea id="ai-message" rows="2" maxlength="6000" placeholder="Savolingizni yozing..." aria-label="AI yordamchiga xabar"></textarea>' +
    '<div class="ai-compose-bottom"><label class="ai-file-label">＋ Fayl<input id="ai-file" type="file" accept=".pdf,.docx,.xlsx,.csv,.txt,.png,.jpg,.jpeg,.webp" hidden></label><span class="ai-file-name" id="ai-file-name">8 MB gacha</span><button type="submit" id="ai-send">Yuborish ↑</button></div></form>' +
    '<div class="ai-privacy">Fayl tahlili Google Gemini API orqali amalga oshadi. Maxfiy ma’lumotlarni yuborishdan oldin tekshiring.</div>';
  document.body.appendChild(launcher);
  document.body.appendChild(panel);

  var closeButton = panel.querySelector('.ai-close');
  var form = panel.querySelector('#ai-compose');
  var input = panel.querySelector('#ai-message');
  var fileInput = panel.querySelector('#ai-file');
  var fileName = panel.querySelector('#ai-file-name');
  var sendButton = panel.querySelector('#ai-send');
  var log = panel.querySelector('#ai-chat-log');

  function scrollLog() { log.scrollTop = log.scrollHeight; }
  function addMessage(role, text) {
    var item = document.createElement('div');
    item.className = 'ai-message ' + (role === 'user' ? 'ai-user' : 'ai-model');
    item.textContent = text;
    log.appendChild(item);
    scrollLog();
  }
  function renderScheduleProposal(proposal) {
    if (!proposal || !Array.isArray(proposal.rows)) return;
    var card = document.createElement('section');
    card.className = 'ai-proposal';
    var heading = document.createElement('b');
    heading.textContent = 'Dars jadvali bo‘yicha taklif · ' + proposal.rows.length + ' ta qator';
    card.appendChild(heading);
    var intro = document.createElement('p');
    intro.textContent = 'Quyidagi ma’lumotlarni tekshiring. Tasdiqlashdan oldin jadval ma’lumotlar bazasiga yozilmaydi.';
    card.appendChild(intro);
    var tableWrap = document.createElement('div');
    tableWrap.className = 'ai-proposal-table-wrap';
    var table = document.createElement('table');
    var head = document.createElement('thead');
    var headerRow = document.createElement('tr');
    ['Kun / vaqt', 'Guruh', 'Fan', 'O‘qituvchi', 'Xona'].forEach(function (label) {
      var th = document.createElement('th'); th.textContent = label; headerRow.appendChild(th);
    });
    head.appendChild(headerRow); table.appendChild(head);
    var body = document.createElement('tbody');
    var dayNames = ['','Dushanba','Seshanba','Chorshanba','Payshanba','Juma','Shanba','Yakshanba'];
    proposal.rows.slice(0, 100).forEach(function (row) {
      var tr = document.createElement('tr');
      [
        (dayNames[Number(row.weekday)] || 'Kun?') + ' · ' + String(row.startTime || '') + '–' + String(row.endTime || ''),
        row.groupName, row.subjectName, row.teacherName, row.room || '—'
      ].forEach(function (value) {
        var td = document.createElement('td'); td.textContent = String(value || '—'); tr.appendChild(td);
      });
      body.appendChild(tr);
    });
    table.appendChild(body); tableWrap.appendChild(table); card.appendChild(tableWrap);
    if (proposal.rows.length > 100) {
      var more = document.createElement('small');
      more.textContent = 'Jadvalda yana ' + (proposal.rows.length - 100) + ' ta qator bor. Tasdiqlash barcha qatorlarga taalluqli.';
      card.appendChild(more);
    }
    if (Array.isArray(proposal.issues) && proposal.issues.length) {
      var issueTitle = document.createElement('b'); issueTitle.className = 'ai-proposal-issues-title'; issueTitle.textContent = 'Aniqlashtirish va ogohlantirishlar';
      card.appendChild(issueTitle);
      var issueList = document.createElement('ul');
      proposal.issues.slice(0, 30).forEach(function (issue) {
        var li = document.createElement('li'); li.textContent = String(issue); issueList.appendChild(li);
      });
      card.appendChild(issueList);
    }
    var approve = document.createElement('button');
    approve.type = 'button';
    approve.className = 'ai-proposal-approve';
    approve.textContent = '✓ Jadvalni tasdiqlab joylashtirish (' + proposal.rows.length + ')';
    var status = document.createElement('div');
    status.className = 'ai-proposal-status';
    status.setAttribute('aria-live', 'polite');
    approve.addEventListener('click', function () {
      if (approve.disabled) return;
      if (!window.confirm(proposal.rows.length + ' ta jadval qatorini bazaga joylashtirishni tasdiqlaysizmi? Avval mavjud jadval bilan to‘qnashuvlar tekshiriladi.')) return;
      approve.disabled = true;
      approve.textContent = 'Tekshirilmoqda...';
      status.textContent = 'Jadval to‘qnashuvlari tekshirilmoqda.';
      fetch(endpoint + '/apply-schedule', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
        credentials: 'same-origin',
        body: JSON.stringify({ rows: proposal.rows })
      }).then(function (response) {
        return response.json().then(function (data) {
          if (!response.ok || !data.ok) throw new Error(data.message || 'Jadval joylashtirilmadi.');
          return data;
        });
      }).then(function (data) {
        status.textContent = data.message || (data.imported + ' ta qator joylashtirildi.');
        status.classList.add('is-success');
        approve.textContent = '✓ Joylashtirildi';
      }).catch(function (error) {
        status.textContent = error && error.message ? error.message : 'Jadvalni joylashtirishda xatolik.';
        status.classList.add('is-error');
        approve.disabled = false;
        approve.textContent = 'Qayta tekshirish / tasdiqlash';
      });
    });
    card.appendChild(approve); card.appendChild(status);
    log.appendChild(card);
    scrollLog();
  }

  function renderReminderProposal(proposal) {
    if (!proposal) return;
    var card = document.createElement('section');
    card.className = 'ai-proposal ai-reminder-proposal';
    var heading = document.createElement('b');
    heading.textContent = 'Vazifa / eslatma loyihasi';
    card.appendChild(heading);
    var title = document.createElement('h4');
    title.textContent = String(proposal.title || 'Sarlavha belgilanmagan');
    card.appendChild(title);
    var body = document.createElement('p');
    body.textContent = String(proposal.body || '');
    card.appendChild(body);
    var meta = document.createElement('small');
    meta.textContent = 'Muddat: ' + (proposal.dueAt ? String(proposal.dueAt) : 'Belgilanmagan') +
      ' · Muhimlik: ' + String(proposal.priority || 'normal');
    card.appendChild(meta);
    var audience = document.createElement('p');
    audience.textContent = 'Guruhlar: ' + ((proposal.groupNames || []).join(', ') || 'Tanlanmagan') +
      ' · Rollar: ' + ((proposal.roles || []).join(', ') || 'Tanlanmagan');
    card.appendChild(audience);
    if (Array.isArray(proposal.issues) && proposal.issues.length) {
      var list = document.createElement('ul');
      proposal.issues.slice(0, 20).forEach(function (issue) {
        var li = document.createElement('li'); li.textContent = String(issue); list.appendChild(li);
      });
      card.appendChild(list);
    }
    var hasAudience = (proposal.groupIds || []).length > 0 || (proposal.roles || []).length > 0;
    if (!hasAudience) {
      var notice = document.createElement('div');
      notice.className = 'ai-proposal-status is-error';
      notice.textContent = 'Qabul qiluvchilar aniqlanmagan. Guruh yoki rolni xabarda aniq ko‘rsating va qayta tahlil qiling.';
      card.appendChild(notice);
      log.appendChild(card);
      scrollLog();
      return;
    }
    var approve = document.createElement('button');
    approve.type = 'button';
    approve.className = 'ai-proposal-approve';
    approve.textContent = '✓ Tasdiqlab ' + ((proposal.groupIds || []).length + (proposal.roles || []).length) + ' ta auditoriyaga yuborish';
    var status = document.createElement('div');
    status.className = 'ai-proposal-status';
    status.setAttribute('aria-live', 'polite');
    approve.addEventListener('click', function () {
      if (approve.disabled) return;
      var audienceText = ((proposal.groupNames || []).join(', ') || '') + ' ' + ((proposal.roles || []).join(', ') || '');
      if (!window.confirm('Ushbu vazifani quyidagi auditoriyaga yuborishni tasdiqlaysizmi?\n' + audienceText)) return;
      approve.disabled = true;
      approve.textContent = 'Yuborilmoqda...';
      status.textContent = 'Qabul qiluvchilar tekshirilmoqda va kabinet bildirishnomalari yaratilmoqda.';
      fetch(endpoint + '/apply-reminder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
        credentials: 'same-origin',
        body: JSON.stringify(proposal)
      }).then(function (response) {
        return response.json().then(function (data) {
          if (!response.ok || !data.ok) throw new Error(data.message || 'Vazifa tarqatilmadi.');
          return data;
        });
      }).then(function (data) {
        status.textContent = data.message || 'Vazifa yuborildi.';
        status.classList.add('is-success');
        approve.textContent = '✓ Yuborildi';
      }).catch(function (error) {
        status.textContent = error && error.message ? error.message : 'Vazifa tarqatilmadi.';
        status.classList.add('is-error');
        approve.disabled = false;
        approve.textContent = 'Qayta tekshirish / tasdiqlash';
      });
    });
    card.appendChild(approve);
    card.appendChild(status);
    log.appendChild(card);
    scrollLog();
  }

  function setOpen(open) {
    panel.classList.toggle('is-hidden', !open);
    launcher.classList.toggle('is-hidden', open);
    if (open) input.focus();
  }
  launcher.addEventListener('click', function () { setOpen(true); });
  closeButton.addEventListener('click', function () { setOpen(false); });
  fileInput.addEventListener('change', function () {
    var file = fileInput.files && fileInput.files[0];
    fileName.textContent = file ? file.name + ' · ' + Math.ceil(file.size / 1024) + ' KB' : '8 MB gacha';
  });

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    if (pending) return;
    var message = String(input.value || '').trim();
    var file = fileInput.files && fileInput.files[0];
    if (!message && !file) return;
    if (file && file.size > 8 * 1024 * 1024) {
      addMessage('model', 'Fayl hajmi 8 MB dan oshmasligi kerak.');
      return;
    }
    pending = true;
    sendButton.disabled = true;
    sendButton.textContent = 'Tahlil...';
    if (message) addMessage('user', message);
    if (file) addMessage('user', 'Biriktirilgan fayl: ' + file.name);
    var formData = new FormData();
    formData.append('message', message);
    formData.append('mode', panel.querySelector('#ai-mode').value);
    formData.append('history', JSON.stringify(history.slice(-8)));
    if (file) formData.append('file', file, file.name);
    fetch(endpoint, {
      method: 'POST',
      headers: { 'X-CSRF-Token': csrf },
      body: formData,
      credentials: 'same-origin'
    }).then(function (response) {
      return response.json().then(function (data) {
        if (!response.ok || !data.ok) throw new Error(data.message || 'AI so‘rovini bajarib bo‘lmadi');
        return data;
      });
    }).then(function (data) {
      var answer = String(data.answer || 'Javob qaytmadi.');
      addMessage('model', answer);
      if (data.scheduleProposal) renderScheduleProposal(data.scheduleProposal);
      if (data.reminderProposal) renderReminderProposal(data.reminderProposal);
      if (message) history.push({ role: 'user', text: message });
      if (file) history.push({ role: 'user', text: 'Fayl tahlili: ' + file.name });
      history.push({ role: 'model', text: answer.slice(0, 5000) });
      history = history.slice(-8);
      input.value = '';
      fileInput.value = '';
      fileName.textContent = '8 MB gacha';
    }).catch(function (error) {
      addMessage('model', error && error.message ? error.message : 'Ulanishda xatolik yuz berdi.');
    }).then(function () {
      pending = false;
      sendButton.disabled = false;
      sendButton.textContent = 'Yuborish ↑';
      input.focus();
    });
  });

  input.addEventListener('keydown', function (event) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    }
  });
})();