import { config } from '../config.js';
import { pool, query } from './pool.js';
import { hashPassword } from '../security/crypto.js';

export async function ensureBootstrapData(): Promise<void> {
  // Ensure at least one current academic term exists if table is empty
  const termCheck = await query<{ count: string }>('SELECT COUNT(*)::text AS count FROM academic_terms');
  if (Number(termCheck.rows[0]?.count || 0) === 0) {
    await query(
      `INSERT INTO academic_terms (code, name, academic_year, semester_number, start_date, end_date, is_current)
       VALUES ('2026-2027-1', '2026–2027 o‘quv yili · 1-semestr', '2026-2027', 1, '2026-09-02', '2027-01-31', TRUE)
       ON CONFLICT (code) DO NOTHING`
    );
  }

  // Only create bootstrap superadmin if explicitly configured and no superadmin exists
  if (config.bootstrapAdminLogin && config.bootstrapAdminPassword) {
    const existing = await query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM users WHERE primary_role = 'superadmin'`
    );
    if (Number(existing.rows[0]?.count || 0) === 0) {
      const pwHash = await hashPassword(config.bootstrapAdminPassword);
      const res = await query<{ id: number }>(
        `INSERT INTO users (login, password_hash, full_name, auth_source, primary_role, is_active, must_change_password)
         VALUES ($1, $2, 'Tizim Superadmini', 'local', 'superadmin', TRUE, FALSE)
         ON CONFLICT (login) DO NOTHING
         RETURNING id`,
        [config.bootstrapAdminLogin.toLowerCase(), pwHash]
      );
      if (res.rows[0]?.id) {
        await query(
          `INSERT INTO user_roles (user_id, role_id)
           SELECT $1, id FROM roles WHERE code = 'superadmin'
           ON CONFLICT DO NOTHING`,
          [res.rows[0].id]
        );
      }
    }
  }
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  ensureBootstrapData()
    .then(() => {
      console.log('Bootstrap seed verified.');
      return pool.end();
    })
    .catch((err) => {
      console.error('Bootstrap seed failed:', err);
      process.exit(1);
    });
}
