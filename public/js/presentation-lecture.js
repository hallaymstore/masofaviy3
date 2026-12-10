(function () {
  'use strict';
  var editor = document.querySelector('[data-lecture-editor]');
  if (!editor) return;
  var root = editor.querySelector('[data-lecture-sections]');
  var add = editor.querySelector('[data-lecture-add]');
  var count = function () { return root.querySelectorAll('fieldset').length; };
  var refresh = function () { add.disabled = count() >= 12; };
  function make(parent, tag, caption) {
    var element = document.createElement(tag);
    if (caption) element.textContent = caption;
    parent.appendChild(element);
    return element;
  }
  function newSection(title, narration) {
    if (count() >= 12) return;
    var block = make(root, 'fieldset');
    make(block, 'legend', (count()) + '-bo‘lim');
    var heads = make(block, 'label', 'Bo‘lim sarlavhasi ');
    var head = make(heads, 'input');
    head.name = 'sectionTitle'; head.maxLength = 110; head.value = title || ''; head.required = true;
    var body = make(block, 'label', 'Ma’ruza matni va o‘qish ssenariysi ');
    var area = make(body, 'textarea');
    area.name = 'narration'; area.rows = 7; area.maxLength = 12000; area.value = narration || ''; area.required = true;
    area.setAttribute('data-lecture-voice-source', '');
    area.setAttribute('data-lecture-voice-title', head.value);
    var remove = make(block, 'button', 'Bo‘limni olib tashlash');
    remove.type = 'button';
    remove.addEventListener('click', function () { if (count() > 1) { root.removeChild(block); refresh(); } });
    refresh();
  }
  root.addEventListener('input', function (event) {
    if (event.target.name !== 'sectionTitle') return;
    var block = event.target.closest('fieldset');
    var audioSource = block && block.querySelector('[data-lecture-voice-source]');
    if (audioSource) audioSource.setAttribute('data-lecture-voice-title', event.target.value);
  });
  Array.prototype.forEach.call(root.querySelectorAll('fieldset'), function (block) {
    var remove = make(block, 'button', 'Bo‘limni olib tashlash');
    remove.type = 'button';
    remove.addEventListener('click', function () { if (count() > 1) { root.removeChild(block); refresh(); } });
  });
  add.addEventListener('click', function () { newSection('', ''); });
  refresh();

  var form = document.querySelector('[data-lecture-gemini]');
  if (!form || !window.fetch) return;
  var input = form.elements.excerpt;
  var approval = form.elements.approved;
  var button = form.querySelector('button[type=submit]');
  var status = form.querySelector('[data-lecture-expansion-status]');
  var suggestion = form.querySelector('[data-lecture-suggestion]');
  input.addEventListener('input', function () { approval.checked = false; });
  form.addEventListener('submit', function (event) {
    event.preventDefault();
    if (!approval.checked || button.disabled) return;
    var excerpt = input.value;
    approval.checked = false;
    button.disabled = true;
    status.textContent = 'Tasdiqlangan ochiq parcha yuborildi. Javob kutilmoqda…';
    window.fetch(form.getAttribute('data-lecture-gemini-url'), {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'x-csrf-token': form.getAttribute('data-lecture-csrf') },
      body: JSON.stringify({ excerpt: excerpt, approved: true })
    }).then(function (result) {
      return result.json().then(function (data) {
        if (!result.ok || !Array.isArray(data.sections)) throw new Error(data.error || 'Tahlil ishlamadi.');
        return data.sections;
      });
    }).then(function (sections) {
      suggestion.textContent = '';
      suggestion.hidden = false;
      status.textContent = 'Gemini taklifini tekshiring. Qoralamangiz o‘zgarmadi.';
      sections.forEach(function (section) {
        make(suggestion, 'h4', section.title);
        make(suggestion, 'p', section.narration);
        var append = make(suggestion, 'button', 'Bu bo‘limni qoralamaga qo‘shish');
        append.type = 'button';
        append.addEventListener('click', function () {
          if (count() >= 12) {
            status.textContent = '12 bo‘lim chegarasi to‘ldi. Avval keraksiz bo‘limni olib tashlang.';
            return;
          }
          newSection(section.title, section.narration);
          append.disabled = true;
          status.textContent = 'Bo‘lim qo‘shildi. Qoralamani saqlashni unutmang.';
        });
      });
    }).catch(function (error) {
      status.textContent = error.message || 'Gemini mavjud emas. Mahalliy qoralamadan foydalaning.';
    }).then(function () { button.disabled = false; });
  });
}());
