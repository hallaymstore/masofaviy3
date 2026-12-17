// HALLAYM EDU — MASOFAVIY 3 Standard Mode Progressive Enhancement
(() => {
  const root = document.documentElement;
  const basePath = root.dataset.basePath || '';

  // Theme and drawer: preserve controls even if storage is disabled.
  function readPref(key) { try { return localStorage.getItem(key); } catch { return null; } }
  function savePref(key, value) { try { localStorage.setItem(key, value); } catch {} }
  const systemTheme = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  const savedTheme = readPref('m3_theme');
  function applyTheme(theme) {
    root.dataset.theme = theme;
    document.querySelectorAll('[data-toggle-theme]').forEach((btn) => {
      btn.setAttribute('aria-pressed', theme === 'dark' ? 'true' : 'false');
      btn.setAttribute('aria-label', theme === 'dark' ? 'Kunduzgi rejim' : 'Tungi rejim');
      btn.title = theme === 'dark' ? 'Kunduzgi rejim' : 'Tungi rejim';
      const svg = btn.querySelector('svg');
      if (svg) svg.innerHTML = theme === 'dark'
        ? '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2"/>'
        : '<path d="M20.9 13.1A9 9 0 0 1 10.9 3.1 9 9 0 1 0 20.9 13.1z"/>';
    });
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = theme === 'dark' ? '#151b25' : '#f6f7fb';
  }
  applyTheme(savedTheme === 'dark' || savedTheme === 'light' ? savedTheme : systemTheme && systemTheme.matches ? 'dark' : 'light');
  document.querySelectorAll('[data-toggle-theme]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
      savePref('m3_theme', next);
      applyTheme(next);
    });
  });
  if (systemTheme && systemTheme.addEventListener) systemTheme.addEventListener('change', e => {
    if (!readPref('m3_theme')) applyTheme(e.matches ? 'dark' : 'light');
  });

  const sidebar = document.getElementById('appSidebar');
  const mobBtn = document.getElementById('mobileMenuBtn');
  const moreBtn = document.getElementById('mobileMoreBtn');
  const closeBtn = document.getElementById('mobileCloseBtn');
  const scrim = document.getElementById('mobileScrim');
  const colBtn = document.getElementById('collapseSidebarBtn');
  let drawerTrigger = null;
  function setDrawer(open, trigger) {
    if (!sidebar) return;
    if (open && trigger) drawerTrigger = trigger;
    sidebar.classList.toggle('is-open', open);
    root.classList.toggle('drawer-open', open);
    if (scrim) scrim.hidden = !open;
    [mobBtn, moreBtn].forEach(b => { if (b) b.setAttribute('aria-expanded', String(open)); });
    if (open && closeBtn) closeBtn.focus();
    if (!open && drawerTrigger) { drawerTrigger.focus(); drawerTrigger = null; }
  }
  [mobBtn, moreBtn].forEach(b => { if (b && sidebar) b.addEventListener('click', () => setDrawer(!sidebar.classList.contains('is-open'), b)); });
  [closeBtn, scrim].forEach(b => { if (b) b.addEventListener('click', () => setDrawer(false)); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && root.classList.contains('drawer-open')) setDrawer(false); });
  if (sidebar) sidebar.querySelectorAll('a').forEach(a => a.addEventListener('click', () => { if (root.classList.contains('drawer-open')) setDrawer(false); }));
  const wide = window.matchMedia ? window.matchMedia('(min-width: 921px)') : null;
  if (wide && wide.addEventListener) wide.addEventListener('change', e => { if (e.matches && root.classList.contains('drawer-open')) setDrawer(false); });
  if (colBtn) {
    if (readPref('m3_sb_col') === '1') root.classList.add('sidebar-collapsed');
    colBtn.addEventListener('click', () => {
      const collapsed = root.classList.toggle('sidebar-collapsed');
      savePref('m3_sb_col', collapsed ? '1' : '0');
    });
  }

  // Login tabs + password toggle + menu
  const loginForm = document.getElementById('loginForm');
  if (loginForm) {
    const authTypeInput = document.getElementById('authTypeInput');
    const otpWrap = document.getElementById('otpFieldWrap');
    const loginHint = document.getElementById('loginHint');
    document.querySelectorAll('[data-login-tab]').forEach((tab) => {
      tab.addEventListener('click', () => {
        const mode = tab.dataset.loginTab;
        document.querySelectorAll('[data-login-tab]').forEach((t) => t.classList.toggle('is-active', t === tab));
        if (authTypeInput) authTypeInput.value = mode;
        if (otpWrap) otpWrap.classList.toggle('hidden', mode !== 'local');
        if (loginHint) {
          loginHint.textContent = mode === 'hemis'
            ? 'student.kstu.uz dagi Talaba ID va parolingiz bilan kiring.'
            : 'Admin, o‘qituvchi yoki xodim hisobi bilan kiring.';
        }
      });
    });

    const togglePw = document.getElementById('togglePwBtn');
    const pwInput = document.getElementById('passwordInput');
    if (togglePw && pwInput) {
      togglePw.addEventListener('click', () => {
        pwInput.type = pwInput.type === 'password' ? 'text' : 'password';
      });
    }

    const menuBtn = document.getElementById('loginMenuBtn');
    const menuPanel = document.getElementById('loginMenuPanel');
    if (menuBtn && menuPanel) {
      menuBtn.addEventListener('click', () => menuPanel.classList.toggle('hidden'));
    }
  }

  // Lazy-load modern WebRTC bundle ONLY when on a live room page
  // Auto-save exam answers in background so brief network drops don't lose work
  const examForm = document.getElementById('examAttemptForm');
  if (examForm) {
    const draftUrl = examForm.getAttribute('data-draft-url') || '';
    const csrf = examForm.getAttribute('data-csrf') || '';
    const storageKey = 'm3_exam_draft_' + (examForm.getAttribute('data-attempt-id') || '0');
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || '{}');
      Object.keys(saved).forEach((k) => {
        const inp = examForm.querySelector(`input[name="${k}"][value="${saved[k]}"]`);
        if (inp) inp.checked = true;
      });
    } catch {}
    examForm.addEventListener('change', () => {
      const answers = {};
      examForm.querySelectorAll('input[type="radio"]:checked').forEach((el) => {
        answers[el.name] = el.value;
      });
      try { localStorage.setItem(storageKey, JSON.stringify(answers)); } catch {}
      if (draftUrl) {
        fetch(draftUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
          body: JSON.stringify({ answers })
        }).catch(() => {});
      }
    });
    examForm.addEventListener('submit', () => {
      try { localStorage.removeItem(storageKey); } catch {}
    });
  }

  const roomRoot = document.getElementById('webrtcRoomRoot');
  if (roomRoot) {
    root.classList.add('live-room-page');
    const ver = document.documentElement.getAttribute('data-asset-ver') || '';
    const script = document.createElement('script');
    script.src = `${basePath}/public/js/webrtc-room.bundle.js${ver ? '?v=' + encodeURIComponent(ver) : ''}`;
    script.defer = true;
    document.body.appendChild(script);
  }

  if (document.getElementById('whiteboardStudio')) {
    const s = document.createElement('script');
    s.src = basePath + '/public/js/whiteboard-studio.js?v=' + encodeURIComponent(root.dataset.assetVer || '');
    s.defer = true;
    document.body.appendChild(s);
  }
  const boardStage = document.getElementById('boardStage');
  if (boardStage) {
    const ver = document.documentElement.getAttribute('data-asset-ver') || '';
    const script = document.createElement('script');
    script.src = `${basePath}/public/js/board-viewer.js${ver ? '?v=' + encodeURIComponent(ver) : ''}`;
    script.defer = true;
    document.body.appendChild(script);
  }
})();
