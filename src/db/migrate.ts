import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../config.js';
import { pool, withTransaction } from './pool.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function resolveMigrationsDir(): Promise<string> {
  const candidates = [
    path.join(__dirname, 'migrations'),
    path.resolve(process.cwd(), 'src', 'db', 'migrations'),
    path.resolve(__dirname, '..', '..', 'src', 'db', 'migrations')
  ];
  for (const dir of candidates) {
    try {
      await fs.access(dir);
      return dir;
    } catch {}
  }
  throw new Error('Migrations directory not found');
}

export async function runMigrations(): Promise<string[]> {
  if (config.dbSchema) {
    await pool.query(`CREATE SCHEMA IF NOT EXISTS "${config.dbSchema}"`);
    await pool.query(`SET search_path TO "${config.dbSchema}", public`);
  }
  const dir = await resolveMigrationsDir();
  const files = (await fs.readdir(dir)).filter((f) => f.endsWith('.sql')).sort();

  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  const appliedRes = await pool.query<{ version: string }>('SELECT version FROM schema_migrations');
  const applied = new Set(appliedRes.rows.map((r) => r.version));
  const newlyApplied: string[] = [];

  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = await fs.readFile(path.join(dir, file), 'utf8');
    await withTransaction(async (client) => {
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [file]);
    });
    newlyApplied.push(file);
  }
  return newlyApplied;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  runMigrations()
    .then((applied) => {
      console.log('Migrations completed:', applied.length ? applied.join(', ') : 'up to date');
      return pool.end();
    })
    .catch((err) => {
      console.error('Migration failed:', err);
      process.exit(1);
    });
}
