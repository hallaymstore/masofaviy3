import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import compress from '@fastify/compress';
import cookie from '@fastify/cookie';
import formbody from '@fastify/formbody';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import Fastify from 'fastify';
import { registerAdminAnalyticsRoutes } from './academic/admin-analytics.js';
import { registerLearningRoutes } from './academic/learning-routes.js';
import { registerAcademicPeriodRoutes } from './academic/academic-period-routes.js';
import { startLessonLifecycleScheduler, stopLessonLifecycleScheduler } from './academic/lesson-scheduler.js';
import { registerStructureRoutes } from './academic/structure-routes.js';
import { registerAuthRoutes } from './auth/routes.js';
import { config } from './config.js';
import { runMigrations } from './db/migrate.js';
import { checkDbHealth, pool } from './db/pool.js';
import { ensureBootstrapData } from './db/seed-roles.js';
import { registerMediaRoutes } from './media/routes.js';
import { sfuEngine } from './media/sfu-engine.js';
import { resourceEngine } from './monitoring/resource-engine.js';
import { startTelegramBotPoller, stopTelegramBotPoller } from './notifications/telegram-bot.js';
import { registerDocPreviewRoutes } from './storage/doc-preview.js';
import { registerFileRoutes } from './storage/file-store.js';
import { registerClassroomRoutes } from './web/classroom-routes.js';
import { registerAiAssistantRoutes } from './web/ai-assistant-routes.js';
import { registerClassroomCameraRoutes } from './web/classroom-camera-routes.js';
import { registerInteractiveLessonRoutes } from './web/interactive-lesson-routes.js';
import { registerLabRoutes, registerPhysicsAsset } from './web/lab-routes.js';
import { registerLectureVoiceRoutes } from './web/lecture-voice-routes.js';
import { registerPresentationLectureRoutes } from './web/presentation-lecture-routes.js';
import { registerPortalExtraRoutes } from './web/portal-extras.js';
import { registerWebRoutes } from './web/routes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

export async function buildApp() {
  await fs.mkdir(config.storageRoot, { recursive: true });
  await fs.mkdir(config.logDir, { recursive: true });

  const app = Fastify({
    logger: {
      level: config.isProd ? 'info' : 'warn',
      redact: ['req.headers.authorization', 'req.headers.cookie', 'body.password', 'body.otp']
    },
    trustProxy: true,
    bodyLimit: 10 * 1024 * 1024
  });

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        baseUri: ["'self'"],
        objectSrc: ["'none'"],
        formAction: ["'self'"],
        frameAncestors: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:', 'https://hemis.kstu.uz', 'https://student.kstu.uz'],
        mediaSrc: ["'self'", 'blob:'],
        connectSrc: ["'self'", 'ws:', 'wss:'],
        fontSrc: ["'self'", 'data:']
      }
    },
    crossOriginEmbedderPolicy: false
  });

  await app.register(compress, { global: true, threshold: 1024 });
  await app.register(cookie);
  await app.register(formbody);
  await app.register(multipart, { limits: { fileSize: config.maxUploadMb * 1024 * 1024 } });
  await app.register(rateLimit, {
    max: 300,
    timeWindow: '1 minute',
    allowList: ['127.0.0.1']
  });

  const isolatedLabAssets = new Set([
    '/public/css/app.css', '/public/css/chem-bench.css', '/public/css/edu-labs.css', '/public/css/lecture-circuit-bench.css',
    '/public/css/lecture-simulations.css', '/public/css/v3-lab-simulations.css', '/public/css/lecture-whiteboard.css',
    '/public/js/chem-bench.js', '/public/js/edu-labs.js', '/public/js/chem-bench-extra.js', '/public/js/chem-periodic-data.js', '/public/js/lecture-circuit-bench.js',
    '/public/js/lecture-simulations.js', '/public/js/topic-simulations.js', '/public/js/v3-lab-simulations.js', '/public/js/lecture-whiteboard.js'
  ]);
  app.addHook('onSend', async (req, reply, payload) => {
    if (/^\/public\/lab-physics\/(?:[a-z0-9_-]+\/)*[a-z0-9_.-]+\.(?:css|js|woff2?|ttf)(?:\?|$)/i.test(req.url) || isolatedLabAssets.has(req.url.split('?')[0])) {
      // Public, immutable simulator assets only; the sandbox iframe itself remains authenticated.
      reply.header('Cross-Origin-Resource-Policy', 'cross-origin');
      reply.header('Access-Control-Allow-Origin', '*');
    }
    return payload;
  });
  await app.register(fastifyStatic, {
    root: path.join(rootDir, 'public'),
    prefix: '/public/',
    maxAge: config.isProd ? '1h' : 0
  });

  app.addHook('onSend', async (_req, reply, payload) => {
    const ct = String(reply.getHeader('content-type') || '');
    if (ct.includes('text/html')) {
      reply.header('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      reply.header('Pragma', 'no-cache');
    }
    return payload;
  });

  app.get('/health', async () => ({
    ok: true,
    service: 'masofaviy3',
    uptimeSec: Math.round(process.uptime()),
    memoryRssMb: Math.round(process.memoryUsage().rss / 1048576)
  }));

  app.get('/ready', async (_req, reply) => {
    const db = await checkDbHealth();
    if (!db.ok) {
      return reply.code(503).send({ ok: false, db });
    }
    return {
      ok: true,
      db,
      sfu: sfuEngine.getStats(),
      pressure: resourceEngine.getSnapshot().pressure
    };
  });

  await registerAuthRoutes(app);
  await registerFileRoutes(app);
  await registerDocPreviewRoutes(app);
  await registerStructureRoutes(app);
  await registerLearningRoutes(app);
  await registerAcademicPeriodRoutes(app);
  await registerAdminAnalyticsRoutes(app);
  await registerMediaRoutes(app);
  await registerWebRoutes(app);
  await registerPortalExtraRoutes(app);
  await registerClassroomRoutes(app);
  await registerInteractiveLessonRoutes(app);
  await registerPhysicsAsset(app, path.join(rootDir, 'public'));
  await registerLabRoutes(app, path.join(rootDir, 'public'));
  await registerLectureVoiceRoutes(app);
  await registerPresentationLectureRoutes(app);
  await registerAiAssistantRoutes(app);
  await registerClassroomCameraRoutes(app);

  return app;
}

async function main() {
  await runMigrations();
  await ensureBootstrapData();
  await sfuEngine.init();
  resourceEngine.start(5000);
  startLessonLifecycleScheduler();
  startTelegramBotPoller();

  const app = await buildApp();
  await app.listen({ host: config.host, port: config.port });
  console.log(`[masofaviy3] listening on http://${config.host}:${config.port} (basePath="${config.basePath || '/'}")`);

  const shutdown = async (signal: string) => {
    console.log(`[masofaviy3] received ${signal}, shutting down gracefully...`);
    stopTelegramBotPoller();
    stopLessonLifecycleScheduler();
    resourceEngine.stop();
    await app.close().catch(() => {});
    await sfuEngine.shutdown().catch(() => {});
    await pool.end().catch(() => {});
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((err) => {
    console.error('[masofaviy3] fatal startup error:', err);
    process.exit(1);
  });
}
