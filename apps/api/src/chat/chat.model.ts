import { embeddingModel } from '@virallens/embeddings';
import type { Pool } from 'pg';
import { setCurrentUser, withTransaction } from '../database.ts';
import { normalizeFiscalYears } from './table-evidence.ts';

export interface RetrievedChunk {
  chunkId: string;
  documentId: string;
  title: string;
  versionId: string;
  versionNumber: number;
  pageNumber: number;
  content: string;
  similarity: number;
  keywordHits?: number;
  tableData?: { headers: string[]; rows: string[][] } | null;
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

export async function retrieveChunks(pool: Pool, userId: string, vector: number[], question: string, documentId?: string, includeRelatedTables = false) {
  return withTransaction(pool, async (client) => {
    await setCurrentUser(client, userId);
    const { rows } = await client.query<RetrievedChunk>(`
      WITH query AS (
        SELECT ' ' || trim(regexp_replace(lower($5), '[^[:alnum:]]+', ' ', 'g')) || ' ' AS words,
               tsvector_to_array(to_tsvector('english', $5)) AS keywords
      ), scoped AS (
        SELECT c.id AS "chunkId", d.id AS "documentId", d.title, v.id AS "versionId",
               v.version_number AS "versionNumber", c.page_number AS "pageNumber", c.content,
               c.table_data AS "tableData",
               CASE WHEN $6::boolean THEN (
                 SELECT count(*)::integer FROM unnest(query.keywords) AS keyword
                 WHERE keyword = ANY(tsvector_to_array(to_tsvector('english', c.content)))
               ) ELSE 0 END AS "keywordHits",
               1 - (c.embedding OPERATOR(public.<=>) $2::public.vector) AS similarity
        FROM virallens.chunks AS c
        JOIN virallens.document_versions AS v ON v.user_id = c.user_id AND v.id = c.version_id
        JOIN virallens.documents AS d ON d.user_id = v.user_id AND d.id = v.document_id
        CROSS JOIN query
        WHERE c.user_id = $1 AND c.embedding_model = $4
          AND v.status = 'ready' AND v.is_active
          AND ($3::uuid IS NULL OR d.id = $3::uuid)
      )
      (SELECT * FROM scoped WHERE "tableData" IS NULL ORDER BY similarity DESC, "chunkId" LIMIT 10)
      UNION
      (SELECT * FROM scoped WHERE "tableData" IS NULL AND "keywordHits" >= 2
       ORDER BY "keywordHits" DESC, similarity DESC, "chunkId" LIMIT 4)
      UNION
      (SELECT scoped.* FROM scoped CROSS JOIN query
       WHERE "tableData" IS NOT NULL
         AND EXISTS (
           SELECT 1 FROM jsonb_array_elements("tableData" -> 'rows') AS row
           CROSS JOIN LATERAL (SELECT CASE
             WHEN "tableData" -> 'headers' ->> 0 ~* '^(s(r|erial)?[.]?[[:space:]]*no[.]?|#)$'
             THEN row ->> 1 ELSE row ->> 0 END AS label) AS named
           CROSS JOIN LATERAL (VALUES
             (named.label),
             (regexp_replace(named.label, ' *[(][^()]*[)] *$', '')),
             (substring(named.label FROM '[(]([A-Z][A-Za-z0-9.]{1,10})[)] *$'))
           ) AS candidate(label)
           WHERE strpos(words, ' ' || trim(regexp_replace(lower(candidate.label), '[^[:alnum:]]+', ' ', 'g')) || ' ') > 0
         )
       ORDER BY EXISTS (
         SELECT 1 FROM jsonb_array_elements_text("tableData" -> 'headers') WITH ORDINALITY AS header(label, position)
         WHERE position > 1 AND (strpos(words, ' ' || trim(regexp_replace(
           lower(regexp_replace(label, ' *[(][^()]*[)] *$', '')), '[^[:alnum:]]+', ' ', 'g'
         )) || ' ') > 0 OR EXISTS (
           SELECT 1 FROM regexp_matches(label, '(20[0-9]{2})[[:space:]]*[-–—/][[:space:]]*(?:20)?([0-9]{2})', 'g') AS year
           WHERE strpos(words, year[1] || ' ' || year[2] || ' ') > 0
         ))
       ) DESC, similarity DESC, "chunkId" LIMIT 20)
      UNION
      (SELECT * FROM scoped WHERE $6::boolean AND "tableData" IS NOT NULL
       ORDER BY ("keywordHits" >= 2) DESC, similarity DESC, "chunkId" LIMIT 6)
      ORDER BY similarity DESC, "chunkId"
    `, [userId, JSON.stringify(vector), documentId ?? null, embeddingModel, normalizeFiscalYears(question), includeRelatedTables]);
    return rows;
  });
}

export async function readDocumentContext(pool: Pool, userId: string, documentId: string) {
  const excerptLimit = 24;
  return withTransaction(pool, async (client) => {
    await setCurrentUser(client, userId);
    const { rows } = await client.query<RetrievedChunk & { totalChunks: number; hasGaps: boolean }>(`
      WITH ordered AS (
        SELECT c.id AS "chunkId", d.id AS "documentId", d.title, v.id AS "versionId",
               v.version_number AS "versionNumber", c.page_number AS "pageNumber", c.content,
               c.table_data AS "tableData", 1 AS similarity,
               count(*) OVER ()::integer AS "totalChunks",
               (v.parse_report IS NULL
                 OR coalesce(jsonb_array_length(v.parse_report -> 'pagesWithoutText'), 0) > 0
                 OR coalesce(jsonb_array_length(v.parse_report -> 'pagesWithUncertainTables'), 0) > 0) AS "hasGaps",
               ntile($4::integer) OVER (ORDER BY c.ordinal) AS section, c.ordinal
        FROM virallens.chunks AS c
        JOIN virallens.document_versions AS v ON v.user_id = c.user_id AND v.id = c.version_id
        JOIN virallens.documents AS d ON d.user_id = v.user_id AND d.id = v.document_id
        WHERE c.user_id = $1 AND d.id = $2 AND c.embedding_model = $3
          AND v.status = 'ready' AND v.is_active
      )
      SELECT DISTINCT ON (section) * FROM ordered ORDER BY section, ordinal
    `, [userId, documentId, embeddingModel, excerptLimit]);
    const first = rows[0];
    const complete = Boolean(first && !first.hasGaps && first.totalChunks === rows.length);
    return { chunks: rows, complete };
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
