import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { setCurrentUser, withTransaction } from '../database.ts';
import {
  deleteDocument, enqueueIngestion, findOriginal, getReplacementState, insertDocument, insertVersion,
  listDocuments, lockDocument, storeOriginal,
} from './documents.model.ts';

async function queueVersion(
  client: PoolClient, userId: string, documentId: string, number: number, bytes: Buffer, sha256: string,
) {
  const version = await insertVersion(client, userId, documentId, number, sha256);
  await storeOriginal(client, userId, version.versionId, bytes);
  await enqueueIngestion(client, userId, version.versionId);
  return version;
}

export function createDocumentsService(pool: Pool) {
  async function upload(userId: string, { title, bytes }: { title: string; bytes: Buffer }) {
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    return withTransaction(pool, async (client) => {
      await setCurrentUser(client, userId);
      const document = await insertDocument(client, userId, title);
      const version = await queueVersion(client, userId, document.id, 1, bytes, sha256);
      return { ...document, ...version, replacement: null };
    });
  }

  async function replace(userId: string, documentId: string, bytes: Buffer) {
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    return withTransaction(pool, async (client) => {
      await setCurrentUser(client, userId);
      if (!await lockDocument(client, documentId)) return { error: 'not_found' } as const;
      const current = await getReplacementState(client, userId, documentId, sha256);
      if (current.duplicate) return { error: 'duplicate_pdf' } as const;
      if (current.pending) return { error: 'replacement_in_progress' } as const;
      await queueVersion(client, userId, documentId, current.latest + 1, bytes, sha256);
      const [document] = await listDocuments(client, userId, documentId);
      return { document };
    });
  }

  async function list(userId: string) {
    return withTransaction(pool, async (client) => {
      await setCurrentUser(client, userId);
      return listDocuments(client, userId);
    });
  }

  async function getFile(userId: string, documentId: string, versionId: string) {
    return withTransaction(pool, async (client) => {
      await setCurrentUser(client, userId);
      return findOriginal(client, userId, documentId, versionId);
    });
  }

  async function remove(userId: string, documentId: string) {
    return withTransaction(pool, async (client) => {
      await setCurrentUser(client, userId);
      return deleteDocument(client, userId, documentId);
    });
  }

  return { upload, replace, list, getFile, remove };
}

export type DocumentsService = ReturnType<typeof createDocumentsService>;
