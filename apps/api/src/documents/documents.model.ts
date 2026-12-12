import type { PoolClient } from 'pg';

interface Document {
  id: string;
  title: string;
  createdAt: Date;
}

interface Version {
  versionId: string;
  versionNumber: number;
  status: 'queued' | 'processing' | 'ready' | 'failed';
  parseReport: unknown;
}

export interface DocumentSummary extends Document, Version {
  replacement: Version | null;
}

export async function insertDocument(client: PoolClient, userId: string, title: string) {
  const { rows } = await client.query<Document>(
    `INSERT INTO virallens.documents (user_id, title) VALUES ($1, $2)
     RETURNING id, title, created_at AS "createdAt"`, [userId, title],
  );
  return rows[0];
}

export async function insertVersion(client: PoolClient, userId: string, documentId: string, versionNumber: number, sha256: string) {
  const { rows } = await client.query<Version>(
    `INSERT INTO virallens.document_versions (user_id, document_id, version_number, sha256)
     VALUES ($1, $2, $3, $4)
     RETURNING id AS "versionId", version_number AS "versionNumber", status, parse_report AS "parseReport"`,
    [userId, documentId, versionNumber, sha256],
  );
  return rows[0];
}

export async function storeOriginal(client: PoolClient, userId: string, versionId: string, bytes: Buffer) {
  await client.query(
    'INSERT INTO virallens.document_files (user_id, version_id, bytes) VALUES ($1, $2, $3)',
    [userId, versionId, bytes],
  );
}

export async function enqueueIngestion(client: PoolClient, userId: string, versionId: string) {
  await client.query(
    'INSERT INTO virallens.ingestion_jobs (user_id, version_id) VALUES ($1, $2)',
    [userId, versionId],
  );
}

export async function lockDocument(client: PoolClient, id: string) {
  const { rows } = await client.query<{ locked: boolean }>(
    'SELECT virallens.lock_owned_document($1) AS locked', [id],
  );
  return rows[0].locked;
}

export async function getReplacementState(client: PoolClient, userId: string, documentId: string, hash: string) {
  const { rows } = await client.query<{ latest: number; pending: boolean; duplicate: boolean }>(`
    SELECT max(version_number)::integer AS latest,
      bool_or(status IN ('queued', 'processing')) AS pending,
      bool_or((is_active OR status IN ('queued', 'processing')) AND sha256 = $3) AS duplicate
    FROM virallens.document_versions
    WHERE user_id = $1 AND document_id = $2
  `, [userId, documentId, hash]);
  return rows[0];
}

export async function listDocuments(client: PoolClient, userId: string, documentId?: string) {
  const { rows } = await client.query<DocumentSummary>(
    `SELECT d.id, d.title, d.created_at AS "createdAt", visible.id AS "versionId",
            visible.version_number AS "versionNumber", visible.status, visible.parse_report AS "parseReport",
            replacement.details AS replacement
     FROM virallens.documents AS d
     JOIN LATERAL (
       SELECT id, version_number, status, parse_report
       FROM virallens.document_versions
       WHERE user_id = d.user_id AND document_id = d.id
       ORDER BY is_active DESC, version_number DESC
       LIMIT 1
     ) AS visible ON true
     LEFT JOIN LATERAL (
       SELECT jsonb_build_object('versionId', id, 'versionNumber', version_number,
         'status', status, 'parseReport', parse_report) AS details
       FROM virallens.document_versions
       WHERE user_id = d.user_id AND document_id = d.id AND version_number > visible.version_number
       ORDER BY version_number DESC
       LIMIT 1
     ) AS replacement ON true
     WHERE d.user_id = $1 AND ($2::uuid IS NULL OR d.id = $2)
     ORDER BY d.created_at DESC, d.id`,
    [userId, documentId ?? null],
  );
  return rows;
}

export async function findOriginal(client: PoolClient, userId: string, documentId: string, versionId: string) {
  const { rows } = await client.query<{ title: string; bytes: Buffer }>(
    `SELECT d.title, f.bytes
     FROM virallens.documents AS d
     JOIN virallens.document_versions AS v ON v.user_id = d.user_id AND v.document_id = d.id
     JOIN virallens.document_files AS f ON f.user_id = v.user_id AND f.version_id = v.id
     WHERE d.user_id = $1 AND d.id = $2 AND v.id = $3`,
    [userId, documentId, versionId],
  );
  return rows[0];
}

export async function deleteDocument(client: PoolClient, userId: string, documentId: string) {
  // The foreign keys remove every version and its original, chunks, and job.
  const result = await client.query(
    'DELETE FROM virallens.documents WHERE user_id = $1 AND id = $2', [userId, documentId],
  );
  return result.rowCount === 1;
}
