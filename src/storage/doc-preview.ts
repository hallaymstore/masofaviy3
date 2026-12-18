import type { FastifyInstance } from 'fastify';
import { registerWhiteboardRoutes } from '../web/whiteboard-routes.js';
import { requireAuth } from '../auth/session.js';
import { config } from '../config.js';
import { esc, renderAppShell } from '../web/ui-renderer.js';
import { canAccessStoredFile, getStoredFile } from './file-store.js';

export async function registerDocPreviewRoutes(app: FastifyInstance): Promise<void> {
  await registerWhiteboardRoutes(app);
  const bp = config.basePath;

  app.get<{ Params: { id: string } }>('/files/:id/view', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;

    const file = await getStoredFile(req.params.id);
    if (!file) return reply.code(404).send('Fayl topilmadi');
    if (!canAccessStoredFile(user, file)) return reply.code(403).send('Bu faylni ko‘rish uchun ruxsat yo‘q');

    const q = (req.query || {}) as { board?: string; scheduleId?: string; date?: string; presId?: string; ok?: string };
    const boardMode = q.board === '1';
    const fileUrl = bp + '/api/files/' + encodeURIComponent(file.id);
    const downloadUrl = fileUrl + '?download=1';
    const backUrl = q.scheduleId
      ? bp + '/classroom/' + encodeURIComponent(q.scheduleId) + (q.date ? '?date=' + encodeURIComponent(q.date) : '')
      : bp + '/subjects';
    const name = esc(file.original_name);
    let preview = '';

    if (file.mime_type === 'application/pdf') {
      preview = '<iframe class="doc-preview-frame" title="' + name + '" src="' + fileUrl + '#toolbar=1&navpanes=0&view=FitH"></iframe>';
    } else if (file.mime_type.startsWith('image/')) {
      preview = '<div class="doc-preview-image-wrap"><img class="doc-preview-image" src="' + fileUrl + '" alt="' + name + '"></div>';
    } else if (file.mime_type.startsWith('video/')) {
      preview = '<video class="doc-preview-video" controls playsinline preload="metadata"><source src="' + fileUrl + '" type="' + esc(file.mime_type) + '"></video>';
    } else if (file.mime_type.startsWith('audio/')) {
      preview = '<div class="card"><audio controls preload="metadata" style="width:100%"><source src="' + fileUrl + '" type="' + esc(file.mime_type) + '"></audio></div>';
    } else {
      preview = '<div class="card"><h3>Ushbu format brauzer ichida ko‘rsatilmaydi</h3><p class="section-sub">Faylni qurilmangizga yuklab olib ochishingiz mumkin.</p><a class="btn btn-primary" href="' + downloadUrl + '">⬇ Faylni yuklab olish</a></div>';
    }

    const bodyHtml = '<style>' +
      '.doc-preview{display:flex;flex-direction:column;gap:8px;min-height:65vh}' +
      '.doc-preview-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}' +
      '.doc-preview-frame{width:100%;height:calc(100vh - 210px);min-height:440px;border:1px solid var(--border);border-radius:7px;background:#fff}' +
      '.doc-preview-image-wrap{display:flex;align-items:center;justify-content:center;min-height:60vh;padding:10px;background:#0b1220;border-radius:7px}' +
      '.doc-preview-image{max-width:100%;max-height:calc(100vh - 150px);object-fit:contain}' +
      '.doc-preview-video{width:100%;max-height:calc(100vh - 170px);background:#020617;border-radius:7px}' +
      '.doc-preview.is-board{position:fixed;inset:0;z-index:9000;padding:12px;background:#080f1d;overflow:auto}' +
      '.doc-preview.is-board .doc-preview-frame{height:calc(100vh - 68px);min-height:0}' +
      '.doc-preview.is-board .doc-preview-image-wrap{height:calc(100vh - 68px);min-height:0}' +
      '.doc-preview.is-board .doc-preview-image{max-height:calc(100vh - 95px)}' +
      '.doc-preview.is-board .doc-preview-video{max-height:calc(100vh - 70px)}' +
      '.doc-preview.is-board .doc-preview-head{color:#fff}' +
      '.doc-preview.is-board .doc-preview-head h2{margin:0;font-size:15px}' +
      '.doc-preview.is-board .doc-preview-head .section-sub{display:none}' +
      '.doc-preview.is-board .doc-preview-head .btn{padding:5px 9px;font-size:11px}' +
      '@media(max-width:600px){.doc-preview-frame{height:calc(100dvh - 210px);min-height:320px}.doc-preview.is-board{padding:5px}.doc-preview.is-board .doc-preview-frame{height:calc(100dvh - 52px)}}' +
      (boardMode ? '#appSidebar,.topbar{display:none!important}.app-shell,.main-col,.content-wrap{display:block!important;width:100%!important;max-width:none!important;margin:0!important;padding:0!important;min-height:100vh!important}' : '') +
      '</style>' +
      '<div class="doc-preview' + (boardMode ? ' is-board' : '') + '">' +
        '<div class="doc-preview-head"><div><h2>' + name + '</h2><p class="section-sub">' + esc(file.category) + ' · ' + (Number(file.size_bytes) / 1024 / 1024).toFixed(2) + ' MB</p></div>' +
        '<div style="display:flex;gap:6px;flex-wrap:wrap"><a class="btn btn-sm" href="' + backUrl + '">← Orqaga</a><a class="btn btn-sm btn-teal" href="' + downloadUrl + '">⬇ Yuklab olish</a>' +
        (boardMode ? '<a class="btn btn-sm" href="' + bp + '/boards" target="_blank" rel="noopener">Elektron doskalar</a>' : '') +
        (!boardMode ? '<button type="button" class="btn btn-sm" id="doc-fullscreen">⛶ To‘liq ekran</button>' : '') + '</div></div>' +
        preview +
      '</div>' +
      (!boardMode ? '<script>(function(){var b=document.getElementById("doc-fullscreen");if(b)b.addEventListener("click",function(){var e=document.querySelector(".doc-preview");if(e&&e.requestFullscreen)e.requestFullscreen().catch(function(){});});})();</script>' : '');

    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'subjects', title: file.original_name, bodyHtml });
  });
}
