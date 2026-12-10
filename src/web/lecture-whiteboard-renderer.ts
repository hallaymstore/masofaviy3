import { esc } from './ui-renderer.js';

export function renderLectureWhiteboard(bp: string): string {
  return `<link rel="stylesheet" href="${esc(bp)}/public/css/lecture-whiteboard.css?v=1">
  <section class="card lecture-whiteboard" data-lecture-whiteboard id="lecture-whiteboard">
    <header><h3>Interaktiv oq doska</h3><p>Uslubni tanlang, so‘ng yozing yoki geometrik chizma chizing.</p></header>
    <div class="lecture-board-controls" aria-label="Doska jihozlari">
      <label>Qog‘oz
        <select data-board-paper><option value="plain">Oq doska</option>
          <option value="ruled">O‘zbek tili daftari</option><option value="grid">Matematika kataklari</option>
        </select>
      </label>
      <label>Asbob
        <select data-board-tool>
          <option value="pen">Qalam</option><option value="text">Matn</option>
          <option value="segment">Kesma</option><option value="line">Cheksiz to‘g‘ri chiziq</option>
          <option value="ray">Nur</option><option value="measure">Uzunlikni o‘lchash</option>
          <option value="rectangle">To‘rtburchak</option><option value="circle">Aylana</option>
          <option value="triangle">Uchburchak</option>
        </select>
      </label>
      <label>Rang <input type="color" value="#172554" data-board-color></label>
      <label>Qalinlik <select data-board-width><option value="2">Ingichka</option><option value="4" selected>O‘rtacha</option><option value="7">Qalin</option></select></label>
      <button type="button" class="btn btn-sm" data-board-undo disabled>Ortga qaytarish</button>
      <button type="button" class="btn btn-sm" data-board-clear disabled>Doskaning chizmasini tozalash</button>
      <label class="lecture-board-text" data-board-text-row hidden>Qo‘yiladigan matn
        <input type="text" maxlength="200" data-board-text placeholder="Matnni yozing, so‘ng doskada joy tanlang">
      </label>
    </div>
    <svg data-board-surface data-paper="plain" width="1000" height="600" viewBox="0 0 1000 600"
      tabindex="0" role="application" aria-label="Interaktiv oq doska. O‘q tugmalari bilan nuqtani suring, Enter bilan belgilang. Escape bekor qiladi.">
      <defs>
        <pattern data-board-pattern="ruled" width="1000" height="30" patternUnits="userSpaceOnUse">
          <path d="M0 29.5h1000" stroke="#a8c2e4" stroke-width="1" fill="none"></path>
        </pattern>
        <pattern data-board-pattern="grid" width="25" height="25" patternUnits="userSpaceOnUse">
          <path d="M25 0H0v25" stroke="#b5c9e1" stroke-width="1" fill="none"></path>
        </pattern>
      </defs>
      <rect width="1000" height="600" class="lecture-board-paper"></rect>
      <rect width="1000" height="600" data-board-pattern-fill></rect>
      <path d="M77 0v600" stroke="#e09a9a" stroke-width="1.4" data-board-margin hidden></path>
      <g data-board-marks></g><g data-board-preview></g>
      <circle data-board-cursor cx="500" cy="300" r="7" fill="none" stroke="#475569" stroke-width="2" hidden></circle>
    </svg>
    <p class="lecture-board-help">Sichqoncha yoki barmoq bilan chizing. Klaviaturada o‘qlar bilan kursorni suring; Enter orqali boshlang va yakunlang. Escape orqali bekor qiling. O‘lchovda 1 katak = 1 birlik. Doska saqlanmaydi.</p>
    <p data-board-status role="status" aria-live="polite"></p>
    <noscript><p>Doska bilan ishlash uchun JavaScript’ni yoqing.</p></noscript>
  </section>
  <script src="${esc(bp)}/public/js/lecture-whiteboard.js?v=1" defer></script>`;
}
