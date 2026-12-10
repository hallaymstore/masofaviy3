import test from 'node:test';
import assert from 'node:assert/strict';
import { isPublicAssistantStaff, publicAssistantBody, publicAssistantPayload, publicAssistantTopics } from '../web/public-assistant-policy.js';

test('public assistant topics are gated to authentic staff contexts', () => {
  assert.equal(isPublicAssistantStaff('oqituvchi', 'oqituvchi'), true);
  assert.equal(isPublicAssistantStaff('admin', 'talaba'), false);
  assert.equal(isPublicAssistantStaff('talaba', 'admin'), false);
  assert.equal(isPublicAssistantStaff('unknown', 'unknown'), false);
});

test('public assistant accepts only an allowlisted topic with adult/public confirmation', () => {
  assert.equal(publicAssistantBody.safeParse({ topic: 'optics', confirmAdultPublicUse: true }).success, true);
  for (const extra of ['message', 'history', 'file', 'mode', 'catalog', 'fullName']) {
    assert.equal(publicAssistantBody.safeParse({ topic: 'optics', confirmAdultPublicUse: true, [extra]: 'not-public' }).success, false);
  }
  assert.equal(publicAssistantBody.safeParse({ topic: 'schedule', confirmAdultPublicUse: true }).success, false);
  assert.equal(publicAssistantBody.safeParse({ topic: '__proto__', confirmAdultPublicUse: true }).success, false);
  assert.equal(publicAssistantBody.safeParse({ topic: 'optics', confirmAdultPublicUse: false }).success, false);
});

test('each provider request consists of one fixed prompt without history, attachments or identity', () => {
  for (const { id } of publicAssistantTopics) {
    const payload = publicAssistantPayload(id);
    assert.equal(payload.contents.length, 1);
    assert.equal(payload.contents[0]?.parts.length, 1);
    assert.equal(typeof payload.contents[0]?.parts[0]?.text, 'string');
    assert.deepEqual(Object.keys(payload.contents[0]?.parts[0] ?? {}), ['text']);
    assert.doesNotMatch(JSON.stringify(payload), /inlineData|userId|fullName|catalog|csrf/i);
  }
});
