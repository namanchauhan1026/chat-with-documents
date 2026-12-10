export interface ParseReport {
  pageCount?: number;
  pagesWithoutText?: number[];
  errorCode?: string;
}

export interface IndexedChunk {
  pageNumber: number;
  content: string;
  embedding: number[];
}

export type PdfResult =
  | { ok: true; report: ParseReport; chunks: IndexedChunk[] }
  | { ok: false; report: ParseReport; retryable: boolean };

export const embeddingModel = 'Xenova/bge-small-en-v1.5';
