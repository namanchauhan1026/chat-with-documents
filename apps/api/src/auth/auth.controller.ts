import type { Request, Response } from 'express';
import { sessionLifetimeMs } from './auth.service.ts';
import type { AuthService, AuthSession } from './auth.service.ts';
import { credentialsSchema, parseSessionToken } from './auth.validators.ts';

const cookieName = 'virallens_session';

function readSessionToken(request: Request) {
  const cookie = request.headers.cookie?.split(';').map((part) => part.trim())
    .find((part) => part.startsWith(`${cookieName}=`));
  return parseSessionToken(cookie?.slice(cookieName.length + 1));
}

function cookieOptions(request: Request) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: request.get('origin')?.startsWith('https://') ?? false,
    path: '/',
  };
}

function readCredentials(request: Request, response: Response) {
  const result = credentialsSchema.safeParse(request.body);
  if (!result.success) {
    response.status(400).json({ error: 'invalid_credentials' });
    return undefined;
  }
  return result.data;
}

function sendSession(request: Request, response: Response, session: AuthSession, status: number) {
  response.cookie(cookieName, session.token, { ...cookieOptions(request), maxAge: sessionLifetimeMs });
  response.status(status).json({ user: session.user });
}

export function createAuthController(auth: AuthService) {
  async function signup(request: Request, response: Response) {
    const input = readCredentials(request, response);
    if (!input) return;

    const session = await auth.signUp(input);
    if (!session) {
      response.status(409).json({ error: 'could_not_create_account' });
      return;
    }
    sendSession(request, response, session, 201);
  }

  async function login(request: Request, response: Response) {
    const input = readCredentials(request, response);
    if (!input) return;

    const session = await auth.signIn(input);
    if (!session) {
      response.status(401).json({ error: 'invalid_credentials' });
      return;
    }
    sendSession(request, response, session, 200);
  }

  async function me(request: Request, response: Response) {
    const user = await auth.getSessionUser(readSessionToken(request));
    if (!user) {
      response.status(401).json({ error: 'unauthorized' });
      return;
    }
    response.json({ user });
  }

  async function logout(request: Request, response: Response) {
    await auth.signOut(readSessionToken(request));
    response.clearCookie(cookieName, cookieOptions(request));
    response.status(204).end();
  }

  return { signup, login, me, logout };
}
