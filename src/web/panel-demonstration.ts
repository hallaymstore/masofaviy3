import { esc } from './ui-renderer.js';

export const PANEL_DEMOS: Readonly<Record<string, { name: string; heading: string; cards: readonly [string,string][] }>> = Object.freeze({
  superadmin: { name: 'Superadmin', heading: 'Tizim boshqaruvi', cards: [['Xizmatlar','Namuna: 3 xizmatdan 3 tasi faol'],['Ruxsatlar','Namuna: 12 rol'],['Zaxira','Namuna: kechagi zaxira tekshirildi']] },
  admin: { name: 'Admin', heading: 'Akademik tizim boshqaruvi', cards: [['Tuzilma','Namuna: 6 guruh'],['Import','Namuna: 3 yangi yozuv kutilmoqda'],['Jadval','Namuna: 7 ta dars tekshirildi']] },
  kafedra_mudiri: { name: 'Kafedra mudiri', heading: 'Kafedra nazorati', cards: [['Fanlar','Namuna: 5 ta fan'],['O‘qituvchilar','Namuna: 4 ta biriktirish'],['Darslar','Namuna: bugun 2 ta']] },
  tyutor: { name: 'Tyutor', heading: 'Guruhlar bilan ishlash', cards: [['Davomat','Namuna: Demo-101 guruhida 2 ta kelmagan'],['Murojaatlar','Namuna: 1 ta ko‘rib chiqilmagan'],['Topshiriqlar','Namuna: 2 ta ochiq']] },
  texnik_xodim: { name: 'Texnik xodim', heading: 'Texnik nazorat', cards: [['Xizmatlar','Namuna: 3 xizmat faol'],['Hodisalar','Namuna: 1 ta kuzatuvda'],['Topshiriqlar','Namuna: 2 ta tekshiruv']] },
  talaba: { name: 'Talaba', heading: 'Talaba kabineti', cards: [['Fanlarim','Namuna: Matematika · 1 ta mashq'],['Jadvalim','Dushanba · 09:00–10:20'],['Natijalarim','Namuna nazorat: 85 / 100']] },
  oqituvchi: { name: 'O‘qituvchi', heading: 'O‘qituvchi kabineti', cards: [['Darslarim','Namuna: Demo-101 guruhiga ma’ruza'],['Elektron jurnal','Namuna qatnashuvchi · 0–100 ball'],['Davomat','Namuna: 18 / 20 qatnashdi']] },
  rektor: { name: 'Rektor', heading: 'Universitet nazorati', cards: [['Fakultetlar','Namuna: 4 fakultet'],['Dars ijrosi','Namuna: 18 / 20 dars'],['Barqarorlik','Namuna: aloqa barqaror']] },
  prorektor: { name: 'Prorektor', heading: 'Darslar ijrosi', cards: [['Reja','Namuna: 20 dars'],['Ijro','Namuna: 18 dars o‘tildi'],['E’tibor talab qiladi','Namuna: 2 dars']] },
  dekan: { name: 'Dekan', heading: 'Fakultet boshqaruvi', cards: [['Guruhlar','Namuna: 6 guruh'],['Davomat','Namuna: 91%'],['Fan qamrovi','Namuna: 12 fan']] },
  dekan_orinbosari: { name: 'Dekan o‘rinbosari', heading: 'Fakultet darslari nazorati', cards: [['Jadval','Namuna: bugun 8 dars'],['Ijro','Namuna: 7 dars o‘tildi'],['Takroriy tekshiruv','Namuna: 1 dars']] },
  kutubxonachi: { name: 'Kutubxonachi', heading: 'Kutubxona fondi', cards: [['Kitoblar','Namuna: 12 ta kitob'],['Ma’ruzalar','Namuna: 4 ta ma’ruza'],['Slaydlar','Namuna: 3 ta slayd']] }
});

export function panelDemo(role: unknown) {
  return typeof role === 'string' && Object.hasOwn(PANEL_DEMOS, role) ? PANEL_DEMOS[role] : null;
}

export function renderPanelDemonstration(input: {
  role: string; page: number; basePath: string; csrfToken: string; exampleResult?: string;
}): string {
  const d = panelDemo(input.role);
  if (!d) throw new Error('Unknown panel demonstration');
  const base = input.basePath;
  const back = `${base}/`;
  const pageUrl = `${base}/panel-demo/${encodeURIComponent(input.role)}`;
  const card = d.cards[input.page] ?? d.cards[0];
  const form = input.role === 'talaba' && input.page === 0
    ? '<label>Namuna savol: 2 + 3 = <input required type="number" name="value" min="0" max="20"></label>'
    : input.role === 'oqituvchi' && input.page === 1
    ? '<label>Namuna baho <input required type="number" name="value" min="0" max="100"></label>'
    : '';
  return `<!doctype html><html lang="uz"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(d.heading)} · Namuna</title><link rel="stylesheet" href="${esc(base)}/public/css/app.css"></head>
  <body><main class="content-wrap" style="max-width:900px;margin:auto;padding:18px">
  <a class="btn btn-sm" href="${esc(back)}">Admin kabinetiga qaytish</a>
  <section class="hero-banner" style="margin-top:12px"><div><span class="badge badge-warn">NAMUNA KABINETI</span><h1>${esc(d.heading)}</h1><p>Barcha ism, guruh va ko‘rsatkichlar sun’iy. Bu yerda real baho, davomat yoki boshqa yozuvlar o‘zgarmaydi.</p></div></section>
  <nav class="filter-pills" aria-label="Namuna bo‘limlari">${d.cards.map(([name], i) => `<a class="pill ${i === input.page ? 'is-active' : ''}" href="${esc(pageUrl)}?tab=${i}" ${i === input.page ? 'aria-current="page"' : ''}>${esc(name)}</a>`).join('')}</nav>
  <section class="card"><h2>${esc(card[0])}</h2><p>${esc(card[1])}</p>
  ${form ? `<form method="post" action="${esc(pageUrl)}?tab=${input.page}"><input type="hidden" name="_csrf" value="${esc(input.csrfToken)}">${form} <button class="btn" type="submit">Namuna amalini sinash</button></form>` : ''}
  ${input.exampleResult ? `<p class="alert alert-ok" role="status">${esc(input.exampleResult)}</p>` : ''}
  </section></main></body></html>`;
}

export function demoTab(value: unknown): number | null {
  if (value === undefined) return 0;
  return typeof value === 'string' && /^[0-2]$/.test(value) ? Number(value) : null;
}

export function runDemoExample(role: string, tab: number, raw: unknown): string | null {
  if (typeof raw !== 'string' || !/^(?:0|[1-9][0-9]{0,2})$/.test(raw)) return null;
  const result = Number(raw);
  if (role === 'talaba' && tab === 0 && result <= 20) return result === 5 ? 'To‘g‘ri javob: 5.' : 'Qayta urinib ko‘ring.';
  if (role === 'oqituvchi' && tab === 1 && result <= 100) return `Namuna baho: ${result} / 100. Bazaga yozilmadi.`;
  return null;
}
