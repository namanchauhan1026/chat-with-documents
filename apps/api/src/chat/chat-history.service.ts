import type { Pool } from 'pg';
import { setCurrentUser, withTransaction } from '../database.ts';
import { lockDocument } from '../documents/documents.model.ts';
import { activeVersion, findTurn, insertTurn, readTurns, recentVerifiedTurns } from './chat-history.model.ts';
import type { ChatService } from './chat.service.ts';
import type { DocumentChatInput } from './chat.validators.ts';

const unavailable = { error: 'not_found', httpStatus: 404 } as const;
const reusedId = { error: 'turn_id_conflict', httpStatus: 409 } as const;

export function createChatHistoryService(pool: Pool, answerQuestion: ChatService) {
  async function history(userId: string, documentId: string, versionId: string, before?: string) {
    return withTransaction(pool, async (client) => {
      await setCurrentUser(client, userId);
      if (await activeVersion(client, userId, documentId) !== versionId) return unavailable;
      return { history: await readTurns(client, userId, versionId, before) };
    });
  }

  async function ask(userId: string, documentId: string, versionId: string, { id, question, answerMode }: DocumentChatInput) {
    const context = await withTransaction(pool, async (client) => {
      await setCurrentUser(client, userId);
      if (await activeVersion(client, userId, documentId) !== versionId) return unavailable;
      const existing = await findTurn(client, userId, versionId, id);
      if (existing) return existing.question === question ? { turn: existing } : reusedId;
      return { recent: await recentVerifiedTurns(client, userId, versionId) };
    });
    if (!('recent' in context) || !context.recent) return context;

    const result = await answerQuestion(userId, {
      documentId, question, answerMode,
      previousQuestions: context.recent.map((turn) => turn.question),
      previousAnswers: context.recent.map(({ answer }) => answer.segments
        .map(({ label, text }) => label ? `${label}. ${text}` : text).join(' ').slice(0, 450)),
    });
    if (result.error) return result;

    return withTransaction(pool, async (client) => {
      await setCurrentUser(client, userId);
      if (!await lockDocument(client, documentId) || await activeVersion(client, userId, documentId) !== versionId) {
        return unavailable;
      }
      await insertTurn(client, userId, versionId, { id, question, answer: result.answer });
      const turn = await findTurn(client, userId, versionId, id);
      return turn.question === question ? { turn } : reusedId;
    });
  }

  return { history, ask };
}

export type ChatHistoryService = ReturnType<typeof createChatHistoryService>;
