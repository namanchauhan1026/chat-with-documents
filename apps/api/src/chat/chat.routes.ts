import express from 'express';
import { rateLimit } from 'express-rate-limit';
import type { Pool } from 'pg';
import type { AuthenticatedLocals, AuthMiddleware } from '../auth/auth.middleware.ts';
import { createChatController, createChatHistoryController } from './chat.controller.ts';
import { createChatHistoryService } from './chat-history.service.ts';
import { createChatService } from './chat.service.ts';

export function createChatRouter(pool: Pool, auth: AuthMiddleware) {
  const router = express.Router();
  const answer = createChatService(pool);
  const history = createChatHistoryController(createChatHistoryService(pool, answer));
  const limitQuestions = rateLimit({
    windowMs: 60_000,
    limit: 12,
    keyGenerator: (_request, response) => (response.locals as AuthenticatedLocals).user.id,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'too_many_questions' },
    validate: { xForwardedForHeader: false },
  });

  router.use((_request, response, next) => {
    response.set('Cache-Control', 'private, no-store');
    next();
  });
  router.get('/settings', auth.requireUser, (_request, response) => {
    const usesGemini = Boolean(process.env.GEMINI_API_KEY?.trim());
    const answerMode = usesGemini ? 'gemini' : process.env.OLLAMA_MODEL?.trim() ? 'ollama' : 'local';
    response.json({ usesGemini, answerMode });
  });
  router.get('/documents/:documentId/:versionId', auth.requireUser, history.list);
  router.post('/documents/:documentId/:versionId', auth.requireUser, auth.requireSameOrigin,
    limitQuestions, express.json({ limit: '4kb' }), history.ask);
  router.post(
    '/',
    auth.requireUser,
    auth.requireSameOrigin,
    limitQuestions,
    express.json({ limit: '16kb' }),
    createChatController(answer),
  );

  return router;
}
