import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeLectureVoiceText } from '../web/lecture-voice-routes.js';

test('lecture voice accepts Uzbek Latin, Cyrillic and numerals', () => {
  assert.equal(normalizeLectureVoiceText('   To‘lqin\n uzunligi  '), 'To‘lqin uzunligi');
  assert.equal(normalizeLectureVoiceText('Ўзбек тили.'), 'Ўзбек тили.');
  assert.equal(normalizeLectureVoiceText('2026'), '2026');
});
test('lecture voice rejects oversized, empty or invalid segments', () => {
  for (const invalid of [null, [], {}, '...', 'a'.repeat(221), 'a\u0000b']) {
    assert.equal(normalizeLectureVoiceText(invalid), null);
  }
  assert.equal(normalizeLectureVoiceText('a'.repeat(220)), 'a'.repeat(220));
});
