import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { inflateRawSync } from 'node:zlib';

export const LECTURE_UPLOAD_BYTES = 8 * 1024 * 1024;
export const LECTURE_SOURCE_CHARS = 60000;
export const LECTURE_SECTION_LIMIT = 12;
const exec = promisify(execFile);
const textLimit = 2 * 1024 * 1024;

function entities(s: string): string {
  const encoded: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_match, v: string) => {
    if (v[0] !== '#') return encoded[v] ?? '';
    const n = v[1]?.toLowerCase() === 'x' ? Number.parseInt(v.slice(2), 16) : Number(v.slice(1));
    return Number.isInteger(n) && n > 0x1f && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : ' ';
  });
}

function normalize(s: string): string {
  return s.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000e-\u001f]/g, '').replace(/[ \t]+/g, ' ').trim();
}

function officeText(input: Buffer, kind: 'docx' | 'pptx'): string {
  const eocdSig = 0x06054b50;
  let eocd = -1;
  for (let i = input.length - 22; i >= Math.max(0, input.length - 65557); i--) {
    if (input.readUInt32LE(i) === eocdSig && i + 22 + input.readUInt16LE(i + 20) === input.length) { eocd = i; break; }
  }
  const invalid = () => new Error('Office fayli ochilmadi yoki hajm chegarasidan oshdi.');
  if (eocd < 0 || input.readUInt16LE(eocd + 4) !== 0 || input.readUInt16LE(eocd + 6) !== 0) throw invalid();
  const entries = input.readUInt16LE(eocd + 10), centralSize = input.readUInt32LE(eocd + 12);
  let cursor = input.readUInt32LE(eocd + 16), inflated = 0;
  if (entries > 2400 || cursor + centralSize !== eocd) throw invalid();
  const dataStartLimit = cursor;
  const elements: Array<{ index: number; text: string }> = [];
  for (let i = 0; i < entries; i++) {
    if (cursor + 46 > eocd || input.readUInt32LE(cursor) !== 0x02014b50) throw invalid();
    const flags = input.readUInt16LE(cursor + 8), method = input.readUInt16LE(cursor + 10);
    const packedSize = input.readUInt32LE(cursor + 20), unpacked = input.readUInt32LE(cursor + 24);
    const nameLen = input.readUInt16LE(cursor + 28), extraLen = input.readUInt16LE(cursor + 30), commentLen = input.readUInt16LE(cursor + 32);
    const local = input.readUInt32LE(cursor + 42), next = cursor + 46 + nameLen + extraLen + commentLen;
    if (next > eocd) throw invalid();
    const name = input.toString('utf8', cursor + 46, cursor + 46 + nameLen);
    cursor = next;
    const slide = /^ppt\/slides\/slide([1-9]\d{0,3})\.xml$/.exec(name);
    if (kind === 'pptx' ? !slide : name !== 'word/document.xml') continue;
    if (elements.length >= 80 || (flags & 1) || (method !== 0 && method !== 8) ||
        unpacked > 512 * 1024 || unpacked > textLimit - inflated ||
        local + 30 > dataStartLimit || input.readUInt32LE(local) !== 0x04034b50) throw invalid();
    const start = local + 30 + input.readUInt16LE(local + 26) + input.readUInt16LE(local + 28);
    if (start + packedSize > dataStartLimit || (method === 0 && packedSize !== unpacked)) throw invalid();
    const packed = input.subarray(start, start + packedSize);
    const output = method === 0 ? packed : inflateRawSync(packed, { maxOutputLength: Math.max(1, unpacked) });
    if (output.length !== unpacked) throw invalid();
    inflated += output.length;
    const xml = output.toString('utf8');
    const ns = kind === 'pptx' ? 'a' : 'w';
    const paragraphs = xml.split(new RegExp('</' + ns + ':p\\s*>'));
    const tag = new RegExp('<' + ns + ':t(?:\\s[^>]*)?>([^<]*)</' + ns + ':t\\s*>', 'g');
    const text = paragraphs.map(p => [...p.matchAll(tag)].map(m => entities(m[1])).join(kind === 'pptx' ? ' ' : '').trim()).filter(Boolean).join('\n');
    if (text) elements.push({ index: slide ? Number(slide[1]) : 0, text });
  }
  return elements.sort((a, b) => a.index - b.index).map(el => kind === 'pptx' ? 'Slayd ' + el.index + '\n' + el.text : el.text).join('\n\n');
}

export async function extractLectureText(filename: string, input: Buffer): Promise<{ text: string; truncated: boolean }> {
  if (!input.length || input.length > LECTURE_UPLOAD_BYTES) throw new Error('Fayl 8 MB dan oshmasligi va bo‘sh bo‘lmasligi kerak.');
  const ext = /\.[a-z0-9]+$/i.exec(filename)?.[0]?.toLowerCase();
  let result: string;
  if (ext === '.pptx' || ext === '.docx') {
    try {
      result = officeText(input, ext === '.pptx' ? 'pptx' : 'docx');
    } catch {
      throw new Error('Office fayli ochilmadi yoki xavfsiz hajm chegarasidan oshdi. TXT yoki matnli PDF qilib saqlab ko‘ring.');
    }
  } else if (ext === '.pdf') {
    if (input.subarray(0, 5).toString() !== '%PDF-') throw new Error('Fayl matnli PDF formatida emas.');
    const dir = await mkdtemp(join(tmpdir(), 'v3-lecture-'));
    try {
      const pdf = join(dir, 'source.pdf');
      await writeFile(pdf, input, { mode: 0o600, flag: 'wx' });
      const extracted = await exec('pdftotext', ['-f', '1', '-l', '30', '-enc', 'UTF-8', pdf, '-'], {
        timeout: 6000, maxBuffer: 1024 * 1024, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' }
      });
      result = extracted.stdout.replace(/\f/g, '\n\n');
    } catch {
      throw new Error('PDF’dan matn olinmadi. PDF xizmatini tekshiring yoki matnni TXT fayl qilib yuklang.');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  } else if (ext === '.txt' || ext === '.md') {
    try { result = new TextDecoder('utf-8', { fatal: true }).decode(input); }
    catch { throw new Error('Matn faylini UTF-8 formatida saqlang.'); }
  } else throw new Error('PPTX, DOCX, matnli PDF, TXT yoki MD fayl yuklang.');
  const text = normalize(result);
  if (!/\p{L}{2}/u.test(text)) throw new Error('O‘qiladigan matn topilmadi. Skan yoki rasmli fayl uchun matnni qo‘lda ko‘chiring.');
  return { text: text.slice(0, LECTURE_SOURCE_CHARS), truncated: text.length > LECTURE_SOURCE_CHARS };
}

type LectureSection = { title: string; narration: string };
export function localLectureOutline(source: string): LectureSection[] {
  let paragraphs = source.slice(0, LECTURE_SOURCE_CHARS).split(/\n{2,}/).map(p => p.trim()).filter(Boolean);
  if (paragraphs.length > LECTURE_SECTION_LIMIT - 2 || paragraphs.some(p => p.length > 6500)) {
    paragraphs = [];
    let remaining = source.slice(0, LECTURE_SOURCE_CHARS);
    while (remaining.length > 6500) {
      const paragraphEnd = remaining.lastIndexOf('\n', 6500);
      const wordEnd = remaining.lastIndexOf(' ', 6500);
      let end = paragraphEnd >= 6100 ? paragraphEnd : wordEnd >= 6100 ? wordEnd : 6500;
      if (remaining.charCodeAt(end - 1) >= 0xd800 && remaining.charCodeAt(end - 1) <= 0xdbff) end--;
      paragraphs.push(remaining.slice(0, end).trim());
      remaining = remaining.slice(end).trimStart();
    }
    if (remaining.trim()) paragraphs.push(remaining.trim());
  }
  const count = paragraphs.length;
  const out: LectureSection[] = [{
    title: 'Kirish va maqsad',
    narration: 'Assalomu alaykum. Bugun taqdimotdagi asosiy tushunchalarni ketma-ket ko‘rib chiqamiz.\n[Bu yerga mavzu va darsning aniq maqsadini yozing.]'
  }];
  for (let i = 0; i < count; i++) {
    const block = paragraphs[i];
    const heading = block.split('\n').find(l => l.trim() && !/^Slayd \d+$/.test(l)) || '';
    out.push({
      title: heading.length >= 4 && heading.length <= 88 ? heading : 'Bo‘lim ' + (i + 1),
      narration: block + '\n\n[Shu bo‘limga o‘zingizning og‘zaki izohingiz, misol va nazorat savolini qo‘shing.]',
    });
  }
  out.push({ title: 'Xulosa va mustahkamlash', narration: '[Asosiy fikrlarni umumlashtiring va talabalar uchun 2–3 savol yozing.]' });
  return out;
}

export function acceptablePublicExcerpt(text: string): boolean {
  const normalized = text.normalize('NFKC');
  return normalized.length >= 80 && normalized.length <= 8000 && normalized === text &&
    !/(?:https?:\/\/|www\.|[\w.+-]+@[\w.-]+|\b(?:sk-|bearer|password|parol|jshshir|pinfl|student[\s_-]*id|passport|pasport|passport)\b)/iu.test(text) &&
    !/(?:\+?[\d][\d\s().-]{6,}\d)/u.test(text) &&
    !/[\p{Cc}\p{Cf}]/u.test(text.replace(/[\n\r\t]/g, ''));
}
