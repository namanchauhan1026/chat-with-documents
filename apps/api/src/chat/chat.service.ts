import type { Pool } from 'pg';
import { abstain, extractAnswer, selectEvidence, topicWords, verifyAnswer } from './chat.evidence.ts';
import { createAnswerGenerator } from './chat.generator.ts';
import type { AnswerGenerator } from './chat.generator.ts';
import { activeCitationIds, checkScope, retrieveChunks } from './chat.model.ts';
import { selectSemanticEvidence } from './semantic-evidence.ts';
import { selectTableEvidence } from './table-evidence.ts';
import type { ChatInput } from './chat.validators.ts';

type LocalEmbedder = Awaited<ReturnType<typeof import('@virallens/embeddings').createEmbedder>>;

let embedder: Promise<LocalEmbedder> | undefined;
function getEmbedder() {
  embedder ??= import('@virallens/embeddings').then(({ createEmbedder }) => createEmbedder()).catch((error) => {
    embedder = undefined;
    throw error;
  });
  return embedder;
}

async function embedQuestion(question: string) {
  const encoder = await getEmbedder();
  const [vector] = await encoder.embed([`Represent this sentence for searching relevant passages: ${question}`]);
  return vector;
}

export function createChatService(pool: Pool, options: {
  embed?: (question: string) => Promise<number[]>;
  generate?: AnswerGenerator;
} = {}) {
  const embed = options.embed ?? embedQuestion;
  const generate = options.generate ?? createAnswerGenerator();

  return async function answerQuestion(userId: string, { question, documentId }: ChatInput) {
    const scope = await checkScope(pool, userId, documentId);
    if (!scope.allowed) return { error: 'not_found', httpStatus: 404 } as const;

    const topics = topicWords(question);
    if (!scope.ready || !topics.size) return { answer: abstain() };

    let vector: number[];
    try {
      vector = await embed(question);
    } catch {
      return { error: 'embedding_unavailable', httpStatus: 503 } as const;
    }
    const chunks = await retrieveChunks(pool, userId, vector, question, documentId);
    const tableEvidence = selectTableEvidence(question, chunks);
    let evidence = tableEvidence.length ? tableEvidence : selectEvidence(topics, chunks);
    if (!evidence.length) {
      try {
        evidence = await selectSemanticEvidence(question, vector, chunks, async (passages) =>
          (await getEmbedder()).embed(passages),
        );
      } catch {
        return { error: 'embedding_unavailable', httpStatus: 503 } as const;
      }
    }
    if (!evidence.length) return { answer: abstain() };

    let draft: unknown;
    try {
      draft = generate && !tableEvidence.length ? await generate(question, evidence) : extractAnswer(evidence);
    } catch {
      return { error: 'answer_provider_unavailable', httpStatus: 502 } as const;
    }
    const answer = verifyAnswer(draft, evidence);
    if (!answer.segments.length) return { answer };

    const chunkIds = answer.segments.flatMap((segment) => segment.citations.map(({ chunkId }) => chunkId));
    const stillActive = await activeCitationIds(pool, userId, [...new Set(chunkIds)]);
    const activeSegments = answer.segments.filter((segment) =>
      segment.citations.every(({ chunkId }) => stillActive.has(chunkId)),
    );
    if (!activeSegments.length) return { answer: abstain('source_changed') };
    if (activeSegments.length < answer.segments.length) {
      return { answer: { status: 'partial', reason: 'source_changed', segments: activeSegments } as const };
    }
    return { answer };
  };
}

export type ChatService = ReturnType<typeof createChatService>;
