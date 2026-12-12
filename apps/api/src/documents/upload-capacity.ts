import type { RequestHandler } from 'express';

export function limitConcurrentUploads(limit: number): RequestHandler {
  let active = 0;

  return (_request, response, next) => {
    if (active >= limit) {
      response.set('Retry-After', '5').status(503).json({ error: 'uploads_busy' });
      return;
    }

    active++;
    function release() {
      response.off('finish', release);
      response.off('close', release);
      active--;
    }
    response.once('finish', release);
    response.once('close', release);
    next();
  };
}
