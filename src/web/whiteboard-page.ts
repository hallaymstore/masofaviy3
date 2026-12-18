import { ASSET_VER, esc } from './ui-renderer.js';

const tools = [
  ['select', 'Tanlash', 'M5 3l14 10-7 1-3 7z'],
  ['pan', 'Surish', 'M8 12V6a1.5 1.5 0 0 1 3 0v5-7a1.5 1.5 0 0 1 3 0v7-5a1.5 1.5 0 0 1 3 0v6-3a1.5 1.5 0 0 1 3 0v6c0 5-3 7-7 7-3 0-5-2-7-5l-3-4a2 2 0 0 1 3-2l2 2'],
  ['pen', 'Qalam', 'M4 20l1-5L16 4a2 2 0 0 1 4 4L9 19z M14 6l4 4'],
  ['text', 'Matn', 'M4 7V4h16v3 M12 4v16 M8 20h8'],
  ['note', 'Izoh', 'M4 3h16v12l-6 6H4z M14 21v-6h6 M8 8h8 M8 12h5'],
  ['image', 'Rasm', 'M3 4h18v16H3z M4 17l5-6 4 4 3-3 5 5 M15 8h1'],
  ['line', 'Kesma', 'M4 20L20 4'],
  ['arrow', 'Strelka', 'M4 19L20 4 M10 4h10v10'],
  ['rect', 'To‘rtburchak', 'M3 5h18v14H3z'],
  ['circle', 'Ellips', 'M21 12a9 7 0 1 1-18 0 9 7 0 1 1 18 0'],
  ['triangle', 'Uchburchak', 'M12 3l10 17H2z'],
  ['dimension', 'O‘lcham', 'M3 18L18 3l4 4L7 22z M13 8l3 3 M9 12l2 2 M6 15l3 3'],
  ['erase', 'O‘chirg‘ich', 'M3 14l10-11 8 7-10 11H9z M7 10l8 7 M11 21h10']
];

export function whiteboardPage(basePath: string, csrf: string): string {
  const bp = esc(basePath);
  const toolButtons = tools.map(([id, name, path]) =>
    `<button data-tool="${id}" title="${name}" aria-label="${name}" aria-pressed="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg><span>${name}</span></button>`).join('');
  return `<!doctype html><html lang="uz"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
    <title>Elektron doska · HALLAYM EDU</title><link rel="icon" href="${bp}/public/img/qdtu-logo.png">
    <link rel="stylesheet" href="${bp}/public/css/whiteboard-studio.css?v=${ASSET_VER}"></head>
    <body><main id="studio" data-api="${bp}/api/boards" data-csrf="${esc(csrf)}">
    <header><a class="brand" href="${bp}/interactive-lessons" aria-label="Ma’ruzalarga qaytish" title="Ma’ruzalarga qaytish"><span>‹</span><img src="${bp}/public/img/qdtu-logo.png" alt=""></a>
    <div class="document"><input id="title" aria-label="Doska nomi" maxlength="120" value="Yangi doska"><small id="status" role="status">Ochilyapti…</small></div>
    <div class="actions"><button id="library" aria-controls="libraryPanel" aria-expanded="false">Doskalar</button><button id="full" title="To‘liq ekran" aria-label="To‘liq ekran">⛶</button><button id="copy" hidden>Nusxa saqlash</button><button id="save" class="primary">Saqlash</button></div></header>
    <div id="stage"><svg id="surface" tabindex="0" role="application" aria-label="Elektron doska" xmlns="http://www.w3.org/2000/svg"><defs>
    <pattern id="grid" width="25" height="25" patternUnits="userSpaceOnUse"><path id="gridPath" fill="none" stroke-width="1"/></pattern></defs>
    <rect id="paper"/><rect id="ruling" fill="url(#grid)" pointer-events="none"/><g id="marks"></g><g id="selection" pointer-events="none"></g></svg>
    <input id="imageFile" type="file" accept="image/png,image/jpeg,image/webp" hidden><textarea id="editor" maxlength="500" rows="3" hidden aria-label="Doskadagi matn" placeholder="Matn yozing…"></textarea>
    <nav id="tools" aria-label="Doska asboblari">${toolButtons}</nav>
    <div class="properties"><button id="settings" aria-controls="settingsPanel" aria-expanded="false"><i id="ink"></i> Uslub</button></div>
    <section id="settingsPanel" class="panel" hidden><h2>Doska uslubi</h2>
      <label>Yozuv rangi<input id="color" type="color" value="#193c37"></label><label>Qalinlik<select id="width"><option>2</option><option selected>4</option><option>7</option><option>12</option></select></label>
      <label>Matn hajmi<select id="font"><option>16</option><option>20</option><option selected>28</option><option>36</option><option>48</option><option>64</option></select></label>
      <label>Doska foni<input id="paperColor" type="color" value="#ffffff"></label><label>Qog‘oz<select id="background"><option value="grid">Katakli</option><option value="lines">Qatorli</option><option value="plain">Tekis</option></select></label>
      <label>1 katak<input id="scale" type="number" step="0.01" min="0.01" max="10000" value="1"></label><label>Birlik<select id="unit"><option>cm</option><option>mm</option><option>m</option><option>px</option></select></label></section>
    <section id="libraryPanel" class="panel" hidden><h2>Doskalarim</h2><button class="primary" id="new">+ Yangi doska</button><div id="list"></div></section>
    <div id="history"><button id="undo" aria-label="Bekor qilish" title="Bekor qilish">↶</button><button id="redo" aria-label="Qaytarish" title="Qaytarish">↷</button></div>
    <div id="view"><button id="minus" aria-label="Kichraytirish">−</button><button id="fit" title="Chizmani sig‘dirish">100%</button><button id="plus" aria-label="Kattalashtirish">+</button></div></div>
    <footer><span id="hint">Qalam bilan doskada chizing.</span><button id="clear">Tozalash</button><button id="export">PNG yuklash ↓</button></footer>
    <noscript>Doska uchun JavaScript’ni yoqing.</noscript></main><script defer src="${bp}/public/js/whiteboard-studio.js?v=${ASSET_VER}"></script></body></html>`;
}
