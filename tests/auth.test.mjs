import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Pool } from 'pg';
import { setCurrentUser, withTransaction } from '../apps/api/src/database.ts';

const baseUrl = new URL(process.env.APP_URL ?? 'http://127.0.0.1:3000');
const origin = process.env.TEST_APP_ORIGIN ?? baseUrl.origin;
const password = `Test-${randomUUID()}`;

function createTestPool(key) {
  const connectionString = process.env[key];
  assert.ok(connectionString, `Set ${key} to run integration tests`);
  return new Pool({ connectionString, max: 1 });
}

function request(path, { method = 'GET', body, cookie, requestOrigin = origin } = {}) {
  const headers = {};
  if (method !== 'GET' && requestOrigin) headers.Origin = requestOrigin;
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  return fetch(new URL(`/api/auth/${path}`, baseUrl), {
    method,
    headers,
    body: typeof body === 'string' ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(5_000),
  });
}

async function signUp(email) {
  const response = await request('signup', { method: 'POST', body: { email: email.toUpperCase(), password } });
  assert.equal(response.status, 201);
  const { user } = await response.json();
  assert.equal(user.email, email);
  const cookie = response.headers.get('set-cookie');
  assert.ok(cookie);
  assert.match(cookie, /; HttpOnly/i);
  assert.match(cookie, /; SameSite=Lax/i);
  if (origin.startsWith('https://')) assert.match(cookie, /; Secure/i);
  const session = cookie.split(';')[0];
  const token = session.split('=')[1];
  return { ...user, cookie: session, digest: createHash('sha256').update(token).digest('hex') };
}

test('auth routes and PostgreSQL roles keep accounts separate', async (t) => {
  const admin = createTestPool('TEST_DATABASE_ADMIN_URL');
  const api = createTestPool('TEST_DATABASE_URL');
  const worker = createTestPool('TEST_WORKER_DATABASE_URL');
  const suffix = randomUUID();
  const firstEmail = `first-${suffix}@example.test`;
  const secondEmail = `second-${suffix}@example.test`;

  t.after(async () => {
    try {
      await admin.query('DELETE FROM virallens.accounts WHERE email = ANY($1)', [[firstEmail, secondEmail]]);
    } finally {
      await Promise.all([admin.end(), api.end(), worker.end()]);
    }
  });

  const first = await signUp(firstEmail);
  const second = await signUp(secondEmail);
  assert.notEqual(first.id, second.id);

  await t.test('stores only password hashes and session digests', async () => {
    const { rows } = await admin.query(
      `SELECT account.password_hash, session.token_hash
       FROM virallens.accounts AS account
       JOIN virallens.sessions AS session ON session.user_id = account.id
       WHERE account.id = $1`, [first.id],
    );
    assert.equal(rows.length, 1);
    assert.ok(rows[0].password_hash.startsWith('$argon2id$'));
    assert.equal(rows[0].token_hash, first.digest);
  });

  await t.test('resolves each session independently', async () => {
    assert.equal((await request('me')).status, 401);

    for (const account of [first, second]) {
      const response = await request(`me?user_id=${account === first ? second.id : first.id}`, {
        cookie: account.cookie,
      });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.deepEqual(await response.json(), { user: { id: account.id, email: account.email } });
    }
  });

  await t.test('rejects forged origins, malformed JSON and unrecognized credential fields', async () => {
    const body = { email: first.email, password };
    for (const requestOrigin of ['https://example.invalid', '']) {
      const response = await request('login', { method: 'POST', body, requestOrigin });
      assert.equal(response.status, 403);
    }
    const malformed = await request('login', { method: 'POST', body: '{"password":' });
    assert.equal(malformed.status, 400);
    assert.deepEqual(await malformed.json(), { error: 'invalid_body' });
    assert.equal((await request('login', { method: 'POST', body: { ...body, user_id: second.id } })).status, 400);
    assert.equal((await request('signup', { method: 'POST', body })).status, 409);
  });

  await t.test('checks RLS with the runtime role and a reused pooled connection', async () => {
    await assert.rejects(api.query('SELECT email FROM virallens.accounts'), { code: '42501' });
    await assert.rejects(worker.query('SELECT user_id FROM virallens.sessions'), { code: '42501' });

    const unscoped = await api.query('SELECT pg_backend_pid() AS pid');
    const backend = unscoped.rows[0].pid;
    assert.equal((await api.query('SELECT user_id FROM virallens.sessions')).rowCount, 0);

    await withTransaction(api, async (client) => {
      await setCurrentUser(client, first.id);
      const { rows } = await client.query('SELECT user_id, pg_backend_pid() AS pid FROM virallens.sessions');
      assert.deepEqual(rows, [{ user_id: first.id, pid: backend }]);
      const removed = await client.query('DELETE FROM virallens.sessions WHERE user_id = $1', [second.id]);
      assert.equal(removed.rowCount, 0);
    });
    assert.equal((await api.query('SELECT user_id FROM virallens.sessions')).rowCount, 0);

    await assert.rejects(withTransaction(api, async (client) => {
      await setCurrentUser(client, first.id);
      await client.query(
        `INSERT INTO virallens.sessions (token_hash, user_id, expires_at)
         VALUES ($1, $2, now() + interval '1 hour')`, [randomUUID(), second.id],
      );
    }), { code: '42501' });
    assert.equal((await api.query('SELECT user_id FROM virallens.sessions')).rowCount, 0);

    await withTransaction(api, async (client) => {
      await setCurrentUser(client, second.id);
      const { rows } = await client.query('SELECT user_id, pg_backend_pid() AS pid FROM virallens.sessions');
      assert.deepEqual(rows, [{ user_id: second.id, pid: backend }]);
    });
  });

  await t.test('logs in, revokes a session on logout, and rejects expired sessions', async () => {
    for (const email of [first.email, `missing-${suffix}@example.test`]) {
      const response = await request('login', { method: 'POST', body: { email, password: `wrong-${password}` } });
      assert.equal(response.status, 401);
      assert.deepEqual(await response.json(), { error: 'invalid_credentials' });
    }

    const login = await request('login', { method: 'POST', body: { email: first.email, password } });
    assert.equal(login.status, 200);
    await login.json();
    const cookie = login.headers.get('set-cookie')?.split(';')[0];
    assert.ok(cookie && cookie !== first.cookie);
    const blockedLogout = await request('logout', { method: 'POST', cookie, requestOrigin: 'https://example.invalid' });
    assert.equal(blockedLogout.status, 403);
    assert.equal((await request('me', { cookie })).status, 200);

    const logout = await request('logout', { method: 'POST', cookie });
    assert.equal(logout.status, 204);
    assert.match(logout.headers.get('set-cookie'), /^virallens_session=;/);
    assert.equal((await request('me', { cookie })).status, 401);

    await admin.query('UPDATE virallens.sessions SET expires_at = now() WHERE token_hash = $1', [first.digest]);
    assert.equal((await request('me', { cookie: first.cookie })).status, 401);
    assert.equal((await request('me', { cookie: second.cookie })).status, 200);
  });
});
