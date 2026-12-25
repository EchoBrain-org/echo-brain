import {
  PERSON_ASK_CHECK_REQUEST_KIND_V1, validatePersonAnswerPreviousV1, validatePersonAnswerRequestV3, validatePersonAskCheckRequestV1, validateProjectIdV1,
} from '@echo-brain/organization-api';
import type { AskPrevious, AskProgressNotice, AskResearchSubject, AskScope, AskStep, AskThread, Expect, RecordRead, SourceRef } from '../shared/protocol.js';
import { askText } from '../shared/query.js';
import { jsonLines } from './cli.js';
import { askStepView } from './views.js';

/** Pinned to the account the page shows: a client signed in as another by then asks nothing and prints no step. */
export function askArgv(text: string, scope: AskScope, previous?: AskPrevious, threads?: readonly AskThread[], subjects?: readonly AskResearchSubject[], meeting?: string): string[] {
  return ['ask', `--question=${text}`, '--progress', ...(previous?.purpose === 'ask_again' ? [] : ['--research-clarification']),
    ...(subjects === undefined ? [] : [`--research-subjects=${JSON.stringify(subjects)}`]),
    ...(scope.kind === 'project' ? [`--project=${scope.project_id}`] : []),
    ...(previous === undefined ? [] : [`--previous=${JSON.stringify(previous)}`]),
    ...(threads === undefined ? [] : [`--threads=${JSON.stringify(threads)}`]),
    ...(askLabels(previous) ? ['--labels'] : []),
    // The client refuses a meeting that is not a note's id.
    ...(meeting !== undefined && /^ctx_[0-9a-f]{64}$/u.test(meeting) ? [`--meeting=${meeting}`] : []),
    '--places'];
}

/** The request's own rule refuses labels beside an Ask again. */
export function askLabels(previous: AskPrevious | undefined): boolean {
  return previous?.purpose !== 'ask_again';
}

const checks = (validate: (value: unknown) => unknown, value: unknown): boolean => { try { validate(value); return true; } catch { return false; } };

/**
 * Checked as the client checks it. The question itself is the Authority's to judge, and a project that fails on its own is the
 * client's to report, so then the turn goes as it came.
 */
export function askPrevious(value: unknown, question: string, scope: AskScope): AskPrevious | null {
  if (scope.kind === 'project' && !checks(validateProjectIdV1, scope.project_id)) return value as AskPrevious;
  try {
    const previous = validatePersonAnswerPreviousV1(value, question);
    return askText(previous.question) === previous.question ? value as AskPrevious : null;
  } catch {
    return null;
  }
}

/** Checked with `previous`, so an Ask again carries none and both fit the body. */
export function askThreads(value: unknown, question: string, previous: AskPrevious | undefined): AskThread[] | null {
  const request = { schema_version: 3, question, ...(previous === undefined ? {} : { previous }), threads: value };
  return checks(validatePersonAnswerRequestV3, request) ? value as AskThread[] : null;
}

/**
 * What the client would refuse is left out and the Ask goes on. A refused turn takes the threads with it: listed without its
 * own thread, they would place the question anywhere but where it was typed.
 */
export function askContext(earlier: unknown, others: unknown, question: string, scope: AskScope):
  { readonly previous?: AskPrevious; readonly threads?: AskThread[]; readonly refused: readonly ('previous' | 'threads')[] } {
  const previous = earlier === undefined ? undefined : askPrevious(earlier, question, scope);
  const threads = others === undefined || previous === null ? null : askThreads(others, question, previous);
  return {
    ...(previous ? { previous } : {}), ...(threads ? { threads } : {}),
    refused: [...(previous === null ? ['previous' as const] : []), ...(others !== undefined && threads === null ? ['threads' as const] : [])],
  };
}

export function askCheckRequest(items: unknown): string | null {
  const request = { schema_version: 1, kind: PERSON_ASK_CHECK_REQUEST_KIND_V1, items };
  return checks(validatePersonAskCheckRequestV1, request) ? JSON.stringify(request) : null;
}

export function askCheckArgv(request: string): string[] {
  return ['ask-check', `--request=${request}`];
}

export function askRecordArgv(record: RecordRead): string[] {
  return ['records', `--record-sha256=${record.record_sha256}`, '--brief'];
}

export function askSourceArgv(ref: SourceRef, scope: AskScope): string[] {
  return ['ask-source', `--source-id=${ref.source_id}`, `--revision-id=${ref.revision_id}`, `--source-sha256=${ref.source_sha256}`,
    `--representation-sha256=${ref.representation_sha256}`, `--anchor-sha256=${ref.anchor_sha256}`, ...(ref.document_id ? [`--document-id=${ref.document_id}`] : []),
    ...(scope.kind === 'project' ? [`--project=${scope.project_id}`] : [])];
}

/** There is no whole-call deadline: each sign of life starts the silence again. */
export function silence(ms: number, onSilent: () => void): { alive(): void; stop(): void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const alive = () => { clearTimeout(timer); timer = setTimeout(onSilent, ms); };
  alive();
  return { alive, stop: () => clearTimeout(timer) };
}

/** Each step is tagged with its account and the page's cancel id, so the page drops a step of any other Ask or account. */
export function askProgressLines(cancelId: string, expect: Expect, abortSignal: AbortSignal, post: (notice: AskProgressNotice) => void,
  refused: () => void = () => undefined): (line: string) => void {
  const account = { authority: expect.authority, membership_id: expect.membership_id };
  return line => {
    if (abortSignal.aborted) return;
    for (const value of jsonLines(line)) {
      if (value === null || typeof value !== 'object' || !Object.hasOwn(value, 'progress')) continue;
      let step: AskStep;
      try {
        step = askStepView(value);
      } catch {
        refused();
        continue;
      }
      post({ cancel_id: cancelId, expect: account, step });
    }
  };
}
