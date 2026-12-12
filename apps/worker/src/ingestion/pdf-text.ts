import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { readPageLayout, splitTable } from './page-layout.ts';
import { readTaggedTables, readTextRuns } from './tagged-tables.ts';
import type { ParseReport, TableData } from './types.ts';

const maxPages = 300;
const maxCharacters = 1_000_000;
const maxChunks = 1_200;
const chunkSize = 1_000;

interface TextChunk {
  pageNumber: number;
  content: string;
  table?: TableData;
}

export class PdfError extends Error {
  report: ParseReport;

  constructor(errorCode: string, report: ParseReport = {}) {
    super(errorCode);
    this.report = { ...report, errorCode };
  }
}

function splitParagraphs(text: string) {
  const chunks: string[] = [];
  for (const paragraph of text.split(/\n\s*\n/)) {
    let remaining = paragraph.replace(/\s+/g, ' ').trim();
    while (remaining.length > chunkSize) {
      const lastSpace = remaining.lastIndexOf(' ', chunkSize);
      let end = lastSpace > chunkSize / 2 ? lastSpace : chunkSize;
      // Keep a UTF-16 surrogate pair together when chopping a word at the limit.
      if (/[\uD800-\uDBFF]/.test(remaining[end - 1])) end--;
      chunks.push(remaining.slice(0, end));
      remaining = remaining.slice(end).trimStart();
    }
    if (remaining) chunks.push(remaining);
  }
  return chunks;
}

export async function extractPdfText(bytes: Uint8Array) {
  const task = getDocument({
    data: new Uint8Array(bytes),
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
  });
  try {
    const pdf = await task.promise;
    const { info } = await pdf.getMetadata();
    if (info && typeof info === 'object' && 'EncryptFilterName' in info && info.EncryptFilterName) {
      throw new PdfError('encrypted_pdf');
    }

    const report: ParseReport = { pageCount: pdf.numPages, pagesWithoutText: [] };
    if (pdf.numPages > maxPages) throw new PdfError('too_many_pages', report);

    const chunks: TextChunk[] = [];
    let characters = 0;
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent({ includeMarkedContent: true });
      const text = readTextRuns(content.items);
      characters += text.characters;
      if (characters > maxCharacters) throw new PdfError('extraction_limit', report);
      const tree = text.marked.size ? await page.getStructTree().catch(() => null) : null;
      const tagged = readTaggedTables(tree, text.marked);
      const { blocks, uncertainTable } = readPageLayout(text.runs.filter((run) =>
        !tagged.consumed.has(run) && !tagged.notes.has(run)), chunkSize);
      const notes = readPageLayout([...tagged.notes], chunkSize, false);
      blocks.push(...notes.blocks);
      let uncertain = uncertainTable || tagged.uncertain;
      for (const { table, y } of tagged.tables) {
        const result = splitTable(table, y, chunkSize);
        blocks.push(...result.blocks);
        uncertain ||= result.skipped;
      }
      blocks.sort((a, b) => b.y - a.y);
      if (!text.runs.length) report.pagesWithoutText?.push(pageNumber);
      if (uncertain) (report.pagesWithUncertainTables ??= []).push(pageNumber);
      for (const block of blocks) {
        if ('table' in block) {
          const { headers, rows } = block.table;
          const content = [headers, ...rows].map((row) => row.join(' ')).join('\n');
          chunks.push({ pageNumber, content, table: block.table });
        } else {
          for (const content of splitParagraphs(block.text)) chunks.push({ pageNumber, content });
        }
        if (chunks.length > maxChunks) throw new PdfError('extraction_limit', report);
      }
      page.cleanup();
    }

    if (!chunks.length) throw new PdfError(report.pagesWithUncertainTables ? 'uncertain_table_layout' : 'textless_pdf', report);
    return { chunks, report };
  } catch (error) {
    if (error instanceof PdfError) throw error;
    const encrypted = error instanceof Error && error.name === 'PasswordException';
    throw new PdfError(encrypted ? 'encrypted_pdf' : 'invalid_pdf');
  } finally {
    await task.destroy();
  }
}
