import { esc } from './ui-renderer.js';
import { TOPIC_SIMULATIONS, type TopicSimulationKey } from './topic-simulation-registry.js';

export const topicSimulationScript = (bp: string) => '<link rel="stylesheet" href="' + esc(bp) + '/public/css/lecture-simulations.css">' +
  '<script src="' + esc(bp) + '/public/js/lecture-simulations.js?v=1" defer></script>' +
  '<script src="' + esc(bp) + '/public/js/topic-simulations.js?v=1" defer></script>';

export function topicSimulationCatalog(bp: string, key: TopicSimulationKey | null): string {
  const list = Object.entries(TOPIC_SIMULATIONS).map(([id, entry]) =>
    `<li><a href="${esc(bp)}/interactive-lessons?simulation=${esc(id)}#topic-simulation"${id === key ? ' aria-current="page"' : ''}>${esc(entry.title)}</a> · ${esc(entry.field)}</li>`).join('');
  return `<section class="card" id="simulyatorlar"><h3>Mavzuga mos simulyatorlar</h3><ul>${list}
    <li><a href="#il-sim-young">Yung tajribasi</a> · Fizika</li>
    <li><a href="#il-sim-grating">Difraksion panjara</a> · Fizika</li></ul></section>`;
}

function topicSimulationWidget(key: TopicSimulationKey): string {
  const entry = TOPIC_SIMULATIONS[key];
  if (key === 'interference' || key === 'market-equilibrium') {
    return '<section class="card"><h3>' + esc(entry.title) + '</h3><p>' + esc(entry.description) + '</p>' +
      '<div data-lecture-simulation="' + key + '"></div><noscript>Interaktiv hisoblash uchun JavaScript’ni yoqing.</noscript></section>';
  }
  return `<section class="card" data-topic-simulation="${key}">
    <h3>${esc(entry.title)}</h3><p>${esc(entry.description)}</p>
    <div>${entry.controls.map(input => `<label>${esc(input.label)} <output data-sim-value="${input.key}">${input.value}</output>
      <input data-sim-param="${input.key}" type="range" min="${input.min}" max="${input.max}" value="${input.value}" step="${input.key === 'sample' ? 10 : 1}"></label>`).join('')}</div>
    ${key === 'sampling-mean' ? '<button type="button" class="btn" data-sim-run>Yangi tanlama olish</button>' : ''}
    <p data-sim-result role="status" aria-live="polite">Interaktiv hisoblash yuklanmoqda…</p>
    <p>${esc(entry.chart)}</p>
    <canvas width="620" height="230" style="max-width:100%;height:auto" aria-label="${esc(entry.chart)}" data-sim-chart></canvas>
    <noscript><p>Interaktiv hisoblash uchun JavaScript’ni yoqing.</p></noscript>
  </section>`;
}

export function renderTopicSimulationPreview(selected: TopicSimulationKey | null, all = false): string {
  return `<div id="topic-simulation" data-topic-simulation-preview>
    ${(Object.keys(TOPIC_SIMULATIONS) as TopicSimulationKey[]).filter(key => all || key === selected).map(key =>
      `<div data-simulation-preview-key="${key}"${selected === key ? '' : ' hidden'}>${topicSimulationWidget(key)}</div>`).join('')}
    <div data-simulation-no-choice${selected ? ' hidden' : ''}></div>
  </div>`;
}

export function renderTopicSimulationChoice(selected: TopicSimulationKey | null, suggested: TopicSimulationKey | null): string {
  const suggestion = suggested ? '<p>Mavzu nomiga ko‘ra tavsiya: ' + esc(TOPIC_SIMULATIONS[suggested].title) + '. Simulyator faqat o‘zingiz tanlasangiz biriktiriladi.</p>' : '';
  return `<label for="lecture-simulation-choice">Mavzu uchun tayyor simulyator (ixtiyoriy)</label>
    <select id="lecture-simulation-choice" name="simulation" data-topic-simulation-choice>
    <option value="">Biriktirilmasin</option>
    ${Object.entries(TOPIC_SIMULATIONS).map(([id, entry]) => `<option value="${esc(id)}"${id === selected ? ' selected' : ''}>${esc(entry.title)}</option>`).join('')}
    </select>${suggestion}`;
}
