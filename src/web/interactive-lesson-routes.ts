import { renderLectureWhiteboard } from './lecture-whiteboard-renderer.js';
import { renderTopicSimulationPreview, topicSimulationCatalog, topicSimulationScript } from './topic-simulation-renderer.js';
import { topicSimulationKey } from './topic-simulation-registry.js';
import type { FastifyInstance } from 'fastify';
import { requireAuth } from '../auth/session.js';
import { config } from '../config.js';
import { esc, renderAppShell } from './ui-renderer.js';

import { renderToString } from 'katex';
import { PHYSICS_25, quiz, examples } from '../academic/lessons/physics-25.js';

function renderProblem(problem: typeof PHYSICS_25.problems[number]): string {
  return '<article class="card il-problem"><h4>' + esc(problem.title) + '</h4><p>' + esc(problem.question) + '</p><button type="button" class="btn btn-sm" data-solution-toggle="' + esc(problem.id) + '">Yechim va javobni ko‘rish</button><div class="il-solution hidden" id="solution-' + esc(problem.id) + '"><ol>' + problem.steps.map((step) => '<li>' + esc(step) + '</li>').join('') + '</ol><b>' + esc(problem.answer) + '</b></div></article>';
}

export async function registerInteractiveLessonRoutes(app: FastifyInstance): Promise<void> {
  const bp = config.basePath;
  app.get('/interactive-lessons', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const canView = ['talaba', 'oqituvchi', 'tyutor', 'dekan', 'dekan_orinbosari', 'kafedra_mudiri', 'rektor', 'prorektor', 'admin', 'superadmin'].includes(user.primaryRole)
      || user.permissions.has('library.view') || user.permissions.has('live.join') || user.permissions.has('live.host');
    if (!canView) return reply.code(403).send('Interaktiv ma’ruzalarga kirish uchun ruxsat yo‘q');

    const chosen = topicSimulationKey(((req.query || {}) as { simulation?: unknown }).simulation);
    const simulations = topicSimulationCatalog(bp, chosen) + (chosen ? renderTopicSimulationPreview(chosen) : '') + topicSimulationScript(bp);
    const studioLink = user.primaryRole === 'oqituvchi' && user.actualRole === 'oqituvchi' && !user.isPreviewRole && user.teacherId
      ? '<a class="btn btn-sm btn-primary" href="' + bp + '/lecture-studio">Ma’ruza studiyasi</a>' : '';
    const young = '<section class="card il-simulator" id="il-sim-young"><h3>Interaktiv simulyator 1 · Yung tajribasi</h3><p>To‘lqin uzunligi, tirqishlar masofasi va ekrangacha masofani o‘zgartiring. Rang, polosalar va intensivlik grafigi darhol qayta chiziladi.</p><div class="il-controls"><label>λ: <output id="y-lambda-out">550 nm</output><input id="y-lambda" type="range" min="380" max="760" value="550" step="5"></label><label>d: <output id="y-d-out">0,50 mm</output><input id="y-d" type="range" min="0.1" max="1.5" value="0.5" step="0.05"></label><label>L: <output id="y-L-out">2,0 m</output><input id="y-L" type="range" min="0.5" max="5" value="2" step="0.1"></label></div><div class="il-canvases"><canvas id="young-pattern" width="960" height="190" aria-label="Interferensiya polosalari"></canvas><canvas id="young-graph" width="960" height="120" aria-label="Intensivlik grafigi"></canvas></div><div class="il-result"><b>Polosa kengligi Δx:</b> <output id="y-result">2,20 mm</output><span id="y-color-label">Yashil-sariq yorug‘lik</span></div></section>';
    const grating = '<section class="card il-simulator" id="il-sim-grating"><h3>Interaktiv simulyator 2 · Difraksion panjara</h3><div class="il-controls"><label>Panjara davri d: <output id="g-d-out">2,0 μm</output><input id="g-d" type="range" min="0.8" max="8" value="2" step="0.1"></label><label>λ: <output id="g-lambda-out">550 nm</output><input id="g-lambda" type="range" min="380" max="760" value="550" step="5"></label><label>Tirqishlar soni N: <output id="g-n-out">300</output><input id="g-n" type="range" min="20" max="1000" value="300" step="10"></label><label>Tartib m<output id="g-m-out">1</output><input id="g-m" type="range" min="1" max="5" value="1" step="1"></label></div><label class="il-check"><input type="checkbox" id="g-white"> Oq yorug‘lik spektri</label><canvas id="grating-pattern" width="960" height="190" aria-label="Difraksion spektr"></canvas><small>Gorizontal o‘q · sin φ, −1 dan +1 gacha. Oq nurda dastlabki ikki tartib ko‘rsatiladi.</small><div class="il-result"><b>Bosh maksimum:</b> <output id="g-angle">φ₁ = 16,0°</output><b>Ajrata olish qobiliyati:</b> <output id="g-resolution">R = 300</output></div></section>';
    const topicsHtml = PHYSICS_25.topics.map((topic) =>
      '<details class="card il-topic" id="' + esc(topic.id) + '"><summary><b>' + esc(topic.title) + '</b></summary><p>' + esc(topic.summary) + '</p><ul>' +
      topic.points.map((point) => '<li>' + esc(point) + '</li>').join('') +
      '</ul>' + (topic.formula ? '<div class="il-formula">' + renderToString(topic.formula, { throwOnError: true, strict: 'ignore' }) + '</div>' : '') + (topic.id === '25-3' ? young : topic.id === '25-7' ? grating : '') + '</details>'
    ).join('');

    const controlHtml = PHYSICS_25.control.map(question => '<li>' + esc(question) + '</li>').join('');
    const problemsHtml = PHYSICS_25.problems.map(renderProblem).join('');

    const quizHtml = quiz.map((item, i) => '<fieldset class="il-question" data-correct="' + item[2] + '"><legend>' + (i + 1) + '. ' + esc(String(item[0])) + '</legend>' +
      (item[1] as string[]).map((option, j) => '<label class="il-option"><input type="radio" name="quiz-' + i + '" value="' + j + '"><span>' + esc(option) + '</span></label>').join('') +
      '<small class="il-feedback" aria-live="polite"></small></fieldset>'
    ).join('');

    const bodyHtml = `<p><a class="btn btn-primary" href="${bp}/lab">Virtual laboratoriyani ochish</a></p>${simulations}${renderLectureWhiteboard(bp)}<link rel="stylesheet" href="${bp}/public/vendor/katex.min.css">
      <div id="il-presentation" class="il-presentation">
        <div class="il-tools">
          <a href="${bp}/" class="il-brand"><img src="${bp}/public/img/qdtu-logo.png" width="34" height="34" alt="QDTU">
          <span>Qarshi davlat texnika universiteti<small>HALLAYM EDU · Interaktiv ma’ruzalar</small></span></a>
          ${studioLink}
          <button class="btn btn-sm" id="il-theme" type="button">◐ Mavzu</button>
          <button class="btn btn-sm" id="il-marker" type="button">✎ Marker</button>
          <button class="btn btn-sm" id="il-laser" type="button">◎ Lazer</button>
          <button class="btn btn-sm" id="il-clear" type="button">Tozalash</button>
          <button class="btn btn-sm btn-teal" id="il-fullscreen" type="button">⛶ To‘liq ekran</button>
        </div>
        <div class="il-layout"><nav class="il-toc"><b>Dars rejasi</b><a href="#lecture-whiteboard">Interaktiv doska</a><a href="#il-overview">Kirish</a>` +
      PHYSICS_25.topics.map((t) => '<a href="#' + esc(t.id) + '">' + esc(t.title) + '</a>').join('') +
      '<a href="#il-sim-young">Yung simulyatori</a><a href="#il-sim-grating">Difraksion panjara</a><a href="#il-lab">L6 laboratoriya</a><a href="#il-problems">Masalalar</a><a href="#il-control">Nazorat savollari</a><a href="#il-quiz">20 ta tezkor test</a></nav>' +
      '<div class="il-content"><section class="card" id="il-overview"><span class="badge badge-teal">Fizika · 25-bob</span><h2>Yorug‘likning elektromagnit tabiati. Interferensiya va difraksiya</h2><p>Ma’ruza yakunida talaba yorug‘likning to‘lqin tabiatini, interferensiya va difraksiya shartlarini tushuntiradi; Yung tajribasi, difraksion panjara va Bregg difraksiyasi bo‘yicha hisob-kitoblarni bajaradi.</p><div class="il-formula">Asosiy g‘oya: yorug‘lik to‘lqinlari superpozitsiyasi → interferensiya va difraksiya manzarasi.</div></section>' +
      topicsHtml +
      '<section class="card il-simulator" id="il-lab"><h3>L6 laboratoriya · Lazer va CD/DVD orqali λ ni aniqlash</h3><p>Disk izlari difraksion panjara vazifasini bajaradi. Ekrandagi markaziy maksimumdan yon maksimumgacha masofani va ekran masofasini kiriting.</p><div class="il-controls"><label>Disk turi<select id="lab-disc"><option value="1.6">CD · d = 1,60 μm</option><option value="0.74">DVD · d = 0,74 μm</option></select></label><label>Ekrangacha L (m)<input id="lab-L" type="number" min="0.1" max="10" step="0.01" value="1.5"></label><label>Maksimum siljishi x (mm)<input id="lab-x" type="number" min="1" max="1000" step="0.1" value="500"></label><label>Tartib m<input id="lab-m" type="number" min="1" max="5" step="1" value="1"></label></div><button type="button" class="btn btn-sm btn-teal" id="lab-calc">To‘lqin uzunligini hisoblash</button><div class="il-result" id="lab-result" aria-live="polite">Natija: qiymatlarni kiriting va hisoblang.</div></section>' +
      '<section id="il-problems"><h3>Namunaviy masalalar</h3>' + examples.map(renderProblem).join('') + '<h3>Mustaqil masalalar · 25.1–25.9</h3><p class="section-sub">Avval masalani doskada talabalar bilan yeching, keyin bosqichma-bosqich yechimni oching.</p>' + problemsHtml + '</section>' +
      '<section class="card" id="il-control"><h3>15 ta nazorat savoli</h3><ol>' + controlHtml + '</ol></section>' +
      '<section class="card" id="il-quiz"><h3>20 ta tezkor test</h3><p>Variantni belgilang. Har bir javob darhol tekshiriladi.</p><div id="il-quiz-list">' + quizHtml + '</div><div class="il-result"><b>Natija:</b> <output id="il-quiz-score">0 / 20</output><button type="button" class="btn btn-sm" id="il-quiz-reset">Testni qayta boshlash</button></div></section>' +
      '</div></div><canvas id="il-draw-layer" aria-label="Doska marker qatlami"></canvas></div>' +
      '<script src="' + bp + '/public/js/interactive-lessons.js?v=20261210b" defer></script>';
    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'interactive-lessons', title: 'Interaktiv ma’ruzalar', bodyHtml });
  });
}
