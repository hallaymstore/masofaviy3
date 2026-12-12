import type { LiveRoomRecord } from '../media/room-access.js';
import { renderRoomLabTools } from './live-lab-renderer.js';
import { esc } from './ui-renderer.js';
import type { AuthUser } from '../auth/session.js';

type StudioInput = {
  bp: string;
  user: Pick<AuthUser,'id'|'fullName'|'csrfToken'>;
  room: Pick<LiveRoomRecord,'id'|'title'|'host_name'>;
  wsUrl: string;
  isHost: boolean;
  mayShareTools: boolean;
};
export function renderLiveStudio({bp,user,room,wsUrl,isHost,mayShareTools}:StudioInput):string {
  return `
      <link rel="stylesheet" href="${bp}/public/css/live-room.css?v=studio1">
      <div id="webrtcRoomRoot" class="room-shell room-studio"
           data-room-id="${esc(room.id)}"
           data-ws-url="${esc(wsUrl)}"
           data-base-path="${esc(bp)}"
           data-csrf="${esc(user.csrfToken)}"
           data-is-host="${isHost ? '1' : '0'}"
           data-user-id="${user.id}"
           data-user-name="${esc(user.fullName)}">
        <div class="studio-heading">
          <div class="studio-heading-main">
            <span class="studio-kicker">Jonli dars</span>
            <h1 title="${esc(room.title)}">${esc(room.title)}</h1>
            <span class="studio-host">O‘qituvchi: ${esc(room.host_name)}</span>
          </div>
          <div class="studio-heading-actions">
            <span id="rtcStatusBadge" class="badge badge-warn" role="status">Tayyorlanmoqda...</span>
            <label for="mediaProfileSelect" style="font-size:12.5px;color:var(--muted)">Sifat:</label>
            <select id="mediaProfileSelect" style="width:auto;padding:5px 8px">
              <option value="ultra_lite">Faqat ovoz</option>
              <option value="low">Tejamkor (240p)</option>
              <option value="standard" selected>Standart (360p)</option>
              <option value="high">Yuqori (480p)</option>
              <option value="hd">HD (720p)</option>
            </select>
            ${isHost ? `<form method="post" action="${bp}/room/${esc(room.id)}/end-form" style="margin:0"><input type="hidden" name="_csrf" value="${esc(user.csrfToken)}"><button type="submit" class="btn btn-sm btn-danger">Darsni yakunlash</button></form>` : ''}
          </div>
        </div>

        <div class="room-layout">
          <div id="stageBox" class="stage-box" aria-label="Dars ekrani">
            <div class="studio-frame">
            <div class="studio-stage-bar">
              <span class="studio-source">Dars ekrani</span>
              <button type="button" id="studioFullToggle" class="ico-btn studio-fullscreen" aria-controls="stageBox" aria-pressed="false" hidden>⛶ To‘liq ekran</button>
            </div>
            <p id="studioRotateHint" class="studio-rotate-hint" hidden>Telefonni yonboshlatsangiz, ekran kattaroq ko‘rinadi.</p>
            <div id="stageSlideBox" class="stage-slide-box hidden">
              <img id="stageSlideImg" alt="O‘qituvchi slaydi yoki doska" src="">
            </div>
            <div class="audio-only-notice">🎧 <b>Faqat audio rejim yoqilgan</b> — video o‘chirilgan, internet trafigi minimal darajada sarflanmoqda.</div>
            <div id="stageVideos" class="stage-videos"></div>

            ${isHost ? `<div id="slideBoardBar" class="slide-board-bar hidden">
              <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;margin-bottom:8px">
                <b style="font-size:13px">Yengil Slayd va Doska (2G/3G uchun mos)</b>
                <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
                  <input type="file" id="slideUploadInput" accept="image/*" style="width:auto;font-size:12px;background:#0f172a;color:#fff;border-color:#334155">
                  <button type="button" id="btnWbClear" class="btn btn-sm">Tozalash</button>
                  <button type="button" id="btnWbSend" class="btn btn-sm btn-teal">Doskani yuborish →</button>
                  <button type="button" id="btnSlideClearRemote" class="btn btn-sm btn-danger">Slaydni yopish</button>
                </div>
              </div>
              <canvas id="slideCanvas" width="760" height="320"></canvas>
            </div>` : ''}
            <div id="stageChatOverlay" class="stage-chat-overlay hidden">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
                <b style="font-size:12.5px">Jonli Chat</b>
                <small style="color:#94a3b8">Dars ekranini yopmaydi</small>
              </div>
              <div id="overlayChatLog" class="chat-log"></div>
              <form id="overlayChatForm" style="display:flex;gap:4px">
                <input id="overlayChatInput" type="text" placeholder="Xabar..." style="padding:6px;font-size:12.5px;background:#0f172a;color:#fff;border-color:#334155">
                <button type="submit" class="btn btn-sm btn-teal">→</button>
              </form>
            </div>
            </div>
            <div class="studio-film-head"><span>Qatnashchilar</span><button type="button" id="studioRosterToggle" class="ico-btn" aria-controls="stageRosterGrid" aria-expanded="true" hidden>Tasmani yig‘ish</button></div>
            <div id="stageRosterGrid" class="stage-roster-grid" aria-label="Qatnashchilar tasmasi" tabindex="0"></div>
            <div class="stage-controls" role="group" aria-label="Dars boshqaruvi">
              <button type="button" id="btnMic" class="ico-btn" title="Mikrofon (DSP shovqin filtrli)">🎤 Mikrofon</button>
              <button type="button" id="btnCam" class="ico-btn" title="Kamera">📷 Kamera</button>
              ${mayShareTools ? '<button type="button" id="btnRoomLab" class="ico-btn">⚗ LAB</button><button type="button" id="btnRoomBoard" class="ico-btn">✎ Jonli doska</button>' : ''}
              ${isHost ? '<button type="button" id="btnScreen" class="ico-btn" title="Ekran ulashish (PiP bilan)">🖥 Ekran</button><button type="button" id="btnSlideMode" class="ico-btn" title="Slayd / Doska ulashish (kam trafik)">📑 Slayd / Doska</button>' : ''}
              ${isHost ? '<button type="button" id="btnMuteAll" class="ico-btn" title="Talabalar mikrofonini o‘chirish">🔇 Hammani o‘chir</button>' : '<button type="button" id="btnHand" class="ico-btn" title="Qo‘l ko‘tarish">✋ Qo‘l</button>'}
              <button type="button" id="btnAudioOnly" class="ico-btn" title="Videoni yashirib faqat audio rejimiga o‘tish">🎧 Audio rejim</button>
              <button type="button" id="btnMuteSpeaker" class="ico-btn" title="Yaqin qurilma rejimi: chiyillashni oldini olish uchun dinamikni o‘chirish">🔊 Ovoz</button>
              <button type="button" id="btnToggleOverlayChat" class="ico-btn" title="Chat oynasini ochish/yopish">💬 Chat</button>
              ${isHost ? '<button type="button" id="btnRecStart" class="ico-btn" title="Darsni yozib olish">⏺ Yozish</button><button type="button" id="btnRecStop" class="ico-btn" title="Yozuvni to‘xtatish">⏹ To‘xtat</button>' : ''}
            </div>
          </div>

          <details class="studio-side-panel" id="studioSidePanel" open>
            <summary>Chat, davomat va qatnashchilar ro‘yxati</summary>
            <div class="room-side">
            <div class="card">
              <div class="section-head"><h3>Qatnashchilar</h3><span id="participantsRaisedBadge" class="badge badge-teal">0</span></div>
              <div id="participantsList" style="max-height:150px;overflow-y:auto"><small style="color:var(--muted)">Yuklanmoqda...</small></div>
            </div>
            <div class="card">
              <div class="section-head"><h3>Jonli davomat (Avto)</h3><a class="btn btn-sm" href="${bp}/attendance">Jurnal</a></div>
              <div id="roomAttendanceBox" style="max-height:96px;overflow-y:auto"><small style="color:var(--muted)">Yuklanmoqda...</small></div>
            </div>
            <div class="card card-chat">
              <div class="section-head"><h3>Chat va Savol-javob</h3></div>
              <div id="roomChatLog" class="chat-log"></div>
              <form id="roomChatForm" style="display:flex;gap:6px;flex-direction:column">
                <div style="display:flex;gap:6px">
                  <select id="roomChatChannel" style="width:110px">
                    <option value="room_chat">Chat</option>
                    <option value="room_qa">Savol</option>
                  </select>
                  <input id="roomChatInput" type="text" placeholder="Xabar yozing...">
                </div>
                <button type="submit" class="btn btn-sm btn-primary">Yuborish</button>
              </form>
            </div>
            </div>
          </details>
        </div>
      </div>${mayShareTools ? renderRoomLabTools(bp, room.id) : ''}
      <script src="${bp}/public/js/live-room-ui.js?v=studio1" defer></script>`;
}
