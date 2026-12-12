'use client';

import { useEffect, useRef, useState } from 'react';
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
  ready: 'bg-wash text-accent',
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
  uploads_busy: 'The server is handling other uploads. Try again in a few seconds.',
};

async function fetchDocuments(onSessionExpired: () => void, signal?: AbortSignal) {
  const response = await fetch('/api/documents', { signal });
  if (response.status === 401 && !signal?.aborted) onSessionExpired();
  if (!response.ok) throw new Error('Could not load documents');
  const data: { documents: DocumentItem[] } = await response.json();
  return data.documents;
}

export function DocumentWorkspace({ onSessionExpired }: { onSessionExpired: () => void }) {
  const [mobileView, setMobileView] = useState<'chat' | 'documents'>('chat');
  const [selectedId, setSelectedId] = useState<string>();
  const [answerLocally, setAnswerLocally] = useState(false);
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [uploadError, setUploadError] = useState('');
  const [replaceId, setReplaceId] = useState<string>();
  const [replaceError, setReplaceError] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<DocumentItem>();
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [deleteMessage, setDeleteMessage] = useState('');
  const busy = uploading || deleting;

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
    if (busy || loading) return;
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
  }, [hasPendingDocuments, busy, loading, onSessionExpired]);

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

  async function deletePdf() {
    if (!deleteTarget || busy) return;
    const { id } = deleteTarget;
    setDeleting(true);
    setDeleteError('');
    setDeleteMessage('');
    try {
      const response = await fetch(`/api/documents/${id}`, { method: 'DELETE' });
      if (response.status === 401) {
        onSessionExpired();
        return;
      }
      if (!response.ok && response.status !== 404) throw new Error('Delete failed');
      setDocuments((items) => items.filter((item) => item.id !== id));
      setReplaceId((current) => current === id ? undefined : current);
      setDeleteTarget(undefined);
      setDeleteMessage(response.status === 404 ? 'The PDF is already unavailable.' : 'PDF deleted.');
    } catch {
      setDeleteError('Couldn’t delete this PDF. Please try again.');
    } finally {
      setDeleting(false);
    }
  }

  const selected = documents.find(({ id, status }) => id === selectedId && status === 'ready');

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <nav className="grid shrink-0 grid-cols-2 gap-1 border-b border-line bg-white px-3 py-1.5 lg:hidden" aria-label="Workspace">
        <button className="rounded-lg px-3 py-2 text-sm font-semibold text-muted aria-pressed:bg-wash aria-pressed:text-accent"
          type="button" aria-pressed={mobileView === 'chat'} aria-controls="workspace-chat" onClick={() => setMobileView('chat')}>
          Chat
        </button>
        <button className="rounded-lg px-3 py-2 text-sm font-semibold text-muted aria-pressed:bg-wash aria-pressed:text-accent"
          type="button" aria-pressed={mobileView === 'documents'} aria-controls="workspace-documents" onClick={() => setMobileView('documents')}>
          Documents
        </button>
      </nav>
      <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)] lg:grid-cols-[19rem_minmax(0,1fr)] xl:grid-cols-[21rem_minmax(0,1fr)]">
        <section id="workspace-documents"
          className={`workspace-scroll min-w-0 border-line bg-paper p-4 sm:p-5 lg:block lg:border-r ${mobileView === 'documents' ? 'block' : 'hidden'}`}
          aria-labelledby="documents-heading" tabIndex={0}>
          <div className="flex items-center justify-between gap-3">
            <h2 id="documents-heading" className="text-lg font-semibold tracking-tight">Your documents</h2>
            <button className="quiet-button" type="button" onClick={refresh} disabled={loading || busy}>
              Refresh
            </button>
          </div>
          <form className="mt-4 space-y-3 rounded-2xl border border-dashed border-blue-200 bg-white p-3.5" onSubmit={upload}>
            <PdfInput label="Select a PDF" disabled={busy} />
            <button className="primary-button w-full" disabled={loading || busy}>
              {uploading ? 'Uploading…' : 'Upload PDF'}
            </button>
          </form>
          {uploadError && <p className="mt-3 text-sm text-red-800" role="alert">{uploadError}</p>}
          {loadError && <p className="mt-3 text-sm text-red-800" role="alert">{loadError}</p>}
          {deleteMessage && <p className="mt-3 text-sm text-accent" role="status">{deleteMessage}</p>}
          {loading && <p className="mt-4 text-sm text-muted" role="status">Loading documents…</p>}
          {!loading && !loadError && documents.length === 0 && (
            <p className="mt-4 text-sm text-muted">Upload a PDF to get started.</p>
          )}
          {documents.length > 0 && (
            <ul className="mt-4 space-y-2.5" aria-label="Uploaded PDFs"
              aria-busy={loading}>
              {documents.map((document) => (
                <li className={`min-w-0 rounded-xl border px-3 py-3 ${selected?.id === document.id ? 'border-blue-300 bg-wash' : 'border-line bg-white'}`}
                  key={document.id}>
                  <button className="flex w-full min-w-0 items-center gap-2.5 rounded-lg text-left enabled:hover:text-accent"
                    type="button" disabled={document.status !== 'ready'} aria-pressed={selected?.id === document.id}
                    onClick={() => {
                      setSelectedId(document.id);
                      setMobileView('chat');
                    }}>
                    <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-lg bg-wash text-[10px] font-bold text-accent">PDF</span>
                    <span className="min-w-0 text-sm font-semibold [overflow-wrap:anywhere]">{document.title}</span>
                  </button>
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
                      <PdfInput label="Select a replacement PDF" disabled={busy} />
                      {replaceError && <p className="text-xs text-red-800" role="alert">{replaceError}</p>}
                      <div className="flex flex-wrap gap-2">
                        <button className="primary-button" disabled={busy || loading}>Upload replacement</button>
                        <button className="quiet-button" type="button" disabled={uploading} onClick={() => setReplaceId(undefined)}>
                          Cancel
                        </button>
                      </div>
                    </form>
                  ) : (
                    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2">
                      <button className="text-link text-xs disabled:opacity-65" type="button"
                        disabled={busy || isPending(document) || isPending(document.replacement)}
                        aria-label={`Replace PDF for ${document.title}`}
                        onClick={() => {
                          setReplaceError('');
                          setReplaceId(document.id);
                        }}>
                        Replace PDF
                      </button>
                      <button className="text-xs font-semibold text-red-800 underline underline-offset-4 disabled:opacity-65"
                        type="button" disabled={busy || loading} aria-label={`Delete PDF for ${document.title}`}
                        onClick={() => {
                          setDeleteError('');
                          setDeleteTarget(document);
                        }}>
                        Delete PDF
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
        <div id="workspace-chat" className={`min-h-0 min-w-0 lg:block ${mobileView === 'chat' ? 'block' : 'hidden'}`}>
          {selected ? (
            <ChatPanel key={selected.versionId} document={selected} onSessionExpired={onSessionExpired}
              answerLocally={answerLocally} onAnswerLocally={setAnswerLocally} />
          ) : (
            <section className="workspace-scroll chat-welcome grid h-full place-items-center bg-white p-5 text-center">
              <div className="max-w-sm">
                <h2 className="text-2xl font-semibold tracking-tight">Chat with a PDF</h2>
                <p className="mt-2 text-sm leading-relaxed text-muted">
                  {documents.length ? 'Select a ready PDF to start or reopen its conversation.' : 'Upload a PDF to start a conversation.'}
                </p>
                <button className="quiet-button mt-4 lg:hidden" type="button" onClick={() => setMobileView('documents')}>
                  Open documents
                </button>
              </div>
            </section>
          )}
        </div>
      </div>
      {deleteTarget && (
        <DeleteDocumentDialog title={deleteTarget.title} deleting={deleting} error={deleteError}
          onCancel={() => setDeleteTarget(undefined)} onConfirm={deletePdf} />
      )}
    </div>
  );
}

function DeleteDocumentDialog({ title, deleting, error, onCancel, onConfirm }: {
  title: string;
  deleting: boolean;
  error: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  return (
    <dialog ref={dialog} className="panel m-auto w-[calc(100%-2rem)] max-w-md p-5 backdrop:bg-ink/40"
      aria-labelledby="delete-document-title" aria-describedby="delete-document-description"
      onCancel={(event) => {
        event.preventDefault();
        if (!deleting) onCancel();
      }}>
      <h2 id="delete-document-title" className="text-lg font-semibold">Delete PDF permanently?</h2>
      <p id="delete-document-description" className="mt-2 break-words text-sm text-muted">
        <strong>{title}</strong> and all its versions and search data will be deleted.
      </p>
      {error && <p className="mt-3 text-sm text-red-800" role="alert">{error}</p>}
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <button className="quiet-button" type="button" disabled={deleting} onClick={onCancel} autoFocus>Cancel</button>
        <button className="rounded-xl bg-red-800 px-4 py-2.5 text-sm font-semibold text-white hover:bg-red-900 disabled:opacity-65"
          type="button" disabled={deleting} onClick={onConfirm}>
          {deleting ? 'Deleting…' : 'Delete permanently'}
        </button>
      </div>
    </dialog>
  );
}

function PdfInput({ label, disabled }: { label: string; disabled: boolean }) {
  return (
    <label className="block text-sm font-medium">
      {label} <span className="font-normal text-muted">(up to 25 MiB)</span>
      <input className="mt-2 block w-full min-w-0 rounded-lg text-sm text-muted file:mr-2
        file:cursor-pointer file:rounded-lg file:border-0 file:bg-wash file:px-2.5 file:py-2 file:font-semibold file:text-accent"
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
