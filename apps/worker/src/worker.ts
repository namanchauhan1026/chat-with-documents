import { setTimeout as delay } from 'node:timers/promises';
import { Pool } from 'pg';
import { claimJob, loadOriginal, publishResult } from './ingestion/jobs.model.ts';
import { runPdf } from './ingestion/run-pdf.ts';
import type { PdfResult } from './ingestion/types.ts';

const connectionString = process.env.WORKER_DATABASE_URL;
if (!connectionString) throw new Error('WORKER_DATABASE_URL is required');

const pool = new Pool({ connectionString, connectionTimeoutMillis: 2_000, statement_timeout: 10_000, max: 1 });
pool.on('error', () => console.error('An idle worker database connection failed'));

const shutdown = new AbortController();
process.once('SIGTERM', () => shutdown.abort());
process.once('SIGINT', () => shutdown.abort());

async function processNextJob() {
  const job = await claimJob(pool);
  if (!job) return false;

  const bytes = await loadOriginal(pool, job);
  const result: PdfResult = bytes
    ? await runPdf(bytes, shutdown.signal)
    : { ok: false, retryable: false, report: { errorCode: 'missing_file' } };

  if (await publishResult(pool, job, result)) {
    console.log('Ingestion attempt finished', {
      jobId: job.id,
      attempt: job.attempt,
      ...(result.ok
        ? { chunks: result.chunks.length }
        : { code: result.report.errorCode, retryable: result.retryable }),
    });
  }
  return true;
}

try {
  const { rows } = await pool.query<{ restricted: boolean }>(`
    SELECT NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
      AND NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE member = pg_roles.oid)
      AND has_function_privilege(rolname, 'virallens.claim_ingestion_job()', 'EXECUTE') AS restricted
    FROM pg_roles WHERE rolname = current_user
  `);
  if (!rows[0]?.restricted) throw new Error('Unexpected worker database role');
  console.log('Worker is listening for PDF ingestion jobs');

  while (!shutdown.signal.aborted) {
    try {
      if (await processNextJob()) continue;
    } catch {
      console.error('Worker could not complete an ingestion attempt');
    }
    await delay(1_000, undefined, { signal: shutdown.signal });
  }
} catch {
  if (!shutdown.signal.aborted) {
    console.error('Worker startup failed. Check the database connection and run migrations.');
    process.exitCode = 1;
  }
} finally {
  await pool.end();
}
