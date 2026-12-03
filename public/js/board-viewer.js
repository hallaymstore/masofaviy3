// HALLAYM EDU — Elektron Doska & Full-Screen Presentation Controller
(() => {
  const stage = document.getElementById('boardStage');
  if (!stage) return;

  let slides = [];
  try {
    slides = JSON.parse(stage.dataset.slides || '[]');
  } catch {}
  let current = 0;
  let zoom = 1;
  let blankMode = false;
  let tool = 'none'; // 'none' | 'pen' | 'laser'
  let penColor = '#ef4444';
  let drawing = false;
  // Store strokes per slide index so navigating slides doesn't scramble notes
  const slideImages = new Map();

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
  const zoomInBtn = document.getElementById('boardZoomInBtn');
  const zoomOutBtn = document.getElementById('boardZoomOutBtn');
  const thumbBtns = Array.from(document.querySelectorAll('.board-thumb-btn'));
  const toolBtns = Array.from(document.querySelectorAll('[data-board-tool]'));

  const ctx = canvas ? canvas.getContext('2d') : null;

  function resizeCanvas() {
    if (!canvas || !wrap) return;
    const rect = wrap.getBoundingClientRect();
    const prevData = ctx && canvas.width > 0 ? canvas.toDataURL() : null;
    canvas.width = Math.max(300, Math.round(rect.width));
    canvas.height = Math.max(200, Math.round(rect.height));
    if (prevData && ctx) {
      const i = new Image();
      i.onload = () => ctx.drawImage(i, 0, 0, canvas.width, canvas.height);
      i.src = prevData;
    }
  }

  function saveCurrentInk() {
    if (!canvas || !ctx) return;
    const key = blankMode ? 'blank' : String(current);
    slideImages.set(key, canvas.toDataURL());
  }

  function restoreInk() {
    if (!canvas || !ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const key = blankMode ? 'blank' : String(current);
    const saved = slideImages.get(key);
    if (saved) {
      const i = new Image();
      i.onload = () => ctx.drawImage(i, 0, 0, canvas.width, canvas.height);
      i.src = saved;
    }
  }

  function updateSlide(idx) {
    saveCurrentInk();
    if (slides.length > 0) {
      current = Math.max(0, Math.min(slides.length - 1, idx));
      if (imgEl) imgEl.src = slides[current];
    }
    if (labelEl) labelEl.textContent = `${current + 1} / ${Math.max(1, slides.length)}`;
    thumbBtns.forEach((btn, i) => {
      btn.classList.toggle('btn-teal', i === current);
    });
    restoreInk();
  }

  function setTool(nextTool, color) {
    tool = nextTool;
    if (color) penColor = color;
    if (canvas) {
      canvas.style.pointerEvents = tool === 'pen' ? 'auto' : 'none';
      canvas.style.cursor = tool === 'pen' ? 'crosshair' : 'default';
    }
    if (laserDot && tool !== 'laser') laserDot.style.display = 'none';
    toolBtns.forEach((b) => {
      const match =
        b.getAttribute('data-board-tool') === tool &&
        (tool !== 'pen' || b.getAttribute('data-board-color') === penColor);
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

  if (clearBtn && ctx && canvas) {
    clearBtn.addEventListener('click', () => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      slideImages.delete(blankMode ? 'blank' : String(current));
    });
  }

  if (blankBtn && imgEl && blankEl) {
    blankBtn.addEventListener('click', () => {
      saveCurrentInk();
      blankMode = !blankMode;
      imgEl.style.display = blankMode ? 'none' : 'block';
      blankEl.style.display = blankMode ? 'block' : 'none';
      blankBtn.classList.toggle('btn-teal', blankMode);
      blankBtn.textContent = blankMode ? '🖼 Slaydlarga qaytish' : '⬜ Oq doska';
      restoreInk();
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

  if (canvas && ctx) {
    const pos = (e) => {
      const r = canvas.getBoundingClientRect();
      return {
        x: ((e.clientX - r.left) / r.width) * canvas.width,
        y: ((e.clientY - r.top) / r.height) * canvas.height
      };
    };
    canvas.addEventListener('pointerdown', (e) => {
      if (tool !== 'pen') return;
      drawing = true;
      canvas.setPointerCapture(e.pointerId);
      const p = pos(e);
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.strokeStyle = penColor;
      ctx.lineWidth = 3.5;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!drawing || tool !== 'pen') return;
      const p = pos(e);
      ctx.lineTo(p.x, p.y);
      ctx.stroke();
    });
    const endDraw = () => { drawing = false; };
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
    }
  });

  window.addEventListener('resize', resizeCanvas);
  setTimeout(resizeCanvas, 120);
  updateSlide(0);
})();
