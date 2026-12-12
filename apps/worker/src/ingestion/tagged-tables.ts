import type { StructTreeNode, TextContent } from 'pdfjs-dist/types/src/display/api.js';
import type { TextRun } from './page-layout.ts';
import type { TableData } from './types.ts';

type Structure = StructTreeNode['children'][number];

export function readTextRuns(items: TextContent['items']) {
  const runs: TextRun[] = [];
  const marked = new Map<string, TextRun[]>();
  const markedStack: (string | undefined)[] = [];
  let activeId: string | undefined;
  let characters = 0;
  for (const item of items) {
    if (!('str' in item)) {
      if (item.type === 'endMarkedContent') {
        activeId = markedStack.pop();
      } else {
        markedStack.push(activeId);
        activeId = item.id || activeId;
      }
      continue;
    }
    characters += item.str.length;
    const text = item.str.replaceAll('\0', '').trim();
    if (!text) continue;
    const run = { text, x: item.transform[4], y: item.transform[5], width: item.width, height: item.height,
      spaceBefore: /^\s/.test(item.str), spaceAfter: /\s$/.test(item.str) };
    runs.push(run);
    if (activeId) {
      const group = marked.get(activeId) ?? [];
      group.push(run);
      marked.set(activeId, group);
    }
  }
  return { runs, marked, characters };
}

function cellRuns(node: Structure, marked: Map<string, TextRun[]>, includeReferences = false): TextRun[] {
  if (!('role' in node)) return node.type === 'content' ? marked.get(node.id) ?? [] : [];
  // Word nests a footnote and its superscript under the same link.
  if (node.role === 'Note' || (!includeReferences && node.role === 'Link' && node.children.some((child) =>
    'role' in child && child.role === 'Note'))) return [];
  return node.children.flatMap((child) => cellRuns(child, marked, includeReferences));
}

function cellText(runs: TextRun[]) {
  let text = '';
  let previous: TextRun | undefined;
  for (const run of runs) {
    if (previous && (run.spaceBefore || previous.spaceAfter || Math.abs(run.y - previous.y) > 2 ||
        run.x - previous.x - previous.width > run.height * 0.08)) text += ' ';
    text += run.text;
    previous = run;
  }
  return text.replace(/\s+/g, ' ').replace(/^[\s,]+|[\s,]+$/g, '');
}

function readCell(node: StructTreeNode, marked: Map<string, TextRun[]>, heading: boolean) {
  const runs = cellRuns(node, marked);
  const content = runs.filter((run, index) => {
    const neighbor = runs[index - 1];
    // Some yearly headings have a raised footnote marker without a Note tag.
    return !heading || !neighbor || !/\b(?:FY\s*)?20\d{2}[-–]\d{2}$/i.test(neighbor.text) ||
      !/^\d+(?:\s*,\s*\d+)*$/.test(run.text) || run.height >= neighbor.height * 0.8 || run.y <= neighbor.y + 1;
  });
  return { value: cellText(content), runs: cellRuns(node, marked, true), columnSpan: node.colSpan ?? 1 };
}

function tableRows(node: StructTreeNode): { node: StructTreeNode; heading: boolean }[] {
  return node.children.flatMap((child) => {
    if (!('role' in child)) return [];
    if (child.role === 'TR') return [{ node: child, heading: node.role === 'THead' }];
    return ['THead', 'TBody', 'TFoot'].includes(child.role) ? tableRows(child) : [];
  });
}

export function readTaggedTables(tree: StructTreeNode | null, marked: Map<string, TextRun[]>) {
  const tables: { table: TableData; y: number }[] = [];
  const consumed = new Set<TextRun>();
  const notes = new Set<TextRun>();
  let uncertain = false;

  function noteText(node: Structure) {
    if (!('role' in node)) return;
    if (node.role === 'Note') {
      for (const child of node.children) for (const run of cellRuns(child, marked)) notes.add(run);
    } else {
      node.children.forEach(noteText);
    }
  }

  function visit(node: Structure) {
    if (!('role' in node)) return;
    if (node.role !== 'Table') {
      node.children.forEach(visit);
      return;
    }

    const visibleRows = tableRows(node).map(({ node: row, heading }) => {
      const cells = row.children.filter((cell): cell is StructTreeNode =>
        'role' in cell && (cell.role === 'TH' || cell.role === 'TD'));
      const headerCells = cells.every((cell) => cell.role === 'TH' && cell.scope !== 'Row');
      const text = cells.map((cell) => readCell(cell, marked, heading || headerCells));
      return { values: text.map((cell) => cell.value), runs: text.flatMap((cell) => cell.runs), heading,
        headerCells, text,
        spansRows: cells.some((cell) => (cell.rowSpan ?? 1) > 1),
        spansColumns: cells.some((cell) => (cell.colSpan ?? 1) > 1) };
    }).filter((row) => row.runs.length);

    const headingCount = visibleRows.findIndex((row) => !row.heading && !row.headerCells);
    if (headingCount < 1) {
      if (visibleRows.length) uncertain = true;
      return;
    }
    const heading = visibleRows.slice(0, headingCount);
    const body = visibleRows.slice(headingCount);
    const expanded = heading.map((row) => row.text.flatMap(({ value, columnSpan }) =>
      Number.isInteger(columnSpan) && columnSpan >= 1 && columnSpan <= 32 ? Array<string>(columnSpan).fill(value) : []));
    const width = expanded[0].length;
    if (width < 2 || width > 32 || heading.some((row) => row.spansRows) || expanded.some((row) => row.length !== width)) {
      uncertain = true;
      return;
    }
    const headers = expanded[0].map((_, index) => [...new Set(expanded.map((row) => row[index]).filter(Boolean))].join(' '));
    if (headers.some((label, index) => (index > 0 && !label) || label.length > 120) || new Set(headers).size !== width) {
      uncertain = true;
      return;
    }

    // Skip a body with a row span entirely. Its following rows can inherit a label from above.
    if (body.some((row) => row.spansRows)) {
      uncertain = true;
      return;
    }
    const rows = body.filter((row) => !row.heading && !row.spansColumns && row.values.length === width &&
      row.values[0] && row.values.slice(1).some(Boolean));
    if (body.some((row) => row.values.length !== 1 && !rows.includes(row))) uncertain = true;
    if (!rows.length) return;
    const tableRuns = [...heading, ...rows].flatMap((row) => row.runs);
    for (const run of tableRuns) consumed.add(run);
    const y = tableRuns.reduce((top, run) => Math.max(top, run.y), -Infinity);
    tables.push({ table: { headers, rows: rows.map((row) => row.values) }, y });
  }

  if (tree && marked.size) {
    visit(tree);
    noteText(tree);
  }
  return { tables, consumed, notes, uncertain };
}
