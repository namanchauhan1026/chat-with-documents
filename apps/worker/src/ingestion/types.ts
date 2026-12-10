export interface ParseReport {
  pageCount?: number;
  pagesWithoutText?: number[];
  pagesWithUncertainTables?: number[];
  errorCode?: string;
}

export interface TableData {
  headers: string[];
  rows: string[][];
}

export interface IndexedChunk {
  pageNumber: number;
  content: string;
  embedding: number[];
  table?: TableData;
}

export type PdfResult =
  | { ok: true; report: ParseReport; chunks: IndexedChunk[] }
  | { ok: false; report: ParseReport; retryable: boolean };
