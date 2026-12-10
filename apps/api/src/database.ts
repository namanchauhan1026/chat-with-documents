import { Pool } from 'pg';
import type { PoolClient } from 'pg';

export function createPool(connectionString: string) {
  const pool = new Pool({ connectionString, connectionTimeoutMillis: 2_000, statement_timeout: 2_000 });
  pool.on('error', () => console.error('An idle PostgreSQL connection failed'));
  return pool;
}

export async function assertApiDatabaseRole(pool: Pool) {
  const { rows } = await pool.query<{ restricted: boolean }>(`
    SELECT NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
      AND oid <> (SELECT relowner FROM pg_class WHERE oid = 'virallens.sessions'::regclass)
      AND NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE member = pg_roles.oid)
      AND has_function_privilege(rolname, 'virallens.find_session(text)', 'EXECUTE') AS restricted
    FROM pg_roles WHERE rolname = current_user
  `);
  if (!rows[0]?.restricted) throw new Error('Unexpected database role');
}

export async function checkPgvector(pool: Pool) {
  await pool.query("SELECT '[1,2,3]'::vector");
}

export async function withTransaction<Result>(pool: Pool, work: (client: PoolClient) => Promise<Result>) {
  const client = await pool.connect();
  let discardConnection = false;

  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      discardConnection = true;
    }
    throw error;
  } finally {
    client.release(discardConnection);
  }
}

export async function setCurrentUser(client: PoolClient, userId: string) {
  await client.query("SELECT set_config('app.user_id', $1, true)", [userId]);
}
