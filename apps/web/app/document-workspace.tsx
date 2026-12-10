'use client';

import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { ChatPanel } from './chat-panel';

interface DocumentVersion {
  versionId: string;
  versionNumber: number;
  status: 'queued' | 'processing' | 'ready' | 'failed';
  parseReport: {
    pageCount?: number;
    pagesWithoutText?: number[];
    pagesWithUncertainTables?: number[];
    errorCode?: string;
  } | null;
}

interface DocumentItem extends DocumentVersion {
  id: string;
  title: string;
  replacement: DocumentVersion | null;
}

function isPending(version?: DocumentVersion | null) {
  return version?.status === 'queued' || version?.status === 'processing';
}

const statusLabels = { queued: 'Queued', processing: 'Processing', ready: 'Ready', failed: 'Failed' };
const statusColors = {
  queued: 'bg-paper text-muted',
  processing: 'bg-sky-50 text-sky-800',
  ready: 'bg-wash text-leaf',
  failed: 'bg-red-50 text-red-800',
};
const processingErrors: Record<string, string> = {
  worker_interrupted: 'Indexing was interrupted. Try uploading this PDF again.',
  encrypted_pdf: 'This PDF is encrypted. Upload an unlocked copy.',
  invalid_pdf: 'This PDF couldn’t be read. Export it again and retry.',
  too_many_pages: 'This PDF exceeds 300 pages. Split it into smaller files.',
  uncertain_table_layout: 'No readable passages could be indexed. Try a PDF with clearer columns.',
  textless_pdf: 'No readable text was found. Upload a searchable PDF or run OCR first.',
  extraction_limit: 'This PDF contains too much text to index at once. Split it into smaller files.',
  parse_timeout: 'Reading this PDF took too long. Try splitting it into smaller files.',
  embedding_unavailable: 'The indexing model was unavailable. Try the upload again later.',
  embedding_timeout: 'Indexing took too long. Try splitting the PDF into smaller files.',
};
const uploadErrors: Record<string, string> = {
  duplicate_pdf: 'This PDF is identical to the current or pending version.',
  replacement_in_progress: 'A replacement is already being indexed.',
  not_found: 'This document is no longer available. Refresh the list.',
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
  const [replaceId, setReplaceId] = useState<string>();
  const [replaceError, setReplaceError] = useState('');
  const hasPendingDocuments = documents.some((document) => isPending(document) || isPending(document.replacement));

  useEffect(() => {
    const controller = new AbortController();
    fetchDocuments(onSessionExpired, controller.signal)
      .then(setDocuments)
      .catch(() => { if (!controller.signal.aborted) setLoadError('Couldn’t load your documents.'); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [onSessionExpired]);

  useEffect(() => {
    if (uploading || loading) return;
    const controller = new AbortController();
    let requesting = false;

    async function poll() {
      if (requesting) return;
      requesting = true;
      try {
        const items = await fetchDocuments(onSessionExpired, controller.signal);
        if (!controller.signal.aborted) setDocuments(items);
      } catch {
        // Keep showing the last known statuses and try again on the next poll.
      } finally {
        requesting = false;
      }
    }

    const timer = window.setInterval(poll, hasPendingDocuments ? 3_000 : 15_000);
    window.addEventListener('focus', poll);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', poll);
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

  async function upload(event: FormEvent<HTMLFormElement>, documentId?: string) {
    event.preventDefault();
    const form = event.currentTarget;
    const body = new FormData(form);
    const path = documentId ? `/api/documents/${documentId}/versions` : '/api/documents';
    const setError = documentId ? setReplaceError : setUploadError;
    const fallback = documentId ? 'Couldn’t replace this PDF. Please try again.' : 'Couldn’t upload your PDF. Please try again.';
    setUploading(true);
    setError('');
    try {
      const response = await fetch(path, { method: 'POST', body });
      if (response.status === 401) {
        onSessionExpired();
        return;
      }
      if (!response.ok) {
        const result: { error: string } = await response.json();
        setError(uploadErrors[result.error] ?? fallback);
        return;
      }
      const { document }: { document: DocumentItem } = await response.json();
      setDocuments((items) => documentId
        ? items.map((item) => item.id === documentId ? document : item)
        : [document, ...items]);
      form.reset();
      if (documentId) setReplaceId(undefined);
    } catch {
      setError(fallback);
    } finally {
      setUploading(false);
    }
  }

  const readyDocuments = documents.filter(({ status }) => status === 'ready');

  return (
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,21rem)_minmax(0,1fr)]">
      <section className="panel p-4 sm:p-5" aria-labelledby="documents-heading">
        <div className="flex items-center justify-between gap-3">
          <h2 id="documents-heading" className="text-lg font-semibold tracking-tight">Your documents</h2>
          <button className="quiet-button" type="button" onClick={refresh} disabled={loading || uploading}>
            Refresh
          </button>
        </div>
        <form className="mt-4 space-y-3 rounded-xl border border-dashed border-line bg-paper p-3" onSubmit={upload}>
          <PdfInput label="Select a PDF" disabled={uploading} />
          <button className="primary-button w-full" disabled={loading || uploading}>
            {uploading ? 'Uploading…' : 'Upload PDF'}
          </button>
        </form>
        {uploadError && <p className="mt-3 text-sm text-red-800" role="alert">{uploadError}</p>}
        {loadError && <p className="mt-3 text-sm text-red-800" role="alert">{loadError}</p>}
        {loading && <p className="mt-4 text-sm text-muted" role="status">Loading documents…</p>}
        {!loading && !loadError && documents.length === 0 && (
          <p className="mt-4 text-sm text-muted">Upload a PDF to get started.</p>
        )}
        {documents.length > 0 && (
          <ul className="mt-4 max-h-[26rem] space-y-2 overflow-y-auto" aria-label="Uploaded PDFs"
            aria-busy={loading}>
            {documents.map((document) => (
              <li className="rounded-xl border border-line px-3 py-3" key={document.id}>
                <p className="break-words text-sm font-semibold">{document.title}</p>
                <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                  <span className={`rounded-full px-2 py-1 font-semibold ${statusColors[document.status]}`}>
                    {statusLabels[document.status]}
                  </span>
                  <span>Version {document.versionNumber}</span>
                  {document.parseReport?.pageCount ? (
                    <span>{document.parseReport.pageCount} {document.parseReport.pageCount === 1 ? 'page' : 'pages'}</span>
                  ) : null}
                  <a className="text-link ml-auto whitespace-nowrap"
                    href={`/api/documents/${document.id}/versions/${document.versionId}/file`}>
                    Download PDF
                  </a>
                </div>
                {document.status === 'failed' && (
                  <p className="mt-2 text-xs text-red-800">
                    {processingErrors[document.parseReport?.errorCode ?? ''] ?? 'This PDF couldn’t be indexed.'}
                  </p>
                )}
                <ParseWarnings report={document.parseReport} />
                {document.replacement && <ReplacementStatus version={document.replacement} />}
                {replaceId === document.id ? (
                  <form className="mt-3 space-y-2 rounded-lg bg-paper p-2.5" onSubmit={(event) => upload(event, document.id)}>
                    <PdfInput label="Select a replacement PDF" disabled={uploading} />
                    {replaceError && <p className="text-xs text-red-800" role="alert">{replaceError}</p>}
                    <div className="flex flex-wrap gap-2">
                      <button className="primary-button" disabled={uploading || loading}>Upload replacement</button>
                      <button className="quiet-button" type="button" disabled={uploading} onClick={() => setReplaceId(undefined)}>
                        Cancel
                      </button>
                    </div>
                  </form>
                ) : (
                  <button className="text-link mt-2 text-xs disabled:opacity-65" type="button"
                    disabled={uploading || isPending(document) || isPending(document.replacement)}
                    aria-label={`Replace PDF for ${document.title}`}
                    onClick={() => {
                      setReplaceError('');
                      setReplaceId(document.id);
                    }}>
                    Replace PDF
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        {readyDocuments.length > 0 && (
          <a className="text-link mt-3 inline-block text-sm lg:hidden" href="#chat-heading">Jump to chat</a>
        )}
      </section>
      <ChatPanel documents={readyDocuments} onSessionExpired={onSessionExpired} />
    </div>
  );
}

function PdfInput({ label, disabled }: { label: string; disabled: boolean }) {
  return (
    <label className="block text-sm font-medium">
      {label} <span className="font-normal text-muted">(up to 25 MiB)</span>
      <input className="mt-2 block w-full min-w-0 rounded-lg text-sm text-muted file:mr-2
        file:cursor-pointer file:rounded-lg file:border-0 file:bg-white file:px-2.5 file:py-2 file:font-semibold file:text-ink"
        name="file" type="file" accept=".pdf,application/pdf" required disabled={disabled} />
    </label>
  );
}

function ReplacementStatus({ version }: { version: DocumentVersion }) {
  const failed = version.status === 'failed';
  return (
    <div className={`mt-2 rounded-lg px-2.5 py-2 text-xs ${failed ? 'bg-red-50 text-red-800' : 'bg-sky-50 text-sky-800'}`}
      role="status">
      <p className="font-semibold">Version {version.versionNumber} replacement {statusLabels[version.status].toLowerCase()}</p>
      <p className="mt-1">
        {failed ? processingErrors[version.parseReport?.errorCode ?? ''] ?? 'This replacement couldn’t be indexed.' :
          'The current version is still searchable.'}
      </p>
    </div>
  );
}

function ParseWarnings({ report }: { report: DocumentItem['parseReport'] }) {
  const blank = report?.pagesWithoutText;
  const uncertain = report?.pagesWithUncertainTables;
  if (!blank?.length && !uncertain?.length) return null;
  return (
    <details className="mt-2 rounded-lg bg-amber-50 px-2.5 py-2 text-xs text-amber-900">
      <summary className="cursor-pointer font-semibold">Extraction gaps</summary>
      {blank?.length ? <p className="mt-2 break-words">No readable text on pages {blank.join(', ')}.</p> : null}
      {uncertain?.length ? (
        <p className="mt-2 break-words">Table layout could not be verified on pages {uncertain.join(', ')}.</p>
      ) : null}
    </details>
  );
}
