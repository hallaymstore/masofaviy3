(function () {
  'use strict';
  function normalize(text) {
    return String(text).toLowerCase().replace(/[\u0027\u0060\u2018\u2019\u02BB\u02BC\u201B]/g, '').replace(/[^a-zа-яёқғҳў0-9]+/g, ' ').replace(/^\s+|\s+$/g, '');
  }
  var root = document.querySelector('[data-lab-catalog]');
  if (!root) return;
  var form = root.querySelector('[data-lab-filters]');
  var input = root.querySelector('[data-lab-query]');
  var category = root.querySelector('[data-lab-category]');
  var count = root.querySelector('[data-lab-count]');
  var empty = root.querySelector('[data-lab-empty]');
  var rows = root.querySelectorAll('[data-lab-entry]');
  var submit = root.querySelector('[data-lab-submit]');
  if (!input || !category || !count || !empty || !form) return;
  var entries = [];
  for (var i = 0; i < rows.length; i++) {
    entries.push({ row: rows[i], subject: rows[i].getAttribute('data-lab-subject'), text: normalize(rows[i].getAttribute('data-lab-text')), link: rows[i].querySelector('[data-lab-open]') });
  }
  function update() {
    var raw = input.value.slice(0, 100), terms = normalize(raw).split(' '), group = category.value, total = 0;
    for (var n = 0; n < entries.length; n++) {
      var item = entries[n], show = (group === 'all' || group === item.subject);
      for (var k = 0; show && k < terms.length; k++) show = item.text.indexOf(terms[k]) >= 0;
      if (show) { item.row.removeAttribute('hidden'); total++; }
      else item.row.setAttribute('hidden', '');
      if (item.link) {
        var href = form.getAttribute('action') + '?experiment=' + encodeURIComponent(item.link.getAttribute('data-lab-open')) +
          (group === 'all' ? '' : '&category=' + encodeURIComponent(group)) + (raw ? '&q=' + encodeURIComponent(raw) : '') + '#lab-workspace';
        item.link.setAttribute('href', href);
      }
    }
    count.textContent = total + ' ta tajriba';
    if (total) empty.setAttribute('hidden', ''); else empty.removeAttribute('hidden');
  }
  input.addEventListener('input', update);
  input.addEventListener('change', update);
  category.addEventListener('change', update);
  form.addEventListener('submit', function (event) {
    var first = root.querySelector('[data-lab-entry]:not([hidden]) [data-lab-open]');
    if (first && normalize(input.value)) {
      event.preventDefault();
      window.location.assign(first.getAttribute('href'));
    }
  });
  if (submit) submit.setAttribute('hidden', '');
  update();
}());
