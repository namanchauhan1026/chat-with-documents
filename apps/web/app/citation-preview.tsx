'use client';

import { useEffect, useRef, useState } from 'react';
import type { PDFDocumentLoadingTask, RenderTask } from 'pdfjs-dist';
import { TextWithBullets } from './answer-text';

export interface Citation {
  documentId: string;
  title: string;
  versionId: string;
  versionNumber: number;
  pageNumber: number;
  quote: string;
  url: string;
  table?: { headers: string[]; cells: string[] };
}

export function CitationPreview({ citation, quotes, onSessionExpired }: {
  citation: Citation;
  quotes: string[];
  onSessionExpired: () => void;
}) {
  const [open, setOpen] = useState(false);

  return (
    <div className="space-y-2 rounded-xl border border-line bg-paper p-3 text-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="min-w-0 break-words font-semibold">{citation.title}</p>
        <p className="text-xs text-muted">Version {citation.versionNumber} · Page {citation.pageNumber}</p>
      </div>
      {citation.table ? (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-left text-xs">
            <caption className="sr-only">Cited table row</caption>
            <thead className="border-b border-line bg-wash">
              <tr>{citation.table.headers.map((label, index) => (
                <th className="px-3 py-2 font-semibold" key={index} scope="col">{label}</th>
              ))}</tr>
            </thead>
            <tbody>
              <tr>{citation.table.cells.map((value, index) => index === 0 ? (
                <th className="px-3 py-2 font-semibold" key={index} scope="row">{value}</th>
              ) : <td className="px-3 py-2" key={index}>{value}</td>)}</tr>
            </tbody>
          </table>
        </div>
      ) : (
        <div className="space-y-2">
          {quotes.map((quote) => (
            <blockquote key={quote} className="break-words border-l-2 border-accent pl-3 text-muted">
              <TextWithBullets text={quote} />
            </blockquote>
          ))}
        </div>
      )}
      <button className="quiet-button" type="button" aria-expanded={open}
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
      <a href={url} className="text-link inline-block">Download source PDF</a>
    </div>
  );
}
