import type { TableData } from './types.ts';

export interface TextRun {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  spaceBefore?: boolean;
  spaceAfter?: boolean;
}

interface Line {
  y: number;
  height: number;
  cells: { text: string; x: number; end: number }[];
}

type PageBlock = { y: number } & ({ text: string } | { table: TableData });

const numberCell = /^(?:[<>≤≥]\s*)?[+−-]?\s*[$€£]?\s*\d[\d.,]*(?:\s*(?:%|[\p{L}µ°][\p{L}\dµ°/²³-]*))?$/u;
const rowLimit = 6;

function groupLines(runs: TextRun[]): Line[] {
  const lines: Line[] = [];
  const sorted = runs.sort((a, b) => b.y - a.y);
  for (let index = 0; index < sorted.length;) {
    const first = sorted[index];
    const baseline = Math.max(2, first.height * 0.25);
    let end = index + 1;
    while (end < sorted.length && first.y - sorted[end].y <= baseline) end++;
    const line: Line = { y: first.y, height: first.height, cells: [] };
    for (const run of sorted.slice(index, end).sort((a, b) => a.x - b.x)) {
      const last = line.cells.at(-1);
      const gap = last ? run.x - last.end : Infinity;
      if (last && gap <= Math.max(12, line.height * 1.3)) {
        const separator = gap > line.height * 0.08 ? ' ' : '';
        last.text += separator + run.text;
        last.end = Math.max(last.end, run.x + run.width);
      } else {
        line.cells.push({ text: run.text, x: run.x, end: run.x + run.width });
      }
    }
    lines.push(line);
    index = end;
  }
  return lines;
}

function inSameBlock(previous: Line, next: Line) {
  return previous.y - next.y <= Math.max(previous.height, next.height) * 2.5;
}

function hasNumericColumn(line: Line) {
  return line.cells.slice(1).some(({ text }) => numberCell.test(text));
}

function alignsWithHeader(header: Line, row: Line) {
  return row.cells.length === header.cells.length && row.cells.every(({ x, end }, index) => {
    const label = header.cells[index];
    const tolerance = Math.max(8, header.height);
    return Math.abs(x - label.x) <= tolerance ||
      (index > 0 && x >= label.x && Math.abs(end - label.end) <= tolerance);
  });
}

function isContinuation(header: Line, previous: Line, line: Line) {
  const cell = line.cells[0];
  return line.cells.length === 1 && Math.abs(cell.x - header.cells[0].x) <= header.height &&
    cell.end < header.cells[1].x && previous.y - line.y <= previous.height * 1.35;
}

function readTable(header: Line, body: Line[]) {
  if (header.cells.length < 2 || header.cells.some(({ text }) => numberCell.test(text))) return;
  const headers = header.cells.map(({ text }) => text);
  const rows: string[][] = [];
  let previous = header;
  for (const line of body) {
    if (alignsWithHeader(header, line) && line.cells.slice(1).every(({ text }) => numberCell.test(text))) {
      rows.push(line.cells.map(({ text }) => text));
      previous = line;
    } else if (rows.length && previous.cells.length > 1 && isContinuation(header, previous, line)) {
      rows[rows.length - 1][0] += ' ' + line.cells[0].text;
      previous = line;
    } else {
      return;
    }
  }
  // An isolated row is too easy to confuse with a price or another page annotation.
  if (rows.length < 2 || headers.some((label) => label.length > 120)) return;
  return { headers, rows };
}

export function readPageLayout(runs: TextRun[], chunkSize: number, detectTables = true) {
  const lines = groupLines(runs);
  const blocks: PageBlock[] = [];
  let uncertainTable = false;
  function addProse(line: Line, previous?: Line) {
    const text = line.cells.map((cell) => cell.text).join(' ');
    const last = blocks.at(-1);
    if (previous && last && 'text' in last) {
      last.text += (previous.y - line.y > Math.max(2, line.height) * 1.7 ? '\n\n' : ' ') + text;
    } else {
      blocks.push({ text, y: line.y });
    }
  }

  for (let index = 0; index < lines.length;) {
    const line = lines[index];
    const next = lines[index + 1];
    const startsTable = detectTables && line.cells.length > 1 &&
      (hasNumericColumn(line) || (next && inSameBlock(line, next) && hasNumericColumn(next)));
    if (!startsTable) {
      addProse(line, lines[index - 1]);
      index++;
      continue;
    }

    let end = index + 1;
    while (end < lines.length && inSameBlock(lines[end - 1], lines[end])) {
      if (lines[end].cells.length === 1 && !isContinuation(line, lines[end - 1], lines[end])) break;
      end++;
    }

    const table = readTable(line, lines.slice(index + 1, end));
    if (table) {
      const result = splitTable(table, line.y, chunkSize);
      blocks.push(...result.blocks);
      uncertainTable ||= result.skipped;
    } else {
      uncertainTable = true;
    }
    index = end;
  }

  return { blocks, uncertainTable, hasText: lines.length > 0 };
}

export function splitTable({ headers, rows }: TableData, y: number, chunkSize: number) {
  const blocks: PageBlock[] = [];
  const headerLength = headers.join(' ').length;
  let group: string[][] = [];
  let length = headerLength;
  let skipped = false;
  for (const row of rows) {
    const rowLength = row.join(' ').length + 1;
    if (headerLength + rowLength > chunkSize) {
      skipped = true;
      continue;
    }
    if (group.length === rowLimit || length + rowLength > chunkSize) {
      blocks.push({ table: { headers, rows: group }, y });
      group = [];
      length = headerLength;
    }
    group.push(row);
    length += rowLength;
  }
  if (group.length) blocks.push({ table: { headers, rows: group }, y });
  return { blocks, skipped };
}
