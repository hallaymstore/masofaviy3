import pg from 'pg';
import { config } from '../config.js';

const { Pool } = pg;

const isRemotePg =
  !config.databaseUrl.includes('localhost') &&
  !config.databaseUrl.includes('127.0.0.1') &&
  !config.databaseUrl.includes('sslmode=disable');

export const pool = new Pool({
  connectionString: config.databaseUrl,
  max: config.pgPoolMax,
  idleTimeoutMillis: config.pgIdleTimeoutMs,
  connectionTimeoutMillis: 10000,
  statement_timeout: config.pgStatementTimeoutMs,
  ssl: isRemotePg ? { rejectUnauthorized: false } : undefined,
  ...(config.dbSchema ? { options: `-c search_path=${config.dbSchema},public` } : {})
});

pool.on('error', (err) => {
  console.error('[pg-pool] unexpected error:', err.message);
});

export async function query<T extends pg.QueryResultRow = pg.QueryResultRow>(
  text: string,
  params: unknown[] = []
): Promise<pg.QueryResult<T>> {
  return pool.query<T>(text, params);
}

export async function withTransaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function checkDbHealth(): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
  const t0 = performance.now();
  try {
    await pool.query('SELECT 1');
    return { ok: true, latencyMs: Number((performance.now() - t0).toFixed(2)) };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Number((performance.now() - t0).toFixed(2)),
      error: err instanceof Error ? err.message : String(err)
    };
  }
}
