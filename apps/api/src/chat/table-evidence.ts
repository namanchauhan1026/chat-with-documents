import { normalizeQuote } from './chat.evidence.ts';
import type { Evidence } from './chat.evidence.ts';
import type { RetrievedChunk } from './chat.model.ts';

export const explicitUnit = /\s*\(([%$€£µ°\p{L}][\p{L}\dµ°%/²³-]*)\)\s*$/u;
const plainNumber = /^[+-]?\s*\d[\d.,]*$/;

function phrase(text: string) {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(' ');
}

function containsPhrase(question: string, label: string) {
  return label.length > 0 && question.includes(` ${label} `);
}

export function cellAnswer(value: string, unit?: string) {
  if (!unit || !plainNumber.test(value)) return value;
  return /^[$€£]$/.test(unit) ? unit + value : `${value} ${unit}`;
}

export function selectTableEvidence(question: string, chunks: RetrievedChunk[]): Evidence[] {
  const query = ` ${phrase(question)} `;
  const matches: { row: string; column: string; source: Evidence }[] = [];
  for (const { tableData, chunkId, documentId, title, versionId, versionNumber, pageNumber } of chunks) {
    if (!tableData) continue;
    const { headers, rows } = tableData;
    for (const row of rows) {
      const rowName = phrase(row[0]);
      if (!containsPhrase(query, rowName)) continue;
      const queryOutsideRow = query.replace(` ${rowName} `, ' ');
      for (let index = 1; index < headers.length; index++) {
        const label = headers[index];
        const column = phrase(label.replace(explicitUnit, ''));
        if (!containsPhrase(queryOutsideRow, column) || !row[index]) continue;
        const answer = normalizeQuote(cellAnswer(row[index], label.match(explicitUnit)?.[1]));
        matches.push({
          row: rowName,
          column,
          source: { chunkId, documentId, title, versionId, versionNumber, pageNumber,
            quote: normalizeQuote(row.join(' ')), terms: '',
            table: { answer, headers, cells: row } },
        });
      }
    }
  }

  // Prefer a longer label only when it contains the shorter match, such as North Ridge over North.
  const specific = matches.filter((match) => !matches.some((other) =>
    (other.column === match.column && other.row !== match.row && containsPhrase(` ${other.row} `, match.row)) ||
    (other.row === match.row && other.column !== match.column && containsPhrase(` ${other.column} `, match.column)),
  ));
  const first = specific[0];
  if (!first || specific.some(({ row, column }) => row !== first.row || column !== first.column)) return [];
  const conflict = specific.find(({ source }) => source.table?.answer !== first.source.table?.answer);
  return conflict ? [first.source, conflict.source] : [first.source];
}
