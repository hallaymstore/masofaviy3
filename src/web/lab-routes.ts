import type { FastifyInstance } from 'fastify';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { requireAuth } from '../auth/session.js';
import { config } from '../config.js';
import { LAB_CATEGORIES, LAB_ENTRIES, labCategory, labEntry, labSearchMatches, type LabEntry } from './lab-catalog.js';
import { renderTopicSimulationPreview } from './topic-simulation-renderer.js';
import { topicSimulationKey, type TopicSimulationKey } from './topic-simulation-registry.js';
import { esc, renderAppShell } from './ui-renderer.js';

const endpoint = '/lab';
const allowedRoles = new Set(['talaba', 'oqituvchi', 'tyutor', 'dekan', 'dekan_orinbosari', 'kafedra_mudiri', 'rektor', 'prorektor', 'admin', 'superadmin']);
type Assets = Readonly<{ js: string; css?: string }>;
const assets: Record<LabEntry['id'], Assets> = {
  'circuit-bench': { js: 'js/lecture-circuit-bench.js', css: 'css/lecture-circuit-bench.css' },
  'ph-indicator': { js: 'js/v3-lab-simulations.js', css: 'css/v3-lab-simulations.css' },
  'triangle-angles': { js: 'js/v3-lab-simulations.js', css: 'css/v3-lab-simulations.css' },
  'interference': { js: 'js/lecture-simulations.js', css: 'css/lecture-simulations.css' },
  'market-equilibrium': { js: 'js/lecture-simulations.js', css: 'css/lecture-simulations.css' },
  'keynesian-cross': { js: 'js/topic-simulations.js' },
  'sampling-mean': { js: 'js/topic-simulations.js' },
};

function mount(entry: LabEntry, bp: string): string {
  const id = entry.id;
  const a = assets[id];
  const js = '<script src="' + esc(bp) + '/public/' + a.js + '?v=1" defer></script>';
  const css = a.css ? '<link rel="stylesheet" href="' + esc(bp) + '/public/' + a.css + '?v=1">' : '';
  if (id === 'circuit-bench') return css + '<div data-lecture-instrument="circuit-bench"></div><noscript>Stend uchun JavaScript’ni yoqing.</noscript>' + js;
  if (id === 'ph-indicator' || id === 'triangle-angles') return css + '<div data-v3-simulation="' + id + '"><p>Interaktiv tajriba uchun JavaScript’ni yoqing.</p></div>' + js;
  const topic: TopicSimulationKey | null = topicSimulationKey(id);
  return topic ? css + renderTopicSimulationPreview(topic) + js : '';
}

export async function registerLabRoutes(app: FastifyInstance, publicDir: string): Promise<void> {
  const bp = config.basePath;
  const url = bp + endpoint;
  const installed = new Set(LAB_ENTRIES.filter((entry) => {
    const resource = assets[entry.id];
    return existsSync(join(publicDir, resource.js)) && (!resource.css || existsSync(join(publicDir, resource.css)));
  }).map(entry => entry.id));

  app.get(endpoint, async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!allowedRoles.has(user.primaryRole) && !user.permissions.has('library.view') &&
      !user.permissions.has('live.join') && !user.permissions.has('live.host')) {
      return reply.code(403).send('Laboratoriyaga kirish uchun ruxsat yo‘q.');
    }
    const q = (req.query ?? {}) as { q?: unknown; category?: unknown; experiment?: unknown };
    const search = typeof q.q === 'string' ? q.q.trim().slice(0, 100) : '';
    const category = labCategory(q.category);
    const selected = q.experiment === undefined
      ? (labEntry('circuit-bench') && installed.has('circuit-bench') ? labEntry('circuit-bench') : LAB_ENTRIES.find(e => installed.has(e.id)))
      : labEntry(q.experiment);
    if (q.experiment !== undefined && !selected) return reply.code(404).send('Tajriba ro‘yxatda topilmadi.');
    const filterUrl = (entry: LabEntry) => url + '?experiment=' + encodeURIComponent(entry.id)
      + (category === 'all' ? '' : '&category=' + encodeURIComponent(category)) + (search ? '&q=' + encodeURIComponent(search) : '') + '#lab-workspace';
    const filtered = LAB_ENTRIES.filter(entry => labSearchMatches(entry, category, search));
    const list = LAB_ENTRIES.map(entry => {
      const available = installed.has(entry.id);
      const visible = labSearchMatches(entry, category, search);
      const current = entry.id === selected?.id;
      const mark = available ? (entry.pilot ? '<small class="lab-state">Sinov</small>' : '') : '<small class="lab-state">Tayyorlanmoqda</small>';
      const content = '<span class="lab-row-text"><strong>' + esc(entry.title) + '</strong><small>' + esc(LAB_CATEGORIES[entry.subject]) + '</small></span>' + mark;
      const open = available
        ? '<a class="lab-row-link" href="' + esc(filterUrl(entry)) + '" data-lab-open="' + entry.id + '"' + (current ? ' aria-current="page"' : '') + '>' + content + '</a>'
        : '<span class="lab-row-link lab-pending" aria-disabled="true">' + content + '</span>';
      return '<li data-lab-entry data-lab-subject="' + entry.subject + '" data-lab-text="' + esc(entry.title + ' ' + LAB_CATEGORIES[entry.subject] + ' ' + entry.search) + '"'
        + (visible ? '' : ' hidden') + '>' + open + '</li>';
    }).join('');
    const detail = selected
      ? '<h2>' + esc(selected.title) + '</h2><p class="lab-category">' + esc(LAB_CATEGORIES[selected.subject]) + (selected.pilot ? ' · Sinov' : '') + '</p>'
        + (installed.has(selected.id) ? '<div class="lab-experiment">' + mount(selected, bp) + '</div>'
          : '<p class="lab-unavailable" role="status">Bu tajriba hali tayyorlanmoqda. Ro‘yxatdan ishga tushirilgan tajribani oching.</p>')
        + '<details class="lab-details"><summary>Tajriba haqida va bajarish tartibi</summary><p>' + esc(selected.description) + '</p><ol>'
        + selected.steps.map(step => '<li>' + esc(step) + '</li>').join('') + '</ol></details>'
      : '<h2>Tajriba tanlang</h2><p>Hozircha ishga tushirilgan tajriba mavjud emas.</p>';
    const categorySelect = Object.entries(LAB_CATEGORIES)
      .map(([key, label]) => '<option value="' + key + '"' + (category === key ? ' selected' : '') + '>' + esc(label) + '</option>').join('');
    const bodyHtml = `<link rel="stylesheet" href="${esc(bp)}/public/css/lab-catalog.css?v=1">
      <section aria-labelledby="lab-heading" class="lab-shell" data-lab-catalog>
        <header class="lab-top"><div><p class="lab-eyebrow">HALLAYM EDU</p><h2 id="lab-heading">Virtual laboratoriya</h2></div>
          <a class="btn btn-sm" href="${esc(bp)}/interactive-lessons">Ma’ruzalarga qaytish</a></header>
        <div class="lab-layout">
          <aside class="lab-sidebar" aria-labelledby="lab-list-heading">
            <h3 id="lab-list-heading">Tajribalar</h3>
            <form action="${esc(url)}" method="get" class="lab-filter" data-lab-filters>
              ${selected ? '<input type="hidden" name="experiment" value="' + selected.id + '">' : ''}
              <label for="lab-q">Qidirish</label><input id="lab-q" name="q" type="search" maxlength="100" placeholder="Masalan, elektr yoki pH" value="${esc(search)}" data-lab-query>
              <label for="lab-category">Yo‘nalish</label><select id="lab-category" name="category" data-lab-category>
                <option value="all">Barcha yo‘nalishlar</option>${categorySelect}</select>
              <button type="submit" class="btn btn-sm" data-lab-submit>Qidirish</button>
            </form>
            <p class="lab-count" role="status" aria-live="polite" data-lab-count>${filtered.length} ta tajriba</p>
            <nav class="lab-entries" aria-label="Tajribalar ro‘yxati" tabindex="0"><ul>${list}</ul>
              <p data-lab-empty${filtered.length ? ' hidden' : ''}>Mos tajriba topilmadi.</p>
            </nav>
            <details class="lab-details lab-open-source" open>
              <summary>Tayyor ochiq laboratoriyalar</summary>
              <ul>
                <li><a href="https://dnoice.github.io/physics-playground/#waves" target="_blank" rel="noopener noreferrer">Physics Playground ↗</a><small>Fizika · 2D / 3D · Apache 2.0</small></li>
                <li><a href="https://sciencelab-two.vercel.app/experiments/ohms-law" target="_blank" rel="noopener noreferrer">ScienceLab 3D ↗</a><small>Fizika, kimyo va matematika · MIT</small></li>
              </ul>
              <p>Tashqi demo yangi oynada ochiladi. V3 hisob ma’lumotlari unga yuborilmaydi.</p>
            </details>
          </aside>
          <section class="lab-workspace" id="lab-workspace" aria-label="Tajriba ish maydoni" tabindex="0">${detail}</section>
        </div>
      </section>
      <script src="${esc(bp)}/public/js/lab-catalog.js?v=1" defer></script>`;
    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'interactive-lessons', title: 'Virtual laboratoriya', bodyHtml });
  });
}
