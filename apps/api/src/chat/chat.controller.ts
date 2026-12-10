import type { Request, Response } from 'express';
import type { AuthenticatedLocals } from '../auth/auth.middleware.ts';
import type { ChatService } from './chat.service.ts';
import { chatInputSchema } from './chat.validators.ts';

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
