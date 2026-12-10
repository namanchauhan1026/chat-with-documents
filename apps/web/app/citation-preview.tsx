'use client';

import { useEffect, useRef, useState } from 'react';
import type { PDFDocumentLoadingTask, RenderTask } from 'pdfjs-dist';

export interface Citation {
  documentId: string;
  title: string;
  versionId: string;
  versionNumber: number;
  pageNumber: number;
  quote: string;
  url: string;
}

export function CitationPreview({ citation, onSessionExpired }: {
  citation: Citation;
  onSessionExpired: () => void;
}) {
  const [open, setOpen] = useState(false);

  return (
    <div className="space-y-2 rounded-md bg-slate-50 p-3 text-sm">
      <p className="break-words font-medium">{citation.title} · Version {citation.versionNumber} · Page {citation.pageNumber}</p>
      <blockquote className="break-words border-l-2 border-slate-300 pl-3 text-slate-700">{citation.quote}</blockquote>
      <button className="underline underline-offset-4" type="button" aria-expanded={open}
        onClick={() => setOpen(!open)}>
        {open ? 'Close PDF preview' : `Open page ${citation.pageNumber}`}
      </button>
      {open && <PdfPage url={citation.url} pageNumber={citation.pageNumber} onSessionExpired={onSessionExpired} />}
    </div>
  );
}

function PdfPage({ url, pageNumber, onSessionExpired }: {
  url: string;
  pageNumber: number;
  onSessionExpired: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');

  useEffect(() => {
    const controller = new AbortController();
    let pdf: PDFDocumentLoadingTask | undefined;
    let render: RenderTask | undefined;

    async function loadPage() {
      try {
        const response = await fetch(url, { signal: controller.signal });
        if (response.status === 401) {
          onSessionExpired();
          return;
        }
        if (!response.ok) throw new Error('PDF unavailable');
        const data = await response.arrayBuffer();
        const { getDocument, GlobalWorkerOptions } = await import('pdfjs-dist');
        if (controller.signal.aborted) return;
        GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();
        pdf = getDocument({ data });
        const source = await pdf.promise;
        const page = await source.getPage(pageNumber);
        const target = canvas.current;
        if (!target || controller.signal.aborted) return;
        const viewport = page.getViewport({ scale: 1 });
        const scaled = page.getViewport({ scale: 1_200 / Math.max(viewport.width, viewport.height) });
        target.width = Math.ceil(scaled.width);
        target.height = Math.ceil(scaled.height);
        render = page.render({ canvas: target, viewport: scaled });
        await render.promise;
        if (!controller.signal.aborted) setStatus('ready');
      } catch {
        if (!controller.signal.aborted) setStatus('failed');
      }
    }

    void loadPage();
    return () => {
      controller.abort();
      render?.cancel();
      void pdf?.destroy().catch(() => {});
    };
  }, [url, pageNumber, onSessionExpired]);

  return (
    <div className="space-y-2">
      {status === 'loading' && <p role="status">Loading page {pageNumber}…</p>}
      {status === 'failed' && <p role="alert">Couldn’t preview page {pageNumber}. Try downloading the PDF.</p>}
      <canvas ref={canvas} hidden={status !== 'ready'} role="img" aria-label={`PDF page ${pageNumber}`}
        className="h-auto max-w-full border border-slate-200 bg-white" />
      <a href={url} className="inline-block underline underline-offset-4">Download source PDF</a>
    </div>
  );
}
