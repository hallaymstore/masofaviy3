import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { requireAuth, verifyCsrf, type AuthUser } from '../auth/session.js';

const WORKER = fileURLToPath(new URL('../../scripts/lecture-voice.py', import.meta.url));
const LIMIT = 220;
const MAX_AUDIO_BYTES = 2 * 1024 * 1024;
const ROLES = new Set(['talaba','oqituvchi','tyutor','dekan','dekan_orinbosari','kafedra_mudiri','rektor','prorektor','admin','superadmin']);
let active = 0;
const activeUsers = new Set<number>();
type Settings = { python: string; model: string; frontend: string };

async function configured(): Promise<Settings | null> {
  const dir = process.env.LECTURE_VOICE_MODEL_DIR?.trim();
  const python = process.env.LECTURE_VOICE_PYTHON?.trim();
  if (!dir || !python || !path.isAbsolute(dir) || !path.isAbsolute(python)) return null;
  const model = path.join(dir, 'ovoz-tts-v1.onnx');
  const frontend = path.join(dir, 'uz-frontend.mjs');
  try {
    await Promise.all([access(python), access(frontend), access(model), access(WORKER)]);
    return { python, model, frontend };
  } catch { return null; }
}

function canVoice(user: AuthUser): boolean {
  return ROLES.has(user.primaryRole) || ['library.view','live.join','live.host'].some(perm => user.permissions.has(perm));
}

export function normalizeLectureVoiceText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.replace(/\s+/gu, ' ').trim();
  if (!text || text.length > LIMIT || /[\u0000-\u001f\u007f]/u.test(text) || !/[\p{L}\p{N}]/u.test(text)) return null;
  return text;
}

export async function renderLectureSpeech(settings: Settings, text: string): Promise<Buffer> {
  const { phonemize } = await import(pathToFileURL(settings.frontend).href) as {
    phonemize: (text: string) => { ids: number[]; stress: number[] }
  };
  const { ids, stress } = phonemize(text);
  if (!Array.isArray(ids) || !Array.isArray(stress) || !ids.length || ids.length > 512 || stress.length !== ids.length) {
    throw new Error('Unsupported speech segment length');
  }
  return await new Promise<Buffer>((resolve, reject) => {
    // Only admin-configured paths are passed to the subprocess; lecture contents go through stdin.
    const child = spawn(settings.python, [WORKER, settings.model], {
      stdio: ['pipe', 'pipe', 'ignore'], timeout: 12000, shell: false,
      env: { LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8', PYTHONDONTWRITEBYTECODE: '1' }
    });
    const buffers: Buffer[] = [];
    let size = 0;
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_AUDIO_BYTES) child.kill('SIGKILL');
      else buffers.push(chunk);
    });
    child.once('error', reject);
    child.stdin.on('error', reject);
    child.once('close', (code) => {
      if (code === 0 && size > 44 && size <= MAX_AUDIO_BYTES) {
        const audio = Buffer.concat(buffers, size);
        if (audio.toString('ascii', 0, 4) === 'RIFF') return resolve(audio);
      }
      reject(new Error('Local Uzbek synthesis unavailable'));
    });
    child.stdin.end(JSON.stringify({ ids, stress }));
  });
}

export async function registerLectureVoiceRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/lecture-voice', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!canVoice(user)) return reply.code(403).send({ ok: false });
    return { ok: true, voices: await configured() ? [{ id: 'ovozai-v1', name: 'OvozAI · O‘zbekcha (universitet serveri)' }] : [] };
  });
  app.post('/api/lecture-voice', {
    bodyLimit: 4096,
    config: { rateLimit: { max: 45, timeWindow: '1 minute' } }
  }, async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!canVoice(user) || !verifyCsrf(req, user)) return reply.code(403).send({ ok: false });
    const body = req.body as { text?: unknown; voice?: unknown } | null;
    const text = normalizeLectureVoiceText(body?.text);
    if (!text || body?.voice !== 'ovozai-v1') return reply.code(400).send({ ok: false });
    const settings = await configured();
    if (!settings) return reply.code(503).send({ ok: false });
    if (active >= 2 || activeUsers.has(user.id)) return reply.code(429).send({ ok: false });
    active++;
    activeUsers.add(user.id);
    try {
      const audio = await renderLectureSpeech(settings, text);
      return reply.header('Cache-Control', 'no-store, private').type('audio/wav').send(audio);
    } catch {
      // Do not log or persist lesson draft contents.
      return reply.code(503).send({ ok: false });
    } finally {
      active--;
      activeUsers.delete(user.id);
    }
  });
}
