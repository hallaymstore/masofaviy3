import { EDU_LAB_IDS } from './edu-labs-data.js';
import type { FastifyInstance } from 'fastify';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { requireAuth } from '../auth/session.js';
import { config } from '../config.js';
import { LAB_CATEGORIES, LAB_ENTRIES, labCategory, labEntry, labFramePath, labSearchMatches, mayOpenLab, type LabEntry } from './lab-catalog.js';
import { PHYSICS_UZ_FRAME } from './physics-uz-frame.js';
import { renderTopicSimulationPreview } from './topic-simulation-renderer.js';
import { topicSimulationKey, type TopicSimulationKey } from './topic-simulation-registry.js';
import { esc, renderAppShell } from './ui-renderer.js';

const endpoint = '/lab';
type Assets = Readonly<{ js: string; css?: string }>;
const assets: Partial<Record<LabEntry['id'], Assets>> = {
  'circuit-bench': { js: 'js/lecture-circuit-bench.js', css: 'css/lecture-circuit-bench.css' },
  'triangle-angles': { js: 'js/v3-lab-simulations.js', css: 'css/v3-lab-simulations.css' },
  'interference': { js: 'js/lecture-simulations.js', css: 'css/lecture-simulations.css' },
  'market-equilibrium': { js: 'js/lecture-simulations.js', css: 'css/lecture-simulations.css' },
  'keynesian-cross': { js: 'js/topic-simulations.js' },
  'sampling-mean': { js: 'js/topic-simulations.js' },
};

function nativeMount(entry: LabEntry, bp: string): string {
  const id = entry.id;
  const a = assets[id];
  if (!a) return '';
  const js = '<script src="' + esc(bp) + '/public/' + a.js + '?v=1" defer></script>';
  const css = a.css ? '<link rel="stylesheet" href="' + esc(bp) + '/public/' + a.css + '?v=1">' : '';
  if (id === 'circuit-bench') return css + '<div data-lecture-instrument="circuit-bench"></div><noscript>Stend uchun JavaScript’ni yoqing.</noscript>' + js;
  if (id === 'triangle-angles') return css + '<div data-v3-simulation="' + id + '"><p>Interaktiv tajriba uchun JavaScript’ni yoqing.</p></div>' + js;
  const topic: TopicSimulationKey | null = topicSimulationKey(id);
  return topic ? css + renderTopicSimulationPreview(topic) + js : '';
}

const chemId = (id: string) => ['ph-indicator', 'chem-elements', 'chem-molecules', 'chem-polarity', 'chem-density', 'chem-calorimetry', 'chem-colorimetry', 'chem-molecule-gallery'].includes(id);

const extraChem = (id: string) => ['chem-calorimetry','chem-colorimetry','chem-molecule-gallery'].includes(id);
const darkId = (id: string) => chemId(id) || id === 'physics-snells-law' || id === 'physics-hookes-law';

export function sandboxLabHeaders(reply: import('fastify').FastifyReply): void {
  reply.header('Content-Security-Policy', "sandbox allow-scripts; default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src data: blob:; connect-src 'none'; object-src 'none'; frame-ancestors 'self'; form-action 'none'; base-uri 'none'");
  reply.header('Referrer-Policy', 'no-referrer');
  reply.header('X-Content-Type-Options', 'nosniff');
}
function mount(entry: LabEntry, bp: string): string {
  const frameUrl = esc(bp + labFramePath(entry));
  const help = entry.physics ? '2D standart. Mos qurilmada 3D rejimini tanlang.' : darkId(entry.id) ? 'Interaktiv stend · 2D / 3D' : 'Virtual amaliyot';
  return '<div class="lab-frame-tools"><a class="btn btn-sm" href="' + frameUrl + '" target="_blank" rel="noopener noreferrer">Katta oynada ochish ↗</a><small>' + help + '</small></div>'
    + '<iframe class="lab-physics-frame' + (entry.physics || darkId(entry.id) ? '' : ' lab-native-frame') + '" title="' + esc(entry.title)
    + '" referrerpolicy="no-referrer" sandbox="allow-scripts" src="' + frameUrl + '"></iframe>';
}

const physicsBundle = (publicDir: string) => join(publicDir, 'lab-physics/playground.js.gz');

export async function registerPhysicsAsset(app: FastifyInstance, publicDir: string): Promise<void> {
  if (!existsSync(physicsBundle(publicDir))) return;
  const asset = gunzipSync(await readFile(physicsBundle(publicDir)));
  app.get('/public/lab-physics/playground.js', async (_req, reply) => {
    reply.header('Cache-Control', 'public, max-age=3600');
    return reply.type('application/javascript; charset=utf-8').send(asset);
  });
}

export async function registerLabRoutes(app: FastifyInstance, publicDir: string): Promise<void> {
  const bp = config.basePath;
  const url = bp + endpoint;
  const installed = new Set(LAB_ENTRIES.filter((entry) => {
    if (entry.physics) return existsSync(physicsBundle(publicDir));
    if (EDU_LAB_IDS.has(entry.id)) return ['js/edu-labs.js','css/edu-labs.css'].every(p => existsSync(join(publicDir,p)));
    if (extraChem(entry.id)) return ['js/chem-bench-extra.js','css/chem-bench.css'].every(p => existsSync(join(publicDir,p)));
    if (darkId(entry.id)) return ['js/chem-bench.js','js/chem-periodic-data.js','css/chem-bench.css'].every(p => existsSync(join(publicDir,p)));
    const resource = assets[entry.id];
    return resource && existsSync(join(publicDir, resource.js)) && (!resource.css || existsSync(join(publicDir, resource.css)));
  }).map(entry => entry.id));

  app.get<{Params: { id: string }}>('/lab/physics/:id', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!mayOpenLab(user)) return reply.code(403).send('Laboratoriyaga kirish uchun ruxsat yo‘q.');
    const entry = labEntry(req.params.id);
    if (!entry?.physics || !installed.has(entry.id)) return reply.code(404).send('Tajriba topilmadi.');
    // Reply CSP sandboxes direct navigations too. The document gets an opaque origin and no persistent storage,
    // network requests, form submissions, popups, navigation of the parent, or access to the V3 page.
    sandboxLabHeaders(reply);
    const params = new URLSearchParams({group:entry.physics.group, scene:entry.physics.scene});
    if ('task' in entry.physics) params.set('task', entry.physics.task);
    reply.type('text/html; charset=utf-8');
    const html = PHYSICS_UZ_FRAME.replaceAll('@@ASSET@@', esc(bp + '/public/lab-physics'));
    return html.replace('<html lang="uz">', '<html lang="uz" data-run="' + esc(params.toString()) + '">');
  });

  app.get<{Params: { id: string }}>('/lab/sim/:id', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!mayOpenLab(user)) return reply.code(403).send('Laboratoriyaga kirish uchun ruxsat yo‘q.');
    const entry = labEntry(req.params.id);
    if (!entry || entry.physics || !installed.has(entry.id)) return reply.code(404).send('Tajriba topilmadi.');
    sandboxLabHeaders(reply);
    reply.type('text/html; charset=utf-8');
    const prefix = esc(bp) + '/public/';
    const dark = darkId(entry.id);
    const edu = EDU_LAB_IDS.has(entry.id);
    const styles = edu ? '<link rel="stylesheet" href="' + prefix + 'css/edu-labs.css?v=1">' : dark ? '<link rel="stylesheet" href="' + prefix + 'css/chem-bench.css?v=1">' :
      '<link rel="stylesheet" href="' + prefix + 'css/app.css"><style>body{padding:.5rem;margin:0;min-height:0}.card{margin:0}#topic-simulation .card>h3{display:none}</style>';
    const contents = edu
      ? '<main data-edu-lab="' + entry.id + '"><p>Interaktiv tajriba uchun JavaScript’ni yoqing.</p></main>' + '<script src="' + prefix + 'js/edu-labs.js?v=1" defer></script>'
      : dark
      ? '<main data-chem="' + entry.id + '"><noscript>Virtual laboratoriya uchun JavaScript’ni yoqing.</noscript></main>'
        + ((extraChem(entry.id))
          ? '<script src="' + prefix + 'js/chem-bench-extra.js?v=1" defer></script>'
          : '<script src="' + prefix + 'js/chem-periodic-data.js?v=1" defer></script><script src="' + prefix + 'js/chem-bench.js?v=1" defer></script>')
      : nativeMount(entry, bp);
    return '<!doctype html><html lang="uz"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>'
      + esc(entry.title) + '</title>' + styles + '</head><body>' + contents + '</body></html>';
  });

  app.get(endpoint, async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!mayOpenLab(user)) {
      return reply.code(403).send('Laboratoriyaga kirish uchun ruxsat yo‘q.');
    }
    const q = (req.query ?? {}) as { q?: unknown; category?: unknown; experiment?: unknown; panel?: unknown };
    const search = typeof q.q === 'string' ? q.q.trim().slice(0, 100) : '';
    const category = labCategory(q.category);
    const filtered = LAB_ENTRIES.filter(entry => labSearchMatches(entry, category, search));
    const defaultEntry = !search && category === 'all' && installed.has('circuit-bench') ? labEntry('circuit-bench') : filtered.find(e => installed.has(e.id));
    const selected = q.experiment === undefined ? defaultEntry : labEntry(q.experiment);
    if (q.experiment !== undefined && !selected) return reply.code(404).send('Tajriba ro‘yxatda topilmadi.');
    const filterUrl = (entry: LabEntry) => url + '?experiment=' + encodeURIComponent(entry.id)
      + (category === 'all' ? '' : '&category=' + encodeURIComponent(category)) + (search ? '&q=' + encodeURIComponent(search) : '') + '#lab-workspace';
    const list = LAB_ENTRIES.map(entry => {
      const available = installed.has(entry.id);
      const visible = labSearchMatches(entry, category, search);
      const current = entry.id === selected?.id;
      const mark = available ? (entry.pilot ? '<small class="lab-state">Sinov</small>' : '') : '<small class="lab-state">Tayyorlanmoqda</small>';
      const content = '<span class="lab-row-text"><strong>' + esc(entry.title) + '</strong><small>' + esc(LAB_CATEGORIES[entry.subject]) + (entry.physics ? (entry.physics.kind === 'task' ? ' · Yo‘riqnomali' : ' · Erkin amaliyot') : '') + '</small></span>' + mark;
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
    if (q.panel === '1') {
      reply.header('Cache-Control', 'private, no-store');
      return { id: selected?.id ?? '', title: selected?.title ?? 'Tajriba tanlang', html: detail };
    }
    const categorySelect = Object.entries(LAB_CATEGORIES)
      .map(([key, label]) => '<option value="' + key + '"' + (category === key ? ' selected' : '') + '>' + esc(label) + '</option>').join('');
    const bodyHtml = `<link rel="stylesheet" href="${esc(bp)}/public/css/lab-catalog.css?v=3">
      <section aria-labelledby="lab-heading" class="lab-shell" data-lab-catalog>
        <header class="lab-top"><div><p class="lab-eyebrow">HALLAYM EDU</p><h2 id="lab-heading">Virtual laboratoriya</h2></div>
          <a class="btn btn-sm" href="${esc(bp)}/search">Umumiy qidiruv</a></header>
        <div class="lab-layout">
          <aside class="lab-sidebar" aria-labelledby="lab-list-heading">
            <h3 id="lab-list-heading">Tajribalar</h3>
            <form action="${esc(url)}" method="get" class="lab-filter" data-lab-filters>
              <label for="lab-q">Qidirish</label><input id="lab-q" name="q" type="search" maxlength="100" placeholder="Masalan, Arximed yoki Doppler" value="${esc(search)}" data-lab-query>
              <label for="lab-category">Yo‘nalish</label><select id="lab-category" name="category" data-lab-category>
                <option value="all">Barcha yo‘nalishlar</option>${categorySelect}</select>
              <button type="submit" class="btn btn-sm" data-lab-submit>Qidirish</button>
            </form>
            <p class="lab-count" role="status" aria-live="polite" data-lab-count>${filtered.length} ta tajriba</p>
            <a class="lab-jump" href="#lab-workspace">Tajriba sahnasiga ↓</a>
            <nav class="lab-entries" aria-label="Tajribalar ro‘yxati" tabindex="0"><ul>${list}</ul>
              <p data-lab-empty${filtered.length ? ' hidden' : ''}>Mos tajriba topilmadi.</p>
            </nav>
            <details class="lab-details lab-open-source">
              <summary>Ochiq manbalar</summary>
              <ul>
                <li><a href="https://github.com/dnoice/physics-playground" target="_blank" rel="noopener noreferrer">Physics Playground asl loyihasi ↗</a><small>Fizika · 2D / 3D · Apache 2.0</small></li>
                <li><a href="https://valencelab.app/" target="_blank" rel="noopener noreferrer">ValenceLab tashqi namuna ↗</a><small>2D kimyo tajribalari va 3D molekulalar · MIT</small></li>
              </ul>
              <p>Tashqi demo yangi oynada ochiladi. V3 hisob ma’lumotlari unga yuborilmaydi.</p>
            </details>
          </aside>
          <section class="lab-workspace" id="lab-workspace" aria-label="Tajriba ish maydoni" tabindex="0" data-lab-panel data-selection="${esc(selected?.id ?? '')}">${detail}</section>
        </div>
        <p class="lab-feedback" data-lab-feedback aria-live="polite"></p>
      </section>
      <script src="${esc(bp)}/public/js/lab-catalog.js?v=3" defer></script>`;
    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'lab', title: 'Virtual laboratoriya', bodyHtml });
  });
}
