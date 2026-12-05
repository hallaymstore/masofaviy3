import crypto from 'node:crypto';
import { config } from '../config.js';

let argon2Cache: typeof import('argon2') | null | undefined;
async function getArgon2(): Promise<typeof import('argon2') | null> {
  if (argon2Cache !== undefined) return argon2Cache;
  try {
    const mod = await import('argon2');
    argon2Cache = (mod.default || mod) as typeof import('argon2');
  } catch {
    argon2Cache = null;
  }
  return argon2Cache;
}

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export async function hashPassword(plain: string): Promise<string> {
  const a2 = await getArgon2();
  if (a2) {
    return a2.hash(plain, {
      type: a2.argon2id,
      memoryCost: 19456, // 19 MiB — OWASP recommended minimum for memory-constrained 4GB servers
      timeCost: 2,
      parallelism: 1
    });
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(plain, salt, 64, { N: 16384, r: 8, p: 1 }, (err, key) => (err ? reject(err) : resolve(key)));
  });
  return `scrypt$${salt}$${derived.toString('hex')}`;
}

export async function verifyPassword(hash: string | null | undefined, plain: string): Promise<boolean> {
  if (!hash || !plain) return false;
  try {
    if (hash.startsWith('scrypt$')) {
      const [, salt, hex] = hash.split('$');
      if (!salt || !hex) return false;
      const derived = await new Promise<Buffer>((resolve, reject) => {
        crypto.scrypt(plain, salt, 64, { N: 16384, r: 8, p: 1 }, (err, key) => (err ? reject(err) : resolve(key)));
      });
      const target = Buffer.from(hex, 'hex');
      return derived.length === target.length && crypto.timingSafeEqual(derived, target);
    }
    const a2 = await getArgon2();
    if (!a2) return false;
    return await a2.verify(hash, plain);
  } catch {
    return false;
  }
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function randomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function computeCsrfToken(sessionToken: string, csrfSecret: string): string {
  return crypto
    .createHmac('sha256', config.csrfSecret)
    .update(`${sessionToken}:${csrfSecret}`)
    .digest('base64url');
}

// Ephemeral Coturn REST credentials (RFC / Coturn use-auth-secret HMAC-SHA1)
export function generateTurnCredentials(userId: string | number): {
  username: string;
  credential: string;
  ttl: number;
  urls: string[];
} {
  const urls = [...config.stunUrls, ...config.turnUrls];
  if (!config.turnSharedSecret || config.turnUrls.length === 0) {
    return { username: '', credential: '', ttl: 0, urls: config.stunUrls };
  }
  const expiresAt = Math.floor(Date.now() / 1000) + config.turnCredentialTtl;
  const username = `${expiresAt}:m3u${userId}`;
  const credential = crypto.createHmac('sha1', config.turnSharedSecret).update(username).digest('base64');
  return { username, credential, ttl: config.turnCredentialTtl, urls };
}

// TOTP (RFC 6238) + AES-256-GCM secret storage
export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(str: string): Buffer {
  const clean = str.toUpperCase().replace(/=+$/, '').replace(/\s+/g, '');
  if (!clean || !/^[A-Z2-7]+$/.test(clean)) throw new Error('Invalid TOTP secret');
  let bits = 0;
  let acc = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    acc = (acc << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((acc >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function generateTotpSecret(): string {
  return base32Encode(crypto.randomBytes(20));
}

export function totpAt(secret: string, timestampMs = Date.now(), stepSec = 30, digits = 6): string {
  const counter = Math.floor(timestampMs / 1000 / stepSec);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', base32Decode(secret)).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    ((hmac[offset] & 0x7f) << 24) |
    (hmac[offset + 1] << 16) |
    (hmac[offset + 2] << 8) |
    hmac[offset + 3];
  return String(code % 10 ** digits).padStart(digits, '0');
}

export function verifyTotpCode(secret: string, code: string, window = 1): boolean {
  const clean = String(code || '').trim();
  if (!/^\d{6}$/.test(clean)) return false;
  const now = Date.now();
  for (let w = -window; w <= window; w++) {
    if (safeEqual(totpAt(secret, now + w * 30000), clean)) return true;
  }
  return false;
}

function aesKey(): Buffer {
  return crypto.createHash('sha256').update(config.totpEncryptionKey).digest();
}

export function encryptMfaSecret(secret: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', aesKey(), iv);
  const enc = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ['v1', iv.toString('base64url'), tag.toString('base64url'), enc.toString('base64url')].join('.');
}

export function decryptMfaSecret(payload: string): string {
  const [ver, ivB64, tagB64, encB64] = String(payload || '').split('.');
  if (ver !== 'v1' || !ivB64 || !tagB64 || !encB64) throw new Error('Invalid encrypted MFA payload');
  const decipher = crypto.createDecipheriv('aes-256-gcm', aesKey(), Buffer.from(ivB64, 'base64url'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(encB64, 'base64url')), decipher.final()]).toString('utf8');
}
