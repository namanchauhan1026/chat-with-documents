import assert from 'node:assert/strict';
import { test } from 'node:test';

const baseUrl = process.env.APP_URL ?? 'http://127.0.0.1:3000';

test('the web app serves the landing page', async () => {
  const response = await fetch(baseUrl, { signal: AbortSignal.timeout(5_000) });
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /<h1[^>]*>ViralLens<\/h1>/);
  assert.match(html, /<p[^>]*>Chat with your documents<\/p>/);
});

test('the same web origin reaches Express, PostgreSQL, and pgvector', async () => {
  const response = await fetch(new URL('/api/health', baseUrl), {
    signal: AbortSignal.timeout(5_000),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: 'ok', postgres: 'ok', pgvector: 'ok' });
});
