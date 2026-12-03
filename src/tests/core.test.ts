import assert from 'node:assert/strict';
import test from 'node:test';
import { detectDeviceProfile } from '../auth/session.js';
import { extractHemisList, mapHemisEduForm, mapHemisProfile, parseHemisTimestamp } from '../hemis/hemis-client.js';
import {
  decryptMfaSecret,
  encryptMfaSecret,
  generateTotpSecret,
  generateTurnCredentials,
  hashPassword,
  totpAt,
  verifyPassword,
  verifyTotpCode
} from '../security/crypto.js';
import { percentToGpa4, percentToGpa5 } from '../academic/gpa.js';
import { sanitizeAuditDetails } from '../security/audit.js';
import { renderLoginPage } from '../web/ui-renderer.js';

test('Argon2id password hashing and verification', async () => {
  const hash = await hashPassword('StrongPass!2026');
  assert.ok(hash.startsWith('$argon2id$'));
  assert.equal(await verifyPassword(hash, 'StrongPass!2026'), true);
  assert.equal(await verifyPassword(hash, 'wrong-password'), false);
});

test('TOTP MFA encryption roundtrip and code verification', () => {
  const secret = generateTotpSecret();
  const enc = encryptMfaSecret(secret);
  assert.notEqual(enc, secret);
  assert.equal(decryptMfaSecret(enc), secret);
  const code = totpAt(secret);
  assert.equal(verifyTotpCode(secret, code), true);
  assert.equal(verifyTotpCode(secret, '000000'), false);
});

test('Audit details sanitize sensitive fields', () => {
  const cleaned = sanitizeAuditDetails({
    studentId: '538001',
    password: 'my-secret-password',
    nested: { hemisToken: 'tok_abc', ok: true }
  });
  assert.equal(cleaned.password, '[REDACTED]');
  assert.equal((cleaned.nested as Record<string, unknown>).hemisToken, '[REDACTED]');
  assert.equal((cleaned.nested as Record<string, unknown>).ok, true);
});

test('HEMIS profile mapping and education form normalization', () => {
  assert.equal(mapHemisEduForm({ name: 'Masofaviy ta’lim' }), 'masofaviy');
  assert.equal(mapHemisEduForm({ name: 'Maxsus sirtqi' }), 'maxsus_sirtqi');
  const mapped = mapHemisProfile({
    id: 99123,
    student_id_number: '538221000777',
    full_name: 'Karimov Azizbek',
    faculty: { id: 12, code: 'FIT', name: 'Raqamli texnologiyalar' },
    group: { id: 45, name: 'SI-101-25' },
    level: { name: '2-kurs' },
    educationForm: { name: 'Masofaviy' }
  });
  assert.equal(mapped.studentIdNumber, '538221000777');
  assert.equal(mapped.courseYear, 2);
  assert.equal(mapped.educationForm, 'masofaviy');
  assert.equal(mapped.groupName, 'SI-101-25');
});

test('Legacy Compatibility Engine detects weak/old devices and Lite login page stays under 15 KB', () => {
  const android4 = detectDeviceProfile({
    query: {},
    cookies: {},
    headers: { 'user-agent': 'Mozilla/5.0 (Linux; U; Android 4.1.2; uz-uz; GT-I8190 Build/JZO54K)' }
  } as never);
  assert.equal(android4, 'lite');

  const modern = detectDeviceProfile({
    query: {},
    cookies: {},
    headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0' }
  } as never);
  assert.equal(modern, 'standard');

  const liteHtml = renderLoginPage({ mode: 'lite', hemisReachable: true });
  assert.ok(Buffer.byteLength(liteHtml, 'utf8') < 15 * 1024, 'Lite login HTML must stay under 15 KB');
  assert.ok(liteHtml.includes('action="') && liteHtml.includes('<form method="post"'));
});

test('TURN ephemeral credential generator returns valid structure', () => {
  const creds = generateTurnCredentials(42);
  assert.ok(Array.isArray(creds.urls));
});

test('GPA scale conversion functions map Uzbek 5.0 and 4.0 thresholds accurately', () => {
  assert.equal(percentToGpa5(95), 5.0);
  assert.equal(percentToGpa5(86), 5.0);
  assert.equal(percentToGpa5(75), 4.0);
  assert.equal(percentToGpa5(60), 3.0);
  assert.equal(percentToGpa5(40), 2.0);
  assert.equal(percentToGpa5(0), 0);

  assert.equal(percentToGpa4(92), 4.0);
  assert.equal(percentToGpa4(85), 3.5);
  assert.equal(percentToGpa4(72), 3.0);
  assert.equal(percentToGpa4(64), 2.5);
  assert.equal(percentToGpa4(56), 2.0);
  assert.equal(percentToGpa4(30), 1.0);
  assert.equal(percentToGpa4(0), 0);
});

test('HEMIS list extractor and timestamp parser handle wrapped items and unix seconds', () => {
  assert.equal(extractHemisList({ data: [{ id: 1 }] }).length, 1);
  assert.equal(extractHemisList({ data: { items: [{ id: 2 }, { id: 3 }] } }).length, 2);
  assert.equal(extractHemisList(null).length, 0);

  const dtSec = parseHemisTimestamp(1733220000);
  assert.ok(dtSec instanceof Date && dtSec.getUTCFullYear() === 2024);
  const dtIso = parseHemisTimestamp('2026-11-20T09:00:00Z');
  assert.ok(dtIso instanceof Date && dtIso.toISOString().startsWith('2026-11-20'));
  assert.equal(parseHemisTimestamp(''), null);
});
