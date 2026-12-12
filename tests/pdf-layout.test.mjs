import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { extractPdfText } from '../apps/worker/src/ingestion/pdf-text.ts';
import { selectTableEvidence } from '../apps/api/src/chat/table-evidence.ts';
import { extractAnswer, verifyAnswer } from '../apps/api/src/chat/chat.evidence.ts';
import { createPdf, createTaggedTablePdf } from './fixtures/pdf.mjs';
import { equipmentReport, equipmentTable } from './fixtures/tables.mjs';

test('keeps paired rows and headers across chunks, skips uncertain rows, and preserves exact page numbering', async () => {
  const { report, chunks } = await extractPdfText(createPdf(equipmentReport()));
  assert.deepEqual(report, { pageCount: 36, pagesWithoutText: [1], pagesWithUncertainTables: [36] });
  const clean = chunks.filter(({ pageNumber, table }) => pageNumber === 2 && table);
  assert.deepEqual(clean[0].table, {
    headers: ['Machine', 'Throughput (kg/h)', 'Pressure (bar)'],
    rows: [['Dryer A', '42', '8'], ['Dryer B', '55', '8']],
  });
  const split = chunks.filter(({ pageNumber, table }) => pageNumber === 3 && table);
  assert.deepEqual(split.map(({ table }) => table.rows.length), [6, 2]);
  assert.ok(split.every(({ table }) => table.headers[1] === 'Throughput (kg/h)'));
  const wrapped = chunks.find(({ pageNumber, table }) => pageNumber === 35 && table);
  assert.deepEqual(wrapped.table.rows, [['Powder Mixer', '42', '8'], ['Blender C', '55', '8']]);
  assert.ok(chunks.some(({ pageNumber, content }) => pageNumber === 36 && content === 'Equipment performance report.'));
  assert.ok(chunks.every(({ content }) => !content.includes('Prototype')));
});

test('verifies the named column and row, including units when values repeat', async () => {
  const { chunks } = await extractPdfText(createPdf([equipmentTable(['Powder Mixer', 'Blender C'], { wrapFirst: true })]));
  const [chunk] = chunks.filter(({ table }) => table);
  const candidate = {
    chunkId: randomUUID(), documentId: randomUUID(), title: 'Equipment',
    versionId: randomUUID(), versionNumber: 1, pageNumber: 1,
    content: chunk.content, similarity: 0.8, tableData: chunk.table,
  };
  for (const [question, value] of [
    ['What is the throughput for Powder Mixer?', '42 kg/h'],
    ['What is the pressure for Blender C?', '8 bar'],
  ]) {
    const evidence = selectTableEvidence(question, [candidate]);
    assert.equal(evidence.length, 1);
    const draft = extractAnswer(evidence);
    assert.equal(verifyAnswer(draft, evidence).segments[0]?.text, value);
    draft.segments[0].text = '55 bar';
    assert.equal(verifyAnswer(draft, evidence).status, 'not_found');
  }
  assert.deepEqual(selectTableEvidence('Tell me about Pressure Station.', [{
    ...candidate, tableData: { ...candidate.tableData, rows: [['Pressure Station', '42', '8']] },
  }]), []);
  assert.deepEqual(selectTableEvidence('What is the throughput?', [candidate]), []);
  assert.deepEqual(selectTableEvidence('What is the throughput or pressure for Powder Mixer?', [candidate]), []);
});

test('uses PDF tags for wrapped year headers, linked cells and bounded values', async () => {
  const { report, chunks } = await extractPdfText(createTaggedTablePdf(
    ['Metric', 'Please specify unit', 'FY 2025-26\nCurrent year', 'FY 2024-25\nPrevious year'],
    [['Sulfur oxides (SOx)', 'mg/m3', '7.67', '7.46'], ['Volatile organic\ncompounds (VOC)', 'mg/m3', '<4.2', '<5.1']],
  ));
  assert.deepEqual(report, { pageCount: 1, pagesWithoutText: [] });
  assert.equal(chunks.length, 1);
  const [chunk] = chunks;
  assert.deepEqual(chunk.table, {
    headers: ['Metric', 'Please specify unit', 'FY 2025-26 Current year', 'FY 2024-25 Previous year'],
    rows: [['Sulfur oxides (SOx)', 'mg/m3', '7.67', '7.46'], ['Volatile organic compounds (VOC)', 'mg/m3', '<4.2', '<5.1']],
  });
  const candidate = {
    chunkId: randomUUID(), documentId: randomUUID(), title: 'Emissions report',
    versionId: randomUUID(), versionNumber: 1, pageNumber: 1,
    content: chunk.content, similarity: 0.8, tableData: chunk.table,
  };
  for (const [question, expected] of [
    ['What was SOx in FY2025–26?', '7.67 mg/m3'],
    ['What was sulfur oxides in FY 2024–2025?', '7.46 mg/m3'],
    ['What was VOC in 2025-26?', '<4.2 mg/m3'],
  ]) {
    const evidence = selectTableEvidence(question, [candidate]);
    assert.equal(evidence.length, 1);
    const answer = verifyAnswer(extractAnswer(evidence), evidence);
    assert.equal(answer.segments[0].text, expected);
    assert.equal(answer.segments[0].citations[0].pageNumber, 1);
  }
  assert.deepEqual(selectTableEvidence('What was VOC in FY 2023-24?', [candidate]), []);
});
