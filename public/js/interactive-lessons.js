(function () {
  'use strict';

  function byId(id) { return document.getElementById(id); }
  function number(id, fallback) {
    var el = byId(id);
    var value = el ? Number(el.value) : NaN;
    return isFinite(value) ? value : fallback;
  }
  function output(id, value) {
    var el = byId(id);
    if (el) el.textContent = value;
  }
  function fmt(value, digits) {
    return Number(value).toFixed(digits).replace('.', ',');
  }
  function wavelengthColor(nm) {
    var r = 0, g = 0, b = 0;
    if (nm >= 380 && nm < 440) { r = (440 - nm) / 60; b = 1; }
    else if (nm < 490) { g = (nm - 440) / 50; b = 1; }
    else if (nm < 510) { g = 1; b = (510 - nm) / 20; }
    else if (nm < 580) { r = (nm - 510) / 70; g = 1; }
    else if (nm < 645) { r = 1; g = (645 - nm) / 65; }
    else { r = 1; }
    var factor = nm < 420 ? 0.3 + 0.7 * (nm - 380) / 40 : nm > 700 ? 0.3 + 0.7 * (760 - nm) / 60 : 1;
    function channel(v) { return Math.round(255 * Math.pow(Math.max(0, v * factor), 0.8)); }
    return [channel(r), channel(g), channel(b)];
  }
  function colorLabel(nm) {
    if (nm < 450) return 'Binafsha-ko‘k yorug‘lik';
    if (nm < 495) return 'Ko‘k yorug‘lik';
    if (nm < 570) return 'Yashil yorug‘lik';
    if (nm < 590) return 'Sariq yorug‘lik';
    if (nm < 620) return 'To‘q sariq yorug‘lik';
    return 'Qizil yorug‘lik';
  }

  function drawYoung() {
    var lambdaNm = number('y-lambda', 550);
    var dMm = number('y-d', 0.5);
    var distance = number('y-L', 2);
    var lambda = lambdaNm * 1e-9;
    var d = dMm * 1e-3;
    var deltaMm = distance * lambda / d * 1000;
    output('y-lambda-out', lambdaNm + ' nm');
    output('y-d-out', fmt(dMm, 2) + ' mm');
    output('y-L-out', fmt(distance, 1) + ' m');
    output('y-result', fmt(deltaMm, 3) + ' mm');
    output('y-color-label', colorLabel(lambdaNm));

    var pattern = byId('young-pattern');
    var graph = byId('young-graph');
    if (!pattern || !graph || !pattern.getContext || !graph.getContext) return;
    var ctx = pattern.getContext('2d');
    var gx = graph.getContext('2d');
    if (!ctx || !gx) return;
    var rgb = wavelengthColor(lambdaNm);
    var w = pattern.width, h = pattern.height, mid = w / 2;
    ctx.fillStyle = '#030712';
    ctx.fillRect(0, 0, w, h);
    for (var x = 0; x < w; x++) {
      var position = ((x - mid) / w) * 0.012;
      var intensity = Math.pow(Math.cos(Math.PI * d * position / (distance * lambda)), 2);
      var glow = Math.round(5 + intensity * 250);
      ctx.fillStyle = 'rgb(' + Math.round(rgb[0] * glow / 255) + ',' + Math.round(rgb[1] * glow / 255) + ',' + Math.round(rgb[2] * glow / 255) + ')';
      ctx.fillRect(x, 0, 1, h);
    }
    ctx.fillStyle = 'rgba(255,255,255,.85)';
    ctx.fillRect(mid, 0, 1, h);
    gx.fillStyle = '#08111f';
    gx.fillRect(0, 0, graph.width, graph.height);
    gx.strokeStyle = 'rgba(148,163,184,.35)';
    gx.lineWidth = 1;
    gx.beginPath();
    gx.moveTo(0, graph.height - 20);
    gx.lineTo(graph.width, graph.height - 20);
    gx.stroke();
    gx.beginPath();
    gx.strokeStyle = 'rgb(' + rgb.join(',') + ')';
    gx.lineWidth = 2.5;
    for (var px = 0; px < graph.width; px++) {
      var p = ((px - graph.width / 2) / graph.width) * 0.012;
      var iVal = Math.pow(Math.cos(Math.PI * d * p / (distance * lambda)), 2);
      var py = graph.height - 20 - iVal * (graph.height - 36);
      if (px === 0) gx.moveTo(px, py); else gx.lineTo(px, py);
    }
    gx.stroke();
    gx.fillStyle = '#cbd5e1';
    gx.font = '12px sans-serif';
    gx.fillText('I(x)', 10, 15);
    gx.fillText('−6 mm', 8, graph.height - 5);
    gx.fillText('0', graph.width/2, graph.height - 5);
    gx.fillText('x = 6 mm', graph.width - 65, graph.height - 5);
  }

  function drawGrating() {
    var dUm = number('g-d', 2);
    var lambdaNm = number('g-lambda', 550);
    var count = number('g-n', 300);
    var white = byId('g-white');
    var pattern = byId('grating-pattern');
    output('g-d-out', fmt(dUm, 1) + ' μm');
    output('g-lambda-out', lambdaNm + ' nm');
    output('g-n-out', String(count));
    if (!pattern || !pattern.getContext) return;
    var ctx = pattern.getContext('2d');
    if (!ctx) return;
    var w = pattern.width, h = pattern.height, mid = w / 2;
    ctx.fillStyle = '#020617';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(148,163,184,.25)';
    ctx.beginPath(); ctx.moveTo(mid, 8); ctx.lineTo(mid, h - 8); ctx.stroke();
    var dNm = dUm * 1000;
    var selected = number('g-m', 1);
    output('g-m-out', String(selected));
    var firstOrderAngle = dNm >= selected * lambdaNm ? Math.asin(selected * lambdaNm / dNm) * 180 / Math.PI : NaN;
    if (white && white.checked) {
      for (var order = -2; order <= 2; order++) {
        if (order === 0) continue;
        for (var nm = 380; nm <= 760; nm += 3) {
          var sine = order * nm / dNm;
          if (Math.abs(sine) > 1) continue;
          var px = mid + sine * w * 0.43;
          var c = wavelengthColor(nm);
          ctx.fillStyle = 'rgba(' + c.join(',') + ',0.92)';
          ctx.fillRect(Math.round(px), 20 + (Math.abs(order) - 1) * 48, 2, 30);
        }
      }
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(mid - 2, 8, 4, h - 16);
      output('g-angle', isFinite(firstOrderAngle) ? 'φ(' + selected + ') ≈ ' + fmt(firstOrderAngle, 2) + '° (λ tanlangan qiymat)' : selected + '-tartib maksimum yo‘q');
    } else {
      var c0 = wavelengthColor(lambdaNm);
      ctx.fillStyle = 'rgb(' + c0.join(',') + ')';
      ctx.fillRect(mid - 3, 18, 6, h - 36);
      for (var m = 1; m <= Math.floor(dNm / lambdaNm); m++) {
        var s = m * lambdaNm / dNm;
        if (s > 1) break;
        var at = Math.asin(s);
        var xPos = mid + Math.sin(at) * w * 0.43;
        var xNeg = mid - Math.sin(at) * w * 0.43;
        var width = Math.max(2, Math.round(0.86*w*lambdaNm/(dNm*count)));
        ctx.globalAlpha = m === selected ? 1 : 0.58;
        ctx.fillRect(Math.round(xPos - width/2), 20, width, h - 40);
        ctx.fillRect(Math.round(xNeg - width/2), 20, width, h - 40);
        ctx.globalAlpha = 1;
      }
      ctx.fillStyle = '#cbd5e1';
      ctx.font = '12px sans-serif';
      ctx.fillText('m = 0', mid + 7, 15);
      output('g-angle', isFinite(firstOrderAngle) ? 'φ(' + selected + ') = ' + fmt(firstOrderAngle, 2) + '°' : selected + '-tartib maksimum yo‘q');
    }
    output('g-resolution', isFinite(firstOrderAngle) ? 'R = ' + selected * count : '—');
  }

  function calculateLab() {
    var d = number('lab-disc', 1.6) * 1e-6;
    var distance = number('lab-L', 1.5);
    var x = number('lab-x', 500) * 1e-3;
    var order = Math.max(1, Math.round(number('lab-m', 1)));
    var result = byId('lab-result');
    if (!result) return;
    if (Array.from(byId('il-lab').querySelectorAll('input')).some(function (input) {
      return !input.value || !input.checkValidity();
    })) {
      result.textContent = 'Kiritilgan qiymatlarni tekshiring: L musbat, x esa tajriba geometriyasiga mos bo‘lsin.';
      return;
    }
    var theta = Math.atan(x / distance);
    var lambdaNm = d * Math.sin(theta) / order * 1e9;
    result.textContent = 'θ = ' + fmt(theta * 180 / Math.PI, 2) + '° · λ = ' + fmt(lambdaNm, 1) + ' nm. Tajribada bir nechta maksimumni o‘lchab, o‘rtacha qiymatni oling.';
  }

  function setupQuiz() {
    var list = byId('il-quiz-list');
    if (!list) return;
    function refresh() {
      var items = list.querySelectorAll('.il-question');
      var answered = 0, correct = 0;
      Array.prototype.forEach.call(items, function (item) {
        var selected = item.querySelector('input[type="radio"]:checked');
        var feedback = item.querySelector('.il-feedback');
        var options = item.querySelectorAll('.il-option');
        Array.prototype.forEach.call(options, function (option) { option.classList.remove('is-correct', 'is-wrong'); });
        if (!selected) {
          if (feedback) feedback.textContent = '';
          return;
        }
        answered++;
        var answer = Number(item.getAttribute('data-correct'));
        var chosen = Number(selected.value);
        var correctOption = item.querySelector('input[value="' + answer + '"]');
        if (chosen === answer) {
          correct++;
          selected.parentNode.classList.add('is-correct');
          if (feedback) feedback.textContent = 'To‘g‘ri ✓';
        } else {
          selected.parentNode.classList.add('is-wrong');
          if (correctOption) correctOption.parentNode.classList.add('is-correct');
          if (feedback) feedback.textContent = 'Xato. To‘g‘ri javob yashil rangda ko‘rsatildi.';
        }
      });
      output('il-quiz-score', correct + ' / ' + items.length + ' · Javob berildi: ' + answered + ' / ' + items.length);
    }
    list.addEventListener('change', refresh);
    var reset = byId('il-quiz-reset');
    if (reset) reset.addEventListener('click', function () {
      Array.prototype.forEach.call(list.querySelectorAll('input[type="radio"]'), function (input) { input.checked = false; });
      Array.prototype.forEach.call(list.querySelectorAll('.il-option'), function (option) { option.classList.remove('is-correct', 'is-wrong'); });
      Array.prototype.forEach.call(list.querySelectorAll('.il-feedback'), function (feedback) { feedback.textContent = ''; });
      output('il-quiz-score', '0 / 20');
    });
  }

  function setupSolutions() {
    document.addEventListener('click', function (event) {
      var button = event.target.closest ? event.target.closest('[data-solution-toggle]') : null;
      if (!button) return;
      var id = button.getAttribute('data-solution-toggle');
      var panel = byId('solution-' + id);
      if (!panel) return;
      var hidden = panel.classList.toggle('hidden');
      button.textContent = hidden ? 'Yechim va javobni ko‘rish' : 'Yechimni yashirish';
    });
  }

  function setupPresentationTools() {
    var root = byId('il-presentation');
    var full = byId('il-fullscreen');
    var canvas = byId('il-draw-layer');
    var ctx = canvas.getContext('2d');
    var mode = '', drawing = false;
    var theme = byId('il-theme');
    var marker = byId('il-marker'), laser = byId('il-laser');
    byId('25-1').open = true;
    root.querySelectorAll('.il-toc a').forEach(function (link) {
      link.onclick = function (event) {
        var target = byId(link.hash.slice(1));
        if (!target) return;
        event.preventDefault();
        var topic = target.closest('details');
        if (topic) topic.open = true;
        root.querySelectorAll('.il-toc a').forEach(function (a) { a.classList.toggle('selected', a === link); });
        target.scrollIntoView({block:'start'});
      };
    });
    function clear() { ctx.clearRect(0, 0, canvas.width, canvas.height); }
    function resize() {
      if (!mode) return;
      var ratio = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(window.innerWidth * ratio);
      canvas.height = Math.round(window.innerHeight * ratio);
      ctx.setTransform(ratio,0,0,ratio,0,0);
      ctx.lineCap = ctx.lineJoin = 'round';
      ctx.lineWidth = 4;
      ctx.strokeStyle = '#ef4444';
    }
    function select(tool) {
      mode = mode === tool ? '' : tool;
      drawing = false;
      canvas.classList.toggle('is-active', !!mode);
      marker.setAttribute('aria-pressed', String(mode === 'marker'));
      laser.setAttribute('aria-pressed', String(mode === 'laser'));
      resize();
    }
    theme.onclick = function () {
      var dark = !root.classList.contains('il-dark') &&
        (root.classList.contains('il-light') || document.documentElement.dataset.theme !== 'dark');
      root.classList.toggle('il-dark', dark);
      root.classList.toggle('il-light', !dark);
    };
    marker.onclick = function () { select('marker'); };
    laser.onclick = function () { select('laser'); };
    byId('il-clear').onclick = clear;
    full.onclick = function () {
      if (document.fullscreenElement) document.exitFullscreen();
      else if (root.requestFullscreen && !root.classList.contains('il-expanded'))
        root.requestFullscreen().catch(function () { root.classList.add('il-expanded'); });
      else root.classList.toggle('il-expanded');
    };
    document.addEventListener('fullscreenchange', function () {
      full.textContent = document.fullscreenElement ? '⛶ Chiqish' : '⛶ To‘liq ekran';
      resize();
    });
    window.addEventListener('resize', resize);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { select(''); root.classList.remove('il-expanded'); }
      if (mode && e.key.toLowerCase() === 'c') clear();
    });
    canvas.onpointerdown = function (e) {
      drawing = true;
      canvas.setPointerCapture(e.pointerId);
      ctx.beginPath();
      ctx.moveTo(e.clientX,e.clientY);
      canvas.onpointermove(e);
    };
    canvas.onpointermove = function (e) {
      if (mode === 'laser') {
        clear();
        ctx.beginPath();
        ctx.arc(e.clientX,e.clientY,8,0,Math.PI*2);
        ctx.fillStyle = '#ff293b';
        ctx.fill();
        ctx.strokeStyle = '#fff';
        ctx.stroke();
      } else if (drawing) {
        ctx.lineTo(e.clientX,e.clientY);
        ctx.stroke();
      }
    };
    canvas.onpointerup = canvas.onpointercancel = canvas.onpointerleave = function () {
      drawing = false;
      if (mode === 'laser') clear();
    };
  }

  function init() {
    var youngIds = ['y-lambda', 'y-d', 'y-L'];
    youngIds.forEach(function (id) {
      var el = byId(id);
      if (el) el.addEventListener('input', drawYoung);
    });
    ['g-d', 'g-lambda', 'g-n', 'g-m', 'g-white'].forEach(function (id) {
      var el = byId(id);
      if (el) el.addEventListener('input', drawGrating);
      if (el) el.addEventListener('change', drawGrating);
    });
    var lab = byId('lab-calc');
    if (lab) lab.addEventListener('click', calculateLab);
    setupQuiz();
    setupSolutions();
    setupPresentationTools();
    drawYoung();
    drawGrating();
    calculateLab();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();