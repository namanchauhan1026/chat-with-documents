import type { Pool } from 'pg';
import { abstain, extractAnswer, selectEvidence, topicWords, verifyAnswer } from './chat.evidence.ts';
import { createAnswerGenerator } from './chat.generator.ts';
import type { AnswerGenerator } from './chat.generator.ts';
import { activeCitationIds, checkScope, readDocumentContext, retrieveChunks } from './chat.model.ts';
import { createGeminiChat, documentQuestion } from './gemini-chat.ts';
import type { GeminiChat } from './gemini-chat.ts';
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
  gemini?: GeminiChat;
} = {}) {
  const embed = options.embed ?? embedQuestion;
  const configuredGemini = options.gemini ?? (options.generate ? undefined : createGeminiChat());
  const configuredGenerator = options.generate ?? (configuredGemini ? undefined : createAnswerGenerator());

  return async function answerQuestion(userId: string, { question, documentId, previousQuestions = [], answerMode }: ChatInput) {
    const gemini = !answerMode || answerMode === 'gemini' ? configuredGemini : undefined;
    const generate = !answerMode || answerMode === 'ollama' ? configuredGenerator : undefined;
    const scope = await checkScope(pool, userId, documentId);
    if (!scope.allowed) return { error: 'not_found', httpStatus: 404 } as const;

    if (!scope.ready) return { answer: abstain() };
    let searchQuestion = question;
    if (gemini) {
      try {
        const interpreted = await gemini.interpret(question, previousQuestions, Boolean(documentId));
        if (interpreted === undefined) return { answer: abstain('invalid_evidence') };
        if (!interpreted && !(documentId && documentQuestion(question))) return { answer: abstain() };
        searchQuestion = interpreted || question;
      } catch {
        return { error: 'answer_provider_unavailable', httpStatus: 502 } as const;
      }
    } else if (!topicWords(question).size) {
      return { answer: abstain() };
    }

    const contextKind = gemini && documentId && (documentQuestion(question) ?? documentQuestion(searchQuestion));
    let chunks;
    let coverage;
    let vector: number[] = [];
    if (contextKind && documentId) {
      const context = await readDocumentContext(pool, userId, documentId);
      chunks = context.chunks;
      coverage = { kind: contextKind, complete: context.complete };
    } else {
      try {
        vector = await embed(searchQuestion);
      } catch {
        return { error: 'embedding_unavailable', httpStatus: 503 } as const;
      }
      chunks = await retrieveChunks(pool, userId, vector, searchQuestion, documentId, Boolean(gemini));
    }

    let answer;
    if (gemini) {
      try {
        answer = await gemini.answer(question, searchQuestion, chunks, coverage);
      } catch {
        return { error: 'answer_provider_unavailable', httpStatus: 502 } as const;
      }
    } else {
      const tableEvidence = selectTableEvidence(question, chunks);
      let evidence = tableEvidence.length ? tableEvidence : selectEvidence(topicWords(question), chunks);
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

      try {
        const draft = generate && !tableEvidence.length ? await generate(question, evidence) : extractAnswer(evidence);
        answer = verifyAnswer(draft, evidence);
      } catch {
        return { error: 'answer_provider_unavailable', httpStatus: 502 } as const;
      }
    }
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
