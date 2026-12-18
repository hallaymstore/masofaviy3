import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createUserSession } from '../auth/session.js';
import { config } from '../config.js';
import { pool, query } from '../db/pool.js';
import { buildApp } from '../server.js';

const boardId = '00000000-0000-0000-0000-000000000001';

test('whiteboard routes are registered in the main app and protected before the database is used', async () => {
  const app = await buildApp();
  try {
    for (const [method, url] of [
      ['GET', '/boards'], ['GET', '/api/boards'], ['GET', '/api/boards/' + boardId],
      ['POST', '/api/boards'], ['PUT', '/api/boards/' + boardId],
    ] as const) {
      const response = await app.inject({ method, url, headers: { accept: 'application/json' } });
      assert.equal(response.statusCode, 401, method + ' ' + url);
      assert.equal(response.headers['cache-control'], 'private, no-store');
    }
  } finally { await app.close(); }
});

test('PostgreSQL: lecture opens board, owner can save and reopen it, another account cannot read or modify it', {
  skip: process.env.WHITEBOARD_DB_TEST !== '1',
}, async () => {
  const app = await buildApp();
  const users: number[] = [];
  try {
    for (const name of ['Teacher A', 'Teacher B']) {
      const r = await query<{id:number}>(
        "INSERT INTO users(login, full_name, primary_role) VALUES($1,$2,'oqituvchi') RETURNING id",
        ['whiteboard_ci_' + randomUUID(), name],
      );
      users.push(Number(r.rows[0].id));
    }
    app.get('/_test/whiteboard-login/:ix', async (req, reply) => {
      const { ix } = req.params as { ix: string };
      return createUserSession(reply, req, { userId: users[Number(ix)], mfaVerified: true });
    });
    async function session(ix: number) {
      const response = await app.inject({ url: '/_test/whiteboard-login/' + ix });
      assert.equal(response.statusCode, 200, response.body);
      return { cookie: response.cookies.map(c => c.name + '=' + c.value).join('; '), 'x-csrf-token': response.json().csrfToken as string };
    }
    const a = await session(0), b = await session(1);
    const lecture = await app.inject({ url: '/interactive-lessons', headers: a });
    assert.equal(lecture.statusCode, 200);
    assert.ok(lecture.body.includes('href="' + config.basePath + '/boards"'));
    const editor = await app.inject({ url: '/boards', headers: a });
    assert.equal(editor.statusCode, 200);
    assert.match(editor.body, /whiteboard-studio\.js/);
    const blocked = await app.inject({ method: 'POST', url: '/api/boards', headers: { cookie: a.cookie }, payload: {} });
    assert.equal(blocked.statusCode, 403);
    const created = await app.inject({ method: 'POST', url: '/api/boards', headers: a, payload: {} });
    assert.equal(created.statusCode, 200, created.body);
    const result = created.json();
    const url = '/api/boards/' + result.id;
    const payload = { title: 'Geometriya', version: result.version, content: { background: 'lines', items: [{tool:'line',a:{x:20,y:30},b:{x:40,y:50}}] } };
    const save = await app.inject({ method: 'PUT', url, headers: a, payload });
    assert.equal(save.statusCode, 200, save.body);
    const loaded = await app.inject({ url, headers: a });
    assert.equal(loaded.statusCode, 200);
    assert.equal(loaded.json().title, payload.title);
    assert.deepEqual(loaded.json().content, payload.content);
    assert.equal((await app.inject({ method: 'PUT', url, headers: a, payload })).statusCode, 409);
    assert.equal((await app.inject({ url, headers: b })).statusCode, 404);
    const other = await app.inject({ url: '/api/boards', headers: b });
    assert.deepEqual(other.json().boards, []);
    assert.equal((await app.inject({ method: 'PUT', url, headers: b, payload: { ...payload,version:save.json().version } })).statusCode, 409);
  } finally {
    await app.close();
    try { if (users.length) await query('DELETE FROM users WHERE id=ANY($1::bigint[])', [users]); }
    finally { await pool.end(); }
  }
});
