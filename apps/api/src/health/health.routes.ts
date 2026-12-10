import { Router } from 'express';
import type { Pool } from 'pg';
import { checkPgvector } from '../database.ts';

export function createHealthRouter(pool: Pool) {
  const router = Router();

  router.get('/', async (_request, response) => {
    response.set('Cache-Control', 'no-store');

    try {
      await checkPgvector(pool);
      response.json({ status: 'ok', postgres: 'ok', pgvector: 'ok' });
    } catch {
      response.status(503).json({ status: 'unavailable' });
    }
  });

  return router;
}
