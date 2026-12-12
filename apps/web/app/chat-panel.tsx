'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { AnswerText } from './answer-text';
import type { AnswerTextSegment } from './answer-text';
import { CitationPreview } from './citation-preview';
import type { Citation } from './citation-preview';

type AnswerMode = 'local' | 'ollama' | 'gemini';

interface ChatDocument {
  id: string;
  title: string;
  versionId: string;
}

interface Answer {
  status: 'answered' | 'partial' | 'not_found';
  reason?: 'insufficient_evidence' | 'possible_conflict' | 'invalid_evidence' | 'source_changed' | 'limited_coverage';
  message?: string;
  segments: (AnswerTextSegment & { citations: Citation[] })[];
}

interface Exchange {
  id: string;
  question: string;
  answer: Answer;
}

const answerMessages: Record<NonNullable<Answer['reason']>, string> = {
  limited_coverage: 'I could only verify part of this PDF. The available excerpts may omit details.',
  insufficient_evidence: 'I couldn’t find that in this PDF.',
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

interface HistoryPage {
  turns: Exchange[];
  before?: string;
}

const starterQuestions = ['What is this PDF about?', 'What are the main points in this PDF?'];

function newTurnId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

export function ChatPanel({ document, onSessionExpired, answerLocally, onAnswerLocally }: {
  document: ChatDocument;
  onSessionExpired: () => void;
  answerLocally: boolean;
  onAnswerLocally: (value: boolean) => void;
}) {
  const [question, setQuestion] = useState('');
  const [thread, setThread] = useState<Exchange[]>([]);
  const [before, setBefore] = useState<string>();
  const [answerMode, setAnswerMode] = useState<AnswerMode>('local');
  const [pending, setPending] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [historyStatus, setHistoryStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [historyAttempt, setHistoryAttempt] = useState(0);
  const [error, setError] = useState('');
  const request = useRef<AbortController>(null);
  const olderRequest = useRef<AbortController>(null);
  const draft = useRef<{ id: string; question: string }>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const scrollAnchor = useRef<number | null>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const url = `/api/chat/documents/${document.id}/${document.versionId}`;

  useLayoutEffect(() => () => {
    request.current?.abort();
    olderRequest.current?.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(url, { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (response.status === 401) {
          onSessionExpired();
          return;
        }
        if (!response.ok) throw new Error('Could not read chat history');
        const history: HistoryPage = await response.json();
        if (controller.signal.aborted) return;
        setBefore(history.before);
        setThread(history.turns);
        setHistoryStatus('ready');
      } catch {
        if (!controller.signal.aborted) setHistoryStatus('failed');
      }
    }
    void load();
    return () => controller.abort();
  }, [url, onSessionExpired, historyAttempt]);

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

  useLayoutEffect(() => {
    const panel = transcript.current;
    if (!panel) return;
    if (scrollAnchor.current !== null) {
      panel.scrollTop = panel.scrollHeight - scrollAnchor.current;
      scrollAnchor.current = null;
    } else if (thread.length || pending) {
      panel.scrollTop = panel.scrollHeight;
    }
  }, [thread, pending]);

  async function loadEarlier() {
    if (!before || olderRequest.current || pending) return;
    const controller = new AbortController();
    olderRequest.current = controller;
    setError('');
    setLoadingOlder(true);
    try {
      const response = await fetch(`${url}?before=${before}`, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (response.status === 401) {
        onSessionExpired();
        return;
      }
      if (!response.ok) throw new Error('Could not read earlier messages');
      const history: HistoryPage = await response.json();
      if (controller.signal.aborted) return;
      const panel = transcript.current;
      if (panel && history.turns.length) scrollAnchor.current = panel.scrollHeight - panel.scrollTop;
      setBefore(history.before);
      setThread((current) => [...history.turns, ...current]);
    } catch {
      if (!controller.signal.aborted) setError('Couldn’t load earlier messages. Please try again.');
    } finally {
      olderRequest.current = null;
      if (!controller.signal.aborted) setLoadingOlder(false);
    }
  }

  async function ask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (request.current || olderRequest.current || historyStatus !== 'ready') return;
    const prompt = question.trim();
    if (prompt.length < 2) {
      setError(requestErrors[400]);
      return;
    }

    if (draft.current?.question !== prompt) draft.current = { id: newTurnId(), question: prompt };
    const controller = new AbortController();
    request.current = controller;
    setError('');
    setPending(true);
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...draft.current, answerMode: answerLocally ? 'local' : answerMode }),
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
      const turn: Exchange = await response.json();
      if (controller.signal.aborted) return;
      setThread((previous) => previous.some(({ id }) => id === turn.id) ? previous : [...previous, turn]);
      draft.current = null;
      setQuestion('');
    } catch {
      if (!controller.signal.aborted) setError('Couldn’t reach the server. Please try again.');
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  return (
    <section className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-white" aria-labelledby="chat-heading">
      <div className="flex min-w-0 shrink-0 items-center justify-between gap-2 border-b border-line px-3 py-2.5 sm:px-6 sm:py-3">
        <h2 id="chat-heading" className="truncate text-sm font-semibold tracking-tight sm:text-base" title={document.title}>
          {document.title}
        </h2>
      </div>

      <div ref={transcript} className={`workspace-scroll flex-1 px-4 sm:px-7 ${!thread.length && !pending ? 'chat-welcome' : ''}`}
        role="region" aria-label="Conversation" tabIndex={0}>
        <div className="mx-auto flex min-h-full max-w-3xl flex-col py-5 sm:py-8">
          {historyStatus === 'loading' ? (
            <p className="m-auto text-sm text-muted" role="status">Loading conversation…</p>
          ) : historyStatus === 'failed' ? (
            <div className="m-auto text-center">
              <p className="text-sm text-muted" role="alert">Couldn’t load this conversation.</p>
              <button className="quiet-button mt-3" type="button" onClick={() => {
                setHistoryStatus('loading');
                setHistoryAttempt((attempt) => attempt + 1);
              }}>Try again</button>
            </div>
          ) : thread.length > 0 ? (
            <ol className="min-w-0 space-y-6 sm:space-y-8">
              {before && (
                <li className="text-center">
                  <button className="quiet-button" type="button" disabled={loadingOlder || pending} onClick={loadEarlier}>
                    {loadingOlder ? 'Loading…' : 'Load earlier messages'}
                  </button>
                </li>
              )}
              {thread.map((exchange) => (
                <li key={exchange.id} className="min-w-0 space-y-4">
                  <div className="ml-auto w-fit max-w-[90%] rounded-2xl rounded-br-sm bg-wash px-4 py-3 sm:max-w-[78%]">
                    <p className="whitespace-pre-wrap text-sm leading-relaxed [overflow-wrap:anywhere]">{exchange.question}</p>
                  </div>
                  <div className="flex min-w-0 items-start gap-2.5 sm:gap-3">
                    <AssistantAvatar />
                    <div className="min-w-0 flex-1 pt-1.5 text-[0.9375rem] [overflow-wrap:anywhere]">
                      <span className="sr-only">ViralLens</span>
                      <AnswerContent answer={exchange.answer} onSessionExpired={onSessionExpired} />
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
                Ask about this PDF and open the source pages alongside your answers.
              </p>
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
              value={question} onChange={(event) => setQuestion(event.target.value)} placeholder="Ask about this PDF…"
              required minLength={2} maxLength={500} rows={2} readOnly={pending || historyStatus !== 'ready'}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }} />
            <button className="primary-button min-h-10 shrink-0 gap-2" disabled={pending || loadingOlder || historyStatus !== 'ready' || question.trim().length < 2}>
              Send <span aria-hidden="true" className="text-base leading-none">↑</span>
            </button>
          </div>
          {answerMode !== 'local' && (
            <div className="mt-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-xs leading-snug text-muted">
              <label className="flex shrink-0 items-center gap-1.5">
                <input type="checkbox" className="accent-accent" checked={answerLocally} disabled={pending}
                  onChange={(event) => onAnswerLocally(event.target.checked)} />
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

function AnswerContent({ answer, onSessionExpired }: {
  answer: Answer;
  onSessionExpired: () => void;
}) {
  if (answer.message) return <p className="leading-relaxed">{answer.message}</p>;
  if (answer.status === 'not_found') {
    return <p className="text-sm text-slate-700">{answerMessages[answer.reason ?? 'insufficient_evidence']}</p>;
  }

  const sources = new Map<string, { citation: Citation; quotes: Set<string> }>();
  for (const { citations } of answer.segments) {
    for (const citation of citations) {
      const key = JSON.stringify([citation.url, citation.pageNumber, citation.table ? citation.quote : null]);
      const source = sources.get(key) ?? { citation, quotes: new Set<string>() };
      source.quotes.add(citation.quote);
      sources.set(key, source);
    }
  }

  return (
    <div className="space-y-4">
      {answer.status === 'partial' && (
        <p className="rounded-lg bg-amber-50 p-2.5 text-sm text-amber-900">
          Partial answer. {answer.reason === 'invalid_evidence'
            ? 'Some details couldn’t be verified against the PDF.'
            : answer.reason && answerMessages[answer.reason]}
        </p>
      )}
      <AnswerText segments={answer.segments} />
      <details className="text-sm">
        <summary className="w-fit cursor-pointer rounded-lg bg-wash px-3 py-1.5 font-medium text-accent">Sources</summary>
        <ul className="mt-2 space-y-2" aria-label="Sources">
          {[...sources].map(([key, { citation, quotes }]) => (
            <li key={key}>
              <CitationPreview citation={citation} quotes={[...quotes]} onSessionExpired={onSessionExpired} />
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}
