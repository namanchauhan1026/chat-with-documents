import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Pool } from 'pg';
import { createPdf } from '../tests/fixtures/pdf.mjs';
import { cases, groups, privateFixture } from './cases.mjs';
import { scoreAnswer, summarize } from './score.mjs';

const baseUrl = new URL(process.env.APP_URL || 'http://127.0.0.1:3000');
const origin = process.env.TEST_APP_ORIGIN || baseUrl.origin;
const modes = (process.env.EVAL_MODES || 'local').split(',').map((mode) => mode.trim());
const requestedGroup = process.env.EVAL_GROUP;
const geminiIntervalMs = Number(process.env.EVAL_GEMINI_INTERVAL_MS ?? 0);
assert.ok(modes.every((mode) => ['local', 'gemini'].includes(mode)), 'EVAL_MODES must be local, gemini, or local,gemini');
assert.ok(new Set(modes).size === modes.length, 'Select each mode once');
assert.ok(!requestedGroup || Object.hasOwn(groups, requestedGroup), 'EVAL_GROUP must be policies, equipment, or quotation');
assert.ok(Number.isInteger(geminiIntervalMs) && geminiIntervalMs >= 0 && geminiIntervalMs <= 60_000,
  'EVAL_GEMINI_INTERVAL_MS must be between 0 and 60000');
assert.ok(process.env.TEST_DATABASE_ADMIN_URL, 'Set TEST_DATABASE_ADMIN_URL to clean up the temporary test accounts');
const admin = new Pool({ connectionString: process.env.TEST_DATABASE_ADMIN_URL, max: 1 });
const emails = [];

function api(path, { method = 'GET', user, body, signal = AbortSignal.timeout(10_000) } = {}) {
  const headers = { Origin: origin };
  if (user) headers.Cookie = user.cookie;
  if (body && !(body instanceof FormData)) headers['Content-Type'] = 'application/json';
  return fetch(new URL(`/api/${path}`, baseUrl), {
    method, headers, body: body instanceof FormData ? body : JSON.stringify(body), signal,
  });
}

async function signup() {
  const email = `eval-${randomUUID()}@example.test`;
  emails.push(email);
  const payload = { email, password: `Eval-${randomUUID()}` };
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await api('auth/signup', { method: 'POST', body: payload });
    if (response.status === 429 && attempt === 0) {
      await response.arrayBuffer();
      const seconds = Math.min(60, Math.max(1, Number(response.headers.get('retry-after')) || 60));
      await delay(seconds * 1_000 + 500);
      continue;
    }
    assert.equal(response.status, 201, 'Creating a synthetic evaluation account');
    const { user } = await response.json();
    return { id: user.id, cookie: response.headers.get('set-cookie').split(';')[0] };
  }
}

async function upload(user, fixture, bytes, originalId) {
  const body = new FormData();
  body.append('file', new Blob([bytes], { type: 'application/pdf' }), fixture.title + '.pdf');
  const path = originalId ? `documents/${originalId}/versions` : 'documents';
  const response = await api(path, { method: 'POST', user, body });
  assert.equal(response.status, 201, `Uploading ${fixture.title}`);
  return (await response.json()).document.id;
}

async function ready(user, id, versionNumber) {
  for (let attempt = 0; attempt < 240; attempt++) {
    const response = await api('documents', { user });
    assert.equal(response.status, 200);
    const { documents } = await response.json();
    const document = documents.find((item) => item.id === id);
    assert.ok(document);
    assert.notEqual(document.replacement?.status ?? document.status, 'failed',
      `Indexing failed for ${document.title}`);
    if (document.status === 'ready' && document.versionNumber === versionNumber) return document;
    await delay(1_000);
  }
  assert.fail('Synthetic PDF did not become searchable');
}

async function provision(user, key, fixture) {
  const bytes = createPdf(fixture.pages);
  const originalBytes = fixture.priorPages ? createPdf(fixture.priorPages) : bytes;
  const id = await upload(user, fixture, originalBytes);
  let document = await ready(user, id, 1);
  if (fixture.priorPages) {
    await upload(user, fixture, bytes, id);
    document = await ready(user, id, 2);
  }
  return { ...document, key, fixture, bytes };
}

async function verifyDownloads(user, documents) {
  const verified = new Set();
  for (const { id, versionId, bytes } of documents) {
    const response = await api(`documents/${id}/versions/${versionId}/file`, { user });
    const received = Buffer.from(await response.arrayBuffer());
    if (response.ok && received.equals(bytes)) verified.add(versionId);
  }
  return verified;
}

async function ask(user, testCase, documents, mode) {
  const body = {
    question: testCase.question,
    documentId: documents.find(({ key }) => key === testCase.scope)?.id,
    previousQuestions: testCase.previousQuestions,
    answerMode: mode,
  };
  const started = performance.now();
  try {
    const response = await api('chat', { method: 'POST', user, body, signal: AbortSignal.timeout(55_000) });
    const answer = await response.json().catch(() => ({}));
    return { status: response.status, body: answer, elapsed: performance.now() - started };
  } catch (error) {
    return { status: 0, body: { error: error instanceof Error ? error.name : 'request_failed' }, elapsed: performance.now() - started };
  }
}

async function runMode(mode) {
  const rows = [];
  let nextRequest = 0;
  for (const [group, fixtures] of Object.entries(groups)) {
    if (requestedGroup && requestedGroup !== group) continue;
    const owner = await signup();
    const settings = await api('chat/settings', { user: owner });
    assert.equal(settings.status, 200);
    if (mode === 'gemini') assert.equal((await settings.json()).answerMode, 'gemini', 'Enable Gemini before running its evaluation');

    const documents = [];
    for (const [key, fixture] of Object.entries(fixtures)) documents.push(await provision(owner, key, fixture));
    const verifiedDownloads = await verifyDownloads(owner, documents);
    for (const testCase of cases.filter((item) => item.group === group)) {
      if (mode === 'gemini' && nextRequest > performance.now()) {
        await delay(nextRequest - performance.now());
      }
      nextRequest = performance.now() + geminiIntervalMs;
      const response = await ask(owner, testCase, documents, mode);
      const score = scoreAnswer(testCase, response, documents, verifiedDownloads);
      rows.push(score);
      process.stderr.write(`${mode} ${score.id} ${score.correct ? 'pass' : 'miss'} (${score.httpStatus}, ${score.milliseconds} ms)\n`);
    }
  }
  return {
    mode, ...(mode === 'gemini' && {
      modelLabel: process.env.EVAL_GEMINI_MODEL || 'configured Gemini model', intervalMilliseconds: geminiIntervalMs,
    }),
    summary: summarize(rows), results: rows,
  };
}

try {
  if (!requestedGroup || requestedGroup === 'quotation') await provision(await signup(), 'private', privateFixture);
  const runs = [];
  for (const mode of modes) runs.push(await runMode(mode));
  console.log(JSON.stringify({ dataset: 'synthetic-pdf-qa-v1', runs }, null, 2));
} finally {
  try {
    if (emails.length) await admin.query('DELETE FROM virallens.accounts WHERE email = ANY($1)', [emails]);
  } finally {
    await admin.end();
  }
}
