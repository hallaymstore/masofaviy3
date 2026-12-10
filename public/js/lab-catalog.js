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
  var panel = root.querySelector('[data-lab-panel]');
  var feedback = root.querySelector('[data-lab-feedback]');
  var nav = root.querySelector('.lab-entries');
  var supported = panel && nav && window.fetch && window.history && window.history.pushState && window.URL;
  var serial = 0;
  function show(link, dest, mode) {
    var turn = ++serial;
    var url = new URL(dest, window.location.href);
    if (url.origin !== window.location.origin || url.pathname !== new URL(form.action, window.location.href).pathname) return;
    if (feedback) feedback.textContent = 'Tajriba yuklanmoqda…';
    panel.setAttribute('aria-busy', 'true');
    var request = new URL(url.href);
    request.hash = '';
    request.searchParams.set('panel', '1');
    window.fetch(request.href, {credentials:'same-origin', headers:{Accept:'application/json'}})
      .then(function (res) { if (!res.ok || res.redirected) throw Error('load'); return res.json(); })
      .then(function (data) {
        if (turn !== serial) return;
        if (typeof data.html !== 'string' || (link && data.id !== link.getAttribute('data-lab-open'))) throw Error('panel');
        var menuTop = nav.scrollTop, windowTop = window.pageYOffset;
        if (mode === 'push') {
          var activeUrl = new URL(window.location.href);
          activeUrl.searchParams.set('q', input.value);
          activeUrl.searchParams.set('category', category.value);
          window.history.replaceState({ lab:true }, '', activeUrl.pathname + activeUrl.search);
          window.history.pushState({ lab:true }, '', url.pathname + url.search);
        }
        panel.innerHTML = data.html; // Only the authenticated, same-origin, server-rendered panel.
        panel.setAttribute('data-selection', data.id);
        panel.scrollTop = 0;
        nav.scrollTop = menuTop;
        if (window.pageYOffset !== windowTop) window.scrollTo(0,windowTop);
        entries.forEach(function(item) {
          if (!item.link) return;
          if (item.link.getAttribute('data-lab-open') === data.id) item.link.setAttribute('aria-current','page');
          else item.link.removeAttribute('aria-current');
        });
        panel.removeAttribute('aria-busy');
        if (feedback) feedback.textContent = data.title + ' ochildi.';
      })
      .catch(function () {
        if (turn !== serial) return;
        panel.removeAttribute('aria-busy');
        if (mode === 'restore') { window.location.reload(); return; }
        if (feedback) feedback.textContent = 'Tajriba yuklanmadi. Yana tanlang yoki havolani yangi oynada oching.';
      });
  }
  input.addEventListener('input', update);
  input.addEventListener('change', update);
  category.addEventListener('change', update);
  if (supported) {
    nav.addEventListener('click',function(event) {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      var link = event.target.closest('[data-lab-open]');
      if (!link || !nav.contains(link)) return;
      event.preventDefault();
      show(link, link.href, 'push');
    });
    window.addEventListener('popstate',function () {
      var url = new URL(window.location.href);
      if (url.pathname !== new URL(form.action,window.location.href).pathname) return;
      input.value = url.searchParams.get('q') || '';
      category.value = url.searchParams.get('category') || 'all';
      if (!category.value) category.value = 'all';
      update();
      show(null,url.href,'restore');
    });
    form.addEventListener('submit', function (event) {
      var first = root.querySelector('[data-lab-entry]:not([hidden]) [data-lab-open]');
      if (first && normalize(input.value)) { event.preventDefault(); show(first, first.href, 'push'); }
    });
  }
  if (submit) submit.setAttribute('hidden', '');
  update();
}());
