import type { Pool, PoolClient } from 'pg';

export interface AuthUser {
  id: string;
  email: string;
}

export async function registerAccount(client: PoolClient, email: string, passwordHash: string) {
  const { rows } = await client.query<AuthUser>(
    'SELECT id, email FROM virallens.register_account($1, $2)', [email, passwordHash],
  );
  return rows[0];
}

export async function findLogin(pool: Pool, email: string) {
  const { rows } = await pool.query<AuthUser & { password_hash: string }>(
    'SELECT id, email, password_hash FROM virallens.find_login($1)', [email],
  );
  return rows[0];
}

export async function findSessionUser(pool: Pool, tokenHash: string) {
  const { rows } = await pool.query<AuthUser>(
    'SELECT id, email FROM virallens.find_session($1)', [tokenHash],
  );
  return rows[0];
}

export async function storeSession(client: PoolClient, userId: string, tokenHash: string, expiresAt: Date) {
  await client.query(
    'DELETE FROM virallens.sessions WHERE user_id = $1 AND expires_at <= now()', [userId],
  );
  await client.query(
    'INSERT INTO virallens.sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)',
    [tokenHash, userId, expiresAt],
  );
}

export async function deleteSession(client: PoolClient, userId: string, tokenHash: string) {
  await client.query(
    'DELETE FROM virallens.sessions WHERE user_id = $1 AND token_hash = $2', [userId, tokenHash],
  );
}
