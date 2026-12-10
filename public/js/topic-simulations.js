(function (host) {
  'use strict';
  function keynes(spending, pct, income) {
    var c = pct / 100;
    return { equilibrium: spending / (1 - c), multiplier: 1 / (1 - c), planned: spending + c * income };
  }
  function observe(n, random) {
    var counts = [0, 0, 0, 0, 0, 0], sum = 0;
    for (var i = 0; i < n; i++) {
      var face = Math.min(5, Math.floor(random() * 6));
      counts[face]++;
      sum += face + 1;
    }
    return { counts: counts, mean: sum / n };
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { keynes: keynes, observe: observe };
  var doc = host && host.document;
  if (!doc || !doc.querySelectorAll) return;

  var MAX_Y = 600;
  var nf = function (n) { return (Math.round(n * 100) / 100).toString().replace('.', ','); };
  function plot(canvas, draw) {
    if (!canvas || !canvas.getContext) return;
    var ctx;
    try { ctx = canvas.getContext('2d'); } catch (_) { return; }
    if (!ctx) return;
    var w = canvas.width, h = canvas.height, margin = 22;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#eff6ff'; ctx.fillRect(0, 0, w, h);
    ctx.beginPath(); ctx.strokeStyle = '#46566a'; ctx.lineWidth = 1;
    ctx.moveTo(margin, margin); ctx.lineTo(margin, h - margin); ctx.lineTo(w - margin, h - margin); ctx.stroke();
    var X = function (x) { return margin + x * (w - 2 * margin); };
    var Y = function (y) { return h - margin - y * (h - 2 * margin); };
    ctx.save(); ctx.beginPath(); ctx.rect(margin, margin, w - 2 * margin, h - 2 * margin); ctx.clip();
    draw(ctx, X, Y);
    ctx.restore();
  }
  function line(ctx, X, Y, x0, y0, x1, y1, color) {
    ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.beginPath();
    ctx.moveTo(X(x0), Y(y0)); ctx.lineTo(X(x1), Y(y1)); ctx.stroke();
  }
  function bind(root) {
    var key = root.getAttribute('data-topic-simulation');
    if (key !== 'keynesian-cross' && key !== 'sampling-mean') return;
    var canvas = root.querySelector('[data-sim-chart]');
    var out = root.querySelector('[data-sim-result]');
    var params = root.querySelectorAll('[data-sim-param]');
    if (!out || !params.length) return;
    function value(id) {
      var control = root.querySelector('[data-sim-param="' + id + '"]');
      return Number(control && control.value);
    }
    function update() {
      for (var i = 0; i < params.length; i++) {
        var label = root.querySelector('[data-sim-value="' + params[i].getAttribute('data-sim-param') + '"]');
        if (label) label.textContent = params[i].value;
      }
      if (key === 'keynesian-cross') {
        var a = value('spending'), c = value('mpc'), y = value('income'), k = keynes(a, c, y);
        var deviation = k.planned - y;
        out.textContent = 'Muvozanat daromadi: ' + nf(k.equilibrium) + '. Multiplikator: ' + nf(k.multiplier)
          + '. Sinov daromadida E = ' + nf(k.planned) + '; E − Y = ' + nf(deviation) + '.';
        plot(canvas, function (ctx, X, Y) {
          line(ctx, X, Y, 0, 0, 1, 1, '#177245');
          line(ctx, X, Y, 0, a / MAX_Y, 1, (a + c * MAX_Y / 100) / MAX_Y, '#174db7');
          ctx.fillStyle = '#a33623'; ctx.beginPath();
          ctx.arc(X(k.equilibrium / MAX_Y), Y(k.equilibrium / MAX_Y), 4, 0, Math.PI * 2); ctx.fill();
        });
      } else {
        var n = value('sample'), experiment = observe(n, Math.random);
        out.textContent = n + ' kuzatuv. Tanlama o‘rtachasi: ' + nf(experiment.mean) + '; nazariy o‘rtacha: 3,5. Qiymatlar soni: '
          + experiment.counts.map(function (count, index) { return (index + 1) + ': ' + count; }).join(', ') + '.';
        var maxShare = Math.max.apply(null, experiment.counts.concat(n / 6)) / n * 1.15;
        plot(canvas, function (ctx, X, Y) {
          ctx.fillStyle = '#174db7';
          experiment.counts.forEach(function (count, index) {
            var x = X((index + 0.16) / 6), y = Y((count / n) / maxShare);
            ctx.fillRect(x, y, X((index + 0.86) / 6) - x, Y(0) - y);
          });
          line(ctx, X, Y, 0, (1 / 6) / maxShare, 1, (1 / 6) / maxShare, '#177245');
        });
      }
    }
    for (var i = 0; i < params.length; i++) params[i].addEventListener(key === 'sampling-mean' ? 'change' : 'input', update);
    var run = root.querySelector('[data-sim-run]');
    if (run) run.addEventListener('click', update);
    update();
  }
  [].forEach.call(doc.querySelectorAll('[data-topic-simulation]'), bind);
  var choice = doc.querySelector('[data-topic-simulation-choice]');
  if (choice) {
    var preview = doc.querySelector('[data-topic-simulation-preview]');
    var adjust = function () {
      [].forEach.call(preview.querySelectorAll('[data-simulation-preview-key]'), function (element) {
        if (element.getAttribute('data-simulation-preview-key') === choice.value) {
          element.removeAttribute('hidden');
          if (host.HallaymLectureSimulations && host.HallaymLectureSimulations.mount) host.HallaymLectureSimulations.mount(element);
        }
        else element.setAttribute('hidden', '');
      });
    };
    if (preview) { choice.addEventListener('change', adjust); adjust(); }
  }
}(typeof window === 'undefined' ? undefined : window));
