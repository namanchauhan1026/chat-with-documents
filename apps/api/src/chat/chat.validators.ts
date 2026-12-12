import { z } from 'zod';

export const chatInputSchema = z.strictObject({
  question: z.string().trim().min(2).max(500),
  documentId: z.uuid().optional(),
  previousQuestions: z.array(z.string().trim().min(2).max(500)).max(2).optional(),
  previousAnswers: z.array(z.string().trim().max(450)).max(2).optional(),
  answerMode: z.enum(['local', 'ollama', 'gemini']).optional(),
});

export const draftSchema = z.strictObject({
  status: z.enum(['answered', 'partial', 'not_found', 'conflicting']),
  segments: z.array(z.strictObject({
    text: z.string().trim().min(1).max(1_200),
    citations: z.array(z.strictObject({
      chunkId: z.uuid(),
      quote: z.string().trim().min(1).max(1_200),
    })).min(1).max(3),
  })).max(4),
});

export type ChatInput = z.infer<typeof chatInputSchema>;
export type AnswerDraft = z.infer<typeof draftSchema>;
