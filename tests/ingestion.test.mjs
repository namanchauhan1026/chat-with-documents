import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { Pool } from 'pg';
import { withTransaction } from '../apps/api/src/database.ts';
import { createChatService } from '../apps/api/src/chat/chat.service.ts';
import { extractAnswer } from '../apps/api/src/chat/chat.evidence.ts';
import { loadOriginal, publishResult } from '../apps/worker/src/ingestion/jobs.model.ts';
import { createPdf } from './fixtures/pdf.mjs';

const baseUrl = new URL(process.env.APP_URL ?? 'http://127.0.0.1:3000');
const origin = process.env.TEST_APP_ORIGIN ?? baseUrl.origin;

function poolFrom(key) {
  assert.ok(process.env[key], `Set ${key} to run ingestion tests`);
  return new Pool({ connectionString: process.env[key], max: 1 });
}

function api(path, options = {}) {
  return fetch(new URL(`/api/${path}`, baseUrl), { ...options, signal: AbortSignal.timeout(10_000) });
}

async function signUp(email) {
  const response = await api('auth/signup', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: `Worker-${randomUUID()}` }),
  });
  assert.equal(response.status, 201);
  const { user } = await response.json();
  return { ...user, cookie: response.headers.get('set-cookie').split(';')[0] };
}

function submitPdf(user, bytes, title, path = 'documents') {
  const body = new FormData();
  body.append('file', new Blob([bytes], { type: 'application/pdf' }), title);
  return api(path, { method: 'POST', body, headers: { Origin: origin, Cookie: user.cookie } });
}

async function upload(user, bytes, title) {
  const response = await submitPdf(user, bytes, title);
  assert.equal(response.status, 201);
  return (await response.json()).document;
}

async function waitForStatus(user, id, status) {
  for (let attempt = 0; attempt < 230; attempt++) {
    const response = await api('documents', { headers: { Cookie: user.cookie } });
    assert.equal(response.status, 200);
    const { documents } = await response.json();
    const document = documents.find((item) => item.id === id);
    assert.ok(document);
    if (document.status === 'ready' || document.status === 'failed') {
      assert.equal(document.status, status, JSON.stringify(document.parseReport));
      return document;
    }
    await delay(1_000);
  }
  assert.fail('Document did not reach a terminal status');
}

async function listDocument(user, id) {
  const response = await api('documents', { headers: { Cookie: user.cookie } });
  assert.equal(response.status, 200);
  const { documents } = await response.json();
  return documents.find((document) => document.id === id);
}

async function waitForDocument(user, id, matches) {
  for (let attempt = 0; attempt < 230; attempt++) {
    const document = await listDocument(user, id);
    if (matches(document)) return document;
    await delay(1_000);
  }
  assert.fail('Document did not reach the expected version state');
}

async function askRefundQuestion(user, documentId) {
  const response = await api('chat', {
    method: 'POST',
    headers: { Origin: origin, Cookie: user.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ question: refundQuestion, documentId, answerMode: 'local' }),
  });
  assert.equal(response.status, 200);
  return response.json();
}

const refundQuestion = 'How long do customers have to request a refund?';

async function captureClaim(admin, userId, versionId) {
  for (let attempt = 0; attempt < 250; attempt++) {
    const { rows } = await admin.query(`
      SELECT id, user_id AS "userId", version_id AS "versionId", claim_token AS token, attempts AS attempt
      FROM virallens.ingestion_jobs WHERE user_id = $1 AND version_id = $2 AND status = 'processing'
    `, [userId, versionId]);
    if (rows.length) return rows[0];
    await delay(20);
  }
  assert.fail('Did not observe the original claim');
}

test('worker indexes PDFs, reports failures, and recovers expired claims', async (t) => {
  const admin = poolFrom('TEST_DATABASE_ADMIN_URL');
  const worker = poolFrom('TEST_WORKER_DATABASE_URL');
  const email = `ingestion-${randomUUID()}@example.test`;
  t.after(async () => {
    try {
      await admin.query('DELETE FROM virallens.accounts WHERE email = $1', [email]);
    } finally {
      await Promise.all([admin.end(), worker.end()]);
    }
  });
  const user = await signUp(email);

  await t.test('indexes real text and records blank pages with one-based provenance', async () => {
    const text = 'The project handbook sets a review period of fourteen days.';
    const uploaded = await upload(user, createPdf(['', text]), 'handbook.pdf');
    const ready = await waitForStatus(user, uploaded.id, 'ready');
    assert.deepEqual(ready.parseReport, { pageCount: 2, pagesWithoutText: [1] });
    const { rows } = await admin.query(`
      SELECT v.is_active, c.page_number, c.content, c.embedding_model, public.vector_dims(c.embedding) AS dimensions
      FROM virallens.document_versions AS v
      JOIN virallens.chunks AS c ON c.user_id = v.user_id AND c.version_id = v.id
      WHERE v.user_id = $1 AND v.id = $2
    `, [user.id, uploaded.versionId]);
    assert.deepEqual(rows, [{
      is_active: true, page_number: 2, content: text,
      embedding_model: 'Xenova/bge-small-en-v1.5', dimensions: 384,
    }]);
    assert.equal((await worker.query('SELECT version_id FROM virallens.document_files')).rowCount, 0);
    await assert.rejects(worker.query('SELECT id FROM virallens.ingestion_jobs'), { code: '42501' });
  });

  await t.test('rejects textless, encrypted and over-limit PDFs without searchable chunks', async () => {
    const encrypted = await readFile(new URL('./fixtures/encrypted.pdf', import.meta.url));
    for (const [bytes, code] of [
      [createPdf(['']), 'textless_pdf'],
      [encrypted, 'encrypted_pdf'],
      [createPdf(Array(301).fill('')), 'too_many_pages'],
    ]) {
      const uploaded = await upload(user, bytes, `${code}.pdf`);
      const failed = await waitForStatus(user, uploaded.id, 'failed');
      assert.equal(failed.parseReport.errorCode, code);
      const { rows } = await admin.query(`
        SELECT is_active, (SELECT count(*)::int FROM virallens.chunks WHERE user_id = $1 AND version_id = $2) AS chunks
        FROM virallens.document_versions WHERE user_id = $1 AND id = $2
      `, [user.id, uploaded.versionId]);
      assert.deepEqual(rows, [{ is_active: false, chunks: 0 }]);
    }
  });

  await t.test('recovers an expired job while fencing out the stale worker', async () => {
    const text = 'The weekend pickup time is nine in the morning.';
    const bytes = createPdf([text]);
    const documentId = randomUUID();
    const job = { id: randomUUID(), userId: user.id, versionId: randomUUID(), token: randomUUID(), attempt: 1 };
    const client = await admin.connect();
    try {
      await client.query('BEGIN');
      await client.query('INSERT INTO virallens.documents (id, user_id, title) VALUES ($1, $2, $3)',
        [documentId, user.id, 'recovered.pdf']);
      await client.query(`
        INSERT INTO virallens.document_versions (id, user_id, document_id, version_number, sha256, status)
        VALUES ($1, $2, $3, 1, $4, 'processing')
      `, [job.versionId, user.id, documentId, createHash('sha256').update(bytes).digest('hex')]);
      await client.query('INSERT INTO virallens.document_files (version_id, user_id, bytes) VALUES ($1, $2, $3)',
        [job.versionId, user.id, bytes]);
      await client.query(`
        INSERT INTO virallens.ingestion_jobs
          (id, user_id, version_id, status, attempts, claim_token, lease_expires_at)
        VALUES ($1, $2, $3, 'processing', 1, $4, now() - interval '1 minute')
      `, [job.id, user.id, job.versionId, job.token]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

    const stale = await publishResult(worker, job, {
      ok: true,
      report: { pageCount: 1 },
      chunks: [{ pageNumber: 1, content: 'Stale output', embedding: Array(384).fill(1) }],
    });
    assert.equal(stale, false);
    await waitForStatus(user, documentId, 'ready');

    const { rows } = await admin.query(`
      SELECT j.attempts, j.status, j.claim_token, c.content, c.ordinal
      FROM virallens.ingestion_jobs AS j
      JOIN virallens.chunks AS c ON c.user_id = j.user_id AND c.version_id = j.version_id
      WHERE j.user_id = $1 AND j.id = $2
    `, [user.id, job.id]);
    assert.deepEqual(rows, [{ attempts: 2, status: 'ready', claim_token: null, content: text, ordinal: 1 }]);
  });
});

test('replaces a PDF atomically and fences superseded worker claims', async (t) => {
  const admin = poolFrom('TEST_DATABASE_ADMIN_URL');
  const runtime = poolFrom('TEST_DATABASE_URL');
  const worker = poolFrom('TEST_WORKER_DATABASE_URL');
  const emails = [`replace-${randomUUID()}@example.test`, `replace-other-${randomUUID()}@example.test`];
  t.after(async () => {
    try {
      await admin.query('DELETE FROM virallens.accounts WHERE email = ANY($1)', [emails]);
    } finally {
      await Promise.all([admin.end(), runtime.end(), worker.end()]);
    }
  });
  const owner = await signUp(emails[0]);
  const other = await signUp(emails[1]);
  const oldQuote = 'Customers can request a refund within 30 days of purchase.';
  const revisedQuote = 'Customers can request a refund within 60 days of purchase.';
  const alternateQuote = 'Customers can request a refund within 90 days of purchase.';
  const filler = Array.from({ length: 30 }, (_, index) => `Index appendix section ${index + 1} lists warehouse opening hours.`);
  const originalBytes = createPdf([oldQuote, ...filler]);
  const original = await upload(owner, originalBytes, 'Refund policy.pdf');
  const oldClaim = await captureClaim(admin, owner.id, original.versionId);
  await waitForStatus(owner, original.id, 'ready');
  const replacementPath = `documents/${original.id}/versions`;
  const oldFilePath = `${replacementPath}/${original.versionId}/file`;

  assert.equal((await submitPdf(other, originalBytes, 'Private.pdf', replacementPath)).status, 404);
  const duplicate = await submitPdf(owner, originalBytes, 'Renamed.pdf', replacementPath);
  assert.equal(duplicate.status, 409);
  assert.deepEqual(await duplicate.json(), { error: 'duplicate_pdf' });
  const versionCount = await admin.query(
    'SELECT count(*)::int AS count FROM virallens.document_versions WHERE user_id = $1 AND document_id = $2',
    [owner.id, original.id],
  );
  assert.equal(versionCount.rows[0].count, 1);

  const rejected = await submitPdf(owner, createPdf(['']), 'Blank.pdf', replacementPath);
  assert.equal(rejected.status, 201);
  const { document: pending } = await rejected.json();
  assert.equal(pending.versionId, original.versionId);
  assert.equal(pending.replacement.versionNumber, 2);
  assert.equal(pending.replacement.status, 'queued');
  assert.equal((await askRefundQuestion(owner, original.id)).segments[0].text, oldQuote);

  const failed = await waitForDocument(owner, original.id, (document) => document.replacement?.status === 'failed');
  assert.equal(failed.status, 'ready');
  assert.equal(failed.replacement.parseReport.errorCode, 'textless_pdf');
  assert.equal((await askRefundQuestion(owner, original.id)).segments[0].text, oldQuote);
  assert.equal((await api(oldFilePath, { headers: { Cookie: owner.cookie } })).status, 200);

  const { rows: [source] } = await admin.query(`
    SELECT embedding::text FROM virallens.chunks
    WHERE user_id = $1 AND version_id = $2 AND page_number = 1
  `, [owner.id, original.versionId]);
  let winner;
  const slowChat = createChatService(runtime, {
    embed: async () => JSON.parse(source.embedding),
    generate: async (_question, evidence) => {
      assert.equal(evidence[0].quote, oldQuote);
      const quotes = [revisedQuote, alternateQuote];
      const responses = await Promise.all(quotes.map((quote) =>
        submitPdf(owner, createPdf([quote, ...filler]), 'Revised.pdf', replacementPath),
      ));
      const accepted = responses.findIndex(({ status }) => status === 201);
      assert.ok(accepted >= 0);
      const declined = responses[1 - accepted];
      assert.equal(declined.status, 409);
      assert.deepEqual(await declined.json(), { error: 'replacement_in_progress' });
      const { document: queued } = await responses[accepted].json();
      assert.equal(queued.versionId, original.versionId);
      assert.equal(queued.replacement.versionNumber, 3);
      winner = quotes[accepted];
      await waitForDocument(owner, original.id, (document) => document.versionNumber === 3);
      return extractAnswer(evidence);
    },
  });
  const staleResponse = await slowChat(owner.id, { question: refundQuestion, documentId: original.id });
  assert.deepEqual(staleResponse.answer, { status: 'not_found', reason: 'source_changed', segments: [] });

  const active = await listDocument(owner, original.id);
  assert.equal(active.replacement, null);
  assert.equal(active.title, 'Refund policy.pdf');
  const revised = await askRefundQuestion(owner, original.id);
  assert.equal(revised.status, 'answered');
  assert.equal(revised.segments[0].text, winner);
  assert.equal(revised.segments[0].citations[0].versionNumber, 3);
  assert.equal((await api(oldFilePath, { headers: { Cookie: owner.cookie } })).status, 404);
  assert.equal((await api(`${replacementPath}/${active.versionId}/file`, { headers: { Cookie: other.cookie } })).status, 404);

  const stale = await publishResult(worker, oldClaim, {
    ok: true, report: { pageCount: 1 }, chunks: [{ pageNumber: 1, content: oldQuote, embedding: Array(384).fill(1) }],
  });
  assert.equal(stale, false);
  for (const table of ['document_versions', 'document_files', 'chunks', 'ingestion_jobs']) {
    const key = table === 'document_versions' ? 'id' : 'version_id';
    const older = await admin.query(`
      SELECT count(*)::int AS count FROM virallens.${table}
      WHERE user_id = $1 AND ${key} = ANY($2)
    `, [owner.id, [original.versionId, pending.replacement.versionId]]);
    assert.equal(older.rows[0].count, 0, `retired ${table} should be purged`);
  }
});

async function seedUnfinishedVersion(admin, userId, bytes, status, existingDocumentId) {
  const documentId = existingDocumentId ?? randomUUID();
  const versionId = randomUUID();
  const id = randomUUID();
  const token = status === 'processing' ? randomUUID() : null;
  const attempt = token ? 1 : 0;

  await withTransaction(admin, async (client) => {
    if (!existingDocumentId) {
      await client.query('INSERT INTO virallens.documents (id, user_id, title) VALUES ($1, $2, $3)',
        [documentId, userId, `Synthetic ${status}.pdf`]);
    }
    await client.query(`
      INSERT INTO virallens.document_versions (id, user_id, document_id, version_number, sha256, status)
      VALUES ($1, $2, $3, $4, $5, $6)
    `, [versionId, userId, documentId, existingDocumentId ? 2 : 1,
      createHash('sha256').update(bytes).digest('hex'), status]);
    await client.query('INSERT INTO virallens.document_files (version_id, user_id, bytes) VALUES ($1, $2, $3)',
      [versionId, userId, bytes]);
    await client.query(`
      INSERT INTO virallens.ingestion_jobs
        (id, user_id, version_id, status, attempts, claim_token, lease_expires_at, available_at)
      VALUES ($1, $2, $3, $4, $5, $6,
        CASE WHEN $6::uuid IS NULL THEN NULL ELSE now() + interval '4 minutes' END, now() + interval '1 hour')
    `, [id, userId, versionId, status, attempt, token]);
  });
  return { documentId, job: { id, userId, versionId, token, attempt } };
}

function removeDocument(user, documentId, requestOrigin = origin) {
  const headers = { Origin: requestOrigin };
  if (user) headers.Cookie = user.cookie;
  return api(`documents/${documentId}`, { method: 'DELETE', headers });
}

async function assertDocumentGone(admin, user, documentId, versionIds) {
  const { rows: [counts] } = await admin.query(`
    SELECT
      (SELECT count(*)::int FROM virallens.documents WHERE user_id = $1 AND id = $2) AS documents,
      (SELECT count(*)::int FROM virallens.document_versions WHERE user_id = $1 AND document_id = $2) AS versions,
      (SELECT count(*)::int FROM virallens.document_files WHERE user_id = $1 AND version_id = ANY($3::uuid[])) AS originals,
      (SELECT count(*)::int FROM virallens.chunks WHERE user_id = $1 AND version_id = ANY($3::uuid[])) AS chunks,
      (SELECT count(*)::int FROM virallens.ingestion_jobs WHERE user_id = $1 AND version_id = ANY($3::uuid[])) AS jobs
  `, [user.id, documentId, versionIds]);
  assert.deepEqual(counts, { documents: 0, versions: 0, originals: 0, chunks: 0, jobs: 0 });
  assert.equal(await listDocument(user, documentId), undefined);
  for (const versionId of versionIds) {
    const response = await api(`documents/${documentId}/versions/${versionId}/file`, { headers: { Cookie: user.cookie } });
    assert.equal(response.status, 404);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
  }
}

test('deletes ready, queued, and processing PDFs without returning or restoring their evidence', async (t) => {
  const admin = poolFrom('TEST_DATABASE_ADMIN_URL');
  const runtime = poolFrom('TEST_DATABASE_URL');
  const worker = poolFrom('TEST_WORKER_DATABASE_URL');
  const emails = [`delete-${randomUUID()}@example.test`, `delete-other-${randomUUID()}@example.test`];
  t.after(async () => {
    try {
      await admin.query('DELETE FROM virallens.accounts WHERE email = ANY($1)', [emails]);
    } finally {
      await Promise.all([admin.end(), runtime.end(), worker.end()]);
    }
  });
  const owner = await signUp(emails[0]);
  const other = await signUp(emails[1]);
  const quote = 'The Red Fern observatory gate access code is 9274.';
  const question = 'What is the Red Fern observatory gate access code?';
  const visible = await upload(owner, createPdf([quote]), 'Red Fern.pdf');
  const unrelated = await upload(owner, createPdf(['The sourdough starter takes six hours to rise.']), 'Bread.pdf');
  await Promise.all([waitForStatus(owner, visible.id, 'ready'), waitForStatus(owner, unrelated.id, 'ready')]);

  const bytes = createPdf(['Reserved replacement content.']);
  const pending = await seedUnfinishedVersion(admin, owner.id, bytes, 'queued', visible.id);
  assert.equal((await listDocument(owner, visible.id)).replacement.status, 'queued');
  assert.equal((await removeDocument(undefined, visible.id)).status, 401);
  assert.equal((await removeDocument(other, visible.id)).status, 404);
  assert.equal((await removeDocument(owner, visible.id, 'https://untrusted.example')).status, 403);
  assert.equal((await removeDocument(owner, 'invalid')).status, 404);

  const { rows: [source] } = await admin.query(
    'SELECT embedding::text FROM virallens.chunks WHERE user_id = $1 AND version_id = $2', [owner.id, visible.versionId],
  );
  const embed = async () => JSON.parse(source.embedding);
  const search = createChatService(runtime, { embed, generate: async (_question, evidence) => extractAnswer(evidence) });
  const before = await search(owner.id, { question });
  assert.equal(before.answer.segments[0].text, quote);
  const inFlight = createChatService(runtime, {
    embed,
    generate: async (_question, evidence) => {
      assert.equal(evidence[0].quote, quote);
      const response = await removeDocument(owner, visible.id);
      assert.equal(response.status, 204);
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      return extractAnswer(evidence);
    },
  });
  const staleAnswer = await inFlight(owner.id, { question, documentId: visible.id });
  assert.deepEqual(staleAnswer.answer, { status: 'not_found', reason: 'source_changed', segments: [] });
  await assertDocumentGone(admin, owner, visible.id, [visible.versionId, pending.job.versionId]);
  assert.equal((await search(owner.id, { question })).answer.status, 'not_found');
  assert.equal((await search(owner.id, { question, documentId: visible.id })).httpStatus, 404);
  assert.equal((await removeDocument(owner, visible.id)).status, 404);

  const queued = await seedUnfinishedVersion(admin, owner.id, bytes, 'queued');
  assert.equal((await listDocument(owner, queued.documentId)).status, 'queued');
  assert.equal((await removeDocument(owner, queued.documentId)).status, 204);
  await assertDocumentGone(admin, owner, queued.documentId, [queued.job.versionId]);

  const processing = await seedUnfinishedVersion(admin, owner.id, bytes, 'processing');
  assert.equal((await listDocument(owner, processing.documentId)).status, 'processing');
  assert.deepEqual(await loadOriginal(worker, processing.job), bytes);
  assert.equal((await removeDocument(owner, processing.documentId)).status, 204);
  await assertDocumentGone(admin, owner, processing.documentId, [processing.job.versionId]);
  const published = await publishResult(worker, processing.job, {
    ok: true, report: { pageCount: 1 }, chunks: [{ pageNumber: 1, content: quote, embedding: await embed() }],
  });
  assert.equal(published, false);
  await assertDocumentGone(admin, owner, processing.documentId, [processing.job.versionId]);
  assert.equal((await listDocument(owner, unrelated.id)).status, 'ready');
});
