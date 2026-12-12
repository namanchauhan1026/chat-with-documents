import { Router } from 'express';
import type { RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import multer from 'multer';
import type { Pool } from 'pg';
import type { AuthenticatedLocals, AuthMiddleware } from '../auth/auth.middleware.ts';
import { createDocumentsController } from './documents.controller.ts';
import { createDocumentsService } from './documents.service.ts';
import { maxPdfBytes } from './documents.validators.ts';
import { limitConcurrentUploads } from './upload-capacity.ts';

const fileUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: maxPdfBytes, files: 1, fields: 0, parts: 2 },
}).single('file');

const readPdf: RequestHandler = (request, response, next) => {
  if (!request.is('multipart/form-data')) {
    response.status(400).json({ error: 'invalid_upload' });
    return;
  }

  // Allow room for multipart headers while bounding declared request sizes.
  if (Number(request.get('content-length')) > maxPdfBytes + 64 * 1024) {
    response.status(413).json({ error: 'file_too_large' });
    return;
  }

  fileUpload(request, response, (error: unknown) => {
    if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
      response.status(413).json({ error: 'file_too_large' });
    } else if (error) {
      response.status(400).json({ error: 'invalid_upload' });
    } else {
      next();
    }
  });
};

export function createDocumentsRouter(pool: Pool, auth: AuthMiddleware) {
  const router = Router();
  const controller = createDocumentsController(createDocumentsService(pool));
  const limitUploads = rateLimit({
    windowMs: 60_000,
    limit: 8,
    keyGenerator: (_request, response) => (response.locals as AuthenticatedLocals).user.id,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'too_many_uploads' },
    validate: { xForwardedForHeader: false },
  });

  const requireUploadCapacity = limitConcurrentUploads(3);

  router.use((_request, response, next) => {
    response.set('Cache-Control', 'private, no-store');
    next();
  });
  router.use(auth.requireUser);
  router.get('/', controller.list);
  router.post('/', auth.requireSameOrigin, limitUploads, requireUploadCapacity, readPdf, controller.upload);
  router.post('/:id/versions', auth.requireSameOrigin, limitUploads, requireUploadCapacity, readPdf, controller.replace);
  router.delete('/:id', auth.requireSameOrigin, controller.remove);
  router.get('/:id/versions/:versionId/file', controller.download);

  return router;
}
