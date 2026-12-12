import assert from 'node:assert/strict';
import test from 'node:test';
import {syncLiveControl} from '../client/live-control-state.js';

test('updated media state leaves SVG and label intact, preserving legacy text fallback', () => {
 const attrs = new Map([['aria-pressed', 'false']]);
 const studio = {
  hasAttribute: (name: string) => attrs.has(name),
  setAttribute: (name: string, value: string) => attrs.set(name,value),
  set textContent(_ignored: string) { assert.fail('Studio SVG would be removed'); },
 } as unknown as HTMLElement;
 syncLiveControl(studio,true,'Legacy on');
 assert.equal(attrs.get('aria-pressed'),'true');
 syncLiveControl(studio,false,'Legacy off');
 assert.equal(attrs.get('aria-pressed'),'false');
 const legacy = {hasAttribute: () => false, textContent: 'Old'} as unknown as HTMLElement;
 syncLiveControl(legacy,true,'Legacy on');
 assert.equal(legacy.textContent,'Legacy on');
 syncLiveControl(null,false);
});
