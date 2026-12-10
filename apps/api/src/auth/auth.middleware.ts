import type { Request, RequestHandler } from 'express';
import type { AuthUser } from './auth.model.ts';
import type { AuthService } from './auth.service.ts';
import { parseSessionToken } from './auth.validators.ts';

export const sessionCookieName = 'virallens_session';
export type AuthenticatedLocals = { user: AuthUser };

export function readSessionToken(request: Request) {
  const cookie = request.headers.cookie?.split(';').map((part) => part.trim())
    .find((part) => part.startsWith(`${sessionCookieName}=`));
  return parseSessionToken(cookie?.slice(sessionCookieName.length + 1));
}

export function createAuthMiddleware(auth: AuthService) {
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

  const requireUser: RequestHandler = async (request, response, next) => {
    const user = await auth.getSessionUser(readSessionToken(request));
    if (!user) {
      response.status(401).json({ error: 'unauthorized' });
      return;
    }
    response.locals.user = user;
    next();
  };

  return { requireSameOrigin, requireUser };
}

export type AuthMiddleware = ReturnType<typeof createAuthMiddleware>;
