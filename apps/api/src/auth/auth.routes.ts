import express from 'express';
import type { RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import type { Pool } from 'pg';
import { createAuthController } from './auth.controller.ts';
import { createAuthService } from './auth.service.ts';

export function createAuthRouter(pool: Pool) {
  const router = express.Router();
  const controller = createAuthController(createAuthService(pool));
  const readJson = express.json({ limit: '4kb' });
  const webPort = process.env.WEB_PORT || '3001';
  const trustedOrigins = new Set(
    process.env.APP_ORIGIN
      ? [new URL(process.env.APP_ORIGIN).origin]
      : [`http://localhost:${webPort}`, `http://127.0.0.1:${webPort}`],
  );

  const requireSameOrigin: RequestHandler = (request, response, next) => {
    const origin = request.get('origin');
    if (!origin || !trustedOrigins.has(origin)) {
      response.status(403).json({ error: 'invalid_origin' });
      return;
    }
    next();
  };

  const limitAuthAttempts = rateLimit({
    windowMs: 60_000,
    limit: 20,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'too_many_attempts' },
    // Next.js forwards headers. Keep the limit on the direct peer without trusting user input.
    validate: { xForwardedForHeader: false },
  });

  router.use((_request, response, next) => {
    response.set('Cache-Control', 'no-store');
    next();
  });

  router.post('/signup', requireSameOrigin, limitAuthAttempts, readJson, controller.signup);
  router.post('/login', requireSameOrigin, limitAuthAttempts, readJson, controller.login);
  router.get('/me', controller.me);
  router.post('/logout', requireSameOrigin, controller.logout);

  return router;
}
