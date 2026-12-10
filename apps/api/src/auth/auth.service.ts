import { createHash, randomBytes } from 'node:crypto';
import { argon2id, hash, verify } from 'argon2';
import type { Pool, PoolClient } from 'pg';
import { setCurrentUser, withTransaction } from '../database.ts';
import {
  deleteSession, findLogin, findSessionUser, registerAccount, storeSession,
} from './auth.model.ts';
import type { AuthUser } from './auth.model.ts';
import type { AuthCredentials } from './auth.validators.ts';

export const sessionLifetimeMs = 7 * 24 * 60 * 60 * 1000;
const passwordOptions = { type: argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;
const dummyPasswordHash = await hash(randomBytes(32).toString('hex'), passwordOptions);

export interface AuthSession {
  user: AuthUser;
  token: string;
}

function tokenDigest(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

async function issueSession(client: PoolClient, user: AuthUser): Promise<AuthSession> {
  await setCurrentUser(client, user.id);
  const token = randomBytes(32).toString('base64url');
  await storeSession(client, user.id, tokenDigest(token), new Date(Date.now() + sessionLifetimeMs));
  return { user, token };
}

export function createAuthService(pool: Pool) {
  async function signUp({ email, password }: AuthCredentials) {
    const passwordHash = await hash(password, passwordOptions);
    return withTransaction(pool, async (client) => {
      const user = await registerAccount(client, email, passwordHash);
      if (user) return issueSession(client, user);
    });
  }

  async function signIn({ email, password }: AuthCredentials) {
    const account = await findLogin(pool, email);
    const matches = await verify(account?.password_hash ?? dummyPasswordHash, password);
    if (!account || !matches) return undefined;

    const user = { id: account.id, email: account.email };
    return withTransaction(pool, (client) => issueSession(client, user));
  }

  async function getSessionUser(token: string | undefined) {
    if (!token) return undefined;
    return findSessionUser(pool, tokenDigest(token));
  }

  async function signOut(token: string | undefined) {
    if (!token) return;
    const digest = tokenDigest(token);
    const user = await findSessionUser(pool, digest);
    if (!user) return;

    await withTransaction(pool, async (client) => {
      await setCurrentUser(client, user.id);
      await deleteSession(client, user.id, digest);
    });
  }

  return { signUp, signIn, getSessionUser, signOut };
}

export type AuthService = ReturnType<typeof createAuthService>;
