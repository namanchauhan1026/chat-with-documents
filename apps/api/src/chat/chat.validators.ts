import { z } from 'zod';

export const chatInputSchema = z.strictObject({
  question: z.string().trim().min(2).max(500),
  documentId: z.uuid().optional(),
  previousQuestions: z.array(z.string().trim().min(2).max(500)).max(2).optional(),
  previousAnswers: z.array(z.string().trim().max(450)).max(2).optional(),
  answerMode: z.enum(['local', 'ollama', 'gemini']).optional(),
});

export const documentChatSchema = chatInputSchema.pick({ question: true, answerMode: true }).extend({ id: z.uuid() });
export const documentChatParams = z.object({ documentId: z.uuid(), versionId: z.uuid() });
export const historyQuerySchema = z.strictObject({
  before: z.string().regex(/^[1-9]\d{0,18}$/).refine((value) => value.length < 19 || value <= '9223372036854775807').optional(),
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
export type DocumentChatInput = z.infer<typeof documentChatSchema>;
export type AnswerDraft = z.infer<typeof draftSchema>;
