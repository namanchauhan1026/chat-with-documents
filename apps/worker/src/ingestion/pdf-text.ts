import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { ParseReport } from './types.ts';

const maxPages = 300;
const maxCharacters = 1_000_000;
const maxChunks = 1_200;
const chunkSize = 1_000;

interface TextChunk {
  pageNumber: number;
  content: string;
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

    const report = { pageCount: pdf.numPages, pagesWithoutText: [] as number[] };
    if (pdf.numPages > maxPages) throw new PdfError('too_many_pages', report);

    const chunks: TextChunk[] = [];
    let characters = 0;
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      const { items } = await page.getTextContent();
      const fragments: string[] = [];
      let previousY: number | undefined;

      for (const item of items) {
        if (!('str' in item)) continue;
        const y = item.transform[5];
        const fragment = item.str.replaceAll('\0', '');
        characters += fragment.length;
        if (characters > maxCharacters) throw new PdfError('extraction_limit', report);
        if (previousY !== undefined && Math.abs(previousY - y) > Math.max(2, item.height) * 1.7) {
          fragments.push('\n\n');
        }
        fragments.push(fragment, item.hasEOL ? '\n' : ' ');
        previousY = y;
      }

      const paragraphs = splitParagraphs(fragments.join(''));
      if (!paragraphs.length) report.pagesWithoutText.push(pageNumber);
      for (const content of paragraphs) {
        chunks.push({ pageNumber, content });
        if (chunks.length > maxChunks) throw new PdfError('extraction_limit', report);
      }
      page.cleanup();
    }

    if (!chunks.length) throw new PdfError('textless_pdf', report);
    return { chunks, report };
  } catch (error) {
    if (error instanceof PdfError) throw error;
    const encrypted = error instanceof Error && error.name === 'PasswordException';
    throw new PdfError(encrypted ? 'encrypted_pdf' : 'invalid_pdf');
  } finally {
    await task.destroy();
  }
}
