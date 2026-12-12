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
  message?: string;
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
  insufficient_evidence: 'I couldn’t find that in your documents.',
  possible_conflict: 'The documents give conflicting information about this question.',
  invalid_evidence: 'I couldn’t verify an answer against the PDF text.',
  source_changed: 'A source changed while answering. Ask again to use the current documents.',
};

const requestErrors: Record<number, string> = {
  400: 'Enter a message between 2 and 500 characters.',
  404: 'That document is no longer available. Refresh the list and try again.',
  429: 'Too many questions. Wait a minute and try again.',
  502: 'The answer service is temporarily unavailable. Try again shortly.',
  503: 'Document search is temporarily unavailable. Try again shortly.',
};

function hasCurrentSources(answer: Answer, documents: ReadyDocument[]) {
  return answer.segments.every(({ citations }) => citations.every((citation) =>
    documents.some(({ id, versionId }) => id === citation.documentId && versionId === citation.versionId),
  ));
}

export function ChatPanel({ documents, onSessionExpired, onOpenDocuments }: {
  documents: ReadyDocument[];
  onSessionExpired: () => void;
  onOpenDocuments: () => void;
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
  const composer = useRef<HTMLTextAreaElement>(null);
  const selected = documents.find((document) => document.id === documentId);
  const starterQuestions = selected
    ? ['What is this PDF about?', 'What are the main points in this PDF?']
    : ['What topics do my documents cover?', 'What figures are highlighted in my documents?'];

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
    if (request.current) return;
    const prompt = question.trim();
    if (prompt.length < 2) {
      setError(requestErrors[400]);
      return;
    }

    const controller = new AbortController();
    request.current = { controller, sources: selected ? [selected] : documents };
    setError('');
    setPending(true);
    try {
      const recent = thread.filter((exchange) =>
        exchange.documentId === selected?.id && !exchange.answer.message && hasCurrentSources(exchange.answer, documents),
      ).slice(-2);
      const mode = answerLocally ? 'local' : answerMode;
      const previousAnswers = mode === 'gemini'
        ? recent.map(({ answer }) => answer.segments.map(({ text }) => text).join(' ').slice(0, 450))
        : [];
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          question: prompt, documentId: selected?.id, previousQuestions: recent.map((exchange) => exchange.question),
          ...(previousAnswers.some(Boolean) && { previousAnswers }), answerMode: mode,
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
    <section className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-white" aria-labelledby="chat-heading">
      <div className="flex min-w-0 shrink-0 items-center justify-between gap-2 border-b border-line px-3 py-2.5 sm:px-6 sm:py-3">
        <h2 id="chat-heading" className="shrink-0 text-sm font-semibold tracking-tight sm:text-base">Document chat</h2>
        <label className="flex min-w-0 max-w-[60%] items-center gap-2 text-xs font-semibold text-muted">
          <span className="sr-only shrink-0 sm:not-sr-only">Search in</span>
          <select className="min-w-0 max-w-full truncate rounded-lg border border-line bg-paper px-2.5 py-2 text-sm text-ink sm:max-w-64"
            value={selected?.id ?? ''}
            disabled={pending || !documents.length} onChange={(event) => setDocumentId(event.target.value)}>
            <option value="">All ready documents</option>
            {documents.map((document) => <option key={document.id} value={document.id}>{document.title}</option>)}
          </select>
        </label>
      </div>

      <div ref={transcript} className={`workspace-scroll flex-1 px-4 sm:px-7 ${!thread.length && !pending ? 'chat-welcome' : ''}`}
        role="region" aria-label="Conversation" tabIndex={0}>
        <div className="mx-auto flex min-h-full max-w-3xl flex-col py-5 sm:py-8">
          {thread.length > 0 ? (
            <ol className="min-w-0 space-y-6 sm:space-y-8">
              {thread.map((exchange) => (
                <li key={exchange.id} className="min-w-0 space-y-4">
                  <div className="ml-auto w-fit max-w-[90%] rounded-2xl rounded-br-sm bg-wash px-4 py-3 sm:max-w-[78%]">
                    <p className="whitespace-pre-wrap text-sm leading-relaxed [overflow-wrap:anywhere]">{exchange.question}</p>
                    {exchange.documentId && <p className="mt-1 break-words text-xs text-muted">{exchange.scope}</p>}
                  </div>
                  <div className="flex min-w-0 items-start gap-2.5 sm:gap-3">
                    <AssistantAvatar />
                    <div className="min-w-0 flex-1 pt-1.5 text-[0.9375rem] [overflow-wrap:anywhere]">
                      <span className="sr-only">ViralLens</span>
                      <AnswerContent answer={exchange.answer} documents={documents} onSessionExpired={onSessionExpired} />
                    </div>
                  </div>
                </li>
              ))}
            </ol>
          ) : !pending && (
            <div className="m-auto w-full max-w-xl py-3 text-center">
              <span aria-hidden="true" className="mx-auto grid size-12 place-items-center rounded-2xl border border-blue-100 bg-white text-sm font-bold text-accent shadow-sm">VL</span>
              <p className="mt-4 text-2xl font-semibold tracking-tight sm:text-3xl">What would you like to know?</p>
              <p className="mt-2 text-sm leading-relaxed text-muted">
                {documents.length ? 'Ask about your PDFs and open the source pages alongside your answers.' :
                  'Upload a PDF to start a conversation about it.'}
              </p>
              {documents.length ? (
                <div className="mt-5 flex flex-wrap justify-center gap-2">
                  {starterQuestions.map((prompt) => (
                    <button key={prompt} type="button"
                      className="rounded-xl border border-line bg-white px-3 py-2 text-left text-sm font-medium text-accent hover:border-blue-300 hover:bg-paper"
                      onClick={() => {
                        setQuestion(prompt);
                        setError('');
                        composer.current?.focus();
                      }}>
                      {prompt}
                    </button>
                  ))}
                </div>
              ) : (
                <button className="quiet-button mt-4 lg:hidden" type="button" onClick={onOpenDocuments}>Open documents</button>
              )}
            </div>
          )}
          {pending && (
            <div className={thread.length ? 'mt-6 space-y-4 sm:mt-8' : 'space-y-4'}>
              <p className="ml-auto w-fit max-w-[90%] whitespace-pre-wrap rounded-2xl rounded-br-sm bg-wash px-4 py-3 text-sm leading-relaxed [overflow-wrap:anywhere] sm:max-w-[78%]">
                {question.trim()}
              </p>
              <div className="flex items-center gap-2.5 sm:gap-3">
                <AssistantAvatar />
                <span className="text-sm text-muted" aria-hidden="true">Thinking…</span>
              </div>
            </div>
          )}
          <p className="sr-only" role="status">{pending ? 'Thinking…' : thread.length ? 'Answer received.' : ''}</p>
        </div>
      </div>

      <form className="shrink-0 border-t border-line bg-white px-3 pt-3 pb-[max(.75rem,env(safe-area-inset-bottom))] sm:px-7 sm:pt-4" onSubmit={ask}>
        <div className="mx-auto max-w-3xl">
          {error && <p className="mb-2 text-sm text-red-800" role="alert">{error}</p>}
          <div className="flex items-end gap-2 rounded-2xl border border-line bg-paper/70 p-2 shadow-sm focus-within:border-accent">
            <label className="sr-only" htmlFor="chat-question">Question</label>
            <textarea id="chat-question" ref={composer}
              className="min-w-0 flex-1 resize-none bg-transparent px-2 py-1.5 text-base leading-5 outline-none focus-visible:outline-none"
              value={question} onChange={(event) => setQuestion(event.target.value)} placeholder="Ask about your documents…"
              required minLength={2} maxLength={500} rows={2} readOnly={pending}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }} />
            <button className="primary-button min-h-10 shrink-0 gap-2" disabled={pending || question.trim().length < 2}>
              Send <span aria-hidden="true" className="text-base leading-none">↑</span>
            </button>
          </div>
          {answerMode !== 'local' && (
            <div className="mt-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-xs leading-snug text-muted">
              <label className="flex shrink-0 items-center gap-1.5">
                <input type="checkbox" className="accent-accent" checked={answerLocally} disabled={pending}
                  onChange={(event) => setAnswerLocally(event.target.checked)} />
                Answer locally
              </label>
              {!answerLocally && (answerMode === 'gemini' ? (
                <p>Gemini receives your question, recent chat context, and PDF excerpts, which may include all indexed text for small PDFs.</p>
              ) : <p>Ollama receives your question and selected PDF excerpts.</p>)}
            </div>
          )}
        </div>
      </form>
    </section>
  );
}

function AssistantAvatar() {
  return <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-xl bg-wash text-[10px] font-bold text-accent">VL</span>;
}

function AnswerContent({ answer, documents, onSessionExpired }: {
  answer: Answer;
  documents: ReadyDocument[];
  onSessionExpired: () => void;
}) {
  if (answer.message) return <p className="leading-relaxed">{answer.message}</p>;
  if (!hasCurrentSources(answer, documents)) {
    return <p className="text-sm text-slate-700">A cited PDF was updated. Ask again to use the current version.</p>;
  }
  if (answer.status === 'not_found') {
    return <p className="text-sm text-slate-700">{documents.length ? answerMessages[answer.reason ?? 'insufficient_evidence'] :
      'Upload a PDF and wait for it to finish indexing, then ask me about it.'}</p>;
  }

  const citations = [...new Map(answer.segments.flatMap(({ citations }) =>
    citations.map((citation) => [JSON.stringify([citation.url, citation.pageNumber, citation.quote]), citation] as const),
  ))];

  return (
    <div className="space-y-4">
      {answer.status === 'partial' && (
        <p className="rounded-lg bg-amber-50 p-2.5 text-sm text-amber-900">Partial answer. {answer.reason && answerMessages[answer.reason]}</p>
      )}
      {answer.segments.map((segment, index) => (
        <p key={index} className="whitespace-pre-wrap leading-relaxed">{segment.text}</p>
      ))}
      <details className="text-sm">
        <summary className="w-fit cursor-pointer rounded-lg bg-wash px-3 py-1.5 font-medium text-accent">Sources</summary>
        <ul className="mt-2 space-y-2" aria-label="Sources">
          {citations.map(([key, citation]) => (
            <li key={key}>
              <CitationPreview citation={citation} onSessionExpired={onSessionExpired} />
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}
