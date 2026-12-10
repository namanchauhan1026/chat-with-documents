import { readdir, readFile } from 'node:fs/promises';
import { Pool } from 'pg';
import type { PoolClient } from 'pg';
import { withTransaction } from './database.ts';

function requiredEnvironment(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function databaseCredentials(name: string) {
  const url = new URL(requiredEnvironment(name));
  if (!['postgresql:', 'postgres:'].includes(url.protocol) || !url.username || !url.password) {
    throw new Error(`${name} must be a PostgreSQL URL with a username and password`);
  }
  const role = decodeURIComponent(url.username);
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(role)) {
    throw new Error(`${name} must use a lowercase PostgreSQL role name`);
  }
  return { role, password: decodeURIComponent(url.password) };
}

async function ensureRuntimeRole(client: PoolClient, role: string, password: string) {
  const existing = await client.query<{ restricted: boolean }>(`
    SELECT rolcanlogin AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR
      rolreplication OR rolbypassrls OR rolinherit)
      AND NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE member = pg_roles.oid)
      AND oid <> (SELECT datdba FROM pg_database WHERE datname = current_database()) AS restricted
    FROM pg_roles WHERE rolname = $1
  `, [role]);

  if (existing.rows[0]) {
    if (!existing.rows[0].restricted) throw new Error('Existing runtime role has unexpected privileges');
    return;
  }

  // PostgreSQL utility commands do not bind passwords or role identifiers directly.
  const { rows } = await client.query<{ command: string }>(
    "SELECT format('CREATE ROLE %I LOGIN NOINHERIT PASSWORD %L', $1::text, $2::text) AS command",
    [role, password],
  );
  await client.query(rows[0].command);
}

const migrationPool = new Pool({ connectionString: requiredEnvironment('DATABASE_ADMIN_URL') });

try {
  const api = databaseCredentials('DATABASE_URL');
  const worker = databaseCredentials('WORKER_DATABASE_URL');
  const migrations = new URL('../../../db/migrations/', import.meta.url);
  const files = (await readdir(migrations)).filter((file) => /^\d+-[a-z0-9-]+\.sql$/.test(file)).sort();

  const applied = await withTransaction(migrationPool, async (client) => {
    const owner = await client.query<{ role: string }>('SELECT current_user AS role');
    if (new Set([api.role, worker.role, owner.rows[0].role]).size !== 3) {
      throw new Error('Use separate PostgreSQL roles for migration, API, and worker');
    }

    await client.query("SELECT pg_advisory_xact_lock(hashtext('virallens migrations'))");
    await ensureRuntimeRole(client, api.role, api.password);
    await ensureRuntimeRole(client, worker.role, worker.password);
    await client.query('CREATE SCHEMA IF NOT EXISTS virallens');
    await client.query(`
      CREATE TABLE IF NOT EXISTS virallens.schema_migrations (
        filename text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await client.query("SELECT set_config('app.api_role', $1, true), set_config('app.worker_role', $2, true)", [
      api.role, worker.role,
    ]);

    const { rows } = await client.query<{ filename: string }>('SELECT filename FROM virallens.schema_migrations');
    const completed = new Set(rows.map(({ filename }) => filename));
    const newMigrations = [];
    for (const file of files) {
      if (completed.has(file)) continue;
      await client.query(await readFile(new URL(file, migrations), 'utf8'));
      await client.query('INSERT INTO virallens.schema_migrations (filename) VALUES ($1)', [file]);
      newMigrations.push(file);
    }
    return newMigrations;
  });

  console.log(applied.length ? `Applied migrations: ${applied.join(', ')}` : 'Database schema is current');
} catch (error) {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
  console.error('Database migration failed', code ? { code } : undefined);
  process.exitCode = 1;
} finally {
  await migrationPool.end();
}
