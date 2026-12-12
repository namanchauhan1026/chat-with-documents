import type { Request, Response } from 'express';
import type { AuthenticatedLocals } from '../auth/auth.middleware.ts';
import type { ChatHistoryService } from './chat-history.service.ts';
import type { ChatService } from './chat.service.ts';
import { chatInputSchema, documentChatParams, documentChatSchema, historyQuerySchema } from './chat.validators.ts';

export function createChatController(answerQuestion: ChatService) {
  return async function chat(request: Request, response: Response<unknown, AuthenticatedLocals>) {
    const input = chatInputSchema.safeParse(request.body);
    if (!input.success) {
      response.status(400).json({ error: 'invalid_question' });
      return;
    }

    const result = await answerQuestion(response.locals.user.id, input.data);
    if (result.error) {
      response.status(result.httpStatus).json({ error: result.error });
      return;
    }
    response.json(result.answer);
  };
}

export function createChatHistoryController(service: ChatHistoryService) {
  async function list(request: Request, response: Response<unknown, AuthenticatedLocals>) {
    const params = documentChatParams.safeParse(request.params);
    const query = historyQuerySchema.safeParse(request.query);
    if (!params.success || !query.success) {
      response.status(400).json({ error: 'invalid_chat_history' });
      return;
    }
    const { documentId, versionId } = params.data;
    const result = await service.history(response.locals.user.id, documentId, versionId, query.data.before);
    if ('error' in result) response.status(result.httpStatus).json({ error: result.error });
    else response.json(result.history);
  }

  async function ask(request: Request, response: Response<unknown, AuthenticatedLocals>) {
    const params = documentChatParams.safeParse(request.params);
    const input = documentChatSchema.safeParse(request.body);
    if (!params.success || !input.success) {
      response.status(400).json({ error: 'invalid_question' });
      return;
    }
    const { documentId, versionId } = params.data;
    const result = await service.ask(response.locals.user.id, documentId, versionId, input.data);
    if ('error' in result) response.status(result.httpStatus).json({ error: result.error });
    else response.json(result.turn);
  }

  return { list, ask };
}
