import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { Pool } from 'pg';
import { publishResult } from '../apps/worker/src/ingestion/jobs.model.ts';

const baseUrl = new URL(process.env.APP_URL ?? 'http://127.0.0.1:3000');
const origin = process.env.TEST_APP_ORIGIN ?? baseUrl.origin;

function createPdf(pages) {
  const kids = pages.map((_text, index) => `${4 + index * 2} 0 R`).join(' ');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  for (let index = 0; index < pages.length; index++) {
    const stream = pages[index] ? `BT /F1 12 Tf 36 720 Td (${pages[index]}) Tj ET\n` : '';
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792]
      /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + index * 2} 0 R >>`);
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}endstream`);
  }
  let source = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = source.length;
    source += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = source.length;
  source += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) source += `${String(offset).padStart(10, '0')} 00000 n \n`;
  source += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(source);
}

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

async function upload(user, bytes, title) {
  const body = new FormData();
  body.append('file', new Blob([bytes], { type: 'application/pdf' }), title);
  const response = await api('documents', {
    method: 'POST', body, headers: { Origin: origin, Cookie: user.cookie },
  });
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
