import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { requireAuth, verifyCsrf } from '../auth/session.js';
import { query } from '../db/pool.js';
import { config } from '../config.js';
import { whiteboardPage } from './whiteboard-page.js';

export async function registerWhiteboardRoutes(app: FastifyInstance): Promise<void> {
  const bp = config.basePath;
  app.get('/boards', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const user = await requireAuth(req, reply);
    if (!user) return;
    return reply.type('text/html; charset=utf-8').header('Cache-Control', 'private, no-store').send(whiteboardPage(bp, user.csrfToken));
  });
  app.get('/api/boards', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const user = await requireAuth(req, reply); if (!user) return;
    const r = await query('SELECT id,title,version,updated_at FROM personal_whiteboards WHERE owner_user_id=$1 ORDER BY updated_at DESC LIMIT 200', [user.id]);
    return { boards: r.rows };
  });
  app.get<{Params:{id:string}}>('/api/boards/:id', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const user = await requireAuth(req, reply); if (!user) return;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(req.params.id)) return reply.code(404).send({ok:false});
    const r = await query('SELECT id,title,content,version FROM personal_whiteboards WHERE id=$1 AND owner_user_id=$2', [req.params.id,user.id]);
    if (!r.rows[0]) return reply.code(404).send({ok:false});
    return r.rows[0];
  });
  app.post('/api/boards', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const user = await requireAuth(req, reply); if (!user) return;
    if (!verifyCsrf(req,user)) return reply.code(403).send({ok:false});
    const id = crypto.randomUUID();
    const r = await query('INSERT INTO personal_whiteboards(id,owner_user_id,title) SELECT $1,$2,$3 WHERE (SELECT count(*) FROM personal_whiteboards WHERE owner_user_id=$2)<200 RETURNING id,title,content,version', [id,user.id,'Yangi doska']);
    if (!r.rows[0]) return reply.code(409).send({ok:false,message:'200 ta doska chegarasi'});
    return r.rows[0];
  });
  app.put<{Params:{id:string}}>('/api/boards/:id', {bodyLimit: 1024*1024}, async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const user = await requireAuth(req, reply); if (!user) return;
    if (!verifyCsrf(req,user)) return reply.code(403).send({ok:false});
    const b = (req.body || {}) as {title?:unknown; content?:{background?:unknown;items?:unknown[];scale?:unknown;unit?:unknown};version?:unknown};
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(req.params.id) || typeof b.title!=='string' || !b.title.trim() || b.title.length>120 || !Number.isInteger(b.version) || !b.content || !['grid','lines','plain'].includes(String(b.content.background)) || !Array.isArray(b.content.items) || b.content.items.length>1500) return reply.code(400).send({ok:false});
    const serialized=JSON.stringify(b.content);
    if (serialized.length>900000) return reply.code(413).send({ok:false});
    const r=await query('UPDATE personal_whiteboards SET title=$1,content=$2::jsonb,version=version+1,updated_at=NOW() WHERE id=$3 AND owner_user_id=$4 AND version=$5 RETURNING version', [b.title.trim(),serialized,req.params.id,user.id,b.version]);
    if (!r.rows[0]) return reply.code(409).send({ok:false,message:'Doskaning boshqa nusxasi o‘zgargan. Qayta oching.'});
    return r.rows[0];
  });
}
