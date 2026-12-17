import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { requireAuth, verifyCsrf } from '../auth/session.js';
import { query } from '../db/pool.js';
import { config } from '../config.js';
import { ASSET_VER, esc, renderAppShell } from './ui-renderer.js';

export async function registerWhiteboardRoutes(app: FastifyInstance): Promise<void> {
  const bp = config.basePath;
  app.get('/boards', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (user.deviceProfile === 'lite') {
      reply.type('text/html; charset=utf-8');
      return renderAppShell({ user, activeKey: 'boards', title: 'Elektron doska', bodyHtml: `<div class="card"><h2>Elektron doska</h2><p>Chizish uchun zamonaviy brauzer va standart rejim kerak.</p><a class="btn" href="${bp}/boards?mode=standard">Standart rejim</a></div>` });
    }
    const bodyHtml = `<section id="whiteboardStudio" class="wb-studio" data-api="${esc(bp)}/api/boards" data-csrf="${esc(user.csrfToken)}">
      <div class="wb-head"><div><h2>Elektron doska</h2><small id="wbStatus" role="status">Yuklanmoqda...</small></div><div class="wb-head-actions"><button type="button" id="wbLibrary" class="btn">Doskalar</button><button type="button" id="wbNew" class="btn btn-primary">+ Yangi</button><button type="button" id="wbFull" class="btn">To‘liq ekran</button><button type="button" id="wbSave" class="btn btn-teal">Saqlash</button></div></div>
      <div class="wb-workspace"><aside class="wb-library" id="wbListPanel"><h3>Saqlangan doskalar</h3><div id="wbList"></div></aside>
      <div class="wb-editor"><div class="wb-titlebar"><label for="wbTitle">Doska nomi</label><input id="wbTitle" type="text" maxlength="120" placeholder="Doska nomi"><label for="wbBackground">Fon</label><select id="wbBackground"><option value="grid">Katakli</option><option value="lines">Qatorli</option><option value="plain">Oq</option></select></div>
      <div class="wb-toolbar" aria-label="Chizish asboblari">
      <button type="button" data-wb-tool="pen" class="btn">Qalam</button><button type="button" data-wb-tool="line" class="btn">Kesma</button><button type="button" data-wb-tool="arrow" class="btn">Nur →</button><button type="button" data-wb-tool="rect" class="btn">To‘rtburchak</button><button type="button" data-wb-tool="circle" class="btn">Aylana</button><button type="button" data-wb-tool="dimension" class="btn">O‘lcham</button><button type="button" data-wb-tool="text" class="btn">Matn</button><button type="button" data-wb-tool="erase" class="btn">O‘chirg‘ich</button><button type="button" id="wbUndo" class="btn">Bekor qilish</button><button type="button" id="wbClear" class="btn">Tozalash</button><button type="button" id="wbExport" class="btn">PNG</button></div>
      <div class="wb-settings"><label>Rang <input type="color" id="wbColor" value="#15263d"></label><label>Qalinlik <select id="wbWidth"><option>2</option><option selected>4</option><option>6</option><option>10</option></select></label><label>Matn hajmi <select id="wbFont"><option>20</option><option selected>28</option><option>36</option><option>48</option></select></label><label>1 katak <input id="wbScale" type="number" min="0.01" max="10000" step="0.01" value="1"></label><label>Birlik <select id="wbUnit"><option>cm</option><option>mm</option><option>m</option><option>px</option></select></label></div>
      <div id="wbTextBar" hidden><label for="wbText">Matnni yozing, keyin doskada joyini bosing</label><textarea id="wbText" rows="2" maxlength="500" placeholder="Matn yoki formula..."></textarea><button type="button" id="wbTextReady" class="btn btn-primary">Doskaga joylash</button></div>
      <div class="wb-canvas-wrap"><canvas id="wbCanvas" width="1200" height="750" aria-label="Chizish maydoni"></canvas></div>
      <p class="wb-help">Chizma masshtabi: 1 katak = tanlangan birlik. O‘lchamlar qurilma ekraniga emas, doskaning koordinatalariga asoslanadi.</p></div></div>
      </section>`;
    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'boards', title: 'Elektron doska', bodyHtml });
  });
  app.get('/api/boards', async (req, reply) => {
    const user = await requireAuth(req, reply); if (!user) return;
    const r = await query('SELECT id,title,version,updated_at FROM personal_whiteboards WHERE owner_user_id=$1 ORDER BY updated_at DESC LIMIT 200', [user.id]);
    return { boards: r.rows };
  });
  app.get<{Params:{id:string}}>('/api/boards/:id', async (req, reply) => {
    const user = await requireAuth(req, reply); if (!user) return;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(req.params.id)) return reply.code(404).send({ok:false});
    const r = await query('SELECT id,title,content,version FROM personal_whiteboards WHERE id=$1 AND owner_user_id=$2', [req.params.id,user.id]);
    if (!r.rows[0]) return reply.code(404).send({ok:false});
    return r.rows[0];
  });
  app.post('/api/boards', async (req, reply) => {
    const user = await requireAuth(req, reply); if (!user) return;
    if (!verifyCsrf(req,user)) return reply.code(403).send({ok:false});
    const id = crypto.randomUUID();
    const r = await query('INSERT INTO personal_whiteboards(id,owner_user_id,title) SELECT $1,$2,$3 WHERE (SELECT count(*) FROM personal_whiteboards WHERE owner_user_id=$2)<200 RETURNING id,title,content,version', [id,user.id,'Yangi doska']);
    if (!r.rows[0]) return reply.code(409).send({ok:false,message:'200 ta doska chegarasi'});
    return r.rows[0];
  });
  app.put<{Params:{id:string}}>('/api/boards/:id', {bodyLimit: 1024*1024}, async (req, reply) => {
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
