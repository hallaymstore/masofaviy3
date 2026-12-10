import { LAB_CATEGORIES, LAB_ENTRIES, labFramePath, normalizeLabSearch } from './lab-catalog.js';
import { esc } from './ui-renderer.js';

export function renderRoomLabTools(basePath: string, roomId: string): string {
  const board = basePath + '/room/' + encodeURIComponent(roomId) + '/board-live';
  const options = LAB_ENTRIES.map(e =>
    '<option value="' + esc(basePath + labFramePath(e)) + '" data-subject="' + e.subject + '" data-search="' +
    esc(normalizeLabSearch([e.title, LAB_CATEGORIES[e.subject], e.search].join(' '))) + '">' +
    esc(e.title + ' · ' + LAB_CATEGORIES[e.subject]) + '</option>'
  ).join('');
  const subjects = Object.entries(LAB_CATEGORIES).map(([id,label]) => '<option value="' + esc(id) + '">' + esc(label) + '</option>').join('');
  return `<dialog id="roomLabTools" class="room-lab-dialog" aria-labelledby="roomLabTitle">
    <header class="room-lab-toolbar">
      <div class="room-lab-actions">
        <strong id="roomLabTitle">Jonli dars vositalari</strong>
        <button type="button" class="btn btn-sm" id="roomLabMode" aria-pressed="true">LAB</button>
        <button type="button" class="btn btn-sm" id="roomBoardMode" aria-pressed="false">Doska</button>
        <button type="button" class="btn btn-sm btn-teal" id="roomLabStart">Sahnani ulash</button>
        <button type="button" class="btn btn-sm" id="roomLabStop" hidden>Uzatishni to‘xtatish</button>
        <button type="button" class="btn btn-sm" id="roomLabClose">Darsga qaytish</button>
      </div>
      <div id="roomLabFilters" class="room-lab-actions" role="group" aria-label="Tajriba tanlash">
        <label for="roomLabSearch">Izlash</label><input id="roomLabSearch" type="search" maxlength="100" autocomplete="off" placeholder="Masalan, Doppler yoki Arximed">
        <label class="sr-only" for="roomLabSubject">Fan</label><select id="roomLabSubject"><option value="all">Barcha fanlar</option>${subjects}</select>
        <label class="sr-only" for="roomLabSelect">Tajriba</label><select id="roomLabSelect">${options}</select>
      </div>
      <p id="roomLabStatus" role="status" aria-live="polite">Brauzer so‘raganda «Shu varaq»ni tanlab, ruxsat bering.</p>
      <a id="roomLabExternal" target="_blank" rel="noopener noreferrer" hidden>Vosita alohida varaqda ↗</a>
    </header>
    <div id="roomLabCapture" class="room-lab-capture">
      <iframe id="roomLabFrame" title="Virtual laboratoriya" referrerpolicy="no-referrer" sandbox="allow-scripts"></iframe>
      <iframe id="roomBoardFrame" title="Interaktiv oq doska" referrerpolicy="no-referrer" sandbox="allow-scripts" data-src="${esc(board)}" hidden></iframe>
    </div>
  </dialog>`;
}
