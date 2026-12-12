import type { PoolClient } from 'pg';
import type { Answer } from './chat.evidence.ts';

export interface ChatTurn {
  id: string;
  question: string;
  answer: Answer;
}

interface StoredTurn extends ChatTurn {
  sequence: string;
}

export async function activeVersion(client: PoolClient, userId: string, documentId: string) {
  const { rows } = await client.query<{ id: string }>(`
    SELECT id FROM virallens.document_versions
    WHERE user_id = $1 AND document_id = $2 AND is_active
  `, [userId, documentId]);
  return rows[0]?.id;
}

export async function readTurns(client: PoolClient, userId: string, versionId: string, before?: string) {
  const pageSize = 25;
  const { rows } = await client.query<StoredTurn>(`
    SELECT sequence, id, question, answer FROM virallens.chat_turns
    WHERE user_id = $1 AND version_id = $2 AND ($3::bigint IS NULL OR sequence < $3)
    ORDER BY sequence DESC LIMIT $4
  `, [userId, versionId, before ?? null, pageSize + 1]);
  const page = rows.slice(0, pageSize);
  return {
    before: rows.length > pageSize ? page.at(-1)?.sequence : undefined,
    turns: page.reverse().map(({ id, question, answer }) => ({ id, question, answer })),
  };
}

export async function recentVerifiedTurns(client: PoolClient, userId: string, versionId: string) {
  const { rows } = await client.query<ChatTurn>(`
    SELECT id, question, answer FROM virallens.chat_turns
    WHERE user_id = $1 AND version_id = $2 AND jsonb_array_length(answer -> 'segments') > 0
    ORDER BY sequence DESC LIMIT 2
  `, [userId, versionId]);
  return rows.reverse();
}

export async function findTurn(client: PoolClient, userId: string, versionId: string, id: string) {
  const { rows } = await client.query<ChatTurn>(`
    SELECT id, question, answer FROM virallens.chat_turns
    WHERE user_id = $1 AND version_id = $2 AND id = $3
  `, [userId, versionId, id]);
  return rows[0];
}

export async function insertTurn(client: PoolClient, userId: string, versionId: string, turn: ChatTurn) {
  await client.query(`
    INSERT INTO virallens.chat_turns (user_id, version_id, id, question, answer)
    VALUES ($1, $2, $3, $4, $5)
    ON CONFLICT (user_id, version_id, id) DO NOTHING
  `, [userId, versionId, turn.id, turn.question, JSON.stringify(turn.answer)]);
}
