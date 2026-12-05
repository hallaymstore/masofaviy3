// HALLAYM EDU — Elektron Doska & Full-Screen Presentation Controller (Pen, Highlighter, Shapes, Undo, Laser)
(() => {
  const stage = document.getElementById('boardStage');
  if (!stage) return;

  const basePath = (document.documentElement.dataset.basePath || '').replace(/\/+$/, '');
  let slides = [];
  try {
    slides = JSON.parse(stage.dataset.slides || '[]').map((u) =>
      typeof u === 'string' && u.startsWith('/') && basePath && !u.startsWith(basePath + '/')
        ? basePath + u
        : u
    );
  } catch {}
  let current = 0;
  let zoom = 1;
  let blankMode = false;
  let tool = 'none'; // 'none' | 'pen' | 'highlight' | 'rect' | 'arrow' | 'line' | 'eraser' | 'laser'
  let penColor = '#ef4444';
  let drawing = false;
  let startPt = null;
  let shapeSnap = null;
  // Store undo stacks (array of ImageData/DataURL up to 25) per slide key
  const slideStacks = new Map();

  const imgEl = document.getElementById('boardSlideImg');
  const blankEl = document.getElementById('boardBlankSheet');
  const wrap = document.getElementById('boardCanvasWrap');
  const canvas = document.getElementById('boardDrawCanvas');
  const laserDot = document.getElementById('boardLaserDot');
  const labelEl = document.getElementById('boardPageLabel');
  const prevBtn = document.getElementById('boardPrevBtn');
  const nextBtn = document.getElementById('boardNextBtn');
  const fsBtn = document.getElementById('boardFullscreenBtn');
  const blankBtn = document.getElementById('boardBlankBtn');
  const clearBtn = document.getElementById('boardClearBtn');
  const undoBtn = document.getElementById('boardUndoBtn');
  const zoomInBtn = document.getElementById('boardZoomInBtn');
  const zoomOutBtn = document.getElementById('boardZoomOutBtn');
  const thumbBtns = Array.from(document.querySelectorAll('.board-thumb-btn'));
  const toolBtns = Array.from(document.querySelectorAll('[data-board-tool]'));

  const ctx = canvas ? canvas.getContext('2d') : null;
  const activeKey = () => (blankMode ? 'blank' : String(current));
  const DRAW_TOOLS = new Set(['pen', 'highlight', 'rect', 'arrow', 'line', 'eraser']);

  function pushSnapshot() {
    if (!canvas || !ctx || canvas.width < 10) return;
    const key = activeKey();
    const list = slideStacks.get(key) || [];
    list.push(canvas.toDataURL());
    if (list.length > 25) list.shift();
    slideStacks.set(key, list);
  }

  function restoreFromUrl(dataUrl) {
    if (!canvas || !ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!dataUrl) return;
    const i = new Image();
    i.onload = () => ctx.drawImage(i, 0, 0, canvas.width, canvas.height);
    i.src = dataUrl;
  }

  function restoreCurrentInk() {
    const list = slideStacks.get(activeKey()) || [];
    restoreFromUrl(list[list.length - 1] || '');
  }

  function resizeCanvas() {
    if (!canvas || !wrap) return;
    const rect = wrap.getBoundingClientRect();
    const prevData = ctx && canvas.width > 0 ? canvas.toDataURL() : '';
    canvas.width = Math.max(300, Math.round(rect.width));
    canvas.height = Math.max(200, Math.round(rect.height));
    if (prevData) restoreFromUrl(prevData);
  }

  function updateSlide(idx) {
    if (slides.length > 0) {
      current = Math.max(0, Math.min(slides.length - 1, idx));
      if (imgEl) imgEl.src = slides[current];
    }
    if (labelEl) labelEl.textContent = `${current + 1} / ${Math.max(1, slides.length)}`;
    thumbBtns.forEach((btn, i) => btn.classList.toggle('btn-teal', i === current));
    restoreCurrentInk();
  }

  function setTool(nextTool, color) {
    tool = nextTool;
    if (color) penColor = color;
    if (canvas) {
      const isDraw = DRAW_TOOLS.has(tool);
      canvas.style.pointerEvents = isDraw ? 'auto' : 'none';
      canvas.style.cursor = isDraw ? 'crosshair' : 'default';
    }
    if (laserDot && tool !== 'laser') laserDot.style.display = 'none';
    toolBtns.forEach((b) => {
      const bTool = b.getAttribute('data-board-tool');
      const bColor = b.getAttribute('data-board-color');
      const match = bTool === tool && (!bColor || bColor === penColor);
      b.classList.toggle('btn-teal', match);
    });
  }

  if (prevBtn) prevBtn.addEventListener('click', () => updateSlide(current - 1));
  if (nextBtn) nextBtn.addEventListener('click', () => updateSlide(current + 1));
  thumbBtns.forEach((btn) => {
    btn.addEventListener('click', () => updateSlide(Number(btn.getAttribute('data-slide-index') || 0)));
  });

  if (zoomInBtn && imgEl) {
    zoomInBtn.addEventListener('click', () => {
      zoom = Math.min(2.5, Number((zoom + 0.2).toFixed(1)));
      imgEl.style.transform = `scale(${zoom})`;
    });
  }
  if (zoomOutBtn && imgEl) {
    zoomOutBtn.addEventListener('click', () => {
      zoom = Math.max(0.6, Number((zoom - 0.2).toFixed(1)));
      imgEl.style.transform = `scale(${zoom})`;
    });
  }

  toolBtns.forEach((b) => {
    b.addEventListener('click', () => {
      setTool(b.getAttribute('data-board-tool') || 'none', b.getAttribute('data-board-color') || undefined);
    });
  });

  if (undoBtn && ctx && canvas) {
    undoBtn.addEventListener('click', () => {
      const key = activeKey();
      const list = slideStacks.get(key) || [];
      if (list.length > 0) list.pop();
      slideStacks.set(key, list);
      restoreFromUrl(list[list.length - 1] || '');
    });
  }

  if (clearBtn && ctx && canvas) {
    clearBtn.addEventListener('click', () => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      slideStacks.delete(activeKey());
    });
  }

  if (blankBtn && imgEl && blankEl) {
    blankBtn.addEventListener('click', () => {
      blankMode = !blankMode;
      imgEl.style.display = blankMode ? 'none' : 'block';
      blankEl.style.display = blankMode ? 'block' : 'none';
      blankBtn.classList.toggle('btn-teal', blankMode);
      blankBtn.textContent = blankMode ? '🖼 Slaydlarga qaytish' : '⬜ Oq doska';
      restoreCurrentInk();
    });
  }

  if (fsBtn) {
    fsBtn.addEventListener('click', () => {
      if (document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
      } else if (stage.requestFullscreen) {
        stage.requestFullscreen().catch(() => {});
      }
    });
    document.addEventListener('fullscreenchange', () => {
      const isFs = document.fullscreenElement === stage;
      fsBtn.textContent = isFs ? '✕ Chiqish (Esc)' : '⛶ Full Screen';
      if (wrap) wrap.style.maxHeight = isFs ? 'none' : '82vh';
      setTimeout(resizeCanvas, 80);
    });
  }

  if (wrap && laserDot) {
    wrap.addEventListener('pointermove', (e) => {
      if (tool !== 'laser') return;
      const r = wrap.getBoundingClientRect();
      laserDot.style.display = 'block';
      laserDot.style.left = `${e.clientX - r.left}px`;
      laserDot.style.top = `${e.clientY - r.top}px`;
    });
    wrap.addEventListener('pointerleave', () => {
      laserDot.style.display = 'none';
    });
  }

  function drawArrow(p1, p2) {
    if (!ctx) return;
    const headLen = 15;
    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    const angle = Math.atan2(dy, dx);
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.lineTo(p2.x - headLen * Math.cos(angle - Math.PI / 6), p2.y - headLen * Math.sin(angle - Math.PI / 6));
    ctx.moveTo(p2.x, p2.y);
    ctx.lineTo(p2.x - headLen * Math.cos(angle + Math.PI / 6), p2.y - headLen * Math.sin(angle + Math.PI / 6));
    ctx.stroke();
  }

  if (canvas && ctx) {
    const pos = (e) => {
      const r = canvas.getBoundingClientRect();
      return {
        x: ((e.clientX - r.left) / r.width) * canvas.width,
        y: ((e.clientY - r.top) / r.height) * canvas.height
      };
    };

    const applyStrokeStyle = () => {
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      if (tool === 'eraser') {
        ctx.globalCompositeOperation = 'destination-out';
        ctx.globalAlpha = 1;
        ctx.lineWidth = 26;
        ctx.strokeStyle = 'rgba(0,0,0,1)';
      } else if (tool === 'highlight') {
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 0.36;
        ctx.lineWidth = 22;
        ctx.strokeStyle = penColor;
      } else {
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 1;
        ctx.lineWidth = 3.5;
        ctx.strokeStyle = penColor;
      }
    };

    canvas.addEventListener('pointerdown', (e) => {
      if (!DRAW_TOOLS.has(tool)) return;
      drawing = true;
      canvas.setPointerCapture(e.pointerId);
      const p = pos(e);
      startPt = p;
      applyStrokeStyle();
      if (tool === 'rect' || tool === 'arrow' || tool === 'line') {
        shapeSnap = ctx.getImageData(0, 0, canvas.width, canvas.height);
      } else {
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
      }
    });

    canvas.addEventListener('pointermove', (e) => {
      if (!drawing || !DRAW_TOOLS.has(tool)) return;
      const p = pos(e);
      if (tool === 'rect' || tool === 'arrow' || tool === 'line') {
        if (shapeSnap) ctx.putImageData(shapeSnap, 0, 0);
        applyStrokeStyle();
        if (tool === 'rect' && startPt) {
          ctx.strokeRect(startPt.x, startPt.y, p.x - startPt.x, p.y - startPt.y);
        } else if (tool === 'line' && startPt) {
          ctx.beginPath();
          ctx.moveTo(startPt.x, startPt.y);
          ctx.lineTo(p.x, p.y);
          ctx.stroke();
        } else if (tool === 'arrow' && startPt) {
          drawArrow(startPt, p);
        }
      } else {
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
      }
    });

    const endDraw = () => {
      if (!drawing) return;
      drawing = false;
      startPt = null;
      shapeSnap = null;
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      pushSnapshot();
    };
    canvas.addEventListener('pointerup', endDraw);
    canvas.addEventListener('pointercancel', endDraw);
  }

  document.addEventListener('keydown', (e) => {
    if (e.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
    if (e.key === 'ArrowRight' || e.key === 'PageDown') {
      e.preventDefault();
      updateSlide(current + 1);
    } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
      e.preventDefault();
      updateSlide(current - 1);
    } else if (e.key === 'f' || e.key === 'F') {
      if (fsBtn) fsBtn.click();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && undoBtn) {
      e.preventDefault();
      undoBtn.click();
    }
  });

  window.addEventListener('resize', resizeCanvas);
  setTimeout(resizeCanvas, 120);
  updateSlide(0);
})();
