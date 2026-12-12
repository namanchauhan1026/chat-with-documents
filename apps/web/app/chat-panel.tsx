'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { CitationPreview } from './citation-preview';
import type { Citation } from './citation-preview';

type AnswerMode = 'local' | 'ollama' | 'gemini';

interface ReadyDocument {
  id: string;
  title: string;
  versionId: string;
}

interface Answer {
  status: 'answered' | 'partial' | 'not_found';
  reason?: 'insufficient_evidence' | 'possible_conflict' | 'invalid_evidence' | 'source_changed' | 'limited_coverage';
  segments: { text: string; citations: Citation[] }[];
}

interface Exchange {
  id: number;
  question: string;
  scope: string;
  documentId?: string;
  answer: Answer;
}

const answerMessages: Record<NonNullable<Answer['reason']>, string> = {
  limited_coverage: 'I could only verify part of this PDF. The available excerpts may omit details.',
  insufficient_evidence: 'I couldn’t find enough evidence in the selected documents to answer this question.',
  possible_conflict: 'The documents give conflicting information about this question.',
  invalid_evidence: 'I couldn’t verify an answer against the PDF text.',
  source_changed: 'A source changed while answering. Ask again to use the current documents.',
};

const requestErrors: Record<number, string> = {
  400: 'Enter a question between 3 and 500 characters.',
  404: 'That document is no longer available. Refresh the list and try again.',
  429: 'Too many questions. Wait a minute and try again.',
  502: 'The answer service is temporarily unavailable. Try again shortly.',
  503: 'Document search is temporarily unavailable. Try again shortly.',
};

export function ChatPanel({ documents, onSessionExpired }: {
  documents: ReadyDocument[];
  onSessionExpired: () => void;
}) {
  const [documentId, setDocumentId] = useState('');
  const [question, setQuestion] = useState('');
  const [thread, setThread] = useState<Exchange[]>([]);
  const [answerMode, setAnswerMode] = useState<AnswerMode>('local');
  const [answerLocally, setAnswerLocally] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [previousDocuments, setPreviousDocuments] = useState(documents);
  const nextExchangeId = useRef(0);
  const request = useRef<{ controller: AbortController; sources: ReadyDocument[] }>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const selected = documents.find((document) => document.id === documentId);

  if (previousDocuments !== documents) {
    const present = new Set(documents.map(({ id }) => id));
    setPreviousDocuments(documents);
    if (previousDocuments.some(({ id }) => !present.has(id))) {
      setThread(thread.filter(({ documentId, answer }) =>
        (!documentId || present.has(documentId)) &&
        answer.segments.every(({ citations }) => citations.every((citation) => present.has(citation.documentId))),
      ));
      if (documentId && !present.has(documentId)) {
        setDocumentId('');
        setQuestion('');
      }
    }
  }

  useLayoutEffect(() => {
    const current = request.current;
    if (current?.sources.some(({ id, versionId }) =>
      !documents.some((document) => document.id === id && document.versionId === versionId),
    )) current.controller.abort();
  }, [documents]);

  useLayoutEffect(() => () => {
    request.current?.controller.abort();
    request.current = null;
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/chat/settings', { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) return;
        const settings: { answerMode?: AnswerMode } = await response.json();
        if (!controller.signal.aborted && settings.answerMode) setAnswerMode(settings.answerMode);
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const panel = transcript.current;
    if (panel && (thread.length || pending)) panel.scrollTop = panel.scrollHeight;
  }, [thread.length, pending]);

  async function ask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (request.current || !documents.length) return;
    const prompt = question.trim();
    if (prompt.length < 3) {
      setError(requestErrors[400]);
      return;
    }

    const controller = new AbortController();
    request.current = { controller, sources: selected ? [selected] : documents };
    setError('');
    setPending(true);
    try {
      const previousQuestions = thread.filter((exchange) => exchange.documentId === selected?.id)
        .slice(-2).map((exchange) => exchange.question);
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          question: prompt, documentId: selected?.id, previousQuestions,
          answerMode: answerLocally ? 'local' : answerMode,
        }),
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (response.status === 401) {
        onSessionExpired();
        return;
      }
      if (!response.ok) {
        setError(requestErrors[response.status] ?? 'Couldn’t get an answer. Please try again.');
        return;
      }
      const answer: Answer = await response.json();
      if (controller.signal.aborted) return;
      const id = nextExchangeId.current++;
      setThread((previous) => [...previous, {
        id,
        question: prompt,
        scope: selected?.title ?? 'All ready documents',
        documentId: selected?.id,
        answer,
      }]);
      setQuestion('');
    } catch {
      if (!controller.signal.aborted) setError('Couldn’t reach the server. Please try again.');
    } finally {
      if (request.current?.controller === controller) {
        request.current = null;
        if (controller.signal.aborted) setQuestion('');
        setPending(false);
      }
    }
  }

  return (
    <section className="panel overflow-hidden" aria-labelledby="chat-heading">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line p-4 sm:px-6">
        <h2 id="chat-heading" className="text-lg font-semibold tracking-tight">Ask your documents</h2>
        <label className="flex max-w-full items-center gap-2 text-xs font-semibold text-muted">
          <span className="shrink-0">Search in</span>
          <select className="field mt-0 max-w-56 py-2 text-sm" value={selected?.id ?? ''}
            disabled={pending || !documents.length} onChange={(event) => setDocumentId(event.target.value)}>
            <option value="">All ready documents</option>
            {documents.map((document) => <option key={document.id} value={document.id}>{document.title}</option>)}
          </select>
        </label>
      </div>

      <div ref={transcript} className="min-h-44 max-h-[52vh] overflow-y-auto bg-paper/60 p-4 sm:min-h-60 sm:p-6">
        {thread.length > 0 ? (
          <ol className="space-y-5">
            {thread.map((exchange) => (
              <li key={exchange.id} className="space-y-3">
                <div className="ml-auto w-fit max-w-[92%] rounded-2xl rounded-tr-sm bg-wash px-4 py-3 sm:max-w-[85%]">
                  <p className="whitespace-pre-wrap break-words text-sm font-semibold">{exchange.question}</p>
                  <p className="mt-1 break-words text-xs text-muted">{exchange.scope}</p>
                </div>
                <div className="rounded-2xl rounded-tl-sm border border-line bg-white p-4">
                  <AnswerContent answer={exchange.answer} documents={documents} onSessionExpired={onSessionExpired} />
                </div>
              </li>
            ))}
          </ol>
        ) : !pending && (
          <p className="mx-auto max-w-xs py-10 text-center text-sm leading-relaxed text-muted">
            {documents.length ? 'Ask about a specific detail in your PDFs. Answers include a quote and its source page.' :
              'Questions are available when a PDF is Ready.'}
          </p>
        )}
        <p className={pending ? 'mt-3 text-sm text-muted' : 'sr-only'} role="status">
          {pending ? 'Searching your documents…' : thread.length ? 'Answer received.' : ''}
        </p>
      </div>

      <form className="space-y-3 border-t border-line p-4 sm:px-6" onSubmit={ask}>
        <label className="block text-sm font-semibold">
          Question
          <textarea className="field resize-y" value={question}
            onChange={(event) => setQuestion(event.target.value)} placeholder="What would you like to know?"
            required minLength={3} maxLength={500} rows={2} disabled={pending || !documents.length} />
        </label>
        {error && <p className="text-sm text-red-800" role="alert">{error}</p>}
        {answerMode !== 'local' && (
          <div className="space-y-2 text-xs text-muted">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={answerLocally} disabled={pending}
                onChange={(event) => setAnswerLocally(event.target.checked)} />
              Answer locally
            </label>
            {!answerLocally && (answerMode === 'gemini' ? (
              <p>Gemini receives your question, recent questions, and PDF excerpts. For a small PDF, this may include all indexed text.</p>
            ) : <p>Ollama receives your question and selected PDF excerpts.</p>)}
          </div>
        )}
        <div className="flex justify-end">
          <button className="primary-button" disabled={pending || !documents.length}>Ask question</button>
        </div>
      </form>
    </section>
  );
}

function AnswerContent({ answer, documents, onSessionExpired }: {
  answer: Answer;
  documents: ReadyDocument[];
  onSessionExpired: () => void;
}) {
  const current = answer.segments.every((segment) => segment.citations.every((citation) =>
    documents.some((document) => document.id === citation.documentId && document.versionId === citation.versionId)));

  if (!current) {
    return <p className="text-sm text-slate-700">A cited PDF was updated. Ask again to use the current version.</p>;
  }
  if (answer.status === 'not_found') {
    return <p className="text-sm text-slate-700">{answerMessages[answer.reason ?? 'insufficient_evidence']}</p>;
  }

  return (
    <div className="space-y-4">
      {answer.status === 'partial' && (
        <p className="rounded-lg bg-amber-50 p-2.5 text-sm text-amber-900">Partial answer. {answer.reason && answerMessages[answer.reason]}</p>
      )}
      {answer.segments.map((segment, index) => (
        <div key={index} className="space-y-2">
          <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{segment.text}</p>
          <ul className="space-y-2" aria-label="Sources">
            {segment.citations.map((citation, sourceIndex) => (
              <li key={sourceIndex}>
                <CitationPreview citation={citation} onSessionExpired={onSessionExpired} />
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
