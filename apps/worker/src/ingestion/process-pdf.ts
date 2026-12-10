import { extractPdfText, PdfError } from './pdf-text.ts';
import type { PdfResult } from './types.ts';

async function processPdf(bytes: Uint8Array): Promise<PdfResult> {
  let extracted;
  try {
    extracted = await extractPdfText(bytes);
  } catch (error) {
    return {
      ok: false,
      report: error instanceof PdfError ? error.report : { errorCode: 'invalid_pdf' },
      retryable: false,
    };
  }

  process.send?.({ type: 'extracted' });
  try {
    const { embedPassages } = await import('@virallens/embeddings');
    const vectors = await embedPassages(extracted.chunks.map(({ content }) => content));
    return {
      ok: true,
      report: extracted.report,
      chunks: extracted.chunks.map((chunk, index) => ({ ...chunk, embedding: vectors[index] })),
    };
  } catch {
    return { ok: false, report: { ...extracted.report, errorCode: 'embedding_unavailable' }, retryable: true };
  }
}

process.once('message', async (bytes: Uint8Array) => {
  const result = await processPdf(bytes);
  process.send?.({ type: 'result', result }, () => process.disconnect());
});
