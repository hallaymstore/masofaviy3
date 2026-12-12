import { compactNavigation, roleWorkbench, type NavItem, type NavGroup } from './role-workbench.js';
export type { NavItem, NavGroup } from './role-workbench.js';
import { isPersonalPanel } from '../auth/panel-context.js';
import { academicScope } from '../academic/academic-periods.js';
import { isScopeLimitedLeadership } from './leadership-policy.js';
import { isPublicAssistantStaff } from './public-assistant-policy.js';
import { mayOpenLab } from './lab-catalog.js';
import { config } from '../config.js';
import type { AuthUser } from '../auth/session.js';
import { ALL_ROLES } from '../security/rbac.js';

export const ASSET_VER = Date.now().toString(36);
export const WEEKDAYS = ['', 'Dushanba', 'Seshanba', 'Chorshanba', 'Payshanba', 'Juma', 'Shanba', 'Yakshanba'];
const ROLE_LABEL_MAP = new Map<string, string>(ALL_ROLES.map((r) => [r.code, r.label]));

export function roleLabel(code: string): string {
  return ROLE_LABEL_MAP.get(code) || code;
}

export function localTodayWeekday(): number {
  const localMs = Date.now() + config.utcOffsetMinutes * 60_000;
  const d = new Date(localMs).getUTCDay();
  return d === 0 ? 7 : d;
}

export function localNowHHMM(): string {
  const localMs = Date.now() + config.utcOffsetMinutes * 60_000;
  return new Date(localMs).toISOString().slice(11, 16);
}

export function fmtDate(d: Date | string | null | undefined, withTime = false): string {
  if (!d) return '—';
  const dt = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(dt.getTime())) return '—';
  const shifted = new Date(dt.getTime() + config.utcOffsetMinutes * 60_000);
  const iso = shifted.toISOString();
  return withTime ? `${iso.slice(0, 10)} ${iso.slice(11, 16)}` : iso.slice(0, 10);
}

export function lessonTypeBadge(t: string): string {
  if (t === 'practice') return '<span class="badge badge-blue">Amaliy</span>';
  if (t === 'seminar') return '<span class="badge badge-violet">Seminar</span>';
  if (t === 'lab') return '<span class="badge badge-warn">Labaratoriya</span>';
  return '<span class="badge badge-teal">Ma’ruza</span>';
}

export function execStatusBadge(m: string | null | undefined, secs = 0): string {
  if (m === 'online_held') return `<span class="badge badge-ok">Onlayn o‘tildi (${Math.max(5, Math.round(secs / 60))} daq)</span>`;
  if (m === 'offline_held') return '<span class="badge">Offline o‘tilgan</span>';
  if (m === 'live_active') return `<span class="badge badge-ok"><span class="live-dot"></span>Hozir jonli (${Math.floor(secs / 60)} daq)</span>`;
  if (m === 'test_short') return `<span class="badge badge-warn">Qisqa test (${secs} s)</span>`;
  return '<span class="badge badge-teal">Rejada (80 daq)</span>';
}

export function controlTypeLabel(c: string): string {
  if (c === 'midterm') return 'Oraliq nazorat';
  if (c === 'final') return 'Yakuniy nazorat';
  if (c === 'total') return 'Umumiy natija';
  if (c === 'attendance') return 'Davomat bali';
  return 'Joriy baho';
}

export function gradeSourceLabel(s: string): string {
  if (s === 'hemis_sync') return 'HEMIS';
  if (s === 'assignment') return 'Topshiriq';
  if (s === 'exam') return 'Test';
  if (s === 'attendance_auto') return 'Avto davomat';
  return 'O‘qituvchi';
}

export function attendanceStatusBadge(st: string): string {
  if (st === 'present') return '<span class="badge badge-ok">Qatnashdi</span>';
  if (st === 'late') return '<span class="badge badge-warn">Kechikdi</span>';
  if (st === 'excused') return '<span class="badge badge-blue">Sababli</span>';
  return '<span class="badge badge-err">Qatnashmadi</span>';
}

export function attendanceMethodLabel(m: string): string {
  if (m === 'hemis_sync') return 'HEMIS';
  if (m === 'live_auto') return 'Jonli dars (avto)';
  if (m === 'qr_pin') return 'QR / PIN';
  return 'Qo‘lda';
}

export function esc(s: unknown): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#039;'
  }[c] || c));
}

export function renderLoginPage(opts: {
  mode: 'lite' | 'standard';
  error?: string;
  hemisReachable?: boolean;
  hemisStudentsCount?: number;
}): string {
  const bp = config.basePath;
  const isLite = opts.mode === 'lite';

  if (isLite) {
    return `<!doctype html>
<html lang="uz">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Kirish · ${esc(config.institutionShort)} Masofaviy 3 (Lite)</title>
<style>
body{margin:0;padding:12px;background:#f4f7fb;color:#0f172a;font:15px/1.45 Arial,sans-serif}
.box{max-width:420px;margin:16px auto;background:#fff;border:1px solid #cbd5e1;border-top:4px solid #0d9488;padding:16px;border-radius:6px}
.hd{text-align:center;margin-bottom:12px}
.hd img{width:64px;height:64px;border-radius:50%}
h1{font-size:17px;margin:8px 0 2px}
p{margin:0 0 8px;color:#475569;font-size:13px}
label{display:block;font-weight:700;margin:8px 0 3px;font-size:13px}
input,select,button{width:100%;box-sizing:border-box;padding:9px;border:1px solid #94a3b8;border-radius:4px;font:inherit}
button{background:#0b4fd8;color:#fff;border-color:#0b4fd8;font-weight:700;margin-top:10px;cursor:pointer}
.err{background:#fef2f2;border:1px solid #fca5a5;color:#991b1b;padding:8px;border-radius:4px;margin-bottom:10px}
.ft{text-align:center;margin-top:12px;font-size:12px;color:#475569}
</style>
</head>
<body>
<div class="box">
  <div class="hd">
    <img src="${bp}/public/img/qdtu-logo.png" alt="QDTU">
    <h1>${esc(config.institutionName)}</h1>
    <p>HALLAYM EDU · MASOFAVIY 3 (Ultra Lite rejim)</p>
  </div>
  ${opts.error ? `<div class="err">${esc(opts.error)}</div>` : ''}
  <form method="post" action="${bp}/auth/login-form">
    <input type="hidden" name="mode" value="lite">
    <label for="authType">Kirish turi</label>
    <select id="authType" name="authType">
      <option value="hemis">HEMIS (Talaba ID)</option>
      <option value="local">Xodim / Admin hisobi</option>
    </select>
    <label for="login">Talaba ID / Login</label>
    <input id="login" name="login" type="text" required autocomplete="username" placeholder="Masalan: 538221000111">
    <label for="password">Parol</label>
    <input id="password" name="password" type="password" required autocomplete="current-password" placeholder="Parolingiz">
    <label for="otp">2FA kod (faqat admin uchun)</label>
    <input id="otp" name="otp" type="text" inputmode="numeric" placeholder="Ixtiyoriy 6 xonali kod">
    <button type="submit">Kirish</button>
  </form>
  <div class="ft">
    <p>HEMIS holati: ${opts.hemisReachable ? 'Ulangan' : 'Tekshirilmoqda'}</p>
    <a href="${bp}/login?mode=standard">Standart ko‘rinishga o‘tish</a>
  </div>
</div>
</body>
</html>`;
  }

  return `<!doctype html>
<html lang="uz" data-theme="light" data-base-path="${esc(bp)}" data-asset-ver="${ASSET_VER}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Kirish | ${esc(config.institutionName)} · MASOFAVIY 3</title>
<link rel="icon" href="${bp}/public/img/qdtu-logo.png">
<link rel="stylesheet" href="${bp}/public/css/app.css?v=${ASSET_VER}">
</head>
<body class="login-page">
  <main class="login-card">
    <div class="login-top-tools">
      <button type="button" class="btn btn-sm" data-toggle-theme title="Tungi/Kunduzgi rejim">◐</button>
      <button type="button" id="loginMenuBtn" class="btn btn-sm" title="Qo‘shimcha imkoniyatlar">⋮</button>
    </div>

    <div class="login-brand">
      <img src="${bp}/public/img/qdtu-logo.png" alt="Qarshi davlat texnika universiteti logotipi">
      <h1>${esc(config.institutionName)}</h1>
      <p>HALLAYM EDU · MASOFAVIY 3 axborot-ta’lim tizimi</p>
    </div>

    <div id="loginMenuPanel" class="login-menu-panel hidden">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
        <span>HEMIS Student API:</span>
        <span class="badge ${opts.hemisReachable ? 'badge-ok' : 'badge-warn'}">${opts.hemisReachable ? 'Faol (student.kstu.uz)' : 'Aloqa tekshirilmoqda'}</span>
      </div>
      ${opts.hemisStudentsCount ? `<div style="margin-bottom:6px;color:var(--muted)">OTM talabalar soni (HEMIS): <b>${opts.hemisStudentsCount}</b></div>` : ''}
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px">
        <a class="btn btn-sm" href="${bp}/login?mode=lite">Ultra Lite rejim (2G/3G)</a>
        <a class="btn btn-sm" href="https://student.kstu.uz/dashboard/reset" target="_blank" rel="noopener">HEMIS parolni tiklash</a>
      </div>
    </div>

    ${opts.error ? `<div class="alert alert-err" role="alert">${esc(opts.error)}</div>` : ''}

    <div class="login-tabs" role="tablist">
      <button type="button" class="login-tab is-active" data-login-tab="hemis">HEMIS (Talaba ID)</button>
      <button type="button" class="login-tab" data-login-tab="local">Xodim / Admin</button>
    </div>

    <p id="loginHint" style="margin:0 0 12px;color:var(--muted);font-size:13px">student.kstu.uz dagi Talaba ID va parolingiz bilan kiring.</p>

    <form id="loginForm" method="post" action="${bp}/auth/login-form">
      <input type="hidden" id="authTypeInput" name="authType" value="hemis">
      <input type="hidden" name="mode" value="standard">

      <div class="field">
        <label for="loginInput">Talaba ID yoki Login</label>
        <input id="loginInput" name="login" type="text" required autocomplete="username" placeholder="Masalan: 538221000111">
      </div>

      <div class="field">
        <label for="passwordInput">Parol</label>
        <div style="display:flex;gap:6px">
          <input id="passwordInput" name="password" type="password" required autocomplete="current-password" placeholder="Parol">
          <button type="button" id="togglePwBtn" class="btn btn-sm" aria-label="Parolni ko‘rsatish">👁</button>
        </div>
      </div>

      <div id="otpFieldWrap" class="field hidden">
        <label for="otpInput">2FA Tasdiqlash kodi (TOTP)</label>
        <input id="otpInput" name="otp" type="text" inputmode="numeric" placeholder="6 xonali kod">
      </div>

      <button type="submit" class="btn btn-primary btn-block" style="padding:11px">Tizimga kirish</button>
    </form>

    <div style="margin-top:10px;display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:12.5px">
      <a href="${bp}/login?mode=lite">📱 Kuchsiz telefonlar (Lite)</a>
      <a href="https://student.kstu.uz" target="_blank" rel="noopener">student.kstu.uz</a>
    </div>
  </main>

  <footer class="login-foot">
    <b>Masofaviy 3.0</b> · QDTU · Ultra Lite &amp; WebRTC SFU · ${new Date().toISOString().slice(0, 10)}
  </footer>
  <script src="${bp}/public/js/app.js?v=${ASSET_VER}" defer></script>
</body>
</html>`;
}

export function buildNavGroups(user: AuthUser): NavGroup[] {
  const isStudent = user.primaryRole === 'talaba';
  const isTeacher = user.primaryRole === 'oqituvchi';

  const groups: NavGroup[] = [
    {
      title: 'Bosh sahifa',
      items: [
        { href: '/', label: isStudent ? 'Talaba kabineti' : isTeacher ? 'O‘qituvchi paneli' : 'Boshqaruv paneli', ico: '⌂', key: 'home' },
        { href: '/search', label: 'Umumiy qidiruv', ico: '⌕', key: 'search' },
        { href: '/communications', label: 'E’lonlar va arizalar', ico: '✉', key: 'comm' }
      ]
    }
  ];

  if (user.permissions.has('tasks.view') || user.permissions.has('tasks.assign')) {
    groups[0].items.push({ href: '/tasks', label: 'Xizmat topshiriqlari', ico: '✓', key: 'tasks' });
  }

  const learningItems: NavItem[] = [
    ...(isPersonalPanel(user) ? [{ href: '/subjects', label: 'Mening fanlarim', ico: '▤', key: 'subjects' }] : []),
    ...(user.permissions.has('schedule.view') ? [{ href: '/schedule', label: isStudent ? 'Guruh jadvali' : isTeacher ? 'Dars jadvalim' : 'Tashkilot jadvali', ico: '▦', key: 'schedule' }] : [])
  ];
  if (academicScope(user)) learningItems.push({ href: '/academic-periods', label: 'Semestr va sessiyalar', ico: '◷', key: 'academic-periods' });
  if (isStudent || isTeacher || user.permissions.has('library.view') || user.permissions.has('live.join') || user.permissions.has('live.host')) {
    learningItems.push({ href: '/interactive-lessons', label: 'Interaktiv ma’ruzalar', ico: '✧', key: 'interactive-lessons' });
  }
  if (mayOpenLab(user)) learningItems.push({ href: '/lab', label: 'Virtual laboratoriya', ico: '⚗', key: 'lab' });
  if (isStudent || isTeacher || user.permissions.has('attendance.view') || user.permissions.has('schedule.manage')) {
    learningItems.push({ href: '/classroom-streams', label: 'Auditoriya kameralari', ico: '◉', key: 'classroom-streams' });
  }
  if (user.permissions.has('schedule.manage')) {
    learningItems.push({ href: '/manage-classroom-cameras', label: 'Kamera sozlamalari', ico: '⚙', key: 'manage-classroom-cameras' });
  }
  if (isStudent || isTeacher || user.permissions.has('schedule.manage') || user.permissions.has('users.manage') || user.permissions.has('grades.manage')) {
    learningItems.push({ href: '/reminders', label: 'Vazifalar va eslatmalar', ico: '◷', key: 'reminders' });
  }
  if (isPersonalPanel(user) && (user.permissions.has('live.join') || user.permissions.has('live.host'))) {
    learningItems.unshift({ href: '/live', label: 'Jonli darslar', ico: '◉', key: 'live' });
  }
  if (isPersonalPanel(user)) {
    learningItems.push({ href: '/courses', label: 'Topshiriqlar', ico: '✎', key: 'courses' });
    learningItems.push({ href: '/recordings', label: 'Dars yozuvlari', ico: '▶', key: 'recordings' });
  }
  if (learningItems.length) groups.push({ title: isPersonalPanel(user) ? 'O‘quv jarayoni' : 'Akademik nazorat', items: learningItems });

  const assessItems: NavItem[] = [];
  if (user.permissions.has('attendance.view')) assessItems.push({ href: '/attendance', label: 'Davomat', ico: '✓', key: 'attendance' });
  if (user.permissions.has('grades.view')) assessItems.push({ href: '/grades', label: isStudent ? 'Baholarim' : 'Elektron jurnal', ico: '★', key: 'grades' });
  if (user.permissions.has('exams.take') || user.permissions.has('exams.manage')) {
    assessItems.push({ href: '/exams', label: 'Testlar va nazorat', ico: '☑', key: 'exams' });
  }
  if (assessItems.length) {
    groups.push({ title: 'Nazorat va baholash', items: assessItems });
  }

  if (user.permissions.has('library.view') || user.permissions.has('library.manage')) {
    groups.push({
      title: 'Kutubxona',
      items: [{ href: '/library', label: user.permissions.has('library.manage') ? 'Kutubxona fondi' : 'Elektron kutubxona', ico: '▤', key: 'library' }]
    });
  }

  const mgmtItems: NavItem[] = [];
  if (!isScopeLimitedLeadership(user.primaryRole) && user.permissions.has('admin.dashboard')) mgmtItems.push({ href: '/admin', label: 'Admin statistika', ico: '◫', key: 'admin' });
  if (user.permissions.has('rector.audit')) mgmtItems.push({ href: isScopeLimitedLeadership(user.primaryRole) ? '/academic-overview' : '/rector', label: 'Darslar va jadval nazorati', ico: '⚖', key: 'rector' });
  if (user.permissions.has('employees.view')) mgmtItems.push({ href: '/directory', label: 'Xodimlar va o‘qituvchilar', ico: '♙', key: 'directory' });
  if (user.permissions.has('structure.manage') || user.permissions.has('users.manage') || user.permissions.has('schedule.manage')) {
    mgmtItems.push({ href: '/manage', label: 'Tuzilma va import', ico: '⚙', key: 'manage' });
  }
  if (user.permissions.has('monitoring.view') || user.permissions.has('tech.bugs')) {
    mgmtItems.push({ href: '/monitoring', label: 'Texnik nazorat va xatolar', ico: '⚡', key: 'monitoring' });
  }
  if (mgmtItems.length) {
    groups.push({ title: 'Boshqaruv va nazorat', items: mgmtItems });
  }

  groups.push({
    title: 'Sozlamalar',
    items: [
      { href: '/profile', label: 'Profil va xavfsizlik', ico: '◎', key: 'profile' },
      { href: '/bugs', label: 'Muammo xabar qilish', ico: '⚑', key: 'bugs' }
    ]
  });
  return groups;
}

export function renderAppShell(opts: {
  user: AuthUser;
  activeKey: string;
  title: string;
  bodyHtml: string;
  flash?: { ok?: string; err?: string };
}): string {
  const bp = config.basePath;
  const original = buildNavGroups(opts.user);
  const groups = compactNavigation(opts.user, original);
  const workbench = opts.activeKey === 'home' ? roleWorkbench(opts.user, original) : null;
  const flashHtml = `${opts.flash?.err ? `<div class="alert alert-err">${esc(opts.flash.err)}</div>` : ''}${opts.flash?.ok ? `<div class="alert alert-ok">${esc(opts.flash.ok)}</div>` : ''}`;

  const flatLinks = groups.flatMap((g) => g.items);
  const activeItem = flatLinks.find((i) => i.key === opts.activeKey);
  const activeHref = activeItem ? activeItem.href : '/';
  const roleDisplay = roleLabel(opts.user.primaryRole);
  const pinnedGroup = groups[0];
  const initialGroup = groups.find(g => g.items.some(i=>i.key===opts.activeKey)) ?? pinnedGroup;
  const shortcutHtml = workbench ? `<section class="role-workbench" aria-labelledby="workbenchHeading">
    <div><h2 id="workbenchHeading">${esc(workbench.title)}</h2><p>${esc(workbench.summary)}</p></div>
    <ul>${workbench.links.map(i=>`<li><a href="${esc(bp+i.href)}">${esc(i.label)} <span aria-hidden="true">→</span></a></li>`).join('')}</ul>
  </section>` : '';
  const liteNavLink = (i: NavItem) => `<a href="${esc(bp+i.href)}" class="${i.key===opts.activeKey?'act':''}"${i.key===opts.activeKey?' aria-current="page"':''}>${esc(i.label)}</a>`;
  if (opts.user.deviceProfile === 'lite') {
    const standardHref = `${bp}${activeHref}?mode=standard`;
    return `<!doctype html>
<html lang="uz">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(opts.title)} · Masofaviy 3 Lite</title>
<style>
*,*:before,*:after{box-sizing:border-box}
body{margin:0;font:14px/1.45 Arial,sans-serif;background:#f4f7fb;color:#0f172a}
header{background:#0b4fd8;color:#fff;padding:10px 14px}
header a{color:#fff;text-decoration:none;background:#0d9488;padding:5px 10px;border-radius:5px;font-weight:700;font-size:12px}
nav{background:#fff;border-bottom:1px solid #cbd5e1;padding:8px 12px;display:flex;flex-wrap:wrap;gap:5px}
nav a{display:inline-block;padding:5px 9px;border-radius:5px;color:#0f172a;text-decoration:none;font-size:12.5px;border:1px solid #cbd5e1;background:#f8fafc}
.lite-more{padding:6px 12px;background:#fff;border-bottom:1px solid #cbd5e1}.lite-more summary{padding:5px 0;cursor:pointer;color:#16496b;font-weight:700}.lite-more nav{padding:6px 0;border:0}.lite-more p{margin:6px 0 0;font-weight:700}.role-workbench{background:#e9f5f2;border:1px solid #bbd7d1;padding:10px 12px;margin-bottom:12px}.role-workbench h2{font-size:16px;margin:0}.role-workbench p{margin:4px 0 0}.role-workbench ul{padding:0;margin:8px 0 0;list-style:none}.role-workbench li{display:inline-block;margin:0 8px 4px 0}.role-workbench li a{color:#124b54;font-weight:700}
nav a.act{background:#0d9488;color:#fff;border-color:#0d9488;font-weight:700}
main{max-width:1040px;margin:14px auto;padding:0 12px}
.card,.hero-banner,.item-card,.day-card,.subject-grade-card,.kpi{background:#fff;border:1px solid #cbd5e1;border-radius:8px;padding:12px 14px;margin-bottom:12px}
.hero-banner{background:#eff6ff;border-left:4px solid #0d9488}
.kpi{border-left:4px solid #0b4fd8}.kpi.teal{border-left-color:#0d9488}.kpi.ok{border-left-color:#059669}.kpi.warn{border-left-color:#d97706}.kpi.violet{border-left-color:#6d28d9}
.kpi-val{font-size:20px;font-weight:700}.kpi-lbl{font-size:12px;color:#475569;margin-top:2px}
.grid,.item-grid,.day-grid{display:grid;gap:10px;grid-template-columns:repeat(auto-fit,minmax(230px,1fr))}
.filter-pills{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px}
.pill,.badge{display:inline-block;padding:3px 8px;border-radius:4px;font-size:12px;border:1px solid #cbd5e1;background:#f8fafc;color:#0f172a;text-decoration:none}
.pill.is-active{background:#0b4fd8;color:#fff;border-color:#0b4fd8}
.badge-ok{background:#ecfdf5;color:#065f46;border-color:#a7f3d0}.badge-warn{background:#fffbeb;color:#92400e;border-color:#fde68a}.badge-err{background:#fef2f2;color:#991b1b;border-color:#fecaca}.badge-teal,.badge-blue{background:#e6f7f5;color:#0f766e}
.section-head{border-bottom:1px solid #e2e8f0;padding-bottom:6px;margin-bottom:10px}.section-head h2,.section-head h3{margin:0;font-size:16px}
.lesson-slot{border-bottom:1px solid #e2e8f0;padding:8px 0}.lesson-time{font-weight:700;color:#0b4fd8;margin-bottom:3px}
.grade-chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}.grade-chip{border:1px solid #cbd5e1;padding:6px 8px;border-radius:5px;background:#f8fafc}
.alert-err{background:#fef2f2;border:1px solid #fca5a5;color:#991b1b;padding:8px 10px;border-radius:5px;margin-bottom:10px}
.alert-ok{background:#ecfdf5;border:1px solid #a7f3d0;color:#065f46;padding:8px 10px;border-radius:5px;margin-bottom:10px}
.table-wrap{overflow-x:auto}table{width:100%;border-collapse:collapse;font-size:13px}th,td{border:1px solid #cbd5e1;padding:7px;text-align:left}th{background:#f8fafc}
label{display:block;font-weight:700;font-size:12.5px;margin:0 0 4px}
input[type=text],input[type=password],input[type=number],input[type=time],input[type=date],select,textarea{width:100%;font:inherit;padding:7px 9px;border:1px solid #94a3b8;border-radius:5px;margin-bottom:8px;background:#fff}
button,.btn{display:inline-block;font:inherit;font-weight:700;padding:7px 12px;border-radius:5px;border:1px solid #0b4fd8;background:#0b4fd8;color:#fff;cursor:pointer;text-decoration:none}
.btn-sm{padding:4px 8px;font-size:12px}.btn-teal{background:#0d9488;border-color:#0d9488}.btn-danger{background:#dc2626;border-color:#dc2626}
</style>
</head>
<body>
<header>
  <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px">
    <b>QDTU · MASOFAVIY 3 (Lite)</b>
    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
      <span>${esc(opts.user.fullName)} (${esc(roleDisplay)})</span>
      <a href="${standardHref}">Standart ko‘rinish →</a>
      <form method="post" action="${bp}/auth/logout-form" style="margin:0">
        <input type="hidden" name="_csrf" value="${esc(opts.user.csrfToken)}">
        <button type="submit" class="btn btn-sm">Chiqish</button>
      </form>
    </div>
  </div>
</header>
<nav aria-label="Tezkor bo‘limlar">
  ${(pinnedGroup?.items ?? []).map(liteNavLink).join('')}
</nav>
${groups.length>1 ? `<details class="lite-more"${initialGroup!==pinnedGroup?' open':''}><summary>Barcha bo‘limlar</summary>
  <nav aria-label="Qolgan bo‘limlar">${groups.slice(1).map(g=>g.items.map(liteNavLink).join('')).join('')}</nav></details>` : ''}
<main id="mainContent">
  ${shortcutHtml}
  ${flashHtml}
  ${opts.bodyHtml}
</main>
<script id="v3-session-page" src="${bp}/public/js/session-page.js?v=2" data-check="${bp}/api/auth/session-context" data-key="${esc(opts.user.csrfToken + ':' + opts.user.primaryRole + ':' + opts.user.actualRole)}"></script>
<script src="${bp}/public/js/legacy-es5.js?v=${ASSET_VER}"></script>
</body>
</html>`;
  }

  return `<!doctype html>
<html lang="uz" data-theme="light" data-base-path="${esc(bp)}" data-asset-ver="${ASSET_VER}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#0b4fd8">
<title>${esc(opts.title)} · ${esc(config.institutionShort)} Masofaviy 3</title>
<link rel="icon" href="${bp}/public/img/qdtu-logo.png">
<link rel="manifest" href="${bp}/public/manifest.webmanifest">
<link rel="stylesheet" href="${bp}/public/css/app.css?v=${ASSET_VER}">
</head>
<body>
<a class="shell-skip" href="#mainContent">Asosiy mazmunga o‘tish</a>
<div class="app-shell">
  <aside id="appSidebar" class="sidebar" aria-label="Asosiy navigatsiya">
    <div class="sidebar-head">
      <div class="sidebar-brand">
        <img src="${bp}/public/img/qdtu-logo.png" alt="QDTU">
        <div class="sidebar-brand-meta">
          <b>HALLAYM EDU</b>
          <small>MASOFAVIY 3 · QDTU</small>
        </div>
      </div>
      <button type="button" id="collapseSidebarBtn" class="btn btn-sm" aria-controls="appSidebar" aria-expanded="true" title="Menyuni yig‘ish">«</button>
    </div>
    <nav class="nav-wrap" aria-label="Kabinet bo‘limlari">
      ${groups
        .map(
          (g) => `<details class="nav-group"${g===pinnedGroup || g===initialGroup ? ' open' : ''}>
            <summary aria-label="${esc(g.title)}"><span>${esc(g.title)}</span><span aria-hidden="true">⌄</span></summary>
            ${g.items
              .map(
                (it) => `<a class="nav-link ${it.key === opts.activeKey ? 'is-active' : ''}" href="${esc(bp+it.href)}" aria-label="${esc(it.label)}" title="${esc(it.label)}"${it.key===opts.activeKey?' aria-current="page"':''}>
                  <span class="nav-ico">${it.ico}</span>
                  <span class="nav-label">${esc(it.label)}</span>
                </a>`
              )
              .join('')}
          </details>`
        )
        .join('')}
    </nav>
  </aside>

  <div class="main-col">
    <header class="topbar">
      <div class="topbar-left">
        <button type="button" id="mobileMenuBtn" class="btn btn-sm mobile-only" aria-expanded="false" aria-controls="appSidebar">☰ Menyu</button>
        <b class="topbar-title">${esc(opts.title)}</b>
      </div>
      <div class="topbar-right">
        <span class="badge badge-teal">${esc(roleDisplay)}</span>
        <span class="topbar-user">${esc(opts.user.fullName)}</span>
        <a class="btn btn-sm" href="${bp}${activeHref}?mode=lite" title="Kuchsiz qurilmalar rejimi">Lite</a>
        <button type="button" class="btn btn-sm" data-toggle-theme title="Tungi rejim">◐</button>
        <form method="post" action="${bp}/auth/logout-form" style="margin:0">
          <input type="hidden" name="_csrf" value="${esc(opts.user.csrfToken)}">
          <button type="submit" class="btn btn-sm">Chiqish</button>
        </form>
      </div>
    </header>
    <main class="content-wrap" id="mainContent">
      ${flashHtml}
      ${shortcutHtml}
      ${opts.bodyHtml}
    </main>
  </div>
</div>
<script src="${bp}/public/js/app.js?v=${ASSET_VER}" defer></script>
<script id="v3-session-page" src="${bp}/public/js/session-page.js?v=2" data-check="${bp}/api/auth/session-context" data-key="${esc(opts.user.csrfToken + ':' + opts.user.primaryRole + ':' + opts.user.actualRole)}" defer></script>
${isPublicAssistantStaff(opts.user.actualRole, opts.user.primaryRole) ? `<script src="${bp}/public/js/ai-assistant.js?v=20261210d" data-endpoint="${bp}/api/ai/assistant" data-csrf="${esc(opts.user.csrfToken)}" defer></script>` : ''}
</body>
</html>`;
}

const CHART_COLORS = ['#0d9488', '#0b4fd8', '#059669', '#d97706', '#6d28d9', '#e11d48'];

export function renderSvgBarChart(
  title: string,
  rows: Array<{ label: string; value: number; suffix?: string; color?: string }>
): string {
  if (!rows.length) {
    return `<div class="card"><h3>${esc(title)}</h3><p style="color:var(--muted)">Hozircha ma’lumot yo‘q.</p></div>`;
  }
  const maxVal = Math.max(1, ...rows.map((r) => r.value));
  const rowH = 30;
  const h = rows.length * rowH + 18;
  const bars = rows
    .map((r, i) => {
      const y = i * rowH + 10;
      const w = Math.max(6, Math.round((r.value / maxVal) * 255));
      const fill = r.color || CHART_COLORS[i % CHART_COLORS.length];
      return `<g transform="translate(0,${y})">
        <text x="0" y="15" font-size="12" fill="currentColor">${esc(r.label.slice(0, 26))}</text>
        <rect x="190" y="3" width="255" height="16" rx="4" fill="currentColor" opacity="0.06"/>
        <rect x="190" y="3" width="${w}" height="16" rx="4" fill="${fill}"/>
        <text x="${196 + w}" y="15" font-size="12" font-weight="700" fill="currentColor">${esc(r.value)}${esc(r.suffix || '')}</text>
      </g>`;
    })
    .join('');
  return `<div class="card"><div class="section-head"><h3>${esc(title)}</h3></div><svg viewBox="0 0 530 ${h}" width="100%" height="${h}" role="img" aria-label="${esc(title)}">${bars}</svg></div>`;
}
