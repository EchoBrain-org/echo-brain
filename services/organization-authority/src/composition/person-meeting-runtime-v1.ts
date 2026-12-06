import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { canonicalSha256 } from '@echo-brain/federation-protocol';
import { PERSON_MEETINGS_PATH_V2, validatePersonMeetingRequestV2, validatePersonMeetingResultV2,
  PERSON_REVIEW_RESPONSE_MAX_BYTES_V1, PERSON_REVIEWS_PATH_V1, validatePersonReviewRequestV1, validatePersonReviewResultV1, type PersonReviewOperationV1,
  type OrganizationPersonToolV4, type PersonMeetingRequestV2, type PersonMeetingResultsV2, type PersonMeetingReviewV2, type PersonReviewResultsV1, type PersonSubmittedMeetingV2 } from '@echo-brain/organization-api';
import type { PersonAccessAuthorization } from '@echo-brain/organization-authority-kernel/application/ports/person-access-authorization';
import type { ProviderHttpApplicationV1 } from '@echo-brain/organization-authority-kernel/application/ports/provider-http-application-v1';
import { AuthorityOperationError } from '@echo-brain/organization-authority-kernel/domain/errors';
import { annotateCoreRuntimeV1, coreRuntimeIdentityV1, coreRuntimeDiagnosticErrorKindV1, observeCoreRuntimeDiagnosticV1, observeCoreRuntimeSyncV1, observeCoreRuntimeV1, observeCoreRuntimeRootV1, type CoreRuntimeObservationScopeV1 } from '@echo-brain/organization-authority-kernel/shared/core-runtime-observation-v1';
import type { DecisionProcessorAdapter, MeetingSourceAdapter } from '@echo-brain/organization-processing/core';
import type { AdmittedMeetingSourceCursorPolicyV1 } from '@echo-brain/organization-processing/admitted-meeting-processing/admitted-meeting-source-cursor-policy-v1';
import type { DecisionProcessorBundleV1 } from '@echo-brain/organization-processing/ports/decision-processor-bundle-v1';
import type { AdmittedMeetingProcessingCommitmentsV1 } from '@echo-brain/organization-processing/admitted-meeting-processing/admitted-meeting-processing-commitments';
import type { ApprovalWorkflowContextV1 } from '@echo-brain/organization-processing/ports/approval-workflow-bundle-v1';
import type { ExtractionAttemptStoreV1 } from '@echo-brain/organization-processing/admitted-meeting-processing/extraction-attempt-store-v1';
import { AdmittedMeetingProcessingCycleV1 } from '@echo-brain/organization-processing/admitted-meeting-processing/meeting-processing-cycle-v1';
import { SqliteApprovalWorkflowStateV1, SqliteAuthorityMeetingProcessingStateV1 } from '@echo-brain/organization-processing/admitted-meeting-processing/sqlite-authority-meeting-processing-state-v1';
import { readAdmittedMeetingProcessingCommitmentsV1 } from '@echo-brain/organization-processing/admitted-meeting-processing/admitted-meeting-processing-commitments';
import { bindApprovalWorkflowStateV1 } from '@echo-brain/organization-processing/admitted-meeting-processing/approval-workflow-state-v1';
import { openExtractionAttemptStoreV1 } from '@echo-brain/organization-processing/adapters/persistence/sqlite-extraction-attempt-store-v1';
import { OrganizationRecordAppenderV4, type RecordPolicyFactProjectorRegistryV1 } from '@echo-brain/organization-record/organization-record-api-v1';
import { FileOrganizationAuthoritySigner } from '../adapters/security/file-organization-authority-signer.js';
import { SqlitePersonMeetingIntakeV1, type MeetingIntakePersonV1, type MeetingIntakeSettingV1, type PersonalMeetingCheckpointCodecV1, type PersonalMeetingWatchV1 } from '../adapters/persistence/sqlite/person-meeting-intake-v1.js';
import { SqliteSourceAdmissionStoreV1 } from '../adapters/persistence/sqlite/source-admission-v1.js';
import { SqlitePersonListDirectoryV1 } from '../adapters/persistence/sqlite/person-list-directory-v1.js';
import { publishedApprovalOfRecordV1 } from '../adapters/persistence/sqlite/published-approval-records-v1.js';
import { approvalProposalSummaryV1, approvalReviewV1, createApprovalCoreV1, type ApprovalCoreOptionsV1, type ApprovalCoreV1, type ApprovalProposalPlaceV1, type ApprovalProposalViewV1, type ApprovalStatusV1 } from './approval-core-v1.js';
import { decodePersonReviewsCursorV1, encodePersonReviewsCursorV1 } from './person-list-cursor-v1.js';
import { personToolAuthenticationV1 } from './person-tool-authentication-v1.js';
import type { PersonIdentitySessionApplication } from '../application/person-identity-sessions.js';
import type { OrganizationAuthorityProcessingCycleV1 } from './organization-authority-service-lifecycle.js';
import type { PersonHttpRuntimeResourcesV1 } from './organization-authority-api-runtime.js';

export interface PersonMeetingProviderV1 {
  capture?(request: PersonMeetingRequestV2, actor: PersonAccessAuthorization, current: () => void, signal?: AbortSignal): Promise<unknown>;
  readonly id: string; readonly normalizer_version: string;
  /** Internal sources keep their processing/review support without appearing as user connectors. */
  readonly listed?: boolean;
  readonly member_submission?: boolean;
  /** The admission label for this provider's custodian; defaults to a person's own OAuth account. */
  readonly custodian_assurance?: string;
  readonly connection_http: ProviderHttpApplicationV1;
  readonly cursor: PersonalMeetingCheckpointCodecV1 & { readonly policy: AdmittedMeetingSourceCursorPolicyV1 };
  tool(token: string): OrganizationPersonToolV4;
  open(person: MeetingIntakePersonV1, current: () => void, signal?: AbortSignal): Promise<{
    readonly identity: MeetingSourceAdapter['identity']; readonly custodian: unknown; readonly email: string | null; readonly workspace: string | null;
    current(): void;
    folders(): Promise<PersonMeetingResultsV2['home']['folders']>;
    /** The newest meetings, at most 50: the person's own captures (`null`), or one folder's. */
    browse(folder: string | null): Promise<PersonMeetingResultsV2['browse']>;
    /**
     * Optional: checks a watch at Save with the listing its worker uses, refusing a folder the person cannot read and a
     * window the provider cannot list completely. A window of any size is watched. A provider without it has nothing to watch.
     */
    watchable?(watch: PersonalMeetingWatchV1): Promise<void>;
    preview(meeting: string): Promise<PersonMeetingResultsV2['open']>;
    /** Optional: creates a meeting in the source and returns its immutable id for queuing. */
    submit?(meeting: PersonSubmittedMeetingV2): string;
  }>;
  source(setting: MeetingIntakeSettingV1, current: () => void): MeetingSourceAdapter & { requireCurrent(): void };
}
/** The meetings waiting for one person's review, by approval id and status only (the change check, ADR-0036). */
export type PersonReviewStatusesV1 = (person: MeetingIntakePersonV1) => readonly { readonly approval_id: string; readonly status: ApprovalStatusV1 }[];
export function meetingIntakePersonV1(value: MeetingIntakePersonV1): MeetingIntakePersonV1 {
  return { organization_id: value.organization_id, principal_id: value.principal_id, membership_id: value.membership_id };
}
type ProcessorCommitmentsV1 = (instance_id: string) => AdmittedMeetingProcessingCommitmentsV1['processor'] | undefined;
/**
 * The one source rule: a source per person and tool account, with a processor instance per person.
 * Projects never enter the source, so one meeting is extracted and reviewed once whatever projects it suggests.
 */
function ensurePersonMeetingSourceV1(intake: SqlitePersonMeetingIntakeV1, input: {
  readonly provider: Pick<PersonMeetingProviderV1, 'normalizer_version' | 'custodian_assurance'>; readonly person: MeetingIntakePersonV1;
  readonly session: { readonly identity: MeetingSourceAdapter['identity']; readonly custodian: unknown };
  readonly commitments: ProcessorCommitmentsV1; readonly current: () => void;
}): MeetingIntakeSettingV1 {
  const person = meetingIntakePersonV1(input.person);
  const processor = input.commitments(`personal-${canonicalSha256(person).slice(7, 39)}`);
  if (!processor) throw new AuthorityOperationError('unavailable', 'Meeting processing unavailable');
  return intake.ensure({ person, identity: input.session.identity, normalizer_version: input.provider.normalizer_version, custodian: input.session.custodian, processor, current: input.current,
    ...(input.provider.custodian_assurance === undefined ? {} : { custodian_assurance: input.provider.custodian_assurance }) });
}
/** Queues meetings into a person's own source without an HTTP session (the staging canary and setup). */
export async function queuePersonMeetingsV1(input: {
  readonly database: Database.Database; readonly provider: PersonMeetingProviderV1; readonly person: MeetingIntakePersonV1;
  readonly meeting_ids: readonly string[]; readonly commitments: ProcessorCommitmentsV1; readonly signal?: AbortSignal;
}): Promise<MeetingIntakeSettingV1> {
  const person = meetingIntakePersonV1(input.person), intake = new SqlitePersonMeetingIntakeV1(input.database, input.provider.cursor);
  const current = () => { input.signal?.throwIfAborted(); intake.currentPerson(person); };
  const session = await input.provider.open(person, current, input.signal);
  for (const meeting of input.meeting_ids) await session.preview(meeting);
  return input.database.transaction(() => {
    session.current();
    const setting = ensurePersonMeetingSourceV1(intake, { provider: input.provider, person, session, commitments: input.commitments, current });
    for (const meeting of input.meeting_ids) intake.enqueue(setting, meeting, null, current);
    return setting;
  }).immediate();
}
/**
 * Sources that run a meeting pass at once, one pass each. The shared model-call limiter, not this, is the real
 * backpressure; a lane mostly waits on the provider and the model.
 */
const MEETING_LANES = 3;
/** Extraction stages that mean the provider is refusing or struggling; one trips the runtime-wide breaker. */
const TRANSIENT_STAGES = new Set<string>(['rate_limited', 'temporarily_unavailable', 'timeout']);
/** A meeting too long for the extraction model: another attempt would stop or be refused the same way. */
const TOO_LONG: ReadonlyMap<string, { readonly held: string; readonly again: string }> = new Map([
  ['output_too_long', { held: 'is held: it is too long for one extraction pass, and the model\'s reply stopped at its output limit',
    again: 'Another attempt would stop the same way; an operator can still authorize one.' }],
  ['input_too_long', { held: 'is held: it is longer than the extraction model\'s context window, so one extraction call cannot read it',
    again: 'Another attempt would be refused the same way; an operator can still authorize one.' }],
]);
/** A value's size as a response carries it and its bound measures it: its JSON in UTF-8. */
const jsonBytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value));
/**
 * What the rows of one `reviews` page may take: the bound the response is held to (the tool transport's, ADR-0055), less
 * what the page sends around them and no more. That is its `reviews` key and, when a row is left, the `next_cursor` it
 * gives, measured as it is sent. The last page gives no cursor and keeps no room for one, so a list that fits one response
 * is answered in one: a client from before the list paged reads that, and refuses a page with a cursor. The route fills a
 * page up to this, so the bound cannot refuse a list for being long.
 */
const reviewRowsRoom = (next_cursor?: string): number => PERSON_REVIEW_RESPONSE_MAX_BYTES_V1 - jsonBytes({ reviews: [], next_cursor });
/** `text` whole when its JSON is at most `bytes` long; else its longest start that is, with the ellipsis that says it was cut, and never half a surrogate pair. */
function cutToJsonBytes(text: string, bytes: number): string {
  if (jsonBytes(text) <= bytes) return text;
  let kept = 0;
  for (let low = 0, high = text.length; low <= high;) {
    const middle = (low + high) >> 1;
    if (jsonBytes(`${text.slice(0, middle)}…`) <= bytes) { kept = middle; low = middle + 1; } else high = middle - 1;
  }
  if (/[\uD800-\uDBFF]/.test(text.charAt(kept - 1)) && /[\uDC00-\uDFFF]/.test(text.charAt(kept))) kept -= 1;
  return `${text.slice(0, kept)}…`;
}
/**
 * A review row too large for the page it is alone on, made to fit the `room` that page has for its rows (reviewRowsRoom):
 * its title and its first line are cut. The two share what the row's other fields leave. Each may take half, and one
 * shorter than its half leaves the rest to the other, so neither is cut while there is room for it. Every other field
 * stays, and the row stays on the list: a pending proposal that is not listed cannot be decided. Only the list's row is
 * cut; `review_open` still answers from the whole text. The other fields are ids and counts: they would fill a page only
 * with tens of thousands of projects on one proposal, and the response's own check would say so.
 */
function fitReviewRow(row: PersonMeetingReviewV2, room: number): PersonMeetingReviewV2 {
  // A text's JSON bytes inside its quotes. The quotes are counted with the row's other fields.
  const inside = (text: string | null): number => text === null ? 0 : jsonBytes(text) - 2;
  const shared = room - jsonBytes({ ...row, title: '', first_line: row.first_line === null ? null : '' });
  // The first line is cut to its half, or to all that a shorter title leaves. The title then has whatever the line did not take.
  const first_line = row.first_line === null ? null : cutToJsonBytes(row.first_line, 2 + Math.max(Math.floor(shared / 2), shared - inside(row.title)));
  return { ...row, title: cutToJsonBytes(row.title, 2 + shared - inside(first_line)), first_line };
}
/** Meeting lanes over shared custody/candidates/append, and one approval core for every proposal. */
export function createPersonMeetingRuntimeV1(options: {
  readonly database: Database.Database; readonly sessions: Pick<PersonIdentitySessionApplication, 'authenticateAccess'>;
  /** One provider per tool; a stored source belongs to the provider whose cursor policy names its source adapter. */
  readonly providers: readonly PersonMeetingProviderV1[]; readonly processor: DecisionProcessorBundleV1;
  readonly approval: Omit<ApprovalWorkflowContextV1, 'state'>; readonly extraction_attempts: ExtractionAttemptStoreV1;
  /** Static, core-independent approval core options: the decided_at test seam, the after-record hook and the presenter. */
  readonly approval_core?: Pick<ApprovalCoreOptionsV1, 'now' | 'after_record' | 'presenter'>;
  /** Provider routes composed around the shared personal Authority runtime. */
  readonly provider_applications?: readonly ProviderHttpApplicationV1[];
  /** Test seam for MEETING_LANES. */
  readonly meeting_lanes?: number;
  /** The lifecycle's observation scope; each lane pass is a root under it, so staging content capture covers lanes. */
  readonly observation?: CoreRuntimeObservationScopeV1;
}) {
  const { database: db, providers, processor } = options, lanes = options.meeting_lanes ?? MEETING_LANES;
  if (providers.length === 0 || new Set(providers.map(p => p.id)).size !== providers.length || new Set(providers.map(p => p.cursor.policy.source_adapter_id)).size !== providers.length) {
    throw new Error('Personal meeting providers need distinct tools and source adapters');
  }
  // Each provider decodes only its own checkpoints, so every source is read through its owner's intake.
  const owners = new Map(providers.map(provider => [provider.cursor.policy.source_adapter_id, { provider, intake: new SqlitePersonMeetingIntakeV1(db, provider.cursor) }]));
  const ownerOf = (sourceAdapterId: string) => {
    const owner = owners.get(sourceAdapterId);
    if (!owner) throw new AuthorityOperationError('not_found', 'Meeting tool unavailable');
    return owner;
  };
  // Person, membership and settings reads do not decode a cursor; any provider's intake serves them.
  const intake = ownerOf(providers[0]!.cursor.policy.source_adapter_id).intake;
  const authenticate = personToolAuthenticationV1(options.sessions);
  const observed = new Map<string, { checked_at: string; error: string | null; next: number }>();
  // One approval core per runtime: routes, cycles and the publisher all read and decide through it.
  const workflowState = new SqliteApprovalWorkflowStateV1(db, {
    source_cursor_policies: providers.map(p => p.cursor.policy), processor_adapter_id: processor.processor_adapter_id,
  });
  const approvalState = bindApprovalWorkflowStateV1(workflowState, () => { if (db.inTransaction) throw new Error('Approval state transaction must be idle'); });
  let core: Promise<ApprovalCoreV1> | undefined;
  const approvals = (): Promise<ApprovalCoreV1> => core ??= createApprovalCoreV1(db, { ...options.approval, state: approvalState }, {
    ...options.approval_core,
    suggestions: (sourceKey, externalId) => intake.proposalSuggestions(sourceKey, externalId),
    projects: (actor, ids) => { for (const id of ids) intake.currentPerson(actor, id); },
  }).catch((error: unknown) => { core = undefined; throw error; });
  function settings(person: MeetingIntakePersonV1) {
    return canonicalSha256(intake.list(person).map(({ source_key, watch, folder_id, suggested_project_id, settings_revision }) => ({ source_key, watch, folder_id, suggested_project_id, settings_revision })));
  }
  async function lane(setting: MeetingIntakeSettingV1, fromCustody = false) {
    const { provider } = ownerOf(setting.source_adapter_id);
    // Pin the person's exact active membership; a source belongs to the person, not to a project.
    // Approval recovery itself can proceed without an active provider grant.
    let grant: string | undefined;
    const current = () => {
      intake.requireCurrent(setting);
      const now = intake.currentPerson(meetingIntakePersonV1(setting)).grant_sha256;
      if (grant !== undefined && now !== grant) throw new AuthorityOperationError('stale_access_state', 'Meeting access changed');
      grant = now;
    };
    const source = provider.source(setting, current);
    // A pull pins the grant before any spend; a retry from custody pins it here.
    if (fromCustody) current();
    const providerIntake = ownerOf(setting.source_adapter_id).intake;
    // The advance that drops a processed import from the queue records its project choices in the same transaction.
    // A retry from custody never pulls, so it is fenced by membership and settings, not by a provider observation.
    // Another import queued or cancelled during an extraction never discards its paid result: the advance is rebased.
    const state = new SqliteAuthorityMeetingProcessingStateV1(db, provider.cursor.policy, processor.processor_adapter_id, undefined, setting.source_key,
      fromCustody ? current : () => source.requireCurrent(),
      ({ expected_cursor, next_cursor }) => providerIntake.promoteConsumedImports(setting, expected_cursor, next_cursor),
      transition => providerIntake.rebase(transition));
    return { source, state };
  }
  type HeldRowV1 = { external_id: string; attempt: number; failure_stage: string; extraction_admission_sha256: string; review_lineage_id: string; review_input_sha256: string };
  /** One source's parked meetings, oldest first. IDs and allowlisted stages only. */
  function held(sourceKey: string): HeldRowV1[] {
    return db.prepare(`SELECT external_id, attempt, failure_stage, extraction_admission_sha256, review_lineage_id, review_input_sha256
      FROM authority_live_source_held_extractions_v1 WHERE source_key = ? ORDER BY held_at, review_lineage_id`).all(sourceKey) as HeldRowV1[];
  }
  /** Whether an operator authorized one more attempt for a parked meeting: one ledger read. */
  const authorized = (row: HeldRowV1) => options.extraction_attempts.inspect({
    admission_sha256: row.extraction_admission_sha256, review_lineage_id: row.review_lineage_id, review_input_sha256: row.review_input_sha256 })?.retry_authorized === true;
  // After a retry poll, a source's next retry waits a minute, so a retry that cannot reserve never blocks its intake.
  const retryAfter = new Map<string, number>();
  const retryReady = (sourceKey: string) => (retryAfter.get(sourceKey) ?? 0) <= Date.now() && held(sourceKey).some(authorized);
  /** The owner's status for a source: its oldest authorized held meeting, else its oldest held one, then any connection or access error. */
  function sourceError(sourceKey: string): string | null {
    const rows = held(sourceKey), granted = rows.find(authorized), first = granted ?? rows[0];
    const tooLong = first === undefined ? undefined : TOO_LONG.get(first.failure_stage);
    const parts = [first && `Meeting ${first.external_id} ${tooLong?.held ?? `is held after extraction attempt ${first.attempt} failed at ${first.failure_stage}`}. Later meetings continue. ${
      granted ? 'A retry is authorized and runs on the next check.' : tooLong?.again ?? 'An operator can authorize one more attempt.'}`, observed.get(sourceKey)?.error];
    const text = parts.filter(part => part !== undefined && part !== null).join(' ');
    return text === '' ? null : text;
  }
  // The breaker: after a transient provider failure no source starts a pass until this time; running ones finish.
  // Shutdown (settle with stop) starts none again.
  let pausedUntil = 0, stopped = false;
  // One pass per source at a time in this process saves wasted pulls; the attempt ledger's lease and the cursor
  // compare-and-swap keep passes in another process or after a restart correct.
  const inFlight = new Map<string, Promise<void>>();
  function track(setting: MeetingIntakeSettingV1, run: Promise<void>): Promise<void> {
    inFlight.set(setting.source_key, run.then(() => undefined, () => undefined).finally(() => inFlight.delete(setting.source_key)));
    return run;
  }
  /** One pass over one source: an authorized retry from custody, a freeze retry, or its next meeting. */
  async function runSource(setting: MeetingIntakeSettingV1, signal: AbortSignal): Promise<void> {
    // An authorized retry re-runs one parked meeting from custody, before this source's next intake.
    const retry = retryReady(setting.source_key);
    if (retry) retryAfter.set(setting.source_key, Date.now() + 60_000);
    try {
      intake.requireCurrent(setting);
      if (!retry && setting.watch === 'off' && ownerOf(setting.source_adapter_id).intake.checkpoint(setting.source_key).manual.length === 0) {
        // Only a failed freeze is left: retry it from the stored extraction, without the provider.
        const progressed = await (await approvals()).stagerForSource(setting.source_key).reconcilePendingDeliveries({ signal });
        // A full page or a freeze looks again at once (a frozen source drops out); a pass that froze nothing waits.
        observed.set(setting.source_key, { checked_at: new Date().toISOString(), error: null, next: Date.now() + (progressed === true ? 0 : 30_000) });
        return;
      }
      processor.assert_admission_commitments(readAdmittedMeetingProcessingCommitmentsV1(db, setting.source_key));
      const { source, state } = await lane(setting, retry);
      const stager = (await approvals()).stagerForSource(setting.source_key);
      const admission = await state.readAdmission();
      const { provider, intake: sourceIntake } = ownerOf(setting.source_adapter_id);
      const base = processor.create_processor(admission);
      const observedProcessor: DecisionProcessorAdapter = {
        identity: base.identity, validateConfig: config => base.validateConfig(config), healthCheck: context => base.healthCheck(context),
        async extract(meeting, context, operation) {
          return observeCoreRuntimeV1('extraction', async () => {
            // Which meeting, and what came out of it: diagnostic sinks only (a LangSmith trace's root inputs and outputs).
            observeCoreRuntimeDiagnosticV1({ kind: 'lifecycle', stage: 'extraction', event: 'started', data: { meeting: meeting.provenance.external_id, title: meeting.title ?? null } });
            try {
              const result = await base.extract(meeting, context, operation);
              annotateCoreRuntimeV1({ result: result.signals.length === 0 ? 'empty' : 'completed' });
              const count = (kind: string) => result.signals.filter(signal => signal.kind === kind).length;
              observeCoreRuntimeDiagnosticV1({ kind: 'lifecycle', stage: 'extraction', event: 'succeeded', data: { decisions: count('decision'), actions: count('action'), rationales: count('rationale') } });
              return result;
            } catch (error) {
              observeCoreRuntimeDiagnosticV1({ kind: 'lifecycle', stage: 'extraction', event: 'failed', error_kind: coreRuntimeDiagnosticErrorKindV1(error) });
              throw error;
            }
          });
        },
      };
      const cycle = new AdmittedMeetingProcessingCycleV1({ source, state, processor: observedProcessor, extraction_attempts: options.extraction_attempts,
        source_cursor_policy: provider.cursor.policy, stager,
        source_ingestion: { store: new SqliteSourceAdmissionStoreV1(db, delivered => {
          source.requireCurrent(); state.assertCurrentSourceAdmission(source.identity);
          if (provider.cursor.write(sourceIntake.checkpoint(setting.source_key)) !== admission.source.cursor) throw new AuthorityOperationError('stale_access_state', 'Meeting intake changed during acquisition');
          // Same transaction as the admission: a watch delivery's suggested project becomes the meeting's suggestion.
          sourceIntake.recordAdmission(setting, delivered.item.external_id);
        }),
          scope: { organization_id: setting.organization_id, custody_ref: `person:${setting.membership_id}`, access_policy_ref: `personal-meeting:${setting.source_key}`, analysis_policy: 'automatic' } },
      });
      const outcome = await (retry ? cycle.retryHeldOnce(signal) : cycle.runOnce(signal));
      if (outcome.kind === 'held' || outcome.kind === 'retry_scheduled') annotateCoreRuntimeV1({ result: outcome.kind === 'held' ? 'held' : 'retry_pending' });
      if ((outcome.kind === 'held' || outcome.kind === 'retry_scheduled') && TRANSIENT_STAGES.has(outcome.stage)) pausedUntil = Date.now() + 60_000;
      const queued = retry || sourceIntake.checkpoint(setting.source_key).manual.length > 0 || (outcome.cursor_advanced && !outcome.kind.startsWith('empty'));
      // A pull that left its queue where it was never re-pulls at once: an automatic retry, or a head in flight elsewhere
      // (another process, or a crash's unexpired lease), waits a minute; anything else (a lost compare-and-swap) about
      // one former cycle.
      const floor = retry || (outcome.cursor_advanced && !outcome.kind.startsWith('empty')) ? 0 : outcome.kind === 'in_flight' || outcome.kind === 'retry_scheduled' ? 60_000 : 30_000;
      observed.set(setting.source_key, { checked_at: new Date().toISOString(), error: null, next: Date.now() + (queued || outcome.kind === 'retry_scheduled' ? floor : 300_000) });
    } catch (error) {
      signal.throwIfAborted();
      const remaining = ownerOf(setting.source_adapter_id).intake.checkpoint(setting.source_key);
      const watching = intake.list().some(s => s.source_key === setting.source_key && s.watch !== 'off');
      // Nothing left to retry: no watch, the import queue is empty, every proposal of this source is frozen, and no granted retry is due.
      if (!watching && remaining.manual.length === 0 && !workflowState.listPendingApprovalSourceKeys().includes(setting.source_key)
        && !retryReady(setting.source_key)) { observed.delete(setting.source_key); return; }
      // Fixed, content-free status; one broken grant cannot starve another person's work. A failed retry is already
      // deferred, so the source's intake goes next.
      observed.set(setting.source_key, { checked_at: new Date().toISOString(),
        error: 'Meeting intake needs attention. Check the connection and folder access.', next: Date.now() + (retry ? 0 : 60_000) });
      if (!(error instanceof AuthorityOperationError) && !(error instanceof Error)) throw error;
    }
  }
  // Decisions survive disconnect/restart and need no provider access. A source whose provider is not selected in
  // this runtime keeps its decisions until it is (the core's state does not route to it).
  // Recovery keeps going past a row that cannot publish; append reports it. Both throw when the core cannot be created.
  let after = '';
  /** Sources due a pass and not running one, round-robin from the last one started. */
  function due(): MeetingIntakeSettingV1[] {
    // Shutdown and the breaker start no pass on any source; a targeted pass (the staging canary) still runs.
    if (stopped || Date.now() < pausedUntil) return [];
    // A source with an unfrozen proposal stays eligible until its freeze succeeds, even with nothing left to import.
    // So does a source with a parked meeting whose retry an operator authorized. A source already in flight is skipped.
    // Cheap checks first: a source's held rows are read, and its grants inspected, only when it is otherwise due.
    const unfrozen = new Set(workflowState.listPendingApprovalSourceKeys());
    const eligible = intake.list().filter(s => !inFlight.has(s.source_key) && owners.has(s.source_adapter_id) && (observed.get(s.source_key)?.next ?? 0) <= Date.now()
      && (s.watch !== 'off' || ownerOf(s.source_adapter_id).intake.checkpoint(s.source_key).manual.length > 0 || unfrozen.has(s.source_key) || retryReady(s.source_key)));
    return [...eligible.filter(s => s.source_key > after), ...eligible.filter(s => s.source_key <= after)];
  }
  /**
   * Starts detached passes on due sources until `lanes` run; each lane calls `settled`, then tops up again. Nothing
   * awaits between the in-flight check and `track`, so a lane and a targeted pass never double-start a source.
   */
  function topUp(signal: AbortSignal, report: (failure: unknown) => void, settled?: () => void): void {
    for (const setting of signal.aborted ? [] : due()) {
      if (inFlight.size >= lanes) return;
      after = setting.source_key;
      // Each lane pass is its own trace, so concurrent lanes never annotate one another's spans.
      track(setting, observeCoreRuntimeRootV1('worker_execution', () => runSource(setting, signal), options.observation))
        .catch((failure: unknown) => { if (!signal.aborted) report(failure); });
      // The entry settles after it is removed, so the top-up sees the freed lane. It waits a macrotask first, so a run
      // of quick passes never starves timers or requests.
      void inFlight.get(setting.source_key)!.then(() => new Promise<void>(resolve => { settled?.(); setImmediate(resolve); }))
        .then(() => topUp(signal, report, settled)).catch(report);
    }
  }
  // Meetings and their approvals; search is the Authority's own processing.
  const processing: OrganizationAuthorityProcessingCycleV1 & Required<Pick<OrganizationAuthorityProcessingCycleV1, 'recoverV4Appends' | 'pollAndStageAdmittedMeetings' | 'appendFinalizedApprovalsToV4'>> = {
    async recoverV4Appends(signal) { await (await approvals()).processing.recoverV4Appends(signal); },
    async appendFinalizedApprovalsToV4(signal) { await (await approvals()).processing.appendFinalizedApprovalsToV4(signal); },
    async reconcileApprovalPresentations(signal) { return (await approvals()).processing.reconcileApprovalPresentations?.(signal); },
    async pollAndStageAdmittedMeetings(signal, report, settled) {
      // Given a reporter, keep up to `lanes` sources running in detached lanes; a direct caller runs one pass in place.
      if (report !== undefined) return topUp(signal, report, settled);
      const [setting] = due();
      if (!setting) return;
      after = setting.source_key;
      await track(setting, runSource(setting, signal));
    },
    // A settled lane tops up after a macrotask, so always look again after one, even when nothing is in flight now.
    async settle(stop) {
      if (stop === true) stopped = true;
      do { await Promise.all(inFlight.values()); await new Promise(resolve => setImmediate(resolve)); } while (inFlight.size > 0);
    },
  };
  /** Waits for any pass already running on this source, then runs one more whether or not its next poll is due. */
  async function pollAndStageSource(sourceKey: string, signal: AbortSignal): Promise<void> {
    for (let running = inFlight.get(sourceKey); running !== undefined && !signal.aborted; running = inFlight.get(sourceKey)) {
      let wake!: () => void;
      await Promise.race([running, new Promise<void>(resolve => { wake = resolve; signal.addEventListener('abort', wake, { once: true }); })]);
      signal.removeEventListener('abort', wake);
    }
    signal.throwIfAborted();
    const setting = intake.list().find(s => s.source_key === sourceKey && owners.has(s.source_adapter_id));
    if (!setting) throw new AuthorityOperationError('not_found', 'Meeting source unavailable');
    return track(setting, runSource(setting, signal));
  }
  /** True when the access check passes, false when it refuses; any other failure is rethrown. */
  function allowed(check: () => unknown): boolean {
    try { check(); return true; }
    catch (error) { if (error instanceof AuthorityOperationError) return false; throw error; }
  }
  /**
   * The proposal one of this reviewer's published records decided, by the record's own approval id (a run's event_ref): the
   * receipt of that reviewer's decision names it. Another reviewer's record, or one not yet published, has none.
   */
  function proposalOfRecord(reviewer: MeetingIntakePersonV1, recordApprovalId: string): string | undefined {
    return publishedApprovalOfRecordV1(db, reviewer, { approval_id: recordApprovalId })?.approval_id;
  }
  function reviewView(view: ApprovalProposalViewV1): PersonMeetingReviewV2 {
    return { approval_id: view.approval_id, title: view.title, project_ids: view.project_ids, status: view.status, decided_on: view.decided_on, ...approvalProposalSummaryV1(view.snapshot_json),
      records: view.records.map(record => ({ approval_id: record.approval_id, project_ids: record.project_ids, ...(record.private === true ? { private: true as const } : {}) })) };
  }
  /**
   * One page of a reviewer's list, from the start or from just after a cursor's place: rows in the list's order for as long
   * as they fit the response, so a list of any length is answered and none fails for its size (ADR-0055). `next_cursor` is
   * there only when a row is left: it names the last row given, and the next page is read after that row. A page keeps room
   * for the cursor it gives and for nothing else, so the last page, which gives none, may fill the whole response.
   */
  function reviewPage(core: ApprovalCoreV1, reviewer: MeetingIntakePersonV1, after: ApprovalProposalPlaceV1 | undefined): PersonReviewResultsV1['reviews'] {
    const reviews: PersonMeetingReviewV2[] = [], places: ApprovalProposalPlaceV1[] = [];
    // The JSON bytes of the rows taken, commas included, and whether the list has a row this page does not give.
    let bytes = 0, more = false;
    // Rows are taken for as long as they fit a last page; a page's first row is always taken. The list builds each view only
    // as it is asked for, so this reads the page's rows and the one that did not fit, and never the rest of the list to
    // learn whether the page is the last.
    for (const { place, view } of core.proposalsAfter(reviewer, after)) {
      const row = reviewView(view), size = jsonBytes(row) + (reviews.length === 0 ? 0 : 1);
      if (reviews.length > 0 && bytes + size > reviewRowsRoom()) { more = true; break; }
      bytes += size; reviews.push(row); places.push(place);
    }
    for (;;) {
      // With a row left, the page gives the cursor of its last row, and needs room for that too.
      const next_cursor = more ? encodePersonReviewsCursorV1(reviewer, places.at(-1)!) : undefined, room = reviewRowsRoom(next_cursor);
      // Rows that leave their cursor no room give up the last of them: it starts the next page, whole, and is read again there.
      if (bytes > room && reviews.length > 1) { bytes -= jsonBytes(reviews.pop()) + 1; places.pop(); continue; }
      // A row alone on its page has no other page to go to: it is cut to the room this one has.
      if (bytes > room) reviews[0] = fitReviewRow(reviews[0]!, room);
      return next_cursor === undefined ? { reviews } : { reviews, next_cursor };
    }
  }
  /**
   * The card's items: every decision and action in brief order with where it goes. Pending, each starts at the suggestion
   * the reviewer can read now ([] = Only me) and an action's owner is the meeting's proposal, editable; decided, each shows
   * its route (null = not kept; `private` when kept for the reviewer alone inside its projects) and its confirmed owner. A
   * rejection kept nothing.
   */
  function reviewItems(view: ApprovalProposalViewV1, proposed: ReadonlyMap<string, string>): PersonReviewResultsV1['review_open']['items'] {
    const routes = new Map((view.routes ?? []).map(route => [route.signal_id, route]));
    const confirmed = new Map((view.confirmed_owners ?? []).map(owner => [owner.signal_id, owner.owner]));
    const decided = view.routes !== null;
    return approvalReviewV1(view.snapshot_json).items.map(item => {
      const owner = item.kind !== 'action' ? null : (decided ? confirmed.get(item.signal_id) : proposed.get(item.signal_id)) ?? null;
      const route = decided ? routes.get(item.signal_id) : undefined;
      return { ...item, owner, owner_editable: view.status === 'pending' && owner !== null,
        project_ids: decided ? route?.project_ids ?? null : view.project_ids, ...(route?.private === true ? { private: true as const } : {}) };
    });
  }
  /** The person-owned review application behind `/v1/person/reviews`. */
  async function reviewResult(input: PersonReviewOperationV1, token: string, person: MeetingIntakePersonV1, current: () => void): Promise<unknown> {
    // Reviews belong to the person who brought the meeting in, whatever projects it suggests.
    const reviewer = allowed(() => intake.currentPerson(person)) ? person : null;
    if (input.operation === 'reviews') {
      if (reviewer === null) return { reviews: [] };
      let after: ApprovalProposalPlaceV1 | undefined;
      // A cursor names a place in this reviewer's own list and nothing else. One that does not read as that is refused
      // with its reason, never guessed at.
      try { after = input.cursor === undefined ? undefined : decodePersonReviewsCursorV1(input.cursor, reviewer); }
      catch { throw new AuthorityOperationError('invalid_request', 'Review cursor is not one this list gave'); }
      return reviewPage(await approvals(), reviewer, after);
    }
    if (!reviewer) throw new AuthorityOperationError('not_found', 'Meeting review unavailable');
    const approvalCore = await approvals();
    // review_open also takes one of the proposal's published records' own approval ids (a run's event_ref, which a
    // follow-ups list links): it opens the proposal's review, under the proposal's approval id. A decision never does.
    const byRecord = (id: string) => { const proposal = proposalOfRecord(person, id); return proposal === undefined ? undefined : approvalCore.proposal(proposal); };
    const view = approvalCore.proposal(input.approval_id) ?? (input.operation === 'review_open' ? byRecord(input.approval_id) : undefined);
    if (!view || view.reviewer.organization_id !== person.organization_id || view.reviewer.principal_id !== person.principal_id
      || view.reviewer.membership_id !== person.membership_id) throw new AuthorityOperationError('not_found', 'Meeting review unavailable');
    if (input.operation === 'review_open') return observeCoreRuntimeSyncV1('approval_review', () => {
      annotateCoreRuntimeV1({ approval_id: coreRuntimeIdentityV1('approval', view.approval_id), approval_surface: 'desktop' });
      const projects = new SqlitePersonListDirectoryV1(db).joinedProjects(options.sessions.authenticateAccess({ access_token: token })).projects;
      const names = new Map(projects.filter(project => project.status === 'active').map(project => [project.project_id, project.name]));
      const review = approvalReviewV1(view.snapshot_json);
      const items = reviewItems(view, new Map(approvalCore.ownerProposals(view.approval_id).map(owner => [owner.signal_id, owner.proposed])));
      // Names for the projects the items name, as far as the reviewer can read them: a suggestion is never access.
      const named = [...new Set(items.flatMap(item => item.project_ids ?? []))].sort();
      const row = reviewView(view);
      const opened = { review: row, snapshot_sha256: view.snapshot_sha256, participants: review.participants, items, reasons: review.reasons,
        suggested_projects: named.flatMap(project_id => {
          const name = names.get(project_id as `prj_${string}`); return name === undefined ? [] : [{ project_id: project_id as `prj_${string}`, name }];
        }), records: row.records };
      annotateCoreRuntimeV1({ result: 'returned' });
      return opened;
    });
    const action = input;
    const decided = approvalCore.decide('desktop', { approval_id: action.approval_id, command_id: action.command_id, snapshot_sha256: action.snapshot_sha256 as `sha256:${string}`,
      action: action.action, routes: action.routes, owners: action.owners }, () => {
      current(); const a = authenticate(token);
      return { actor: { organization_id: a.organization_id, principal_id: a.principal_id, membership_id: a.membership_id }, evidence: { kind: 'person-session', sha256: a.authorization_sha256 } };
    });
    if (decided.kind === 'already_decided') return { status: decided.status, decided_on: decided.surface };
    if (decided.kind === 'stale') throw new AuthorityOperationError('stale_access_state', 'Meeting review has changed');
    return { status: decided.status, decided_on: decided.surface };
  }
  const application: ProviderHttpApplicationV1 = {
    routes: [{ route_id: 'personal-meetings', method: 'POST', path: PERSON_MEETINGS_PATH_V2 },
      { route_id: 'personal-reviews', method: 'POST', path: PERSON_REVIEWS_PATH_V1 }],
    async accept(request) {
      if (request.route_id !== 'personal-meetings' && request.route_id !== 'personal-reviews') throw new AuthorityOperationError('not_found', 'Meeting route unavailable');
      const header = request.headers.authorization;
      if (!header?.startsWith('Bearer ') || !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.content_type ?? '')) throw new AuthorityOperationError('invalid_request', 'Invalid meeting request');
      const token = header.slice(7), authorization = authenticate(token), person = meetingIntakePersonV1(authorization);
      const current = () => { request.signal?.throwIfAborted(); if (canonicalSha256(authenticate(token)) !== canonicalSha256(authorization)) throw new AuthorityOperationError('stale_access_state', 'Person session changed'); };
      if (request.route_id === 'personal-reviews') {
        let input;
        try { input = validatePersonReviewRequestV1(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(request.raw_body))); }
        catch { throw new AuthorityOperationError('invalid_request', 'Invalid review request'); }
        const body = await reviewResult(input, token, person, current); current();
        return { status: 200, body: validatePersonReviewResultV1(input.operation, body) };
      }
      let input;
      try { input = validatePersonMeetingRequestV2(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(request.raw_body))); }
      catch { throw new AuthorityOperationError('invalid_request', 'Invalid meeting request'); }
      const provider = providers.find(p => p.id === input.tool_id);
      if (!provider) throw new AuthorityOperationError('not_found', 'Meeting tool unavailable');
      const result = async (): Promise<unknown> => {
        if (provider.capture) return provider.capture(input, options.sessions.authenticateAccess({ access_token: token }), current, request.signal);
        if (input.operation === 'share_summary' || input.operation === 'draft_tasks' || input.operation === 'capture_status' ||
            input.operation === 'replay_summary' || input.operation === 'replay_tasks') {
          throw new AuthorityOperationError('not_found', 'Capture workflow unavailable');
        }
        if (input.operation === 'cancel_import') {
          const setting = intake.list(person).find(s => s.source_key === input.source_key);
          if (!setting) throw new AuthorityOperationError('not_found', 'Meeting import unavailable');
          const owner = ownerOf(setting.source_adapter_id);
          owner.intake.cancelImport(setting, input.meeting_id, current);
          observed.delete(setting.source_key); return { status: 'cancelled' };
        }
        // Stopping needs no provider session and no project access, and leaves no status from the stopped watch behind.
        if (input.operation === 'watch' && input.watch === 'off') {
          current(); const stopped = db.transaction(() => {
            if (settings(person) !== input.settings_sha256) throw new AuthorityOperationError('stale_access_state', 'Meeting settings changed. Reload them.');
            const old = intake.list(person).find(s => s.watch !== 'off'); if (old) ownerOf(old.source_adapter_id).intake.watch(old, { watch: 'off', folder_id: null }, null, current);
            return old;
          }).immediate();
          if (stopped) observed.delete(stopped.source_key);
          return { status: 'saved' };
        }
        const linked = provider.tool(token).personal_status === 'linked';
        let session: Awaited<ReturnType<PersonMeetingProviderV1['open']>> | null = null;
        if (linked) {
          try { session = await provider.open(person, current, request.signal); }
          catch (error) { current(); if (input.operation !== 'home') throw error; }
        }
        if (input.operation === 'home') {
          let folders: PersonMeetingResultsV2['home']['folders'] = [];
          if (session !== null) {
            try { folders = await session.folders(); }
            catch { current(); request.signal?.throwIfAborted(); session = null; }
          }
          return { connected: session !== null, email: session?.email ?? null, workspace: session?.workspace ?? null, folders, settings_sha256: settings(person),
            sources: intake.list(person).filter(s => s.source_adapter_id === provider.cursor.policy.source_adapter_id).map(s => {
              const owner = ownerOf(s.source_adapter_id), checkpoint = owner.intake.checkpoint(s.source_key);
              return { source_key: s.source_key, watch: s.watch, folder_id: s.folder_id, project_id: s.suggested_project_id,
                baseline: owner.provider.cursor.ready(checkpoint), pending_imports: checkpoint.manual,
                checked_at: observed.get(s.source_key)?.checked_at ?? null, error: sourceError(s.source_key) ?? owner.provider.cursor.acquisitionStatus?.(checkpoint) ?? null };
            }) };
        }
        if (!session) throw new AuthorityOperationError('unauthorized', 'Connect your meeting account first');
        if (input.operation === 'browse') return session.browse(input.folder_id);
        if (input.operation === 'open') return session.preview(input.meeting_id);
        const project = input.project_id;
        const grant = intake.currentPerson(person, project).grant_sha256;
        const currentProject = () => {
          session.current(); current();
          if (intake.currentPerson(person, project).grant_sha256 !== grant) throw new AuthorityOperationError('stale_access_state', 'Meeting project access changed');
          // Synthetic staging submissions stay owner-only. Desktop capture belongs to each member.
          if (input.operation === 'submit' && provider.member_submission !== true && options.sessions.authenticateAccess({ access_token: token }).membership_type !== 'owner') {
            throw new AuthorityOperationError('unauthorized', 'Only an owner can submit meetings to this tool');
          }
        };
        if (input.operation === 'submit') {
          currentProject();
          if (!session.submit) throw new AuthorityOperationError('not_found', 'Meeting submission unavailable');
        }
        // Check what the watch reads with its worker's own listing, so an unreadable folder or a window over the cap fails
        // Save, not every later pull; the worker records the window from the durable pending cursor without holding this
        // request. A submitted meeting has nothing to preview yet.
        if (input.operation === 'watch') {
          if (!session.watchable) throw new AuthorityOperationError('not_found', 'Meeting watch unavailable');
          await session.watchable({ watch: input.watch, folder_id: input.folder_id });
        } else if (input.operation === 'import') await session.preview(input.meeting_id);
        return db.transaction(() => {
          currentProject();
          if (input.operation === 'watch' && settings(person) !== input.settings_sha256) throw new AuthorityOperationError('stale_access_state', 'Meeting settings changed. Reload them.');
          const providerIntake = ownerOf(provider.cursor.policy.source_adapter_id).intake;
          const setting = ensurePersonMeetingSourceV1(providerIntake, { provider, person, session, commitments: id => processor.current_commitments(id), current: currentProject });
          // The source owns submission persistence; its immutable id makes a queue retry safe.
          const submitted = input.operation === 'submit' ? session.submit!(input.meeting) : null;
          // A watch's or an import's project is only a suggestion; neither changes the source.
          if (input.operation === 'watch') providerIntake.watch(setting, { watch: input.watch, folder_id: input.folder_id }, project, currentProject);
          else providerIntake.enqueue(setting, input.operation === 'submit' ? submitted! : input.meeting_id, project, currentProject);
          observed.delete(setting.source_key);
          if (input.operation === 'submit') return { status: 'queued', meeting_id: submitted };
          return { status: input.operation === 'watch' ? 'saved' : 'queued' };
        }).immediate();
      };
      const body = await result(); current();
      return { status: 200, body: validatePersonMeetingResultV2(input.operation, body) };
    },
  };
  /** Queues meetings for a person through one tool, without an HTTP session (the staging canary). */
  async function queue(input: { readonly person: MeetingIntakePersonV1; readonly tool_id: string; readonly meeting_ids: readonly string[]; readonly signal?: AbortSignal }) {
    const provider = providers.find(p => p.id === input.tool_id);
    if (!provider) throw new AuthorityOperationError('not_found', 'Meeting tool unavailable');
    const setting = await queuePersonMeetingsV1({ database: db, provider, person: input.person, meeting_ids: input.meeting_ids, commitments: id => processor.current_commitments(id),
      ...(input.signal === undefined ? {} : { signal: input.signal }) });
    observed.delete(setting.source_key);
    return setting;
  }
  /**
   * A provider's connection routes, with one addition: a person's own Disconnect first stops their watch on that tool.
   * A source is one person's one tool account, so the account they connect next is another source, with no watch and
   * nothing seen. A watch left on the former account's source could never read again and would fail every pass.
   * The watch stops before the provider disconnects, so the account pin never ends with the watch still on, and a watch
   * saved after a later reconnect is not this Disconnect's to stop. If the watch cannot be stopped the request fails
   * with the connection as it was. Queued imports stay pending, and what was kept stays (ADR-0030).
   */
  function connectionRoutes(provider: PersonMeetingProviderV1): ProviderHttpApplicationV1 {
    const connection = provider.connection_http;
    return { ...connection, async accept(request) {
      // The shared connection application names its four verbs `<tool>-<verb>`.
      if (request.route_id !== `${provider.id}-disconnect`) return connection.accept(request);
      // A valid session is enough to stop the watch, so every request the provider can accept has stopped it first;
      // without one nothing is stopped and the provider answers as it always did. The accepted cost: a signed-in person's
      // Disconnect that the provider then refuses for its shape may already have stopped their watch, which is fine,
      // because only the person's own client sends this request and they asked to disconnect.
      let person: MeetingIntakePersonV1;
      try { person = meetingIntakePersonV1(authenticate(request.headers.authorization?.slice(7) ?? '')); }
      catch { return connection.accept(request); }
      const watched = intake.list(person).find(s => s.watch !== 'off' && s.source_adapter_id === provider.cursor.policy.source_adapter_id);
      if (watched) {
        ownerOf(watched.source_adapter_id).intake.watch(watched, { watch: 'off', folder_id: null }, null, () => {});
        observed.delete(watched.source_key);
      }
      return connection.accept(request);
    } };
  }
  return { applications: [...providers.map(connectionRoutes), ...(options.provider_applications ?? []), application], processing, queue, pollAndStageSource,
    tools: async (token: string) => providers.filter(p => p.listed !== false).map(p => p.tool(token)), approvals,
    /**
     * The change check's `reviews` area (desktop refresh and notifications v1, ADR-0036): each meeting `reviews` lists for a
     * person, by approval id and status only, behind the same membership check. The approval core is ready once this resolves,
     * so the read it returns is synchronous and runs inside the check's read transaction.
     */
    async reviewStatuses(): Promise<PersonReviewStatusesV1> {
      const core = await approvals();
      return person => {
        const reviewer = meetingIntakePersonV1(person);
        return allowed(() => intake.currentPerson(reviewer)) ? core.proposalStatuses(reviewer) : [];
      };
    },
    close() {} };
}
/**
 * Opens the shared runtime over the Authority's state directory: the extraction-attempt ledger, the Authority
 * signer and the record appender. The composition root selects the providers it serves; none is built in.
 */
export function openPersonMeetingRuntimeV1(options: {
  readonly state_directory: string; readonly sessions: Pick<PersonIdentitySessionApplication, 'authenticateAccess'>;
  readonly resources: PersonHttpRuntimeResourcesV1; readonly processor: DecisionProcessorBundleV1;
  readonly projectors: RecordPolicyFactProjectorRegistryV1; readonly providers: readonly PersonMeetingProviderV1[];
  /** The after-record hook and presenter of the shared approval core. */
  readonly approval_core?: Pick<ApprovalCoreOptionsV1, 'after_record' | 'presenter'>;
  readonly provider_applications?: readonly ProviderHttpApplicationV1[];
  /** The service's observation scope, for the meeting lanes' roots. */
  readonly observation?: CoreRuntimeObservationScopeV1;
}) {
  const { coordinates, database, record } = options.resources;
  const attempts = openExtractionAttemptStoreV1(join(options.state_directory, 'extraction-attempts.sqlite'), coordinates);
  try {
    const signer = FileOrganizationAuthoritySigner.openExisting({ directory: join(options.state_directory, 'keys'), ...coordinates });
    const runtime = createPersonMeetingRuntimeV1({ database, sessions: options.sessions, processor: options.processor, extraction_attempts: attempts,
      ...(options.approval_core === undefined ? {} : { approval_core: options.approval_core }),
      ...(options.provider_applications === undefined ? {} : { provider_applications: options.provider_applications }),
      ...(options.observation === undefined ? {} : { observation: options.observation }),
      approval: { coordinates, signer, on_terminal_action_queued: options.resources.on_processing_queued, record_append: new OrganizationRecordAppenderV4(record, coordinates, options.projectors), next_envelope_id: () => `env_${randomUUID()}` },
      providers: options.providers,
    });
    return { ...runtime, close() { runtime.close(); attempts.close(); } };
  } catch (error) { attempts.close(); throw error; }
}
