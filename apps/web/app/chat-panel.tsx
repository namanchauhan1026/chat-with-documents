'use client';

import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { CitationPreview } from './citation-preview';
import type { Citation } from './citation-preview';

interface ReadyDocument {
  id: string;
  title: string;
  versionId: string;
}

interface Answer {
  status: 'answered' | 'partial' | 'not_found';
  reason?: 'insufficient_evidence' | 'possible_conflict' | 'invalid_evidence' | 'source_changed';
  segments: { text: string; citations: Citation[] }[];
}

interface Exchange {
  id: number;
  question: string;
  scope: string;
  answer: Answer;
}

const answerMessages: Record<NonNullable<Answer['reason']>, string> = {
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
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController>(null);
  const selected = documents.find((document) => document.id === documentId);

  useEffect(() => () => request.current?.abort(), []);

  async function ask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (request.current || !documents.length) return;
    const prompt = question.trim();
    if (prompt.length < 3) {
      setError(requestErrors[400]);
      return;
    }

    const controller = new AbortController();
    request.current = controller;
    setError('');
    setPending(true);
    try {
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: prompt, documentId: selected?.id }),
        signal: controller.signal,
      });
      if (response.status === 401) {
        onSessionExpired();
        return;
      }
      if (!response.ok) {
        setError(requestErrors[response.status] ?? 'Couldn’t get an answer. Please try again.');
        return;
      }
      const answer: Answer = await response.json();
      setThread((previous) => [...previous, {
        id: previous.length,
        question: prompt,
        scope: selected?.title ?? 'All ready documents',
        answer,
      }]);
      setQuestion('');
    } catch {
      if (!controller.signal.aborted) setError('Couldn’t reach the server. Please try again.');
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  return (
    <section className="min-w-0 space-y-4 rounded-lg border border-slate-200 p-5" aria-labelledby="chat-heading">
      <h2 id="chat-heading" className="text-xl font-semibold">Ask your documents</h2>
      {thread.length > 0 && (
        <ol className="space-y-4">
          {thread.map((exchange) => (
            <li key={exchange.id} className="space-y-3 rounded-md border border-slate-200 p-4">
              <p className="whitespace-pre-wrap break-words font-medium">{exchange.question}</p>
              <p className="break-words text-sm text-slate-600">{exchange.scope}</p>
              <AnswerContent answer={exchange.answer} documents={documents} onSessionExpired={onSessionExpired} />
            </li>
          ))}
        </ol>
      )}
      <form className="space-y-3" onSubmit={ask}>
        <label className="block">
          Search in
          <select className="mt-1 block w-full rounded-md border border-slate-300 p-2"
            value={selected?.id ?? ''} disabled={pending || !documents.length}
            onChange={(event) => setDocumentId(event.target.value)}>
            <option value="">All ready documents</option>
            {documents.map((document) => <option key={document.id} value={document.id}>{document.title}</option>)}
          </select>
        </label>
        <label className="block">
          Question
          <textarea className="mt-1 block w-full rounded-md border border-slate-300 p-2"
            value={question} onChange={(event) => setQuestion(event.target.value)}
            required minLength={3} maxLength={500} rows={3} disabled={pending || !documents.length} />
        </label>
        <button className="rounded-md bg-slate-900 px-4 py-2 text-white disabled:opacity-60"
          disabled={pending || !documents.length}>
          Ask question
        </button>
      </form>
      <p className={pending || !documents.length ? 'text-sm text-slate-600' : 'sr-only'} role="status">
        {pending ? 'Searching your documents…' : !documents.length ? 'Questions are available when a PDF is Ready.' :
          thread.length ? 'Answer received.' : ''}
      </p>
      {error && <p className="text-sm text-red-700" role="alert">{error}</p>}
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

  if (!current) return <p className="text-sm text-slate-700">{answerMessages.source_changed}</p>;
  if (answer.status === 'not_found') {
    return <p className="text-sm text-slate-700">{answerMessages[answer.reason ?? 'insufficient_evidence']}</p>;
  }

  return (
    <div className="space-y-4">
      {answer.status === 'partial' && (
        <p className="text-sm text-slate-700">Partial answer. {answer.reason && answerMessages[answer.reason]}</p>
      )}
      {answer.segments.map((segment, index) => (
        <div key={index} className="space-y-2">
          <p className="whitespace-pre-wrap break-words">{segment.text}</p>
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
