import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { Pool } from 'pg';
import { limitConcurrentUploads } from '../apps/api/src/documents/upload-capacity.ts';
import { setCurrentUser, withTransaction } from '../apps/api/src/database.ts';

const baseUrl = new URL(process.env.APP_URL ?? 'http://127.0.0.1:3000');
const origin = process.env.TEST_APP_ORIGIN ?? baseUrl.origin;
const maxPdfBytes = 25 * 1024 * 1024;

function createPdf() {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>',
  ];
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
  assert.ok(process.env[key], `Set ${key} to run document integration tests`);
  return new Pool({ connectionString: process.env[key], max: 1 });
}

function api(path, options = {}) {
  return fetch(new URL(`/api/${path}`, baseUrl), { ...options, signal: AbortSignal.timeout(15_000) });
}

async function signUp(email) {
  const response = await api('auth/signup', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: `Upload-${randomUUID()}` }),
  });
  assert.equal(response.status, 201);
  const { user } = await response.json();
  return { ...user, cookie: response.headers.get('set-cookie').split(';')[0] };
}

function upload(user, bytes, filename = 'sample.pdf', options = {}) {
  const body = new FormData();
  body.append('file', new Blob([bytes], { type: options.contentType ?? 'application/pdf' }), filename);
  if (options.extraField) body.append('userId', options.extraField);
  return api('documents', { method: 'POST', body, headers: { Origin: options.origin ?? origin, Cookie: user.cookie } });
}

function filePath({ id, versionId }) {
  return `documents/${id}/versions/${versionId}/file`;
}

test('PDF uploads queue ingestion and keep original files private', async (t) => {
  const admin = poolFrom('TEST_DATABASE_ADMIN_URL');
  const runtime = poolFrom('TEST_DATABASE_URL');
  const suffix = randomUUID();
  const emails = [`pdf-owner-${suffix}@example.test`, `pdf-other-${suffix}@example.test`];
  const pdf = createPdf();

  t.after(async () => {
    try {
      await admin.query('DELETE FROM virallens.accounts WHERE email = ANY($1)', [emails]);
    } finally {
      await Promise.all([admin.end(), runtime.end()]);
    }
  });

  const owner = await signUp(emails[0]);
  const other = await signUp(emails[1]);

  await t.test('requires a session and the correct origin for uploads', async () => {
    assert.equal((await api('documents')).status, 401);
    assert.equal((await api('documents', { method: 'POST' })).status, 401);
    assert.equal((await upload(owner, pdf, 'origin.pdf', { origin: 'https://example.invalid' })).status, 403);
  });

  const created = await upload(owner, pdf, 'Uploaded sample.pdf', { contentType: 'application/octet-stream' });
  assert.equal(created.status, 201);
  const { document } = await created.json();

  await t.test('creates a private document, version, original, and job together', async () => {
    assert.equal(document.title, 'Uploaded sample.pdf');
    assert.equal(document.versionNumber, 1);
    assert.equal(document.status, 'queued');
    assert.equal(document.parseReport, null);
    const { rows } = await admin.query(`
      SELECT d.user_id, v.sha256, v.is_active, j.status AS job_status, octet_length(f.bytes) AS size
      FROM virallens.documents AS d
      JOIN virallens.document_versions AS v ON v.document_id = d.id AND v.user_id = d.user_id
      JOIN virallens.document_files AS f ON f.version_id = v.id AND f.user_id = v.user_id
      JOIN virallens.ingestion_jobs AS j ON j.version_id = v.id AND j.user_id = v.user_id
      WHERE d.id = $1
    `, [document.id]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].user_id, owner.id);
    assert.equal(rows[0].sha256, createHash('sha256').update(pdf).digest('hex'));
    assert.equal(rows[0].is_active, false);
    assert.ok(['queued', 'processing', 'failed'].includes(rows[0].job_status));
    assert.equal(rows[0].size, pdf.length);
    const listing = await api('documents', { headers: { Cookie: owner.cookie } });
    assert.deepEqual((await listing.json()).documents.map(({ id, versionId, title }) => ({ id, versionId, title })), [
      { id: document.id, versionId: document.versionId, title: document.title },
    ]);
  });

  await t.test('returns the owner’s original as a private PDF download', async () => {
    const response = await api(filePath(document), { headers: { Cookie: owner.cookie } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.equal(response.headers.get('content-type'), 'application/pdf');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.match(response.headers.get('content-disposition'), /^attachment; filename="Uploaded sample\.pdf"$/);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), pdf);
  });

  await t.test('hides another account’s list and original, even with known IDs', async () => {
    const listing = await api('documents', { headers: { Cookie: other.cookie } });
    assert.deepEqual(await listing.json(), { documents: [] });
    const forbidden = await api(filePath(document), { headers: { Cookie: other.cookie } });
    assert.equal(forbidden.status, 404);
    assert.deepEqual(await forbidden.json(), { error: 'not_found' });
    assert.equal((await api(filePath(document))).status, 401);
    assert.equal((await api(filePath({ ...document, versionId: randomUUID() }), {
      headers: { Cookie: owner.cookie },
    })).status, 404);

    assert.equal((await runtime.query('SELECT id FROM virallens.documents')).rowCount, 0);
    await withTransaction(runtime, async (client) => {
      await setCurrentUser(client, other.id);
      assert.equal((await client.query('SELECT version_id FROM virallens.document_files')).rowCount, 0);
    });
    await assert.rejects(withTransaction(runtime, async (client) => {
      await setCurrentUser(client, other.id);
      await client.query(`
        INSERT INTO virallens.document_versions (user_id, document_id, version_number, sha256)
        VALUES ($1, $2, 1, $3)
      `, [other.id, document.id, '0'.repeat(64)]);
    }), { code: '23503' });
  });

  await t.test('rejects mismatched uploads and the next byte over the limit without creating rows', async () => {
    const disguised = await upload(owner, 'this is text', 'renamed.pdf');
    assert.equal(disguised.status, 415);
    assert.deepEqual(await disguised.json(), { error: 'invalid_pdf' });
    const forged = await upload(owner, pdf, 'extra-field.pdf', { extraField: other.id });
    assert.equal(forged.status, 400);
    const tooBig = Buffer.alloc(maxPdfBytes + 1, 32);
    pdf.copy(tooBig);
    const oversized = await upload(owner, tooBig, 'oversized.pdf');
    assert.equal(oversized.status, 413);
    assert.deepEqual(await oversized.json(), { error: 'file_too_large' });
    const listing = await api('documents', { headers: { Cookie: owner.cookie } });
    assert.deepEqual((await listing.json()).documents.map(({ id }) => id), [document.id]);
  });

  await t.test('accepts the exact limit and rate-limits by account', async () => {
    const boundary = Buffer.alloc(maxPdfBytes, 32);
    pdf.copy(boundary);
    const response = await upload(owner, boundary, 'exact-limit.pdf');
    assert.equal(response.status, 201);
    await response.json();

    let limited = false;
    for (let attempt = 0; attempt < 9 && !limited; attempt++) {
      const result = await upload(owner, 'invalid PDF');
      limited = result.status === 429;
      assert.equal(result.status, limited ? 429 : 415);
    }
    assert.ok(limited);
    assert.equal((await upload(other, pdf)).status, 201);
  });
});

test('upload admission releases one slot on completion or disconnect', () => {
  const admit = limitConcurrentUploads(2);
  function attempt() {
    const response = Object.assign(new EventEmitter(), {
      headers: new Map(),
      set(key, value) { this.headers.set(key, value); return this; },
      status(code) { this.code = code; return this; },
      json(payload) { this.payload = payload; },
    });
    admit({}, response, () => { response.admitted = true; });
    return response;
  }
  const first = attempt();
  const second = attempt();
  assert.equal(first.admitted, true);
  assert.equal(second.admitted, true);
  const denied = attempt();
  assert.equal(denied.code, 503);
  assert.equal(denied.headers.get('Retry-After'), '5');
  assert.deepEqual(denied.payload, { error: 'uploads_busy' });
  first.emit('finish');
  first.emit('close');
  const third = attempt();
  assert.equal(third.admitted, true);
  assert.equal(attempt().code, 503);
  second.emit('close');
  assert.equal(attempt().admitted, true);
});
