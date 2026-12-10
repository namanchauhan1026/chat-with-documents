import type { PoolClient } from 'pg';

export interface DocumentSummary {
  id: string;
  title: string;
  createdAt: Date;
  versionId: string;
  versionNumber: number;
  status: 'queued' | 'processing' | 'ready' | 'failed';
  parseReport: unknown;
}

type Document = Pick<DocumentSummary, 'id' | 'title' | 'createdAt'>;
type Version = Pick<DocumentSummary, 'versionId' | 'versionNumber' | 'status' | 'parseReport'>;

export async function insertDocument(client: PoolClient, userId: string, title: string) {
  const { rows } = await client.query<Document>(
    `INSERT INTO virallens.documents (user_id, title) VALUES ($1, $2)
     RETURNING id, title, created_at AS "createdAt"`, [userId, title],
  );
  return rows[0];
}

export async function insertFirstVersion(client: PoolClient, userId: string, documentId: string, sha256: string) {
  const { rows } = await client.query<Version>(
    `INSERT INTO virallens.document_versions (user_id, document_id, version_number, sha256)
     VALUES ($1, $2, 1, $3)
     RETURNING id AS "versionId", version_number AS "versionNumber", status, parse_report AS "parseReport"`,
    [userId, documentId, sha256],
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

export async function listDocuments(client: PoolClient, userId: string) {
  const { rows } = await client.query<DocumentSummary>(
    `SELECT d.id, d.title, d.created_at AS "createdAt", v.id AS "versionId",
            v.version_number AS "versionNumber", v.status, v.parse_report AS "parseReport"
     FROM virallens.documents AS d
     JOIN LATERAL (
       SELECT id, version_number, status, parse_report
       FROM virallens.document_versions
       WHERE user_id = $1 AND document_id = d.id
       ORDER BY version_number DESC
       LIMIT 1
     ) AS v ON true
     WHERE d.user_id = $1
     ORDER BY d.created_at DESC, d.id`,
    [userId],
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
