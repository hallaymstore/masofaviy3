(function (host) {
  'use strict';
  var WIDTH = 1000, HEIGHT = 600, GRID = 25;
  var SVG_NS = 'http://www.w3.org/2000/svg';
  function dist(a, b) {
    var x = b.x - a.x, y = b.y - a.y;
    return Math.sqrt(x * x + y * y);
  }
  function clipped(a, b, ray, width, height) {
    var x = b.x - a.x, y = b.y - a.y;
    if (!x && !y) return null;
    var low = ray ? 0 : -Infinity, high = Infinity, min, max, temp;
    function cut(origin, delta, limit) {
      if (!delta) return origin >= 0 && origin <= limit;
      min = (0 - origin) / delta; max = (limit - origin) / delta;
      if (min > max) { temp = min; min = max; max = temp; }
      low = Math.max(low, min); high = Math.min(high, max);
      return low <= high;
    }
    if (!cut(a.x, x, width) || !cut(a.y, y, height) || !isFinite(low) || !isFinite(high)) return null;
    var first = { x: a.x + low * x, y: a.y + low * y };
    var last = { x: a.x + high * x, y: a.y + high * y };
    return dist(first, last) > 0 ? { start: first, end: last } : null;
  }
  function measure(a, b) { return dist(a, b) / GRID; }
  if (typeof module !== 'undefined' && module.exports) module.exports = { clipped: clipped, measure: measure };
  var doc = host && host.document;
  if (!doc || !doc.querySelectorAll || !doc.createElementNS) return;

  function element(name, attributes) {
    var item = doc.createElementNS(SVG_NS, name);
    Object.keys(attributes).forEach(function (key) { item.setAttribute(key, String(attributes[key])); });
    return item;
  }
  function empty(parent) {
    while (parent.firstChild) parent.removeChild(parent.firstChild);
  }
  function assignVisibility(element, visible) {
    if (visible) element.removeAttribute('hidden'); else element.setAttribute('hidden', '');
  }
  function axis(x, max) { return Math.min(max, Math.max(0, x)); }
  function number(value) { return (Math.round(value * 10) / 10).toFixed(1).replace('.', ','); }
  function line(a, b) {
    return element('line', { x1: a.x, y1: a.y, x2: b.x, y2: b.y });
  }
  function coords(p) { return p.x + ',' + p.y; }

  function mark(m) {
    var a = m.start, b = m.end, g = element('g', { stroke: m.color, 'stroke-width': m.width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', fill: 'none' });
    if (m.tool === 'pen') {
      if (m.points.length < 2) g.appendChild(element('circle', { cx: a.x, cy: a.y, r: m.width / 2, fill: m.color, stroke: 'none' }));
      else g.appendChild(element('polyline', { points: m.points.map(coords).join(' ') }));
    } else if (m.tool === 'text') {
      var message = element('text', { x: Math.min(a.x, WIDTH - 28), y: Math.max(22, axis(a.y, HEIGHT - 6)), fill: m.color, stroke: 'none', 'font-size': m.width >= 7 ? 30 : m.width === 2 ? 17 : 22, 'font-family': 'system-ui,sans-serif' });
      if (a.x > WIDTH / 2) message.setAttribute('text-anchor', 'end');
      message.textContent = m.text;
      g.appendChild(message);
    } else if (m.tool === 'rectangle') {
      g.appendChild(element('rect', { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) }));
    } else if (m.tool === 'circle') {
      g.appendChild(element('circle', { cx: a.x, cy: a.y, r: dist(a, b) }));
    } else if (m.tool === 'triangle') {
      g.appendChild(element('polygon', { points: [coords(a), coords(b), a.x + ',' + b.y].join(' ') }));
    } else if (m.tool === 'line' || m.tool === 'ray') {
      var points = clipped(a, b, m.tool === 'ray', WIDTH, HEIGHT);
      if (!points) return null;
      g.appendChild(line(points.start, points.end));
      if (m.tool === 'ray') {
        var d = dist(points.start, points.end), u = { x: (points.end.x - points.start.x) / d, y: (points.end.y - points.start.y) / d };
        var tip = points.end, len = Math.min(17, d / 3);
        var arrowA = { x: tip.x - u.x * len + u.y * len / 2, y: tip.y - u.y * len - u.x * len / 2 };
        var arrowB = { x: tip.x - u.x * len - u.y * len / 2, y: tip.y - u.y * len + u.x * len / 2 };
        g.appendChild(element('polyline', { points: [coords(arrowA), coords(tip), coords(arrowB)].join(' ') }));
        g.appendChild(element('circle', { cx: a.x, cy: a.y, r: Math.max(3, m.width), fill: m.color, stroke: 'none' }));
      }
    } else {
      g.appendChild(line(a, b));
      if (m.tool === 'measure') {
        [a, b].forEach(function (p) { g.appendChild(element('circle', { cx: p.x, cy: p.y, r: 4, fill: m.color, stroke: 'none' })); });
        var label = element('text', { x: axis((a.x + b.x) / 2, WIDTH - 70), y: Math.max(18, (a.y + b.y) / 2 - 10), 'text-anchor': 'middle',
          fill: m.color, stroke: '#ffffff', 'stroke-width': 4, 'paint-order': 'stroke', 'font-size': 18, 'font-family': 'system-ui,sans-serif' });
        label.textContent = number(measure(a, b)) + ' birlik';
        g.appendChild(label);
      }
    }
    return g;
  }

  function activate(board, i) {
    function find(selector) { return board.querySelector(selector); }
    var svg = find('[data-board-surface]'), layer = find('[data-board-marks]'), preview = find('[data-board-preview]');
    var cursor = find('[data-board-cursor]'), tool = find('[data-board-tool]'), paper = find('[data-board-paper]');
    var ink = find('[data-board-color]'), weight = find('[data-board-width]'), status = find('[data-board-status]');
    var text = find('[data-board-text]'), textRow = find('[data-board-text-row]'), fill = find('[data-board-pattern-fill]');
    var undo = find('[data-board-undo]'), clear = find('[data-board-clear]'), ruledMargin = find('[data-board-margin]');
    var ruledId = 'v3-board-ruled-' + i, gridId = 'v3-board-grid-' + i;
    find('[data-board-pattern="ruled"]').setAttribute('id', ruledId);
    find('[data-board-pattern="grid"]').setAttribute('id', gridId);
    var lastPoint = { x: WIDTH / 2, y: HEIGHT / 2 }, active = null, pointerId = null, count = 0;
    function say(s) { status.textContent = s; }
    function controls() { undo.disabled = count === 0; clear.disabled = count === 0; }
    function clearPreview() { empty(preview); }
    function cancel() { active = null; pointerId = null; clearPreview(); }
    function changePaper() {
      fill.setAttribute('fill', paper.value === 'grid' ? 'url(#' + gridId + ')' : paper.value === 'ruled' ? 'url(#' + ruledId + ')' : 'none');
      assignVisibility(ruledMargin, paper.value === 'ruled');
    }
    function coordinates(event) {
      if (svg.createSVGPoint && svg.getScreenCTM) {
        try {
          var matrix = svg.getScreenCTM(), p = svg.createSVGPoint();
          p.x = event.clientX; p.y = event.clientY;
          if (matrix && matrix.inverse) {
            var real = p.matrixTransform(matrix.inverse());
            if (isFinite(real.x) && isFinite(real.y)) return { x: axis(real.x, WIDTH), y: axis(real.y, HEIGHT) };
          }
        } catch (_) { /* Fall back for older browser. */ }
      }
      var box = svg.getBoundingClientRect(), scale = Math.max(0.001, Math.min(box.width / WIDTH, box.height / HEIGHT));
      return { x: axis((event.clientX - box.left - (box.width - WIDTH * scale) / 2) / scale, WIDTH), y: axis((event.clientY - box.top - (box.height - HEIGHT * scale) / 2) / scale, HEIGHT) };
    }
    function add(m) {
      if (count >= 400) { say('400 ta chizma chegarasi. Oxirgi chizmani qaytaring yoki doskani tozalang.'); return; }
      var drawing = mark(m);
      if (!drawing) return;
      layer.appendChild(drawing); count++; controls();
      say(m.tool === 'measure' ? 'O‘lchangan uzunlik: ' + number(measure(m.start, m.end)) + ' birlik.' : 'Chizma qo‘shildi.');
    }
    function begin(point, keyboard) {
      lastPoint = point;
      var m = { start: point, end: point, points: [point], tool: tool.value, color: ink.value, width: Number(weight.value), text: text.value.trim(), keyboard: keyboard };
      if (m.tool === 'text') {
        if (!m.text) { say('Avval matn maydoniga yozing.'); text.focus(); }
        else { add(m); }
        return;
      }
      active = m;
      if (keyboard) say('Boshlang‘ich nuqta belgilandi. O‘qlar bilan siljiting, Enter bilan yakunlang.');
    }
    function move(point) {
      lastPoint = point;
      if (!active) return;
      active.end = point;
      if (active.tool === 'pen' && active.points.length < 1800 &&
          dist(active.points[active.points.length - 1], point) >= 1.5) active.points.push(point);
      clearPreview();
      var drawing = mark(active);
      if (drawing) preview.appendChild(drawing);
    }
    function finish(point) {
      if (!active) return;
      move(point);
      var m = active;
      cancel();
      if (m.tool !== 'pen' && dist(m.start, m.end) < 2) { say('Ikki xil nuqtani tanlang.'); return; }
      add(m);
    }
    paper.addEventListener('change', changePaper);
    tool.addEventListener('change', function () {
      cancel(); assignVisibility(textRow, tool.value === 'text');
      if (tool.value === 'text') text.focus();
    });
    changePaper();
    undo.addEventListener('click', function () {
      if (count) { cancel(); layer.removeChild(layer.lastChild); count--; controls(); say('Oxirgi chizma qaytarildi.'); }
    });
    clear.addEventListener('click', function () {
      if (count && host.confirm('Bu doskadagi barcha chizmalar o‘chsinmi? Tozalashni ortga qaytarib bo‘lmaydi.')) {
        cancel(); empty(layer); count = 0; controls(); say('Doska tozalandi.');
      }
    });
    svg.addEventListener('blur', function () {
      assignVisibility(cursor, false);
      if (active && active.keyboard) cancel();
    });
    svg.addEventListener('keydown', function (event) {
      var key = event.key, dx = 0, dy = 0, step = event.shiftKey ? 25 : 5;
      if (key === 'ArrowLeft' || key === 'Left') dx = -step;
      else if (key === 'ArrowRight' || key === 'Right') dx = step;
      else if (key === 'ArrowUp' || key === 'Up') dy = -step;
      else if (key === 'ArrowDown' || key === 'Down') dy = step;
      else if (key === 'Escape' || key === 'Esc') { cancel(); say('Joriy chizma bekor qilindi.'); return; }
      else if (key !== 'Enter' && key !== ' ' && key !== 'Spacebar') return;
      event.preventDefault();
      if (active && !active.keyboard) cancel();
      if (dx || dy) {
        var point = { x: axis(lastPoint.x + dx, WIDTH), y: axis(lastPoint.y + dy, HEIGHT) };
        cursor.setAttribute('cx', point.x); cursor.setAttribute('cy', point.y); assignVisibility(cursor, true); move(point);
      } else {
        if (active) finish(lastPoint); else begin(lastPoint, true);
      }
    });
    if (host.PointerEvent) {
      svg.addEventListener('pointerdown', function (event) {
        if (!event.isPrimary || (event.pointerType === 'mouse' && event.button !== 0)) return;
        event.preventDefault(); assignVisibility(cursor, false);
        cancel(); pointerId = event.pointerId;
        if (svg.setPointerCapture) svg.setPointerCapture(event.pointerId);
        begin(coordinates(event), false);
      });
      svg.addEventListener('pointermove', function (event) { if (pointerId === event.pointerId && active) move(coordinates(event)); });
      svg.addEventListener('pointerup', function (event) {
        if (pointerId === event.pointerId) { finish(coordinates(event)); pointerId = null; }
      });
      svg.addEventListener('pointercancel', function (event) { if (pointerId === event.pointerId) cancel(); });
    } else {
      svg.addEventListener('mousedown', function (event) { if (event.button === 0) { event.preventDefault(); cancel(); begin(coordinates(event), false); } });
      host.addEventListener('mousemove', function (event) { if (active && !active.keyboard && pointerId === null) move(coordinates(event)); });
      host.addEventListener('mouseup', function (event) { if (active && !active.keyboard && pointerId === null) finish(coordinates(event)); });
      function touch(event, list) {
        for (var index = 0; index < event[list].length; index++) if (event[list][index].identifier === pointerId) return event[list][index];
        return null;
      }
      svg.addEventListener('touchstart', function (event) {
        if (pointerId !== null || !event.changedTouches.length) return;
        event.preventDefault(); cancel(); var t = event.changedTouches[0]; pointerId = t.identifier; begin(coordinates(t), false);
      }, false);
      svg.addEventListener('touchmove', function (event) {
        var t = touch(event, 'touches'); if (t && active) { event.preventDefault(); move(coordinates(t)); }
      }, false);
      svg.addEventListener('touchend', function (event) {
        var t = touch(event, 'changedTouches'); if (t) { event.preventDefault(); finish(coordinates(t)); pointerId = null; }
      }, false);
      svg.addEventListener('touchcancel', function () { cancel(); });
    }
  }
  [].forEach.call(doc.querySelectorAll('[data-lecture-whiteboard]'), activate);
}(typeof window === 'undefined' ? undefined : window));
