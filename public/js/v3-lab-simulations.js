/* Standalone V3 local lab simulations. No storage, tracking or network calls. */
(function () {
  'use strict';
  var serial = 0;
  function select(root, name) { return root.querySelector('[data-sim="' + name + '"]'); }
  function set(node, value) { node.textContent = String(value); }
  function n(value) { return String(value).replace('.', ','); }
  function clamp(value, min, max) { return Math.max(min, Math.min(max, value)); }

  var samples = [
    { title: 'A', ph: 2, kind: 'Kislotali', key: 'a' },
    { title: 'B', ph: 5, kind: 'Kislotali', key: 'b' },
    { title: 'C', ph: 7, kind: 'Neytral', key: 'c' },
    { title: 'D', ph: 9, kind: 'Ishqoriy', key: 'd' },
    { title: 'E', ph: 12, kind: 'Ishqoriy', key: 'e' }
  ];
  function ph(root, uid) {
    root.innerHTML = '<p>Ikkita virtual namunani tanlang. Ranglar taxminiy: xulosa uchun pH qiymatini solishtiring.</p>' +
      '<div class="v3-sim-pair"><div class="v3-sim-cell"><label for="' + uid + '-left">1-namuna</label>' +
      '<select id="' + uid + '-left" data-sim="left"></select><p class="v3-ph-chip" data-sim="left-result"></p></div>' +
      '<div class="v3-sim-cell"><label for="' + uid + '-right">2-namuna</label>' +
      '<select id="' + uid + '-right" data-sim="right"></select><p class="v3-ph-chip" data-sim="right-result"></p></div></div>' +
      '<div class="v3-ph-scale" data-sim="scale" aria-hidden="true"></div>' +
      '<p class="v3-sim-scale-legend">7 dan past: kislotali · 7: neytral · 7 dan yuqori: ishqoriy</p>' +
      '<p class="v3-sim-result" data-sim="delta" aria-live="polite"></p>' +
      '<p class="v3-sim-note">Qiymatlar o‘ylab topilgan. Bu haqiqiy modda o‘lchovi yoki laboratoriya yo‘riqnomasi emas.</p>';
    var l = select(root, 'left'), r = select(root, 'right'), scale = select(root, 'scale');
    var i, opt, tick;
    for (i = 0; i < samples.length; i += 1) {
      opt = document.createElement('option');
      opt.value = String(i);
      set(opt, 'Namuna ' + samples[i].title);
      l.appendChild(opt);
      r.appendChild(opt.cloneNode(true));
    }
    for (i = 0; i <= 14; i += 1) {
      tick = document.createElement('span');
      tick.className = 'v3-ph-tick v3-ph-' + (i < 4 ? 'a' : i < 7 ? 'b' : i === 7 ? 'c' : i < 11 ? 'd' : 'e');
      set(tick, i);
      scale.appendChild(tick);
    }
    function update() {
      var a = samples[Number(l.value)], b = samples[Number(r.value)], d = Math.abs(a.ph - b.ph), j;
      var child = scale.children, left = select(root, 'left-result'), right = select(root, 'right-result');
      left.className = 'v3-ph-chip v3-ph-' + a.key;
      right.className = 'v3-ph-chip v3-ph-' + b.key;
      set(left, a.kind + ' · pH ' + a.ph);
      set(right, b.kind + ' · pH ' + b.ph);
      for (j = 0; j < child.length; j += 1) {
        if (j === a.ph || j === b.ph) child[j].setAttribute('data-active', 'true');
        else child[j].removeAttribute('data-active');
      }
      set(select(root, 'delta'), d === 0 ? 'Namunalarning pH qiymati bir xil.' :
        'Farq: ' + d + ' pH birligi. ' + (a.ph < b.ph ? '1' : '2') + '-namunaning pH qiymati pastroq.');
    }
    l.value = '1';
    r.value = '3';
    l.addEventListener('change', update);
    r.addEventListener('change', update);
    update();
  }

  function triangle(root, uid) {
    root.innerHTML = '<p>C uchini sudrang yoki quyidagi slayderlardan foydalaning. Burchaklar yig‘indisini kuzating.</p>' +
      '<svg data-sim="graph" class="v3-tri-graph" viewBox="0 0 320 185" role="img" aria-labelledby="' + uid + '-title">' +
      '<title id="' + uid + '-title">C uchi siljitiladigan ABC uchburchagi</title>' +
      '<polygon data-sim="outline" class="v3-tri-outline"/><circle data-sim="point" class="v3-tri-point" r="9"/>' +
      '<text x="22" y="172">A</text><text x="285" y="172">B</text><text data-sim="point-label">C</text></svg>' +
      '<div class="v3-sim-pair"><label class="v3-tri-range" for="' + uid + '-x">C uchining gorizontal o‘rni: <span data-sim="x-label"></span>' +
      '<input id="' + uid + '-x" data-sim="x" type="range" min="30" max="290" step="1" value="152"></label>' +
      '<label class="v3-tri-range" for="' + uid + '-height">C uchining balandligi: <span data-sim="height-label"></span>' +
      '<input id="' + uid + '-height" data-sim="height" type="range" min="20" max="122" step="1" value="95"></label></div>' +
      '<dl class="v3-tri-angles"><div><dt>∠A</dt><dd data-sim="angle-a"></dd></div><div><dt>∠B</dt><dd data-sim="angle-b"></dd></div>' +
      '<div><dt>∠C</dt><dd data-sim="angle-c"></dd></div><div><dt>Jami</dt><dd data-sim="sum"></dd></div></dl>' +
      '<button type="button" class="v3-sim-reset" data-sim="reset">Boshlang‘ich holatga qaytarish</button>';
    var x = select(root, 'x'), height = select(root, 'height'), graph = select(root, 'graph');
    var outline = select(root, 'outline'), point = select(root, 'point'), label = select(root, 'point-label');
    var active = null;
    function update() {
      var xpos = clamp(Number(x.value), 30, 290);
      var h = clamp(Number(height.value), 20, 122), y = 152 - h;
      var a = Math.round(Math.atan2(h, xpos - 35) * 1800 / Math.PI);
      var b = Math.round(Math.atan2(h, 285 - xpos) * 1800 / Math.PI);
      var c = 1800 - a - b;
      outline.setAttribute('points', '35,152 285,152 ' + xpos + ',' + y);
      point.setAttribute('cx', xpos);
      point.setAttribute('cy', y);
      label.setAttribute('x', xpos);
      label.setAttribute('y', y - 14);
      label.setAttribute('text-anchor', 'middle');
      set(select(root, 'x-label'), xpos - 35);
      set(select(root, 'height-label'), h);
      x.setAttribute('aria-valuetext', (xpos - 35) + ' birlik');
      height.setAttribute('aria-valuetext', h + ' birlik');
      set(select(root, 'angle-a'), n(a / 10) + '°');
      set(select(root, 'angle-b'), n(b / 10) + '°');
      set(select(root, 'angle-c'), n(c / 10) + '°');
      set(select(root, 'sum'), n((a + b + c) / 10) + '°');
    }
    function move(event) {
      var matrix = graph.getScreenCTM();
      if (!matrix || !graph.createSVGPoint) return;
      var pos = graph.createSVGPoint();
      pos.x = event.clientX;
      pos.y = event.clientY;
      pos = pos.matrixTransform(matrix.inverse());
      x.value = String(clamp(Math.round(pos.x), 30, 290));
      height.value = String(clamp(152 - Math.round(pos.y), 20, 122));
      update();
    }
    x.addEventListener('input', update);
    height.addEventListener('input', update);
    x.addEventListener('change', update);
    height.addEventListener('change', update);
    select(root, 'reset').addEventListener('click', function () {
      x.value = '152';
      height.value = '95';
      update();
    });
    if (window.PointerEvent && point.setPointerCapture) {
      point.addEventListener('pointerdown', function (event) {
        if (active !== null || event.button !== 0) return;
        event.preventDefault();
        active = event.pointerId;
        point.setPointerCapture(active);
      });
      point.addEventListener('pointermove', function (event) {
        if (active === event.pointerId) move(event);
      });
      function end(event) { if (active === event.pointerId) active = null; }
      point.addEventListener('pointerup', end);
      point.addEventListener('pointercancel', end);
      point.addEventListener('lostpointercapture', end);
    } else {
      point.addEventListener('touchmove', function (event) {
        if (event.targetTouches.length !== 1) return;
        event.preventDefault();
        move(event.targetTouches[0]);
      });
      point.addEventListener('mousedown', function (event) {
        if (event.button !== 0) return;
        event.preventDefault();
        function drag(e) { move(e); }
        function done() {
          document.removeEventListener('mousemove', drag);
          document.removeEventListener('mouseup', done);
        }
        document.addEventListener('mousemove', drag);
        document.addEventListener('mouseup', done);
      });
    }
    update();
  }
  function mount() {
    var roots = document.querySelectorAll('[data-v3-simulation]');
    var i, el, name, renderer;
    for (i = 0; i < roots.length; i += 1) {
      el = roots[i];
      name = el.getAttribute('data-v3-simulation');
      renderer = name === 'ph-indicator' ? ph : name === 'triangle-angles' ? triangle : null;
      if (!renderer || el.getAttribute('data-sim-ready')) continue;
      serial += 1;
      renderer(el, 'v3-sim-' + serial);
      el.setAttribute('data-sim-ready', 'true');
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
}());
