import {
  AGENTIC_READ_SILENCE_MS_V1, AgenticAskStalledErrorV1, createAgenticAskProgressRequestV1, createAgenticAskV5, type AgenticAskAnswerWithReceiptV3,
  type AgenticAskProgressSinkV3, type AgenticFollowUpCarryV1, type AgenticResolutionKeptV1,
} from '@echo-brain/organization-authority-kernel/answer-composition/agentic-ask-v1';
import type { PersonAnswerResponseV8 } from '@echo-brain/organization-api';
import { AuthorityOperationError } from '@echo-brain/organization-authority-kernel/domain/errors';
import { annotateCoreRuntimeV1 } from '@echo-brain/organization-authority-kernel/shared/core-runtime-observation-v1';
import type { AgenticAskAuditRequestContextV1 } from '../adapters/persistence/sqlite/person-agentic-ask-audit-v1.js';
import type { PersonLiveConnectorSourceV1 } from '../application/ports/person-context-live-runtime-v1.js';
import { samePersonV1 } from '../application/person-release-authorization-v1.js';
import type { PersonAnswerHttpInputV1, PersonAnswerV7HttpApplication } from '../presentation/person-live-answer-http-application.js';
import type { PersonAskCheckHttpApplicationV1 } from '../presentation/person-ask-check-http-application.js';
import { readablePreviousV1 } from './person-ask-previous-check-v1.js';
import { askerOf, runPersonAskV1, scopeOf, type CreatePersonAnswerV3RouteOptions } from './person-answer-v3-route.js';
import { createPersonEvidenceDeskV1, type PersonEvidenceDeskExclusionsV1 } from './person-evidence-desk-v1.js';
import { createPersonFollowUpsEvidenceSourceV1, type PersonFollowUpsSourcesV1 } from './person-follow-ups-evidence-v1.js';
import { createRegisteredPersonLiveEvidenceDeskV2, type RegisteredPersonLiveEvidenceSourceV2 } from './person-live-evidence-desk-v2.js';
import { everyProjectPageV1 } from './person-local-source-helpers-v1.js';
import { observePersonLiveEvidenceV1 } from './person-live-evidence-observation-v1.js';
import { openItemViewerV1 } from './person-open-items-v1.js';
import { createPersonWorkspaceEvidenceSourcesV1, type PersonWorkspaceSourcesV1 } from './person-workspace-evidence-v1.js';

export interface CreatePersonLiveAnswerRouteOptionsV1 extends CreatePersonAnswerV3RouteOptions {
  readonly live_sources?: readonly PersonLiveConnectorSourceV1[];
  /** ECHO's shared follow-ups (ADR-0040). A desk binds them only for an answer that can cite them. */
  readonly follow_ups?: PersonFollowUpsSourcesV1;
  /**
   * The asker's projects, people and tools (research tool contract v1). A desk binds them only for an answer that can
   * cite them.
   */
  readonly workspace?: PersonWorkspaceSourcesV1;
  /**
   * The Ask source check (ADR-0047) a request's previous turn goes through before any model reads it
   * (`readablePreviousV1`). Without it no earlier sentence is known readable, so a previous turn carries its question only.
   */
  readonly previous_check?: Pick<PersonAskCheckHttpApplicationV1, 'check'>;
  /**
   * The title of a meeting the asker recorded, by the id of its note, for an Ask asked on that meeting's page (ADR-0059);
   * undefined for any other id, so a page that is not the asker's own meeting is named to no model.
   */
  readonly meeting_title?: (authorization: Parameters<NonNullable<CreatePersonAnswerV3RouteOptions['follow_up_drafts']>>[0], context_id: string) => string | undefined;
}

/**
 * One live source's binding watched for silence, as the kernel watches every desk read after it: a verification that
 * answers nothing for AGENTIC_READ_SILENCE_MS_V1 is told to stop (`stop`), and the binding fails with the stall, even
 * when the connection never looks at its signal. Nothing else bounds how long a binding that keeps answering takes.
 */
function watchedBinding<T>(stop: AbortController, operation: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const stall = new AgenticAskStalledErrorV1('read', AGENTIC_READ_SILENCE_MS_V1);
      stop.abort(stall);
      reject(stall);
    }, AGENTIC_READ_SILENCE_MS_V1);
    timer.unref?.();
    operation().then(value => { clearTimeout(timer); resolve(value); }, (error: unknown) => { clearTimeout(timer); reject(error); });
  });
}

/**
 * One request's evidence desk: ECHO context plus each compatible live source
 * bound to this person and scope. Ask and the staging research evaluation
 * compose it identically.
 */
export async function bindPersonLiveEvidenceDeskV1(
  options: CreatePersonLiveAnswerRouteOptionsV1,
  compatible: readonly PersonLiveConnectorSourceV1[],
  input: {
    readonly access_token: string; readonly scope: ReturnType<typeof scopeOf>; readonly signal?: AbortSignal;
    /**
     * The desk serves an Ask, whose answer can cite follow-ups and the workspace, so it binds them. Trigger research, open
     * items and the evidence doors never set it.
     */
    readonly ask?: boolean;
    /**
     * What the desk's ECHO records and originals never offer (an impact run's sibling records and its meeting's own
     * source). Only trigger research passes it, and it binds neither follow-ups nor the workspace.
     */
    readonly exclude?: PersonEvidenceDeskExclusionsV1;
    /** The client reads where cited sources are filed (ADR-0058): only then do the desk's items carry `projects`. */
    readonly places?: true;
  },
  context: AgenticAskAuditRequestContextV1,
) {
  const { scope } = input;
  // One release witness for the request's live sources: two sources on one connection (a tool's items and its containers)
  // share its sequence, so two empty releases in the same millisecond never write the same witness.
  const liveAudit = options.audit.forLiveRequest(context);
  // A binding that stalls stops every binding of the request, with the caller's own cancel.
  const stop = new AbortController();
  const signal = input.signal === undefined ? stop.signal : AbortSignal.any([input.signal, stop.signal]);
  // Each binding verifies its own connection, so sources bind concurrently.
  // They register in catalog order, and the first failure in that order is
  // the request's failure, exactly as when they bound one after another.
  const settled = await Promise.allSettled(compatible.map(selected =>
    observePersonLiveEvidenceV1('evidence_connection', selected.descriptor.kind, async (): Promise<RegisteredPersonLiveEvidenceSourceV2 | undefined> => {
      if (!selected.scopes.includes(scope.kind)) { annotateCoreRuntimeV1({ result: 'out_of_scope' }); return undefined; }
      const source = await watchedBinding(stop, () => selected.application.source({
        ...(scope.kind === 'project' ? { project_id: scope.project_id } : {}),
        access_token: input.access_token, audit: liveAudit, signal,
      }));
      input.signal?.throwIfAborted();
      annotateCoreRuntimeV1({ result: source === undefined ? (scope.kind === 'project' ? 'unavailable' : 'unlinked') : 'verified' });
      return source === undefined ? undefined : { descriptor: selected.descriptor, source, scope };
    })));
  const bound: RegisteredPersonLiveEvidenceSourceV2[] = [];
  for (const result of settled) {
    if (result.status === 'rejected') throw result.reason;
    if (result.value !== undefined) bound.push(result.value);
  }
  input.signal?.throwIfAborted();
  // An Ask asked on a project page reads everything the asker can in ECHO, its follow-ups and workspace included; its
  // live tools keep the project's mappings above, and trigger research keeps to its project (ADR-0058).
  const everything = input.ask === true && input.exclude === undefined && scope.kind === 'project';
  const base = createPersonEvidenceDeskV1({ access_token: input.access_token, scope, originals: options.originals, records: options.records,
    ...(everything ? { reach: 'everything' as const } : {}), ...(input.places === true ? { places: true as const } : {}), ...(input.exclude === undefined ? {} : { exclude: input.exclude }) });
  const wide = everything ? { ...input, scope: { kind: 'global' as const } } : input;
  return createRegisteredPersonLiveEvidenceDeskV2(base, bound, followUpsFor(options, wide, context), workspaceFor(options, wide, context));
}

/**
 * The project page an Ask was asked on, named for the models (ADR-0058), as the asker's own project list names it. Without
 * workspace sources, or for a project the list does not show the asker, it goes unnamed.
 */
function pageOf(options: CreatePersonLiveAnswerRouteOptionsV1, access_token: string, scope: ReturnType<typeof scopeOf>, signal?: AbortSignal) {
  const projects = options.workspace?.projects;
  if (scope.kind !== 'project' || projects === undefined) return undefined;
  const project = (['active', 'archived'] as const)
    .flatMap(status => everyProjectPageV1(paging => projects.listProjectsV2(access_token, { status, ...paging }), signal))
    .find(entry => entry.project_id === scope.project_id);
  return project === undefined ? undefined : Object.freeze({ project_name: project.name });
}

/**
 * The follow-ups this request's desk binds (ADR-0040): for an answer that can
 * cite them, as the authenticated asker. An Ask binds them over everything the
 * asker can read, from a project page too (ADR-0058).
 */
function followUpsFor(options: CreatePersonLiveAnswerRouteOptionsV1, input: Parameters<typeof bindPersonLiveEvidenceDeskV1>[2], context: AgenticAskAuditRequestContextV1) {
  const sources = options.follow_ups;
  const { scope } = input;
  // A desk with exclusions binds none: a follow-up could name an excluded record.
  if (sources === undefined || input.ask !== true || input.exclude !== undefined) return undefined;
  const authenticate = () => options.sessions.authenticateAccess({ access_token: input.access_token });
  const asker = authenticate();
  if (!samePersonV1(asker, context)) throw new AuthorityOperationError('stale_access_state', 'Follow-ups belong to another person');
  const viewer = openItemViewerV1(input.access_token, asker);
  const audit = options.audit.forFollowUpRequest(context);
  return (desk: Parameters<typeof createPersonFollowUpsEvidenceSourceV1>[0]['desk']) => createPersonFollowUpsEvidenceSourceV1({ sources, viewer, authenticate, scope, desk, audit });
}

/**
 * The workspace this request's desk binds (research tool contract v1): for an answer that can cite it, as the
 * authenticated asker. An Ask binds it over everything the asker can read, from a project page too (ADR-0058).
 */
function workspaceFor(options: CreatePersonLiveAnswerRouteOptionsV1, input: Parameters<typeof bindPersonLiveEvidenceDeskV1>[2], context: AgenticAskAuditRequestContextV1) {
  const sources = options.workspace;
  const { scope } = input;
  if (sources === undefined || input.ask !== true || input.exclude !== undefined) return undefined;
  const authenticate = () => options.sessions.authenticateAccess({ access_token: input.access_token });
  const asker = authenticate();
  if (!samePersonV1(asker, context)) throw new AuthorityOperationError('stale_access_state', 'The workspace belongs to another person');
  return createPersonWorkspaceEvidenceSourcesV1({ sources, access_token: input.access_token, authenticate, scope, audit: options.audit.forWorkspaceRequest(context) });
}

/**
 * Ask's route, `/v7`: one authenticated request pipeline for the V8 answer (research tool contract v1). HTTP always
 * streams (`askWithProgress`); `ask` runs the same pipeline without progress for in-process callers (the
 * authority-core eval and the route's tests). The routes of the V5 to V7 answers, `/v4` to `/v6`, were retired.
 */
export function createPersonLiveAnswerRouteV1(options: CreatePersonLiveAnswerRouteOptionsV1): PersonAnswerV7HttpApplication & {
  ask(input: PersonAnswerHttpInputV1): Promise<PersonAnswerResponseV8>;
} {
  type Input = PersonAnswerHttpInputV1;
  type Progress = { readonly on_start: () => void; readonly on_progress: AgenticAskProgressSinkV3 };
  /** A streamed Ask (ADR-0039) also reports when it starts and what it does; every other request is unchanged. */
  async function run(input: Input): Promise<PersonAnswerResponseV8>;
  async function run(input: Input, progress: Progress): Promise<AgenticAskAnswerWithReceiptV3>;
  async function run(input: Input, progress?: Progress) {
    // A streamed request spans every attempt a snapshot restart runs: one stream, each item named once, timed from here.
    const streamed = progress === undefined ? undefined : { on_progress: progress.on_progress, request: createAgenticAskProgressRequestV1() };
    const scope = scopeOf(input.request);
    // The asker's previous turn (ADR-0047), when the request carries it: as sent, until the Authority has checked it.
    const sent = input.request.previous;
    // Other threads (ADR-0056) reach only the resolver: nothing of them is kept beyond the prompt digest.
    const threads = input.request.threads;
    // Without the client's clock, the day is read once, so a restart after midnight reuses the resolution it paid for.
    const today = input.time_context === undefined ? new Date().toISOString().slice(0, 10) : undefined;
    input.signal?.throwIfAborted();
    // The resolver's paid result, held between this request's attempts; the Ask decides when one may reuse it (AgenticFollowUpCarryV1).
    let resolved: AgenticResolutionKeptV1 | undefined;
    // Authenticated and validated once it starts: anything that fails from then on fails inside the stream.
    return runPersonAskV1(options, input, async ({ authorization, context, signal }) => {
      // Checked again on every attempt, a restart's included (R6, readablePreviousV1).
      const previous = sent === undefined ? undefined
        : await readablePreviousV1(sent, { access_token: input.access_token, check: options.previous_check, signal });
      const follow_up: AgenticFollowUpCarryV1 = { ...(resolved === undefined ? {} : { resolved }), on_resolved: kept => { resolved = kept; } };
      // A client that reads labels (ADR-0057) may be sent one; nothing of it is kept.
      const carried = { ...(previous === undefined ? {} : { previous }), ...(threads === undefined ? {} : { threads }),
        ...(input.request.labels === true ? { labels: true as const } : {}),
        ...(input.request.research_clarification === true ? { research_clarification: true as const } : {}),
        ...(input.request.research_subjects === undefined ? {} : { research_subjects: input.request.research_subjects }), follow_up };
      const desk = await bindPersonLiveEvidenceDeskV1(options, options.live_sources ?? [], { access_token: input.access_token, scope, ask: true, signal,
        ...(input.request.places === true ? { places: true as const } : {}) }, context);
      const asker = askerOf(options, authorization);
      // The meeting page it was asked on, when that meeting is the asker's own (ADR-0059).
      const meeting = input.request.meeting === undefined ? undefined : options.meeting_title?.(authorization, input.request.meeting);
      const page = desk.reach === 'everything' ? pageOf(options, input.access_token, scope, signal) : undefined;
      // The follow-ups an answer drafts (ADR-0053) are saved for this asker, under this request's id, which every attempt shares.
      // These are read-only briefing commands. Even a writer that proposes a card cannot save one.
      const brief = /^(?:\/brief(?:\s|$)|(?:please\s+)?(?:catch me up|brief me)\b)/iu.test(input.request.question);
      const sink = brief ? undefined : options.follow_up_drafts?.(authorization);
      const askOptions = { model: options.model, generation: options.generation, ...(page === undefined ? {} : { page }),
        ...(options.research_driver === undefined ? {} : { research_driver: options.research_driver }),
        ...(input.time_context === undefined ? {} : { time_context: input.time_context }), ...(today === undefined ? {} : { today: () => today }),
        desk, audit: options.audit.forRequest(context),
        ...(asker === undefined ? {} : { asker }),
        ...(meeting === undefined ? {} : { meeting: { title: meeting } }),
        ...(sink === undefined ? {} : { follow_ups: { request_id: context.request_id, sink } }),
      };
      // Each attempt audits what it named; only the released attempt's receipt is returned. It streams progress V3, whose
      // names may be follow-ups, workspace items and tool containers.
      const ask = createAgenticAskV5(askOptions);
      if (streamed !== undefined) {
        return ask.answerWithReceipt({ question: input.request.question, signal, request: streamed.request, on_progress: streamed.on_progress, ...carried });
      }
      return ask.answer({ question: input.request.question, signal, ...carried });
    }, progress === undefined ? undefined : () => progress.on_start());
  }
  return Object.freeze({
    ask: (input: Input) => run(input),
    askWithProgress(input: Input & Progress) { return run(input, input); },
  });
}
