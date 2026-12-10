import type { Pool, PoolClient } from 'pg';
import { embeddingModel } from '@virallens/embeddings';
import type { IndexedChunk, PdfResult } from './types.ts';

export interface Job {
  id: string;
  userId: string;
  versionId: string;
  token: string;
  attempt: number;
}

async function withOwner<Result>(pool: Pool, userId: string, work: (client: PoolClient) => Promise<Result>) {
  const client = await pool.connect();
  let discardConnection = false;
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.user_id', $1, true)", [userId]);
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

export async function claimJob(pool: Pool) {
  const { rows } = await pool.query<Job>(`
    SELECT job_id AS id, owner_id AS "userId", version_id AS "versionId", token, attempt
    FROM virallens.claim_ingestion_job()
  `);
  return rows[0];
}

export function loadOriginal(pool: Pool, job: Job) {
  return withOwner(pool, job.userId, async (client) => {
    const { rows } = await client.query<{ bytes: Buffer }>(
      'SELECT bytes FROM virallens.document_files WHERE user_id = $1 AND version_id = $2',
      [job.userId, job.versionId],
    );
    return rows[0]?.bytes;
  });
}

async function storeChunks(client: PoolClient, job: Job, chunks: IndexedChunk[]) {
  const rows = chunks.map(({ pageNumber, content, embedding, table }, index) => ({
    ordinal: index + 1,
    page_number: pageNumber,
    content,
    table_data: table ?? null,
    embedding: JSON.stringify(embedding),
  }));
  await client.query(`
    INSERT INTO virallens.chunks (user_id, version_id, ordinal, page_number, content, embedding_model, embedding, table_data)
    SELECT $1, $2, ordinal, page_number, content, $3, embedding::public.vector, table_data
    FROM jsonb_to_recordset($4::jsonb) AS chunk(ordinal integer, page_number integer, content text, embedding text, table_data jsonb)
  `, [job.userId, job.versionId, embeddingModel, JSON.stringify(rows)]);
}

export function publishResult(pool: Pool, job: Job, result: PdfResult) {
  return withOwner(pool, job.userId, async (client) => {
    const claim = [job.id, job.userId, job.token];
    const locked = await client.query<{ locked: boolean }>(
      'SELECT virallens.lock_ingestion_claim($1, $2, $3) AS locked', claim,
    );
    if (!locked.rows[0].locked) return false;

    if (result.ok) await storeChunks(client, job, result.chunks);
    const status = result.ok ? 'ready' : result.retryable && job.attempt < 3 ? 'queued' : 'failed';
    const updated = await client.query(`
      UPDATE virallens.document_versions
      SET status = $3, parse_report = $4, is_active = ($3 = 'ready' AND version_number = 1)
      WHERE user_id = $1 AND id = $2 AND status = 'processing'
    `, [job.userId, job.versionId, status, status === 'queued' ? null : JSON.stringify(result.report)]);
    if (updated.rowCount !== 1) throw new Error('Ingestion version changed');

    const finished = await client.query<{ finished: boolean }>(
      'SELECT virallens.finish_ingestion_claim($1, $2, $3, $4) AS finished', [...claim, status],
    );
    if (!finished.rows[0].finished) throw new Error('Ingestion claim expired');
    return true;
  });
}
