import test from 'node:test';
import assert from 'node:assert/strict';
import { captureTeachingRegion, scopedWrongTab, scopedCannotCrop, isMatchingCapture } from '../client/live-lab-capture.js';
import { renderRoomLabTools } from '../web/live-lab-renderer.js';

test('live tools render a searchable catalog and an isolated whiteboard', () => {
  const html = renderRoomLabTools('/v3','e8b61c24-65b8-4c85-8fe2-2add959976ea');
  assert.match(html, /data-src="\/v3\/room\/e8b61c24-65b8-4c85-8fe2-2add959976ea\/board-live"/);
  assert.match(html, /value="\/v3\/lab\/physics\/physics-waves-scene-doppler"/);
  assert.match(html, /value="\/v3\/lab\/sim\/chem-elements"/);
  assert.equal([...html.matchAll(/sandbox="allow-scripts"/g)].length,2);
  assert.doesNotMatch(html,/allow-same-origin|https?:\/\//);
});

test('teaching region capture verifies this tab and never returns an uncropped track', async () => {
  const origin = 'https://localhost';
  assert.equal(isMatchingCapture({origin,handle:'b'}, {origin,handle:'a'}),false);
  const events: string[] = [];
  const element = {isConnected:true} as HTMLElement;
  const fake = new EventTarget() as EventTarget & {
    getSettings: () => {displaySurface: string}; getCaptureHandle: () => {origin: string;handle: string};
    cropTo: (r:object) => Promise<void>; stop: () => void; readyState: string;
  };
  let matched = false, canCrop = true;
  fake.getSettings = () => ({displaySurface:'browser'});
  fake.getCaptureHandle = () => ({origin,handle:matched ? 'uuid' : 'other'});
  fake.readyState = 'live';
  fake.stop = () => { events.push('stopped'); fake.readyState = 'ended'; };
  fake.cropTo = async () => {events.push('cropped'); if (!canCrop) throw new Error('blocked'); };
  const t = {
    getTracks: () => [fake], getVideoTracks: () => [fake], getAudioTracks: () => [],
  };
  const nav = {
    setCaptureHandleConfig: (cfg:{handle:string;permittedOrigins:string[]}) => {
      assert.equal(cfg.handle,'uuid'); assert.deepEqual(cfg.permittedOrigins,[origin]); events.push('known');
    },
    getDisplayMedia: async (o: {audio:boolean; preferCurrentTab:boolean}) => { assert.equal(o.audio,false); assert.equal(o.preferCurrentTab,true); events.push('consent'); return t; }
  };
  const windowOrig = Object.getOwnPropertyDescriptor(globalThis,'window');
  const navOrig = Object.getOwnPropertyDescriptor(globalThis,'navigator');
  Object.defineProperty(globalThis,'window',{configurable:true,value:{
    location:{origin}, isSecureContext:true, crypto:{randomUUID:()=> 'uuid'},
    CropTarget:{fromElement:async (n: HTMLElement) => {assert.equal(n,element); return {};}}
  }});
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{mediaDevices:nav}});
  try {
    await assert.rejects(captureTeachingRegion(element,() => true),{message:scopedWrongTab});
    assert.deepEqual(events.splice(0),['known','consent','stopped']);
    fake.readyState='live'; matched=true; canCrop=false;
    await assert.rejects(captureTeachingRegion(element,() => true),{message:scopedCannotCrop});
    assert.deepEqual(events.splice(0),['known','consent','cropped','stopped']);
    fake.readyState='live'; canCrop=true;
    assert.equal(await captureTeachingRegion(element,() => true),t);
    assert.deepEqual(events.splice(0),['known','consent','cropped']);
    matched=false;
    fake.dispatchEvent(new Event('capturehandlechange'));
    assert.equal(fake.readyState,'ended');
  } finally {
    if (windowOrig) Object.defineProperty(globalThis,'window',windowOrig); else Reflect.deleteProperty(globalThis,'window');
    if (navOrig) Object.defineProperty(globalThis,'navigator',navOrig); else Reflect.deleteProperty(globalThis,'navigator');
  }
});
