import express from 'express';
import type { ErrorRequestHandler } from 'express';
import type { Pool } from 'pg';
import { createAuthMiddleware } from './auth/auth.middleware.ts';
import { createAuthRouter } from './auth/auth.routes.ts';
import { createAuthService } from './auth/auth.service.ts';
import { createChatRouter } from './chat/chat.routes.ts';
import { createDocumentsRouter } from './documents/documents.routes.ts';
import { createHealthRouter } from './health/health.routes.ts';

const handleError: ErrorRequestHandler = (error: unknown, _request, response, next) => {
  if (response.headersSent) {
    next(error);
    return;
  }
  const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined;
  if (status === 400 || status === 413) {
    response.status(status).json({ error: status === 400 ? 'invalid_body' : 'body_too_large' });
    return;
  }
  console.error('API request failed');
  response.status(500).json({ error: 'internal_error' });
};

export function createApp(pool: Pool) {
  const app = express();
  app.disable('x-powered-by');
  const auth = createAuthService(pool);
  const authMiddleware = createAuthMiddleware(auth);

  app.use('/api/auth', createAuthRouter(auth, authMiddleware.requireSameOrigin));
  app.use('/api/documents', createDocumentsRouter(pool, authMiddleware));
  app.use('/api/chat', createChatRouter(pool, authMiddleware));
  app.use('/api/health', createHealthRouter(pool));
  app.use(handleError);
  return app;
}
