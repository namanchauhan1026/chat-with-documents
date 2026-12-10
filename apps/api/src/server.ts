import express from 'express';
import { Pool } from 'pg';

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error('DATABASE_URL is required');
}

const pool = new Pool({ connectionString, connectionTimeoutMillis: 2_000, statement_timeout: 2_000 });
pool.on('error', () => console.error('An idle PostgreSQL connection failed'));

const app = express();
app.disable('x-powered-by');

app.get('/api/health', async (_request, response) => {
  response.set('Cache-Control', 'no-store');

  try {
    await pool.query("SELECT '[1,2,3]'::vector");
    response.json({ status: 'ok', postgres: 'ok', pgvector: 'ok' });
  } catch {
    response.status(503).json({ status: 'unavailable' });
  }
});

const port = Number(process.env.API_PORT ?? 4000);
const server = app.listen(port, () => console.log(`API listening on port ${port}`));

function shutDown() {
  server.close(() => {
    void pool.end().catch(() => {
      console.error('Could not close PostgreSQL connections');
      process.exitCode = 1;
    });
  });
}

process.once('SIGTERM', shutDown);
process.once('SIGINT', shutDown);
