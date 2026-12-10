import { Client } from 'pg';

const connectionString = process.env.WORKER_DATABASE_URL;
if (!connectionString) {
  throw new Error('WORKER_DATABASE_URL is required');
}

const client = new Client({ connectionString, connectionTimeoutMillis: 2_000, statement_timeout: 2_000 });

try {
  await client.connect();
  const { rows } = await client.query<{ restricted: boolean }>(`
    SELECT NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
      AND NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE member = pg_roles.oid)
      AND NOT has_schema_privilege(rolname, 'virallens', 'USAGE') AS restricted
    FROM pg_roles WHERE rolname = current_user
  `);
  if (!rows[0]?.restricted) throw new Error('Unexpected worker database role');
  await client.query("SELECT '[1,2,3]'::vector");
  console.log('Worker startup check passed');
} catch {
  console.error('Worker could not connect to PostgreSQL with pgvector');
  process.exitCode = 1;
} finally {
  await client.end();
}
