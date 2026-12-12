import type { Request, Response } from 'express';
import type { AuthenticatedLocals } from '../auth/auth.middleware.ts';
import type { DocumentsService } from './documents.service.ts';
import { documentParamsSchema, fileParamsSchema, validatePdf } from './documents.validators.ts';

type DocumentResponse = Response<unknown, AuthenticatedLocals>;

function readUploadedPdf(request: Request, response: DocumentResponse) {
  if (!request.file) {
    response.status(400).json({ error: 'invalid_upload' });
    return;
  }

  const pdf = validatePdf(request.file);
  if (!pdf) response.status(415).json({ error: 'invalid_pdf' });
  return pdf;
}

export function createDocumentsController(documents: DocumentsService) {
  async function upload(request: Request, response: DocumentResponse) {
    const pdf = readUploadedPdf(request, response);
    if (!pdf) return;
    const document = await documents.upload(response.locals.user.id, pdf);
    response.status(201).json({ document });
  }

  async function replace(request: Request, response: DocumentResponse) {
    const params = documentParamsSchema.safeParse(request.params);
    if (!params.success) {
      response.status(404).json({ error: 'not_found' });
      return;
    }
    const pdf = readUploadedPdf(request, response);
    if (!pdf) return;
    const result = await documents.replace(response.locals.user.id, params.data.id, pdf.bytes);
    if (result.error) {
      response.status(result.error === 'not_found' ? 404 : 409).json({ error: result.error });
      return;
    }
    response.status(201).json({ document: result.document });
  }

  async function list(_request: Request, response: DocumentResponse) {
    const items = await documents.list(response.locals.user.id);
    response.json({ documents: items });
  }

  async function download(request: Request, response: DocumentResponse) {
    const params = fileParamsSchema.safeParse(request.params);
    if (!params.success) {
      response.status(404).json({ error: 'not_found' });
      return;
    }

    const file = await documents.getFile(response.locals.user.id, params.data.id, params.data.versionId);
    if (!file) {
      response.status(404).json({ error: 'not_found' });
      return;
    }

    response.attachment(file.title);
    response.type('application/pdf');
    response.set('X-Content-Type-Options', 'nosniff');
    response.set('Content-Length', String(file.bytes.length));
    response.end(file.bytes);
  }

  async function remove(request: Request, response: DocumentResponse) {
    const params = documentParamsSchema.safeParse(request.params);
    if (!params.success || !await documents.remove(response.locals.user.id, params.data.id)) {
      response.status(404).json({ error: 'not_found' });
      return;
    }
    response.status(204).end();
  }

  return { upload, replace, list, download, remove };
}
