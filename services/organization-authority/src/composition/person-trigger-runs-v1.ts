import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { canonicalJson, canonicalSha256, type Sha256Digest } from '@echo-brain/federation-protocol';
import { RESTRICTED_REVIEWER_PERSON_POLICY_ID } from '@echo-brain/organization-protocol';
import { isOrganizationApiValidationError, validatePersonImpactCardV1, type PersonImpactCardV1, type PersonRunsResultsV1 } from '@echo-brain/organization-api';
import { AgenticAskStalledErrorV1 } from '@echo-brain/organization-authority-kernel/answer-composition/agentic-ask-v1';
import { AGENTIC_TRIGGER_DEFINITIONS_V1 } from '@echo-brain/organization-authority-kernel/answer-composition/agentic-trigger-definitions-v1';
import { impactCardLineV1, impactItemKeyV1, refreshImpactCardV1, storableImpactCardV1, type FreshImpactItemV1, type StoredImpactCardV1 } from '@echo-brain/organization-authority-kernel/answer-composition/renderers/impact-card-storage-v1';
import { AuthorityOperationError } from '@echo-brain/organization-authority-kernel/domain/errors';
import type { PersonAccessAuthorization } from '@echo-brain/organization-authority-kernel/application/ports/person-access-authorization';
import { SqliteTriggerRunsV1, TRIGGER_RUN_ATTEMPTS_MAX_V1, triggerRunStateAtV1, type ApprovalActorV1, type TriggerRunRowV1 } from '../adapters/persistence/sqlite/trigger-runs-v1.js';
import type { ImpactItemDraftV1, SqliteImpactItemsV1 } from '../adapters/persistence/sqlite/impact-items-v1.js';
import type { TicketOwnerAccountsV1 } from '../application/ports/ticket-owner-accounts-v1.js';
import { matchImpactOwnersV1, type ImpactOwnerCandidateV1, type ImpactOwnerPeopleV1 } from './impact-owner-matching-v1.js';
import {
  PersonRecordSearchIndexLagV1, personRecordRunScopeV1, type PersonReadableDecisionsV1, type PersonRecordActionsV1, type PersonRecordActionV1, type PersonRecordAnchorV1, type PersonRecordIndexReadinessV1, type PersonRecordProjectsV1,
} from './person-record-search-route.js';
import { bindPersonLiveEvidenceDeskV1, type CreatePersonLiveAnswerRouteOptionsV1 } from './person-live-answer-route-v1.js';
import type { AgenticAskAuditRequestContextV1 } from '../adapters/persistence/sqlite/person-agentic-ask-audit-v1.js';
import type { PersonEvidenceDeskExclusionsV1 } from './person-evidence-desk-v1.js';
import type { PersonTriggerRunsHttpApplicationV1 } from '../presentation/person-trigger-runs-http-application.js';
import { annotateCoreRuntimeV1, coreRuntimeDiagnosticErrorKindV1, coreRuntimeIdentityV1, observeCoreRuntimeDiagnosticV1, observeCoreRuntimeV1, currentCoreRuntimeDetailV1 } from '@echo-brain/organization-authority-kernel/shared/core-runtime-observation-v1';
import { taskLiveSourcesV1 } from './person-open-items-v1.js';
import { observePersonResearchV1 } from './person-research-observation-v1.js';
import { readStoredImpactCardV1 } from './person-stored-impact-card-v1.js';

type Desk = Awaited<ReturnType<typeof bindPersonLiveEvidenceDeskV1>>;
type RunResearch = Pick<ReturnType<typeof import('@echo-brain/organization-authority-kernel/answer-composition/agentic-ask-v1').createAgenticResearchV1>, 'renderWithResearch'>;
type BoundOptions = CreatePersonLiveAnswerRouteOptionsV1;
type DeskScope = Parameters<typeof bindPersonLiveEvidenceDeskV1>[2]['scope'];
type RunOutput = { readonly result: object; readonly writes?: (transaction: Database.Database) => void };

interface CreatePersonTriggerRunsV1Options {
  readonly runs: SqliteTriggerRunsV1;
  readonly sessions: { authenticateAccess(input: { readonly access_token: string }): PersonAccessAuthorization };
  /**
   * `recordIndexLags` holds a pending run unclaimed while the index lags; without it a start claims and the anchor
   * refuses.
   */
  readonly records: PersonRecordAnchorV1 & PersonRecordActionsV1 & PersonRecordProjectsV1 & PersonReadableDecisionsV1 & Partial<PersonRecordIndexReadinessV1>;
  readonly items: Pick<SqliteImpactItemsV1, 'insertForRun'>;
  readonly people: ImpactOwnerPeopleV1;
  /** Read with the approver's own connection. */
  readonly owners?: TicketOwnerAccountsV1;
  readonly bindDesk: typeof bindPersonLiveEvidenceDeskV1;
  readonly bind_options: BoundOptions;
  readonly live_sources?: BoundOptions['live_sources'];
  readonly research: (input: { readonly desk: Desk; readonly context: AgenticAskAuditRequestContextV1 }) => RunResearch;
  readonly lease_ms?: number;
  readonly max_running?: number;
  readonly now?: () => Date;
}

/** Liveness, not a whole-run clock: every desk read renews the lease, so a run that keeps reading is never stopped. */
const LEASE_MS = 600_000;
const MAX_RUNNING = 4;
const actorOf = (value: PersonAccessAuthorization): ApprovalActorV1 => ({ organization_id: value.organization_id, principal_id: value.principal_id, membership_id: value.membership_id });
const sameActor = (left: ApprovalActorV1, right: ApprovalActorV1) => left.organization_id === right.organization_id && left.principal_id === right.principal_id && left.membership_id === right.membership_id;
function unavailable(error: unknown): boolean {
  return error instanceof AuthorityOperationError && error.code === 'unavailable';
}
/** Worth writing once more, unlike an outage, which the run's attempts retry. */
function invalidCard(error: unknown): boolean {
  return (error instanceof AuthorityOperationError && error.code === 'invalid_output') || isOrganizationApiValidationError(error);
}
/** The owner name is used only to match a member and is never stored. */
type ItemCandidateV1 = Omit<ImpactItemDraftV1, 'owner_membership_id' | 'owner_match'> & ImpactOwnerCandidateV1;
/**
 * From the card: one per affected item that conflicts or needs updating, never the meeting's own records or their
 * siblings, and one per item however often the card cites it. Then one per action the approved meeting decided, its
 * text on one line, never cut, with the owner the approver confirmed.
 */
function itemCandidates(record_sha256: Sha256Digest, siblings: readonly Sha256Digest[], card: PersonImpactCardV1, stored: StoredImpactCardV1,
  actions: readonly PersonRecordActionV1[]): readonly ItemCandidateV1[] {
  const own = new Set<unknown>([record_sha256, ...siblings]);
  const seen = new Set<Sha256Digest>();
  const fresh = (pointer: Readonly<Record<string, unknown>>): Sha256Digest | undefined => {
    const item_key = impactItemKeyV1(pointer);
    if (item_key === undefined || seen.has(item_key)) return undefined;
    seen.add(item_key);
    return item_key;
  };
  const affected = card.affected.flatMap((row, index): ItemCandidateV1[] => {
    const { relation } = row;
    if (relation === undefined || relation === 'confirms') return [];
    const cited = card.citations[row.citation_index]!;
    const pointer = cited.citation as unknown as Readonly<Record<string, unknown>>;
    if (pointer.kind === 'approved_record' && own.has(pointer.record_sha256)) return [];
    const item_key = fresh(pointer);
    if (item_key === undefined) return [];
    const expected = stored.affected[index]?.expected;
    return [{ item_key, pointer, relation, expected: expected ?? null, ...(row.owner === undefined ? {} : { owner_name: row.owner }) }];
  });
  const decided = actions
    .map(action => ({ action, expected: impactCardLineV1(action.text) }))
    .filter(({ expected }) => expected !== '')
    .flatMap(({ action, expected }): ItemCandidateV1[] => {
      const pointer = Object.freeze({ kind: 'meeting_action', record_sha256, signal_id: action.signal_id });
      const item_key = fresh(pointer);
      if (item_key === undefined) return [];
      return [{ item_key, pointer, relation: 'needs_updating', expected, ...(action.due_on === undefined ? {} : { due_on: action.due_on }),
        ...(action.owner === null ? {} : { owner_name: action.owner }) }];
    });
  return [...affected, ...decided];
}

type PersonTriggerRunsApplicationV1 = Pick<PersonTriggerRunsHttpApplicationV1, 'list' | 'start' | 'next' | 'retry' | 'view' | 'close'>;
const IDLE: PersonRunsResultsV1['next'] = Object.freeze({ state: 'idle' });

export function createPersonTriggerRunsV1(options: CreatePersonTriggerRunsV1Options): PersonTriggerRunsApplicationV1 {
  const lease = options.lease_ms ?? LEASE_MS;
  const maxRunning = options.max_running ?? MAX_RUNNING;
  const now = options.now ?? (() => new Date());
  const controllers = new Set<AbortController>();
  let closing = false;
  const compatible = taskLiveSourcesV1(options.live_sources);
  const context = (authorization: PersonAccessAuthorization): AgenticAskAuditRequestContextV1 => ({
    authority_id: options.bind_options.authority_id, organization_id: authorization.organization_id, state_lineage_id: options.bind_options.state_lineage_id,
    principal_id: authorization.principal_id, membership_id: authorization.membership_id, session_family_id: authorization.session_family_id, request_id: `trigger_run_${randomUUID()}`,
  });
  const checkImpact = async (row: TriggerRunRowV1, token: string, research: (scope: DeskScope, exclude?: PersonEvidenceDeskExclusionsV1) => Promise<RunResearch>,
    signal: AbortSignal): Promise<RunOutput> => {
    const { record_sha256 } = row;
    const anchor = options.records.recordAnchor({ access_token: token, record_sha256 });
    // `recordAnchor` has already refused a record the approver cannot read.
    const actions = options.records.recordActions({ access_token: token, record_sha256 });
    const scope = personRecordRunScopeV1(options.records, token, record_sha256);
    // The same meeting sent to other destinations, and its unapproved notes. Research reads as the approver and the
    // card's words reach this record's audience, so the run's desk never offers them.
    const siblings = options.runs.siblingRecords(row.actor, record_sha256);
    const source = options.runs.meetingSource(row.actor, record_sha256);
    // What only the approver may see never enters the research of a shared record, so no model-written line can carry
    // it to the audience.
    const shared = anchor.policy_id !== RESTRICTED_REVIEWER_PERSON_POLICY_ID;
    let card: PersonImpactCardV1;
    let outsideLabels: string[] = [];
    const assess = async () => {
      const run = await research(scope, { records: siblings, sources: source === undefined ? [] : [source], ...(shared ? { private: true } : {}) });
      const definition = AGENTIC_TRIGGER_DEFINITIONS_V1.find(value => value.name === 'approved_record')!;
      const event = definition.parseEvent({ record: anchor });
      const output = await run.renderWithResearch({ trigger: definition.name, brief: definition.brief(event, scope), renderer: definition.renderer!, trigger_input: event, signal });
      return { output, card: validatePersonImpactCardV1(output.rendered) };
    };
    try {
      let assessed: Awaited<ReturnType<typeof assess>>;
      try {
        assessed = await assess();
      } catch (error) {
        // A finished run is frozen, so an invalid card is written once more before the run settles for "not
        // assessed".
        signal.throwIfAborted();
        if (!invalidCard(error)) throw error;
        observeCoreRuntimeDiagnosticV1({ kind: 'lifecycle', stage: 'research', event: 'failed', error_kind: coreRuntimeDiagnosticErrorKindV1(error), data: { run_id: row.run_id, retry: 'invalid_card' } });
        assessed = await assess();
      }
      card = assessed.card;
      outsideLabels = assessed.output.research.items
        .filter(item => (item.citation as { readonly kind?: unknown }).kind !== 'approved_record' && (item.citation as { readonly kind?: unknown }).kind !== 'source_revision').map(item => item.title);
    } catch (error) {
      signal.throwIfAborted();
      // A finished run is frozen, so falling back on the first timeout or outage would lose the impact check for
      // good. Only the attempt that would fail the run falls back.
      const triedAgain = (unavailable(error) || error instanceof AgenticAskStalledErrorV1) && row.attempts + 1 < TRIGGER_RUN_ATTEMPTS_MAX_V1;
      if (triedAgain || !actions.some(action => impactCardLineV1(action.text) !== '') ||
          error instanceof PersonRecordSearchIndexLagV1 ||
          (error instanceof AuthorityOperationError && !['unavailable', 'invalid_output', 'quota_exceeded'].includes(error.code))) throw error;
      // The run finishes as done, so the failure it absorbed is reported here or nowhere.
      observeCoreRuntimeDiagnosticV1({ kind: 'lifecycle', stage: 'research', event: 'failed', error_kind: coreRuntimeDiagnosticErrorKindV1(error), data: { run_id: row.run_id, fallback: 'not_assessed' } });
      card = validatePersonImpactCardV1({ status: 'not_assessed', decided: [], affected: [], unconfirmed: [], people: [], citations: [] });
    }
    const value = storableImpactCardV1(card, outsideLabels);
    // The receipt that names the siblings was written before the run was queued.
    const candidates = itemCandidates(record_sha256, siblings, card, value, actions);
    const owners = candidates.length === 0 ? [] : await matchImpactOwnersV1({
      candidates,
      approver: { organization_id: row.actor.organization_id, membership_id: row.actor.membership_id },
      access_token: token, people: options.people, signal,
      ...(options.owners === undefined ? {} : { owners: options.owners }),
    });
    // A cancelled assignee read matches no one; its fallbacks are never stored as the run's owners.
    signal.throwIfAborted();
    options.records.recordAnchor({ access_token: token, record_sha256 });
    const drafts: ImpactItemDraftV1[] = candidates.map(({ owner_name: _name, ...candidate }, index) => ({ ...candidate, ...owners[index]! }));
    // Written in the transaction that stores the card, so a run is never done without them.
    return { result: value, ...(drafts.length === 0 ? {} : { writes: (transaction: Database.Database) => options.items.insertForRun(transaction, row, drafts) }) };
  };
  const authenticates = (token: string) => { try { options.sessions.authenticateAccess({ access_token: token }); return true; } catch { return false; } };
  const launch = (row: TriggerRunRowV1, token: string, authorization: PersonAccessAuthorization, lease_token: string) => {
    const controller = new AbortController(); controllers.add(controller);
    // A run that no longer owns its lease stops before it reads on.
    const renewing = (desk: Desk): Desk => new Proxy(desk, { get(target, key, receiver) {
      const value: unknown = Reflect.get(target, key, receiver);
      return typeof value !== 'function' ? value : (...args: unknown[]) => {
        if (!options.runs.renew(row.run_id, lease_token, lease)) controller.abort();
        return (value as (...values: unknown[]) => unknown).apply(target, args);
      };
    } });
    const attemptId = randomUUID();
    void observePersonResearchV1({ trigger: row.trigger, run_id: row.run_id, event_id: row.event_ref, attempt_id: attemptId, detached: true }, async () => {
      try {
        const requestContext = { ...context(authorization), request_id: `${row.run_id}_${attemptId}` };
        const research = async (scope: DeskScope, exclude?: PersonEvidenceDeskExclusionsV1): Promise<RunResearch> => {
          const desk = renewing(await options.bindDesk(options.bind_options, compatible, { access_token: token, scope, signal: controller.signal, ...(exclude === undefined ? {} : { exclude }) }, requestContext));
          return options.research({ desk, context: requestContext });
        };
        const output = await checkImpact(row, token, research, controller.signal);
        const digest = canonicalSha256(output.result);
        const persisted = options.runs.finish(row.run_id, lease_token, { json: canonicalJson(output.result), sha256: digest }, output.writes);
        observeCoreRuntimeDiagnosticV1({ kind: 'lifecycle', stage: 'persistence', event: persisted ? 'succeeded' : 'skipped', data: { run_id: row.run_id, output_sha256: digest } });
        annotateCoreRuntimeV1({ result: persisted ? currentCoreRuntimeDetailV1()?.result ?? 'completed' : 'competing_action', output_id: coreRuntimeIdentityV1('research-output', digest) });
        if (!persisted) throw new AuthorityOperationError('conflict', 'The research attempt no longer owns its run');
      } catch (error) {
        if (closing && controller.signal.aborted) throw error;
        // A new start checks access before any model call, bounding paid attempts when authentication keeps failing.
        const rotated = error instanceof AuthorityOperationError && error.code === 'unauthorized' && !authenticates(token)
          && options.people.isActiveMember(row.actor.organization_id, row.actor.membership_id);
        if (error instanceof PersonRecordSearchIndexLagV1 || rotated) options.runs.release(row.run_id, lease_token, { counted: false });
        else if (error instanceof AuthorityOperationError && (error.code === 'unauthorized' || error.code === 'stale_access_state' || error.code === 'not_found')) options.runs.fail(row.run_id, lease_token, 'no_access');
        else if (controller.signal.aborted || error instanceof AgenticAskStalledErrorV1) options.runs.release(row.run_id, lease_token, { counted: true, exhausted: 'timed_out' });
        else if (unavailable(error)) options.runs.release(row.run_id, lease_token, { counted: true, exhausted: 'unavailable' });
        else options.runs.fail(row.run_id, lease_token, 'research_failed');
        throw error;
      } finally { controllers.delete(controller); }
    }).catch(() => undefined); // The durable run owns the terminal result.
  };
  /**
   * A run is enqueued before the search index publishes its record. While the index lags it stays pending, with no
   * claim, attempt or trace: a desk would read ECHO records as unreadable.
   */
  const startRow = (authorization: PersonAccessAuthorization, token: string, run_id: string): PersonRunsResultsV1['start'] => {
    const actor = actorOf(authorization);
    const queued = options.runs.read(actor, run_id);
    if (queued !== undefined && triggerRunStateAtV1(queued, now().toISOString()) === 'pending' && options.records.recordIndexLags?.() === true) {
      return Object.freeze({ state: 'pending' as const });
    }
    const claim = options.runs.claim(actor, run_id, lease, () => controllers.size < maxRunning);
    if (claim.kind !== 'claimed') { if (claim.kind === 'not_found') throw new AuthorityOperationError('not_found', 'run is not available'); return Object.freeze({ state: claim.kind }); }
    const row = options.runs.read(actor, run_id); if (row === undefined) throw new AuthorityOperationError('not_found', 'run is not available');
    launch(row, token, authorization, claim.lease_token); return Object.freeze({ state: 'running' as const });
  };
  return Object.freeze({
    async list(input: Parameters<PersonTriggerRunsHttpApplicationV1['list']>[0]) {
      input.signal?.throwIfAborted(); const actor = actorOf(options.sessions.authenticateAccess({ access_token: input.access_token }));
      const rows = options.runs.list(actor);
      const at = now().toISOString();
      return Object.freeze({ runs: Object.freeze(rows.map(row => Object.freeze({ run_id: row.run_id, trigger: row.trigger, event_ref: row.event_ref, state: triggerRunStateAtV1(row, at), error_code: row.error_code, created_at: row.created_at, updated_at: row.updated_at }))) });
    },
    async start(input: Parameters<PersonTriggerRunsHttpApplicationV1['start']>[0]) {
      input.signal?.throwIfAborted(); const authorization = options.sessions.authenticateAccess({ access_token: input.access_token });
      return startRow(authorization, input.access_token, input.request.run_id);
    },
    async next(input: Parameters<PersonTriggerRunsHttpApplicationV1['next']>[0]) {
      input.signal?.throwIfAborted(); const authorization = options.sessions.authenticateAccess({ access_token: input.access_token });
      // Started with this request's token, so a check starts only while its approver is signed in. `claim` keeps one
      // live run per person.
      const queued = options.runs.nextQueued(actorOf(authorization));
      if (queued === undefined) return IDLE;
      try {
        const started = startRow(authorization, input.access_token, queued.run_id);
        return started.state === 'done' || started.state === 'failed' ? IDLE : Object.freeze({ state: started.state });
      } catch (error) {
        if (error instanceof AuthorityOperationError && error.code === 'not_found') return IDLE;
        throw error;
      }
    },
    async retry(input: Parameters<PersonTriggerRunsHttpApplicationV1['retry']>[0]) {
      input.signal?.throwIfAborted(); const actor = actorOf(options.sessions.authenticateAccess({ access_token: input.access_token }));
      if (!options.runs.retry(actor, input.request.run_id)) throw new AuthorityOperationError('not_found', 'run is not available');
      return Object.freeze({ state: 'pending' as const });
    },
    async view(input: Parameters<PersonTriggerRunsHttpApplicationV1['view']>[0]) {
      input.signal?.throwIfAborted(); const authorization = options.sessions.authenticateAccess({ access_token: input.access_token }); const actor = actorOf(authorization);
      const row = options.runs.readUnfenced(input.request.run_id);
      if (row === undefined || row.actor.organization_id !== actor.organization_id || row.state !== 'done' || row.result_json === null) throw new AuthorityOperationError('not_found', 'run is not available');
      const { record_sha256 } = row;
      if (!sameActor(row.actor, actor) && !options.records.readableDecisions({ access_token: input.access_token, record_sha256s: [record_sha256] }).has(record_sha256)) {
        throw new AuthorityOperationError('not_found', 'run is not available');
      }
      const resultJson = row.result_json;
      return observeCoreRuntimeV1('research_output_view', async () => {
        const card = readStoredImpactCardV1(resultJson);
        annotateCoreRuntimeV1({ trigger: row.trigger, run_id: coreRuntimeIdentityV1('research-run', row.run_id), event_id: coreRuntimeIdentityV1('research-event', row.event_ref), output_id: coreRuntimeIdentityV1('research-output', canonicalSha256(JSON.parse(resultJson))) });
        const scope = personRecordRunScopeV1(options.records, input.access_token, record_sha256); const requestContext = context(authorization);
        const desk = await options.bindDesk(options.bind_options, compatible, { access_token: input.access_token, scope, ...(input.signal === undefined ? {} : { signal: input.signal }) }, requestContext);
        const fresh = await Promise.all(card.citations.map(async citation => {
          try { const opened = await desk.openCitation!({ citation, ...(input.signal === undefined ? {} : { signal: input.signal }) }); const item = opened.items[0]; return item === undefined ? null : { citation: { citation: item.citation, kind: item.kind, label: item.label, visibility: item.visibility }, text: item.text, label: item.label, ...(item.attributes === undefined ? {} : { attributes: item.attributes }) } as FreshImpactItemV1; } catch { return null; }
        }));
        const refreshed = refreshImpactCardV1(card, fresh); await desk.revalidate({ ...(input.signal === undefined ? {} : { signal: input.signal }) });
        annotateCoreRuntimeV1({ result: 'returned', counts: { citation_count: refreshed.card.citations.length, excluded_count: refreshed.hidden } });
        return Object.freeze({ card: refreshed.card, checked_at: row.updated_at, hidden: refreshed.hidden });
      });
    },
    close() { closing = true; for (const controller of controllers) controller.abort(); },
  });
}
