import { embeddingModel } from '@virallens/embeddings';
import type { Pool } from 'pg';
import { setCurrentUser, withTransaction } from '../database.ts';

export interface RetrievedChunk {
  chunkId: string;
  documentId: string;
  title: string;
  versionId: string;
  versionNumber: number;
  pageNumber: number;
  content: string;
  similarity: number;
}

export async function checkScope(pool: Pool, userId: string, documentId?: string) {
  return withTransaction(pool, async (client) => {
    await setCurrentUser(client, userId);
    const { rows } = await client.query<{ allowed: boolean; ready: boolean }>(`
      SELECT $2::uuid IS NULL OR EXISTS (
        SELECT 1 FROM virallens.documents WHERE user_id = $1 AND id = $2::uuid
      ) AS allowed,
      EXISTS (
        SELECT 1 FROM virallens.chunks AS c
        JOIN virallens.document_versions AS v ON v.user_id = c.user_id AND v.id = c.version_id
        WHERE c.user_id = $1 AND c.embedding_model = $3
          AND v.status = 'ready' AND v.is_active
          AND ($2::uuid IS NULL OR v.document_id = $2::uuid)
      ) AS ready
    `, [userId, documentId ?? null, embeddingModel]);
    return rows[0];
  });
}

export async function retrieveChunks(pool: Pool, userId: string, vector: number[], documentId?: string) {
  return withTransaction(pool, async (client) => {
    await setCurrentUser(client, userId);
    const { rows } = await client.query<RetrievedChunk>(`
      SELECT c.id AS "chunkId", d.id AS "documentId", d.title, v.id AS "versionId",
             v.version_number AS "versionNumber", c.page_number AS "pageNumber", c.content,
             1 - (c.embedding OPERATOR(public.<=>) $2::public.vector) AS similarity
      FROM virallens.chunks AS c
      JOIN virallens.document_versions AS v ON v.user_id = c.user_id AND v.id = c.version_id
      JOIN virallens.documents AS d ON d.user_id = v.user_id AND d.id = v.document_id
      WHERE c.user_id = $1 AND c.embedding_model = $4
        AND v.status = 'ready' AND v.is_active
        AND ($3::uuid IS NULL OR d.id = $3::uuid)
      ORDER BY similarity DESC, c.id
      LIMIT 10
    `, [userId, JSON.stringify(vector), documentId ?? null, embeddingModel]);
    return rows;
  });
}

export async function activeCitationIds(pool: Pool, userId: string, chunkIds: string[]) {
  return withTransaction(pool, async (client) => {
    await setCurrentUser(client, userId);
    const { rows } = await client.query<{ id: string }>(`
      SELECT c.id FROM virallens.chunks AS c
      JOIN virallens.document_versions AS v ON v.user_id = c.user_id AND v.id = c.version_id
      WHERE c.user_id = $1 AND c.id = ANY($2::uuid[])
        AND v.status = 'ready' AND v.is_active
    `, [userId, chunkIds]);
    return new Set(rows.map(({ id }) => id));
  });
}
