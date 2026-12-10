'use client';

import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { ChatPanel } from './chat-panel';

interface DocumentItem {
  id: string;
  title: string;
  versionId: string;
  status: 'queued' | 'processing' | 'ready' | 'failed';
  parseReport: { pageCount?: number; pagesWithoutText?: number[]; errorCode?: string } | null;
}

const statusLabels = { queued: 'Queued', processing: 'Processing', ready: 'Ready', failed: 'Failed' };
const processingErrors: Record<string, string> = {
  encrypted_pdf: 'This PDF is encrypted. Upload an unlocked copy.',
  invalid_pdf: 'This PDF couldn’t be read. Export it again and retry.',
  too_many_pages: 'This PDF exceeds 300 pages. Split it into smaller files.',
  textless_pdf: 'No readable text was found. Upload a searchable PDF or run OCR first.',
  extraction_limit: 'This PDF contains too much text to index at once. Split it into smaller files.',
  parse_timeout: 'Reading this PDF took too long. Try splitting it into smaller files.',
  embedding_unavailable: 'The indexing model was unavailable. Try the upload again later.',
  embedding_timeout: 'Indexing took too long. Try splitting the PDF into smaller files.',
};
const uploadErrors: Record<string, string> = {
  invalid_upload: 'Choose one PDF file to upload.',
  invalid_pdf: 'That file does not appear to be a PDF.',
  file_too_large: 'The PDF must be 25 MiB or smaller.',
  too_many_uploads: 'Too many upload attempts. Wait a minute and try again.',
};

async function fetchDocuments(onSessionExpired: () => void, signal?: AbortSignal) {
  const response = await fetch('/api/documents', { signal });
  if (response.status === 401 && !signal?.aborted) onSessionExpired();
  if (!response.ok) throw new Error('Could not load documents');
  const data: { documents: DocumentItem[] } = await response.json();
  return data.documents;
}

export function DocumentWorkspace({ onSessionExpired }: { onSessionExpired: () => void }) {
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [uploadError, setUploadError] = useState('');
  const hasPendingDocuments = documents.some(({ status }) => status === 'queued' || status === 'processing');

  useEffect(() => {
    const controller = new AbortController();
    fetchDocuments(onSessionExpired, controller.signal)
      .then(setDocuments)
      .catch(() => { if (!controller.signal.aborted) setLoadError('Couldn’t load your documents.'); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [onSessionExpired]);

  useEffect(() => {
    if (!hasPendingDocuments || uploading || loading) return;
    const controller = new AbortController();
    const timer = setInterval(() => {
      fetchDocuments(onSessionExpired, controller.signal).then((items) => {
        if (!controller.signal.aborted) setDocuments(items);
      }).catch(() => {
        // Keep showing the last known statuses and try again on the next poll.
      });
    }, 3_000);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [hasPendingDocuments, uploading, loading, onSessionExpired]);

  async function refresh() {
    setLoading(true);
    setLoadError('');
    try {
      setDocuments(await fetchDocuments(onSessionExpired));
    } catch {
      setLoadError('Couldn’t load your documents.');
    } finally {
      setLoading(false);
    }
  }

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const body = new FormData(form);
    setUploading(true);
    setUploadError('');
    try {
      const response = await fetch('/api/documents', { method: 'POST', body });
      if (response.status === 401) {
        onSessionExpired();
        return;
      }
      if (!response.ok) {
        const result: { error: string } = await response.json();
        setUploadError(uploadErrors[result.error] ?? 'Couldn’t upload your PDF. Please try again.');
        return;
      }
      const { document }: { document: DocumentItem } = await response.json();
      setDocuments((items) => [document, ...items]);
      form.reset();
    } catch {
      setUploadError('Couldn’t upload your PDF. Please try again.');
    } finally {
      setUploading(false);
    }
  }

  return (
    <div className="mt-8 grid items-start gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <section className="min-w-0 space-y-4 rounded-lg border border-slate-200 p-5" aria-label="Your documents">
        <h2 className="text-xl font-semibold">Your documents</h2>
        <form className="space-y-3" onSubmit={upload}>
          <label className="block">
            Select a PDF <span className="text-sm text-slate-600">(up to 25 MiB)</span>
            <input className="mt-1 block w-full rounded-md border border-slate-300 p-2"
              name="file" type="file" accept=".pdf,application/pdf" required disabled={uploading} />
          </label>
          <button className="rounded-md bg-slate-900 px-4 py-2 text-white disabled:opacity-60"
            disabled={loading || uploading}>
            {uploading ? 'Uploading…' : 'Upload PDF'}
          </button>
        </form>
        {uploadError && <p className="text-sm text-red-700" role="alert">{uploadError}</p>}

        <button className="text-sm underline underline-offset-4" type="button" onClick={refresh}
          disabled={loading || uploading}>
          Refresh list
        </button>
        {loadError && <p className="text-sm text-red-700" role="alert">{loadError}</p>}
        {loading && <p className="text-sm text-slate-600" role="status">Loading documents…</p>}
        {!loading && !loadError && documents.length === 0 && (
          <p className="text-sm text-slate-600">Upload a PDF to get started.</p>
        )}
        {documents.length > 0 && (
          <ul className="divide-y divide-slate-200">
            {documents.map((document) => (
              <li className="flex flex-wrap items-center justify-between gap-2 py-3" key={document.id}>
                <div className="min-w-0">
                  <p className="break-all font-medium">{document.title}</p>
                  <p className="text-sm text-slate-600">{statusLabels[document.status]}</p>
                  {document.status === 'failed' && (
                    <p className="text-sm text-red-700">
                      {processingErrors[document.parseReport?.errorCode ?? ''] ?? 'This PDF couldn’t be indexed.'}
                    </p>
                  )}
                  {document.status === 'ready' && document.parseReport?.pageCount && (
                    <p className="text-sm text-slate-600">
                      {document.parseReport.pageCount} {document.parseReport.pageCount === 1 ? 'page' : 'pages'}
                    </p>
                  )}
                  {document.status === 'ready' && document.parseReport?.pagesWithoutText?.length ? (
                    <p className="break-words text-sm text-slate-600">
                      Pages without readable text: {document.parseReport.pagesWithoutText.join(', ')}
                    </p>
                  ) : null}
                </div>
                <a className="text-sm underline underline-offset-4"
                  href={`/api/documents/${document.id}/versions/${document.versionId}/file`}>
                  Download PDF
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>
      <ChatPanel documents={documents.filter((document) => document.status === 'ready')}
        onSessionExpired={onSessionExpired} />
    </div>
  );
}
