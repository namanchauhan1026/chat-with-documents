function normalize(text) {
  return text.replace(/\s+/g, ' ').trim();
}

function sameItems(left, right) {
  return Array.isArray(left) && left.length === right.length &&
    left.every((item, index) => item === right[index]);
}

export function checkCitation(citation, documents, scope, verifiedDownloads) {
  const document = documents.find(({ id }) => id === citation.documentId);
  const page = document?.fixture.pages[citation.pageNumber - 1];
  if (!document || (scope && document.key !== scope) || !page ||
      citation.versionId !== document.versionId || citation.versionNumber !== document.versionNumber ||
      citation.title !== document.fixture.title + '.pdf' ||
      citation.url !== `/api/documents/${document.id}/versions/${document.versionId}/file` ||
      !verifiedDownloads.has(document.versionId) || typeof citation.quote !== 'string' || !normalize(citation.quote)) {
    return { valid: false };
  }

  let valid;
  if (citation.table) {
    const expected = document.fixture.tables?.[citation.pageNumber];
    valid = Boolean(expected && sameItems(citation.table.headers, expected.headers) &&
      expected.rows.some((row) => sameItems(citation.table.cells, row) && normalize(citation.quote) === row.join(' ')));
  } else {
    const text = typeof page === 'string' ? page : page.map(([, , fragment]) => fragment).join(' ');
    valid = normalize(text).includes(normalize(citation.quote));
  }
  return { valid, key: document.key, page: citation.pageNumber, quote: citation.quote };
}

export function scoreAnswer(testCase, response, documents, verifiedDownloads) {
  const { body, status } = response;
  const segments = status === 200 && Array.isArray(body?.segments) ? body.segments : [];
  const checked = segments.map(({ text, citations }) => ({
    text,
    citations: Array.isArray(citations)
      ? citations.map((citation) => checkCitation(citation, documents, testCase.scope, verifiedDownloads)) : [],
  }));
  const actual = status === 200 ? body?.status : 'http_error';
  const reason = status === 200 ? body?.reason : body?.error;

  return {
    id: testCase.id, category: testCase.category, question: testCase.question, expected: testCase.kind, actual, reason,
    httpStatus: status, answer: checked, milliseconds: Math.round(response.elapsed),
    ...gradeAnswer(testCase, { actual, reason, answer: checked }),
  };
}

export function gradeAnswer(testCase, { actual, reason, answer }) {
  const citations = answer.flatMap((segment) => segment.citations);
  const matched = testCase.claims.filter((claim) => answer.some(({ text, citations }) =>
    claim.text.test(text) && citations.some((citation) =>
      citation.valid && citation.key === claim.doc && claim.pages.includes(citation.page) &&
      (!claim.row || citation.quote.includes(claim.row)),
    ),
  )).length;
  const verdict = actual === testCase.kind && (!testCase.reason || reason === testCase.reason) &&
    (testCase.kind === 'not_found' ? answer.length === 0 :
      matched === testCase.claims.length && answer.every((segment) =>
        segment.citations.length > 0 && segment.citations.every(({ valid }) => valid))) &&
    (!testCase.forbidden || !answer.some(({ text }) => testCase.forbidden.test(text)));

  return {
    correct: Boolean(verdict), claimsMatched: matched, claimsExpected: testCase.claims.length,
    citationsValid: citations.filter(({ valid }) => valid).length, citationsTotal: citations.length,
  };
}

export function summarize(rows) {
  const eligible = rows.filter(({ expected }) => expected !== 'not_found');
  const missing = rows.filter(({ expected }) => expected === 'not_found');
  const successfulCalls = rows.filter(({ httpStatus }) => httpStatus === 200);
  const times = successfulCalls.map(({ milliseconds }) => milliseconds).sort((a, b) => a - b);
  const percentile = (percent) => times[Math.ceil(times.length * percent) - 1] ?? null;

  return {
    cases: rows.length,
    correctCases: rows.filter(({ correct }) => correct).length,
    answerableCases: eligible.length,
    correctAnswerableCases: eligible.filter(({ correct }) => correct).length,
    claimsMatched: rows.reduce((sum, row) => sum + row.claimsMatched, 0),
    claimsExpected: rows.reduce((sum, row) => sum + row.claimsExpected, 0),
    citationsValid: rows.reduce((sum, row) => sum + row.citationsValid, 0),
    citationsTotal: rows.reduce((sum, row) => sum + row.citationsTotal, 0),
    correctAbstentions: missing.filter(({ correct }) => correct).length,
    abstentionCases: missing.length,
    falseRefusals: eligible.filter(({ actual }) => actual === 'not_found').length,
    httpErrors: rows.length - successfulCalls.length,
    errorBreakdown: Object.fromEntries([...new Set(rows.filter(({ httpStatus }) => httpStatus !== 200).map(({ httpStatus }) => httpStatus))]
      .map((status) => [status, rows.filter(({ httpStatus }) => httpStatus === status).length])),
    p50Milliseconds: percentile(0.50),
    p95Milliseconds: percentile(0.95),
  };
}
