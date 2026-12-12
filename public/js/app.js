// HALLAYM EDU — MASOFAVIY 3 Standard Mode Progressive Enhancement
(() => {
  const root = document.documentElement;
  const basePath = root.dataset.basePath || '';

  const readPref = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
  const setPref = (key, value) => { try { localStorage.setItem(key,value); } catch {} };

  // Theme toggle
  const savedTheme = readPref('m3_theme');
  if (savedTheme === 'dark' || savedTheme === 'light') {
    root.dataset.theme = savedTheme;
  }
  document.querySelectorAll('[data-toggle-theme]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
      root.dataset.theme = next;
      setPref('m3_theme', next);
    });
  });

  // Sidebar mobile toggle & desktop collapse
  const sidebar = document.getElementById('appSidebar');
  const mobBtn = document.getElementById('mobileMenuBtn');
  const colBtn = document.getElementById('collapseSidebarBtn');
  if (mobBtn && sidebar) {
    const setMobile = (open, focus = false) => {
      sidebar.classList.toggle('is-open', open);
      mobBtn.setAttribute('aria-expanded', String(open));
      if (focus) mobBtn.focus();
    };
    mobBtn.addEventListener('click', () => setMobile(!sidebar.classList.contains('is-open')));
    document.addEventListener('click', (event) => {
      if (sidebar.classList.contains('is-open') && !sidebar.contains(event.target) && !mobBtn.contains(event.target)) setMobile(false);
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && sidebar.classList.contains('is-open')) setMobile(false,true);
    });
  }
  if (colBtn) {
    const setDesktop = (collapsed) => {
      root.classList.toggle('sidebar-collapsed',collapsed);
      colBtn.setAttribute('aria-expanded',String(!collapsed));
      colBtn.title=collapsed?'Menyuni kengaytirish':'Menyuni yig‘ish';
    };
    setDesktop(readPref('m3_sb_col') === '1');
    colBtn.addEventListener('click', () => {
      const collapsed = !root.classList.contains('sidebar-collapsed');
      setDesktop(collapsed);
      setPref('m3_sb_col', collapsed ? '1' : '0');
    });
  }

  // Login tabs + password toggle + menu
  const loginForm = document.getElementById('loginForm');
  if (loginForm) {
    try {
      for (let i = sessionStorage.length - 1; i >= 0; i--) {
        const key = sessionStorage.key(i);
        if (key && key.indexOf('m3_session_exam_draft_') === 0) sessionStorage.removeItem(key);
      }
    } catch {}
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
  // Remove exam drafts persisted by older builds on shared devices (keep UI preferences).
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key && key.indexOf('m3_exam_draft_') === 0) localStorage.removeItem(key);
    }
  } catch {}
  const examForm = document.getElementById('examAttemptForm');
  if (examForm) {
    const draftUrl = examForm.getAttribute('data-draft-url') || '';
    const csrf = examForm.getAttribute('data-csrf') || '';
    const storageKey = 'm3_session_exam_draft_' + (examForm.getAttribute('data-attempt-id') || '0');
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey) || '{}');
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
      try { sessionStorage.setItem(storageKey, JSON.stringify(answers)); } catch {}
      if (draftUrl) {
        fetch(draftUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
          body: JSON.stringify({ answers })
        }).catch(() => {});
      }
    });
    examForm.addEventListener('submit', () => {
      try { sessionStorage.removeItem(storageKey); } catch {}
    });
  }

  const roomRoot = document.getElementById('webrtcRoomRoot');
  if (roomRoot) {
    const ver = document.documentElement.getAttribute('data-asset-ver') || '';
    const script = document.createElement('script');
    script.src = `${basePath}/public/js/webrtc-room.bundle.js${ver ? '?v=' + encodeURIComponent(ver) : ''}`;
    script.defer = true;
    document.body.appendChild(script);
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
