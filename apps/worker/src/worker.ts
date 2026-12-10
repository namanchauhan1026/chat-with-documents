import { Client } from 'pg';

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error('DATABASE_URL is required');
}

const client = new Client({ connectionString, connectionTimeoutMillis: 2_000, statement_timeout: 2_000 });

try {
  await client.connect();
  await client.query("SELECT '[1,2,3]'::vector");
  console.log('Worker startup check passed');
} catch {
  console.error('Worker could not connect to PostgreSQL with pgvector');
  process.exitCode = 1;
} finally {
  await client.end();
}
