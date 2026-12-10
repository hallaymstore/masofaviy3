import assert from 'node:assert/strict';
import { test } from 'node:test';
import { acceptablePublicExcerpt, extractLectureText, localLectureOutline } from '../web/lecture-material.js';

function zip(files: Array<[string, string]>): Buffer {
  const locals: Buffer[] = [], centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, body] of files) {
    const file = Buffer.from(name), data = Buffer.from(body);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(file.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(file.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, file, data);
    centrals.push(central, file);
    offset += local.length + file.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centrals.reduce((n, x) => n + x.length, 0), 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
}
test('PPTX: read only slide XML, decode entities and order numerically', async () => {
  const result = await extractLectureText('Moliya.pptx', zip([
    ['ppt/slides/slide10.xml', '<a:p><a:r><a:t>O‘ninchi slayd</a:t></a:r></a:p>'],
    ['ppt/notesSlides/notesSlide2.xml', '<a:p><a:t>Private note</a:t></a:p>'],
    ['ppt/slides/slide2.xml', '<a:p><a:r><a:t>Talab &amp; taklif</a:t></a:r></a:p>'],
  ]));
  assert.equal(result.text, 'Slayd 2\nTalab & taklif\n\nSlayd 10\nO‘ninchi slayd');
  assert.equal(localLectureOutline(result.text)[1]?.title, 'Talab & taklif');
  assert.equal(result.truncated, false);
});

test('DOCX and plain UTF-8 stay local; malformed archive rejected', async () => {
  assert.equal((await extractLectureText('dam.docx', zip([['word/document.xml', '<w:p><w:t>Daromad</w:t></w:p><w:p><w:t>Hisob</w:t></w:p>']]))).text, 'Daromad\nHisob');
  assert.equal((await extractLectureText('Soliq.txt', Buffer.from('Soliq va\ntushum'))).text, 'Soliq va\ntushum');
  await assert.rejects(extractLectureText('bad.pptx', Buffer.from('not-zip')));
  await assert.rejects(extractLectureText('bad.txt', Buffer.from([0xff, 0xff])));
});

test('public excerpt gate rejects common identifiers and unreviewable characters', () => {
  const sample = 'Ochiq ma’ruzada daromad, xarajat va pul oqimi tushunchalarini oddiy misollar orqali izohlaymiz.';
  assert.equal(acceptablePublicExcerpt(sample), true);
  assert.equal(acceptablePublicExcerpt(sample + ' student_id: 77'), false);
  assert.equal(acceptablePublicExcerpt(sample + ' email: teacher@example.com'), false);
  assert.equal(acceptablePublicExcerpt(sample + ' tel: +998 94 123 45 67'), false);
  assert.equal(acceptablePublicExcerpt(sample + ' https://example.com/'), false);
  assert.equal(acceptablePublicExcerpt(sample + '\u200b'), false);
});

test('long local documents preserve the last part within twelve sections', () => {
  const source = 'Ma’ruza matni. '.repeat(3900) + 'Yakuniy tekshiruv belgisi.';
  const sections = localLectureOutline(source);
  assert.ok(sections.length <= 12);
  assert.ok(sections.at(-2)?.narration.includes('Yakuniy tekshiruv belgisi.'));
});
