import { comparisonText, sourceSentences } from './chat.evidence.ts';
import type { Evidence } from './chat.evidence.ts';
import type { RetrievedChunk } from './chat.model.ts';

const minimumSentenceSimilarity = 0.60;
const minimumLead = 0.03;
const sentenceLimit = 40;

export async function selectSemanticEvidence(
  question: string,
  query: number[],
  chunks: RetrievedChunk[],
  embed: (passages: string[]) => Promise<number[][]>,
): Promise<Evidence[]> {
  const asksForMoney = /\bhow much (?:money|cash)\b|\b(?:refund|reimbursement) amount\b/i.test(question);
  const candidates = chunks.filter(({ similarity }) => similarity >= 0.50).flatMap(sourceSentences)
    .filter(({ quote }) => !asksForMoney || /[$€£]\s*\d|\b\d[\d.,]*\s*(?:dollars?|euros?|pounds?)\b/i.test(quote))
    .slice(0, sentenceLimit);
  if (!candidates.length) return [];

  // Rank the actual citation sentences. A relevant chunk can contain unrelated sentences.
  const quotes = [...new Set(candidates.map(({ quote }) => quote))];
  const vectors = await embed(quotes);
  const scores = new Map(quotes.map((quote, index) => [
    quote, query.reduce((sum, value, dimension) => sum + value * vectors[index][dimension], 0),
  ]));
  const ranked = candidates.map((source) => ({
    source: { ...source, terms: comparisonText(source.quote) },
    score: scores.get(source.quote) ?? 0,
  })).sort((a, b) => b.score - a.score);
  const [best] = ranked;
  if (best.score < minimumSentenceSimilarity) return [];

  // Keep near-identical passages together so competing values can be surfaced as a conflict.
  const alternative = ranked.find(({ source }) => source.terms !== best.source.terms);
  if (alternative && best.score - alternative.score < minimumLead) return [];

  const competing = ranked.find(({ source, score }) => score >= minimumSentenceSimilarity &&
    source.terms === best.source.terms && source.documentId !== best.source.documentId && source.quote !== best.source.quote);
  return competing ? [best.source, competing.source] : [best.source];
}
