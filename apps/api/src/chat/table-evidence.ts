import { normalizeQuote } from './chat.evidence.ts';
import type { Evidence } from './chat.evidence.ts';
import type { RetrievedChunk } from './chat.model.ts';

export const explicitUnit = /\s*\(([%$€£µ°\p{L}][\p{L}\dµ°%/²³-]*)\)\s*$/u;
const plainNumber = /^(?:[<>≤≥]\s*)?[+−-]?\s*\d[\d.,]*$/;
const fiscalYear = /\b(?:FY\s*)?(20\d{2})\s*[-–—/]\s*(?:20)?(\d{2})\b/gi;

export function normalizeFiscalYears(text: string) {
  return text.replace(fiscalYear, '$1 $2');
}

function phrase(text: string) {
  return (normalizeFiscalYears(text).toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(' ');
}

function containsPhrase(question: string, label: string) {
  return label.length > 0 && question.includes(` ${label} `);
}

export function normalizeTableQuestion(question: string) {
  return question.replace(/\b(?:kilograms?|kgs?)\s*(?:per|\/)\s*(?:hours?|h)\b/gi, 'kg/h');
}

export function cellAnswer(value: string, unit?: string) {
  if (!unit || !plainNumber.test(value)) return value;
  return /^[$€£]$/.test(unit) ? unit + value : `${value} ${unit}`;
}

export function tableUnit(headers: string[], row: string[], index: number) {
  const units = headers.findIndex((header) => /^(?:please specify )?units?(?: of measure(?:ment)?)?$/i.test(header));
  const label = row[tableLabelIndex(headers)];
  return headers[index].match(explicitUnit)?.[1] ??
    (units >= 0 && units !== index && /\p{L}|%/u.test(row[units]) ? row[units] : undefined) ??
    label.match(/\(in ([\p{L}]+)\)\s*$/iu)?.[1];
}

function tableLabelIndex(headers: string[]) {
  return /^(?:s(?:r|erial)?\.?\s*no\.?|#)$/i.test(headers[0]) ? 1 : 0;
}

function matchingRowLabel(query: string, label: string) {
  const shorter = label.replace(/\s*\([^()]*\)\s*$/, '');
  const abbreviation = label.match(/\(([A-Z][A-Za-z0-9.]{1,10})\)\s*$/)?.[1];
  return [label, shorter, abbreviation].filter((name) => name !== undefined)
    .map(phrase).find((name) => containsPhrase(query, name));
}

export function tableRowMatches(question: string, headers: string[], row: string[]) {
  return Boolean(matchingRowLabel(` ${phrase(question)} `, row[tableLabelIndex(headers)]));
}

export function selectTableEvidence(question: string, chunks: RetrievedChunk[]): Evidence[] {
  const query = ` ${phrase(normalizeTableQuestion(question))} `;
  const matches: { row: string; column: string; source: Evidence }[] = [];
  for (const { tableData, chunkId, documentId, title, versionId, versionNumber, pageNumber } of chunks) {
    if (!tableData) continue;
    const { headers, rows } = tableData;
    const labelIndex = tableLabelIndex(headers);
    for (const row of rows) {
      const rowName = matchingRowLabel(query, row[labelIndex]);
      if (!rowName) continue;
      const queryOutsideRow = query.replace(` ${rowName} `, ' ');
      for (let index = labelIndex + 1; index < headers.length; index++) {
        const label = headers[index];
        const column = phrase(label.replace(explicitUnit, ''));
        const year = label.match(fiscalYear);
        const unit = tableUnit(headers, row, index);
        const matchesColumn = containsPhrase(queryOutsideRow, column) ||
          Boolean(year?.length === 1 && containsPhrase(queryOutsideRow, phrase(year[0]))) ||
          Boolean(label.match(explicitUnit) && unit && containsPhrase(queryOutsideRow, phrase(unit)));
        if (!matchesColumn || !row[index]) continue;
        const answer = normalizeQuote(cellAnswer(row[index], unit));
        matches.push({
          row: phrase(row[labelIndex]),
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
