import assert from 'node:assert/strict';
import test from 'node:test';
import {renderLiveStudio} from '../web/live-room-studio.js';
const input={bp:'/v3',room:{id:'safe-id',title:'Dars <nomi>',host_name:'O‘qituvchi <name>'},user:{id:5,fullName:'Sinov',csrfToken:'not-real'},wsUrl:'wss://example.invalid/ws'};
const ids=['webrtcRoomRoot','stageBox','stageRosterGrid','stageVideos','studioFullToggle','btnMic','btnCam','btnAudioOnly','btnMuteSpeaker','mediaProfileSelect','roomChatLog','roomChatForm','studioSidePanel'];
test('studio preserves signaling and media ids without duplicates',()=>{
 const html=renderLiveStudio({...input,isHost:true,mayShareTools:true});
 for(const id of ids)assert.equal(html.split('id="'+id+'"').length-1,1,id);
 assert.ok(html.indexOf('class="studio-frame"')<html.indexOf('id="stageVideos"'));
 assert.ok(html.indexOf('id="stageVideos"')<html.indexOf('id="stageRosterGrid"'));
 assert.match(html,/\/v3\/public\/js\/live-room-ui\.js/);
 assert.match(html,/\/v3\/public\/css\/live-room\.css/);
 assert.match(html,/data-ws-url="wss:\/\/example\.invalid\/ws"/);
 assert.match(html,/btnRoomBoard/);
 assert.match(html,/btnRoomLab/);
 assert.match(html,/btnScreen/);
 assert.match(html,/btnRecStart/);
});
test('teacher-only controls stay absent for learners and dynamic labels are escaped',()=>{
 const html=renderLiveStudio({...input,isHost:false,mayShareTools:false});
 assert.doesNotMatch(html,/id="btn(RoomLab|RoomBoard|Screen|RecStart)"/);
 assert.match(html,/id="btnHand"/);
 assert.match(html,/Dars &lt;nomi&gt;/);
 assert.match(html,/O‘qituvchi &lt;name&gt;/);
});

test('toolbar uses accessible inline SVG for both roles and declares media states', () => {
 for (const isHost of [false,true]) {
  const html=renderLiveStudio({...input,isHost,mayShareTools:isHost});
  const toolbar=html.match(/<div class="stage-controls"[^>]*>([\s\S]*?)<\/div>/)?.[1];
  assert.ok(toolbar);
  const buttons=[...toolbar.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)];
  assert.equal(buttons.length,isHost ? 12 : 6);
  for (const [,body] of buttons) {
   assert.match(body, /^<svg[^>]+aria-hidden="true" focusable="false">/);
   assert.match(body, /<span class="studio-control-label">[^<]+<\/span>$/);
  }
  assert.match(toolbar, /id="btnMic"[^>]*aria-pressed="false"[^>]*>.*studio-slash-off/);
  assert.match(toolbar, /id="btnCam"[^>]*aria-pressed="false"[^>]*>.*studio-slash-off/);
 }
});
