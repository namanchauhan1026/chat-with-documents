import type { RetrievedChunk } from './chat.model.ts';
import { draftSchema } from './chat.validators.ts';
import type { AnswerDraft } from './chat.validators.ts';

const minimumSimilarity = 0.55;
const sentences = new Intl.Segmenter('en', { granularity: 'sentence' });
const quantityPattern = /[$€£]\s*\d[\d.,]*|\b\d[\d.,]*\s*(?:days?|weeks?|months?|years?|hours?|percent|%)/i;
const stopWords = new Set(
  'a an and are as at be been by can could did do does for from had has have how i in is it its me more my of on or our please says should so tell that the their them these they this those to us was were what when where which who why will with would you your about can many'.split(' '),
);

export type Evidence = Omit<RetrievedChunk, 'content' | 'similarity' | 'tableData'> & {
  quote: string;
  terms: string;
  table?: { headers: string[]; cells: string[]; answer: string };
};

export interface Citation {
  chunkId: string;
  documentId: string;
  title: string;
  versionId: string;
  versionNumber: number;
  pageNumber: number;
  quote: string;
  url: string;
  table?: { headers: string[]; cells: string[] };
}

export interface Answer {
  status: 'answered' | 'partial' | 'not_found';
  reason?: 'insufficient_evidence' | 'possible_conflict' | 'invalid_evidence' | 'source_changed' | 'limited_coverage';
  message?: string;
  segments: { text: string; citations: Citation[]; format?: 'bullet'; label?: string }[];
}

export function normalizeQuote(text: string) {
  return text.replace(/\s+/gu, ' ').trim();
}

export function topicWords(text: string) {
  const words = text.toLowerCase().match(/[\p{L}][\p{L}\p{N}]*/gu) ?? [];
  return new Set(words
    .filter((word) => word.length > 1 && !stopWords.has(word))
    .map((word) => word.length > 4 ? word.replace(/ies$/, 'y').replace(/(?<!s)s$/, '') : word));
}

export function sourceSentences(chunk: RetrievedChunk): Evidence[] {
  const { content, tableData, chunkId, documentId, title, versionId, versionNumber, pageNumber } = chunk;
  if (tableData) return [];
  return Array.from(sentences.segment(content), ({ segment }) => normalizeQuote(segment))
    .filter((quote) => quote.length > 0 && quote.length <= 1_200)
    .map((quote) => ({ chunkId, documentId, title, versionId, versionNumber, pageNumber, quote, terms: '' }));
}

export function selectEvidence(topics: Set<string>, chunks: RetrievedChunk[]): Evidence[] {
  if (!topics.size) return [];

  const candidates: { source: Evidence; score: number }[] = [];
  const minimumMatches = topics.size === 1 ? 1 : topics.size < 6 ? 2 : 3;

  for (const chunk of chunks) {
    if (chunk.similarity < minimumSimilarity) continue;
    for (const source of sourceSentences(chunk)) {
      const words = topicWords(source.quote);
      const matched = [...topics].filter((topic) => words.has(topic));
      if (matched.length < minimumMatches) continue;
      candidates.push({
        source: { ...source, terms: matched.sort().join(' ') },
        score: matched.length + chunk.similarity,
      });
    }
  }

  const seen = new Set<string>();
  return candidates.sort((a, b) => b.score - a.score).flatMap(({ source }) => {
    const key = `${source.documentId}\n${source.quote}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return source;
  }).slice(0, 8);
}

function quantity(quote: string) {
  return quote.toLowerCase().match(quantityPattern)?.[0]
    .replace(/\s+/g, '');
}

export function comparisonText(quote: string) {
  return quote.toLowerCase().replace(quantityPattern, '[value]');
}

export function extractAnswer(evidence: Evidence[]): AnswerDraft {
  const primary = evidence[0];
  if (primary.table) {
    return {
      status: evidence.length > 1 ? 'conflicting' : 'answered',
      segments: evidence.map(({ chunkId, quote, table }) =>
        ({ text: table?.answer ?? quote, citations: [{ chunkId, quote }] })),
    };
  }
  const primaryQuantity = quantity(primary.quote);
  const competing = primaryQuantity && evidence.find((source) => {
    const value = quantity(source.quote);
    return source.documentId !== primary.documentId && source.terms === primary.terms
      && value && value !== primaryQuantity;
  });
  const sources = competing ? [primary, competing] : [primary];

  return {
    status: competing ? 'conflicting' : 'answered',
    segments: sources.map(({ chunkId, quote }) => ({ text: quote, citations: [{ chunkId, quote }] })),
  };
}

export function abstain(reason: NonNullable<Answer['reason']> = 'insufficient_evidence'): Answer {
  return { status: 'not_found', reason, segments: [] };
}

export function verifyAnswer(rawDraft: unknown, evidence: Evidence[]): Answer {
  const parsed = draftSchema.safeParse(rawDraft);
  if (!parsed.success) return abstain('invalid_evidence');
  const draft = parsed.data;
  if (draft.status === 'not_found') return abstain();

  const verified: Answer['segments'] = [];
  for (const segment of draft.segments) {
    const sources = segment.citations.map(({ chunkId, quote }) =>
      evidence.find((source) => source.chunkId === chunkId && source.quote === normalizeQuote(quote)),
    );
    if (!sources.every((source) => source !== undefined)) continue;

    // Require the full quote for prose and the exact selected cell and unit for a table.
    const text = normalizeQuote(segment.text);
    if (sources.some((source) => (source.table?.answer ?? source.quote) !== text)) continue;

    verified.push({
      text,
      citations: sources.map(({ chunkId, documentId, title, versionId, versionNumber, pageNumber, quote, table }) => ({
        chunkId, documentId, title, versionId, versionNumber, pageNumber, quote,
        url: `/api/documents/${documentId}/versions/${versionId}/file`,
        ...(table && { table: { headers: table.headers, cells: table.cells } }),
      })),
    });
  }

  if (!verified.length) return abstain('invalid_evidence');
  if (verified.length < draft.segments.length) {
    return { status: 'partial', reason: 'invalid_evidence', segments: verified };
  }
  if (draft.status === 'conflicting') {
    if (new Set(verified.map((segment) => segment.text)).size > 1) {
      return { status: 'partial', reason: 'possible_conflict', segments: verified };
    }
    return { status: 'partial', reason: 'invalid_evidence', segments: verified };
  }
  return { status: draft.status, segments: verified };
}
