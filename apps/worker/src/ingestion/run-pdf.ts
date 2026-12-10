import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { PdfResult } from './types.ts';

const parseTimeoutMs = 30_000;
const embedTimeoutMs = 180_000;

export function runPdf(bytes: Buffer, signal: AbortSignal) {
  const script = new URL(import.meta.url.endsWith('.ts') ? './process-pdf.ts' : './process-pdf.js', import.meta.url);
  const child = fork(fileURLToPath(script), {
    execArgv: ['--max-old-space-size=256', ...(import.meta.url.endsWith('.ts') ? ['--conditions=development'] : [])],
    env: {
      EMBEDDINGS_CACHE_DIR: process.env.EMBEDDINGS_CACHE_DIR,
      EMBEDDINGS_OFFLINE: process.env.EMBEDDINGS_OFFLINE,
    },
    serialization: 'advanced',
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });

  return new Promise<PdfResult>((resolve) => {
    let finished = false;
    let timeout = setTimeout(() => finish({ ok: false, retryable: false, report: { errorCode: 'parse_timeout' } }), parseTimeoutMs);

    function finish(result: PdfResult) {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      signal.removeEventListener('abort', abort);
      child.kill('SIGKILL');
      resolve(result);
    }

    function abort() {
      finish({ ok: false, retryable: true, report: { errorCode: 'worker_interrupted' } });
    }

    function processFailed() {
      finish({ ok: false, retryable: true, report: { errorCode: 'worker_process_failed' } });
    }

    child.once('error', processFailed);
    child.once('exit', processFailed);
    child.on('message', (message: { type: 'extracted' } | { type: 'result'; result: PdfResult }) => {
      if (message.type === 'extracted') {
        clearTimeout(timeout);
        timeout = setTimeout(() => finish({
          ok: false, retryable: true, report: { errorCode: 'embedding_timeout' },
        }), embedTimeoutMs);
      } else {
        finish(message.result);
      }
    });

    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    else child.send(bytes, (error) => { if (error) processFailed(); });
  });
}
