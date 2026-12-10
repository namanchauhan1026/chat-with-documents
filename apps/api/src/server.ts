import { createApp } from './app.ts';
import { assertApiDatabaseRole, createPool } from './database.ts';

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error('DATABASE_URL is required');
}

const pool = createPool(connectionString);
try {
  await assertApiDatabaseRole(pool);
} catch {
  await pool.end();
  throw new Error('Run the database migrations and connect the API using its restricted role');
}

const app = createApp(pool);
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
