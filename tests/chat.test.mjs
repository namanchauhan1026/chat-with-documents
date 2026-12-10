import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { Pool } from 'pg';
import { createChatService } from '../apps/api/src/chat/chat.service.ts';
import { extractAnswer } from '../apps/api/src/chat/chat.evidence.ts';
import { createPdf } from './fixtures/pdf.mjs';
import { equipmentReport } from './fixtures/tables.mjs';

const baseUrl = new URL(process.env.APP_URL ?? 'http://127.0.0.1:3000');
const origin = process.env.TEST_APP_ORIGIN ?? baseUrl.origin;
const question = 'How long do customers have to request a refund?';
const originalQuote = 'Customers can request a refund within 30 days of purchase.';
const updatedQuote = 'Customers can request a refund within 60 days of purchase.';
const canaryQuestion = 'What is the Maplewood gate access code?';
const canaryQuote = 'The Maplewood gate access code is 7631.';

function poolFrom(key) {
  assert.ok(process.env[key], `Set ${key} to run chat integration tests`);
  return new Pool({ connectionString: process.env[key], max: 1 });
}

function api(path, options = {}) {
  return fetch(new URL(`/api/${path}`, baseUrl), { ...options, signal: AbortSignal.timeout(45_000) });
}

async function signUp(email) {
  const response = await api('auth/signup', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: `Chat-${randomUUID()}` }),
  });
  assert.equal(response.status, 201);
  const { user } = await response.json();
  return { ...user, cookie: response.headers.get('set-cookie').split(';')[0] };
}

async function upload(user, title, bytes) {
  const body = new FormData();
  body.append('file', new Blob([bytes], { type: 'application/pdf' }), `${title}.pdf`);
  const response = await api('documents', {
    method: 'POST', body, headers: { Origin: origin, Cookie: user.cookie },
  });
  assert.equal(response.status, 201);
  return (await response.json()).document;
}

async function waitUntilReady(user, ids) {
  for (let attempt = 0; attempt < 230; attempt++) {
    const listing = await api('documents', { headers: { Cookie: user.cookie } });
    assert.equal(listing.status, 200);
    const { documents } = await listing.json();
    const sources = ids.map((id) => documents.find((document) => document.id === id));
    const failed = sources.find((document) => document?.status === 'failed');
    assert.equal(failed, undefined, JSON.stringify(failed?.parseReport));
    if (sources.every((document) => document?.status === 'ready')) return;
    await delay(1_000);
  }
  assert.fail('Documents did not become searchable');
}

function chat(user, input, requestOrigin = origin) {
  const headers = { Origin: requestOrigin, 'Content-Type': 'application/json' };
  if (user) headers.Cookie = user.cookie;
  return api('chat', { method: 'POST', headers, body: JSON.stringify(input) });
}

test('chat returns verified evidence from active files and keeps tenants separate', async (t) => {
  const admin = poolFrom('TEST_DATABASE_ADMIN_URL');
  const runtime = poolFrom('TEST_DATABASE_URL');
  const suffix = randomUUID();
  const emails = [`chat-owner-${suffix}@example.test`, `chat-other-${suffix}@example.test`];
  t.after(async () => {
    try {
      await admin.query('DELETE FROM virallens.accounts WHERE email = ANY($1)', [emails]);
    } finally {
      await Promise.all([admin.end(), runtime.end()]);
    }
  });
  const owner = await signUp(emails[0]);
  const other = await signUp(emails[1]);

  await t.test('requires authentication, origin validation and a scoped request shape', async () => {
    assert.equal((await chat(undefined, { question })).status, 401);
    assert.equal((await chat(owner, { question }, 'https://untrusted.example')).status, 403);
    assert.equal((await chat(owner, { question, userId: other.id })).status, 400);
    const empty = await chat(owner, { question });
    assert.equal(empty.status, 200);
    assert.deepEqual(await empty.json(), { status: 'not_found', reason: 'insufficient_evidence', segments: [] });
  });

  const original = await upload(owner, 'Original refund policy', createPdf([originalQuote]));
  const competing = await upload(owner, 'Competing refund policy', createPdf([updatedQuote]));
  const privateFile = await upload(other, 'Private gate handbook', createPdf([canaryQuote]));
  await Promise.all([waitUntilReady(owner, [original.id, competing.id]), waitUntilReady(other, [privateFile.id])]);

  await t.test('uses the selected document and cites the original page', async () => {
    const result = await chat(owner, { question, documentId: original.id });
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('cache-control'), 'private, no-store');
    const answer = await result.json();
    assert.equal(answer.status, 'answered');
    assert.equal(answer.segments[0].text, originalQuote);
    const citation = answer.segments[0].citations[0];
    assert.equal(citation.quote, originalQuote);
    assert.equal(citation.pageNumber, 1);
    assert.equal(citation.versionNumber, 1);
    assert.equal(citation.url, `/api/documents/${original.id}/versions/${original.versionId}/file`);
    assert.equal((await api(citation.url.slice(5), { headers: { Cookie: owner.cookie } })).status, 200);

    const scoped = await chat(owner, { question, documentId: competing.id });
    assert.equal((await scoped.json()).segments[0].text, updatedQuote);
  });

  await t.test('finds paraphrases with the real model and abstains when the requested detail is absent', async () => {
    const email = `chat-paraphrase-${suffix}@example.test`;
    emails.push(email);
    const reader = await signUp(email);
    const supportText = 'A network outage must be reported to the service desk.';
    const policy = await upload(reader, 'Refund policy', createPdf([originalQuote]));
    const support = await upload(reader, 'Support guide', createPdf([`The receipt is required. ${supportText}`]));
    await waitUntilReady(reader, [policy.id, support.id]);

    for (const [question, documentId, quote] of [
      ['What is the window for getting my money back?', policy.id, originalQuote],
      ['Who do I contact if the internet stops working?', support.id, supportText],
    ]) {
      const response = await chat(reader, { question, documentId });
      assert.equal(response.status, 200);
      const answer = await response.json();
      assert.equal(answer.status, 'answered');
      assert.equal(answer.segments[0].text, quote);
      assert.equal(answer.segments[0].citations[0].quote, quote);
    }

    const unsupported = await chat(reader, { question: 'How much money can I get back?', documentId: policy.id });
    assert.equal(unsupported.status, 200);
    assert.equal((await unsupported.json()).status, 'not_found');
  });

  await t.test('surfaces disagreeing quantities and abstains for unrelated or vague questions', async () => {
    const response = await chat(owner, { question });
    assert.equal(response.status, 200);
    const answer = await response.json();
    assert.equal(answer.status, 'partial');
    assert.equal(answer.reason, 'possible_conflict');
    assert.deepEqual(answer.segments.map(({ text }) => text).sort(), [originalQuote, updatedQuote]);

    for (const unsupported of ['Where is the bicycle repair station?', 'Tell me about this']) {
      const result = await chat(owner, { question: unsupported });
      assert.equal((await result.json()).status, 'not_found');
    }
  });

  await t.test('never returns another account’s passage even when it is the best match', async () => {
    const hidden = await chat(owner, { question: canaryQuestion });
    assert.equal((await hidden.json()).status, 'not_found');
    assert.equal((await chat(owner, { question: canaryQuestion, documentId: privateFile.id })).status, 404);
    const own = await chat(other, { question: canaryQuestion });
    assert.equal((await own.json()).segments[0].text, canaryQuote);
    assert.equal((await runtime.query('SELECT id FROM virallens.chunks')).rowCount, 0);
  });

  await t.test('finds named cells in a long PDF and excludes uncertain and private tables', async () => {
    const report = await upload(other, 'Equipment report', createPdf(equipmentReport()));
    await waitUntilReady(other, [report.id]);
    const input = { question: 'What is the throughput for Powder Mixer?' };
    assert.equal((await (await chat(owner, input)).json()).status, 'not_found');
    assert.equal((await chat(owner, { ...input, documentId: report.id })).status, 404);

    const response = await chat(other, { ...input, documentId: report.id });
    assert.equal(response.status, 200);
    const answer = await response.json();
    assert.equal(answer.status, 'answered');
    assert.equal(answer.segments[0].text, '42 kg/h');
    const [{ pageNumber, quote, table, url }] = answer.segments[0].citations;
    assert.equal(pageNumber, 35);
    assert.equal(quote, 'Powder Mixer 42 8');
    assert.deepEqual(table, {
      headers: ['Machine', 'Throughput (kg/h)', 'Pressure (bar)'],
      cells: ['Powder Mixer', '42', '8'],
    });
    assert.equal((await api(url.slice(5), { headers: { Cookie: other.cookie } })).status, 200);
    const uncertain = await chat(other, { question: 'What is the pressure for Prototype D?', documentId: report.id });
    assert.equal((await uncertain.json()).status, 'not_found');
    const list = await (await api('documents', { headers: { Cookie: other.cookie } })).json();
    const indexed = list.documents.find(({ id }) => id === report.id);
    assert.deepEqual(indexed.parseReport, { pageCount: 36, pagesWithoutText: [1], pagesWithUncertainTables: [36] });
  });

  await t.test('rechecks active sources after generation and distinguishes provider outages', async () => {
    const { rows } = await admin.query(
      'SELECT embedding::text FROM virallens.chunks WHERE user_id = $1 AND version_id = $2',
      [owner.id, original.versionId],
    );
    const embed = async () => JSON.parse(rows[0].embedding);
    const unavailable = createChatService(runtime, {
      embed,
      generate: async () => { throw new Error('Test provider unavailable'); },
    });
    assert.deepEqual(await unavailable(owner.id, { question, documentId: original.id }), {
      error: 'answer_provider_unavailable', httpStatus: 502,
    });
    const chatWhileVersionChanges = createChatService(runtime, {
      embed,
      generate: async (_question, evidence) => {
        await admin.query('UPDATE virallens.document_versions SET is_active = false WHERE user_id = $1 AND id = $2',
          [owner.id, original.versionId]);
        return extractAnswer(evidence);
      },
    });
    const stale = await chatWhileVersionChanges(owner.id, { question, documentId: original.id });
    assert.deepEqual(stale.answer, { status: 'not_found', reason: 'source_changed', segments: [] });
    assert.equal((await (await chat(owner, { question, documentId: original.id })).json()).status, 'not_found');
  });
});
