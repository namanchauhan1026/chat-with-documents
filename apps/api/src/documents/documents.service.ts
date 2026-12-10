import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { setCurrentUser, withTransaction } from '../database.ts';
import {
  enqueueIngestion, findOriginal, insertDocument, insertFirstVersion, listDocuments, storeOriginal,
} from './documents.model.ts';

export function createDocumentsService(pool: Pool) {
  async function upload(userId: string, { title, bytes }: { title: string; bytes: Buffer }) {
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    return withTransaction(pool, async (client) => {
      await setCurrentUser(client, userId);
      const document = await insertDocument(client, userId, title);
      const version = await insertFirstVersion(client, userId, document.id, sha256);
      await storeOriginal(client, userId, version.versionId, bytes);
      await enqueueIngestion(client, userId, version.versionId);
      return { ...document, ...version };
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

  return { upload, list, getFile };
}

export type DocumentsService = ReturnType<typeof createDocumentsService>;
