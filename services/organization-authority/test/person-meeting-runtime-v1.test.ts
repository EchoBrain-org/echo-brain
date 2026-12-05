import { SqliteProjectContextRepositoryV1 } from '../src/adapters/persistence/sqlite/project-context-v1.js';
import { openDesktopMeetingProvider } from '../src/composition/desktop-meeting-provider.js';
import { createAskFollowUpSinksV1 } from '../src/composition/ask-follow-up-sink-v1.js';
import { SqliteImpactItemsV1 } from '../src/adapters/persistence/sqlite/impact-items-v1.js';
import { SqliteOpenItemPeopleV1 } from '../src/adapters/persistence/sqlite/open-item-people-v1.js';
import { askFollowUpItemIdV1 } from '@echo-brain/organization-authority-kernel/answer-composition/agentic-ask-v1';
import { meetingTaskLine, readMeetingModel } from '../src/composition/desktop-meeting-model.js';
import { SqlitePersonOriginalContextRetrievalV1 } from '../src/adapters/persistence/sqlite/person-original-context-retrieval-v1.js';
import { SqlitePersonOriginalItemsV1 } from '../src/adapters/persistence/sqlite/person-original-items-v1.js';
import { createPersonListRouteV1 } from '../src/composition/person-list-v1-route.js';
import { createPersonSourceEvidenceRouteV1 } from '../src/composition/person-source-evidence-route.js';
import { SqlitePersonListDirectoryV1 } from '../src/adapters/persistence/sqlite/person-list-directory-v1.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStagingSyntheticPersonalMeetingProviderV1, StagingSyntheticMeetingStoreV1 } from '@echo-brain/provider-synthetic-demo/staging-synthetic-personal-meeting-provider-v1';
const refusal = vi.hoisted(() => ({ next: 0 }));
vi.mock('@echo-brain/organization-protocol', async (importOriginal) => {
  const original = await importOriginal<typeof import('@echo-brain/organization-protocol')>();
  return { ...original, validateApprovedDecisionSnapshotV2(value: unknown) {
    if (refusal.next > 0) { refusal.next--; throw new Error('snapshot refused by the record codec'); }
    return original.validateApprovedDecisionSnapshotV2(value);
  } };
});
import { canonicalSha256 } from '@echo-brain/federation-protocol';
import { approvalRecordIdV2 } from '@echo-brain/organization-protocol';
import { AuthorityOperationError } from '@echo-brain/organization-authority-kernel/domain/errors';
import { coreRuntimeIdentityV1, observeCoreRuntimeDiagnosticV1, observeCoreRuntimeRootV1, observeCoreRuntimeV1, type CoreRuntimeObservationV1, type CoreRuntimeObservationScopeV1 } from '@echo-brain/organization-authority-kernel/shared/core-runtime-observation-v1';
import { PERSON_TOOL_COLLECTION_RESPONSE_MAX_BYTES_V1, validatePersonReviewResultV1, type PersonMeetingOperationV2, type PersonMeetingResultsV2, type PersonOpenRefV1, type PersonReviewOperationV1, type PersonReviewResultsV1 } from '@echo-brain/organization-api';
import type { MeetingDocument } from '@echo-brain/organization-processing/core';
import { createGranolaMcpV1 } from '@echo-brain/provider-granola/granola-mcp-v1';
import { GRANOLA_MEETING_NORMALIZER_VERSION_V1 } from '@echo-brain/provider-granola/granola-meeting-normalizer-v1';
import { GranolaWatchSourceV1, readGranolaCheckpointV1, writeGranolaCheckpointV1, GRANOLA_WATCH_CURSOR_POLICY_V1, GRANOLA_PERSONAL_CHECKPOINT_CODEC_V1 } from '@echo-brain/provider-granola/granola-watch-source-v1';
import { SqliteExtractionAttemptStoreV1 } from '@echo-brain/organization-processing/adapters/persistence/sqlite-extraction-attempt-store-v1';
import { AdapterError } from '@echo-brain/organization-processing/core/contracts/adapter';
import { ExtractionInputTooLongError, providerStatusError } from '@echo-brain/organization-processing/llm/llm-provider';
import { LlmDecisionProcessor } from '@echo-brain/organization-processing/llm/llm-decision-processor';
import type { DecisionProcessorBundleV1 } from '@echo-brain/organization-processing/ports/decision-processor-bundle-v1';
import { createLangSmithRuntimeV1 } from '../src/composition/observability/langsmith-runtime-v1.js';
import { uploadedRuns } from './fixtures/langsmith-uploads.js';
import { STAGING_AUTHORITY_ORIGIN_V1 } from '@echo-brain/organization-authority-kernel/composition/staging-authority-environment-v1';
import { writeFileSync } from 'node:fs';
import { SqliteAuthorityMeetingProcessingStateV1 } from '@echo-brain/organization-processing/admitted-meeting-processing/sqlite-authority-meeting-processing-state-v1';
import { createPersonMeetingRuntimeV1, type PersonMeetingProviderV1 } from '../src/composition/person-meeting-runtime-v1.js';
import { openGranolaPersonMeetingProviderV1 } from '../src/composition/granola-person-live-runtime-v1.js';
import { fakeConfluenceNangoV1 } from './fixtures/fake-confluence-v1.js';
import { SqlitePersonMeetingIntakeV1 } from '../src/adapters/persistence/sqlite/person-meeting-intake-v1.js';
import { approvalContextFixture } from './fixtures/approval-core.js';
import { validateApprovalDecisionRequestV1, type AfterApprovedRecordEventV1 } from '../src/composition/approval-core-v1.js';
import { encodePersonListCursorV1, encodePersonReviewsCursorV1, PERSON_LIST_START_V1 } from '../src/composition/person-list-cursor-v1.js';
import { authorization, addMembership } from './fixtures/project-context-sqlite.js';
import { meeting as original, decisions } from '../../../packages/organization-processing/test/admitted-meeting-processing/fixtures/sqlite-meeting-state.js';
const id = '00000000-0000-4000-8000-000000000001';
const folder = '00000000-0000-4000-8000-000000000002';
const project = 'prj_00000000-0000-4000-8000-000000000003';
const projectB = 'prj_00000000-0000-4000-8000-000000000013';
const foreignProject = 'prj_00000000-0000-4000-8000-000000000023';
const ledgers: SqliteExtractionAttemptStoreV1[] = [];
afterEach(() => { for (const ledger of ledgers.splice(0)) ledger.close(); });
/** `actions` adds that many unowned actions (act-2, act-3, …) to what the extractor finds; `reasonsOnly` finds one rationale and nothing else. */
async function fixture(options: { readonly transcriptOnly?: boolean; readonly ownedAction?: boolean; readonly actions?: number; readonly started?: string; readonly path?: string; readonly reasonsOnly?: boolean;
  /** The meeting's own time zone (with `started`), and each action's deadline by its signal id. */
  readonly timezone?: string; readonly due?: Readonly<Record<string, string>> } = {}) {
  const f = await approvalContextFixture(options.path === undefined ? {} : { path: options.path });
  f.db.prepare('INSERT INTO authority_project_authorization_state_v1 VALUES (?,0,?)').run(f.actor.organization_id, new Date().toISOString());
  const person = { organization_id: f.actor.organization_id, principal_id: f.actor.principal_id, membership_id: f.actor.membership_id };
  const other = { ...person, principal_id: 'prn_00000000-0000-4000-8000-000000000011', membership_id: 'mem_00000000-0000-4000-8000-000000000012' };
  addMembership(f.db, { ...other, membership_type: 'employee' }, 'Other', 'other@example.test');
  // Project readers who never import anything: one for project A, one for project B.
  const readerA = { ...person, principal_id: 'prn_00000000-0000-4000-8000-000000000021', membership_id: 'mem_00000000-0000-4000-8000-000000000022' };
  const readerB = { ...person, principal_id: 'prn_00000000-0000-4000-8000-000000000031', membership_id: 'mem_00000000-0000-4000-8000-000000000032' };
  addMembership(f.db, { ...readerA, membership_type: 'employee' }, 'Reader A', 'reader-a@example.test');
  addMembership(f.db, { ...readerB, membership_type: 'employee' }, 'Reader B', 'reader-b@example.test');
  const actors = { owner: person, other, 'reader-a': readerA, 'reader-b': readerB } as const;
  let active = true, extracted = 0, duringPull: (() => void | Promise<void>) | undefined, duringExtract: (() => void | Promise<void>) | undefined, failExtraction: unknown, edition = '', pulls = 0;
  // One durable attempt ledger per Authority, shared by every runtime the test creates.
  const ledger = new SqliteExtractionAttemptStoreV1(new Database(':memory:'), { authority_id: 'aut_runtime', organization_id: 'org_runtime', state_lineage_id: 'lineage-runtime' });
  ledgers.push(ledger);
  // Meetings the watch delivers on its next scans after the baseline, what each browse read, and each watch Save checked.
  const folderDeliveries: string[] = [], browsed: (string | null)[] = [], watched: unknown[] = [];
  let windowFull = false;
  const current = () => { if (!active) throw new Error('Disconnected'); };
  const sources: { readonly tool_id: string; readonly source_key: string }[] = [];
  const fakeProvider = (tool_id: string, adapter_id: string): PersonMeetingProviderV1 => ({
    id: tool_id, normalizer_version: '2.2.0', cursor: { ...GRANOLA_PERSONAL_CHECKPOINT_CODEC_V1,
      policy: adapter_id === GRANOLA_WATCH_CURSOR_POLICY_V1.source_adapter_id ? GRANOLA_WATCH_CURSOR_POLICY_V1 : { source_adapter_id: adapter_id, assert_live_cursor(cursor) { readGranolaCheckpointV1(cursor); } } },
    connection_http: { routes: [], async accept() { throw new Error('unused'); } },
    tool: () => ({ tool_id, display_name: tool_id, availability: 'enabled', personal_status: active ? 'linked' : 'revoked', external_scope_id: null, external_subject_id: null, organization_setup: null }),
    async open(actor, guard) {
      guard(); current();
      return { identity: { kind: 'meeting-source', adapter_id, instance_id: `${tool_id}-${canonicalSha256(actor).slice(7)}`, version: '1.0.0' },
        custodian: { actor }, email: 'fixture@example.test', workspace: 'Fixture', current() { guard(); current(); },
        async folders() { return [{ id: folder, title: 'ECHO', count: 0 }]; }, async browse(value) { browsed.push(value); return { meetings: [] }; },
        async watchable(value) { watched.push(value); if (windowFull) throw new AuthorityOperationError('unavailable', 'Granola operation could not be completed'); },
        async preview(value) { return { id: value, title: 'Test meeting', notes: 'Ship pilot.', summary: '', truncated: false }; },
      };
    },
    source(setting, guard) {
      sources.push({ tool_id, source_key: setting.source_key });
      const identity = { kind: 'meeting-source' as const, adapter_id: setting.source_adapter_id, instance_id: setting.source_adapter_instance_id, version: setting.source_adapter_version };
      return { identity,
        requireCurrent() { guard(); current(); },
        async pull(input) {
          pulls++; guard(); current(); const cursor = readGranolaCheckpointV1(input.cursor!);
          const transcript = { id: 'private-transcript', kind: 'transcript' as const, text: 'TRANSCRIPT_SECRET_DO_NOT_SHARE' };
          // A real provider names the meeting by its source instance, so two tool accounts never share a meeting id.
          const build = (external: string): MeetingDocument => ({ ...original, id: `${identity.instance_id}:${external}`, content: options.transcriptOnly ? [transcript] : [...original.content, transcript], title: `Test meeting${edition}`, provenance: { ...original.provenance, source: identity, external_id: external, canonical_revision: canonicalSha256(`meeting version${edition}`) },
            ...(options.started === undefined ? {} : { time: { actual_start_at: options.started, ...(options.timezone === undefined ? {} : { timezone: options.timezone }) } }) });
          if (!cursor.manual[0]) {
            if (cursor.mode !== 'off' && cursor.baseline && folderDeliveries[0] !== undefined) {
              const delivered = folderDeliveries.shift()!;
              return { meetings: [build(delivered)], next_cursor: writeGranolaCheckpointV1({ ...cursor, seen: { ...cursor.seen, [delivered]: canonicalSha256('meeting version') } }) };
            }
            if (cursor.mode === 'off' || cursor.baseline) return { meetings: [] };
            await duringPull?.();
            return { meetings: [], next_cursor: writeGranolaCheckpointV1({ ...cursor, baseline: true, seen: { [id]: canonicalSha256('historical meeting') } }) };
          }
          const meeting = build(cursor.manual[0]);
          await duringPull?.();
          return { meetings: [meeting], next_cursor: writeGranolaCheckpointV1({ ...cursor, manual: cursor.manual.slice(1) }) };
        },
      };
    },
  });
  const provider = fakeProvider('granola', GRANOLA_WATCH_CURSOR_POLICY_V1.source_adapter_id);
  const sessions = { authenticateAccess: ({ access_token }: { access_token: string }) => authorization({ ...(actors[access_token as keyof typeof actors] ?? other), membership_type: access_token === 'owner' ? 'owner' : 'employee' }) };
  const create = (providers: readonly PersonMeetingProviderV1[] = [provider], seams: { readonly approval_core?: Parameters<typeof createPersonMeetingRuntimeV1>[0]['approval_core']; readonly record_append?: typeof f.context.record_append; readonly database?: Database.Database; readonly meeting_lanes?: number; readonly observation?: CoreRuntimeObservationScopeV1; readonly processor?: DecisionProcessorBundleV1 } = {}) =>
    createPersonMeetingRuntimeV1({ database: seams.database ?? f.db, approval: seams.record_append === undefined ? f.context : { ...f.context, record_append: seams.record_append }, providers,
    sessions, ...(seams.approval_core === undefined ? {} : { approval_core: seams.approval_core }), ...(seams.meeting_lanes === undefined ? {} : { meeting_lanes: seams.meeting_lanes }),
    ...(seams.observation === undefined ? {} : { observation: seams.observation }),
    processor: seams.processor ?? { processor_adapter_id: 'llm', current_commitments: instance_id => ({ adapter_id: 'llm', instance_id, version: '1.0.0', configuration_sha256: canonicalSha256('processor'), credential_reference_sha256: canonicalSha256('ref') }), assert_admission_commitments() {},
      create_processor(admission) { const identity = { kind: 'decision-processor' as const, adapter_id: 'llm', instance_id: admission.processor.instance_id, version: admission.processor.version };
        return { identity, validateConfig: () => ({ ok: true, errors: [] }), healthCheck: async () => ({ status: 'healthy', checked_at: new Date().toISOString() }),
          async extract(meeting) {
            extracted++; await duringExtract?.();
            if (failExtraction !== undefined) { const failure = failExtraction; failExtraction = undefined; throw failure; }
            if (options.reasonsOnly) return { ...decisions, meeting_id: meeting.id, meeting_revision: meeting.provenance.canonical_revision, processor: identity,
              signals: [{ id: 'reason-1', kind: 'rationale' as const, text: 'The cohort is ready.', subject: null, confidence: 1, supports_signal_ids: [], evidence: [{ meeting_id: meeting.id, block_id: 'block-1' }] }] };
            return { ...decisions, meeting_id: meeting.id, meeting_revision: meeting.provenance.canonical_revision, processor: identity,
            signals: [...decisions.signals, ...(options.ownedAction ? [{ id: 'act-1', kind: 'action' as const, text: 'Send the pilot plan.', subject: null, confidence: 1, owner: 'Rafael Moreno', due_at: options.due?.['act-1'] ?? null,
              evidence: [{ meeting_id: meeting.id, block_id: 'block-1' }] }] : []),
              ...Array.from({ length: options.actions ?? 0 }, (_, i) => ({ id: `act-${i + 2}`, kind: 'action' as const, text: `Follow up on item ${i + 2}.`, subject: null, confidence: 1, owner: null, due_at: options.due?.[`act-${i + 2}`] ?? null,
                evidence: [{ meeting_id: meeting.id, block_id: 'block-1' }] }))].map(signal => ({ ...signal, evidence: signal.evidence.map(evidence => ({ ...evidence, meeting_id: meeting.id,
                  ...(toolIsSynthetic(meeting) ? { block_id: meeting.content[0]!.id } : {}) })) })) }; } };
      },
    },
    extraction_attempts: ledger,
  });
  const call = async <K extends PersonMeetingOperationV2['operation']>(runtime: ReturnType<typeof create>, op: PersonMeetingOperationV2 & { operation: K }, token = 'owner', tool_id = 'granola') => {
    const meetings = runtime.applications.find(application => application.routes.some(route => route.route_id === 'personal-meetings'))!;
    const response = await meetings.accept({ route_id: 'personal-meetings', method: 'POST', path: '/v1/person/meetings', headers: { authorization: `Bearer ${token}` }, content_type: 'application/json', raw_body: Buffer.from(JSON.stringify({ schema_version: 2, tool_id, ...op })) });
    if (!('body' in response)) throw new Error('Expected JSON');
    return response.body as PersonMeetingResultsV2[K];
  };
  const reviewCall = async <K extends PersonReviewOperationV1['operation']>(runtime: ReturnType<typeof create>, op: PersonReviewOperationV1 & { operation: K }, token = 'owner') => {
    const application = runtime.applications.find(value => value.routes.some(route => route.route_id === 'personal-reviews'));
    if (!application) throw new Error('Provider-neutral review route is missing');
    const response = await application.accept({ route_id: 'personal-reviews', method: 'POST', path: '/v1/person/reviews', headers: { authorization: `Bearer ${token}` }, content_type: 'application/json', raw_body: Buffer.from(JSON.stringify({ schema_version: 1, ...op })) });
    if (!('body' in response)) throw new Error('Expected JSON');
    return response.body as PersonReviewResultsV1[K];
  };
  let grants = 0;
  const join = (project_id: string, member: keyof typeof actors) => {
    const actor = actors[member], type = member === 'owner' ? 'owner' : 'employee';
    f.db.prepare("INSERT INTO authority_project_memberships_v1 VALUES (?,?,?,?,?,?,'member','active',?,NULL)").run(`pgm_00000000-0000-4000-8000-${String(5 + 10 * grants++).padStart(12, '0')}`, project_id, person.organization_id, actor.principal_id, actor.membership_id, type, new Date().toISOString());
  };
  const grantProject = (project_id = project, member: keyof typeof actors = 'owner') => {
    const actor = actors[member], type = member === 'owner' ? 'owner' : 'employee';
    f.db.prepare("INSERT INTO authority_projects_v1 VALUES (?,?,?,'active',?,?,?,?)").run(project_id, person.organization_id, 'ECHO', new Date().toISOString(), actor.principal_id, actor.membership_id, type);
    join(project_id, member);
  };
  const leave = (project_id: string, member: keyof typeof actors) => f.db.prepare("UPDATE authority_project_memberships_v1 SET status='revoked',revoked_at=? WHERE project_id=? AND membership_id=? AND status='active'")
    .run(new Date().toISOString(), project_id, actors[member].membership_id);
  const listRoute = () => createPersonListRouteV1({ organization_id: person.organization_id, sessions, directory: new SqlitePersonListDirectoryV1(f.db), originals: new SqlitePersonOriginalItemsV1(f.db, sessions, person.organization_id),
    meetings: { collectMeetings: () => ({ status: 'ok', rows: [], handle: {} }), commitMeetings: () => ({}), revalidateMeetingRelease() {} },
  });
  // Who can find and open the imported note through the list route's Only me (an unapproved import is its importer's alone) and the original-context desk.
  const readers = async (tokens: readonly (keyof typeof actors)[] = ['owner', 'other', 'reader-a', 'reader-b']) => {
    const originals = new SqlitePersonOriginalContextRetrievalV1(f.db, sessions, person.organization_id);
    const list = listRoute();
    const can: string[] = [];
    for (const token of tokens) {
      const listed = (await list.list({ access_token: token, request: { schema_version: 1, only_me: true } })).items.filter(item => item.kind === 'imported_meeting');
      const found = originals.deskSearch({ access_token: token, scope: { kind: 'global' }, query: 'cohort', kinds: ['imported_meeting'] }).items;
      if (listed.length !== found.length) throw new Error(`list and desk disagree for ${token}`);
      if (listed.length === 0) continue;
      expect(JSON.stringify(await list.open({ access_token: token, request: { schema_version: 1, ref: listed[0]!.ref } }))).toContain('Ship the cohort');
      can.push(token);
    }
    return can;
  };
  const intake = new SqlitePersonMeetingIntakeV1(f.db, provider.cursor);
  const processUntilIdle = async (runtime: ReturnType<typeof create>) => {
    for (let pass = 0; pass < 10 && intake.list().some(s => intake.checkpoint(s.source_key).manual.length > 0); pass++) await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal);
  };
  // Imports the meeting, processes it, and opens its one pending review.
  const pendingReview = async (runtime: ReturnType<typeof create>, project_id: string | null = null) => {
    await call(runtime, { operation: 'import', meeting_id: id, project_id, retain: true });
    await processUntilIdle(runtime);
    const [pending] = (await reviewCall(runtime, { operation: 'reviews' })).reviews;
    return { pending, opened: await reviewCall(runtime, { operation: 'review_open', approval_id: pending!.approval_id }) };
  };
  const count = (table: string) => f.db.prepare(`SELECT count(*) FROM ${table}`).pluck().get();
  // Proposals are counted per personal source.
  const proposals = (sourceKey: string) => f.db.prepare(`SELECT count(*) FROM authority_live_approval_outbox_v2 o
    JOIN authority_live_source_candidates_v2 c ON c.candidate_id=o.candidate_id
    JOIN authority_live_source_admission_v2 a ON a.semantic_input_sha256=c.admission_semantic_input_sha256 WHERE a.source_key=?`).pluck().get(sourceKey);
  // The one proposal of a personal source, with its frozen suggestions.
  const outbox = (sourceKey: string) => f.db.prepare(`SELECT o.approval_id, o.state, o.suggested_projects_json FROM authority_live_approval_outbox_v2 o
    JOIN authority_live_source_candidates_v2 c ON c.candidate_id=o.candidate_id
    JOIN authority_live_source_admission_v2 a ON a.semantic_input_sha256=c.admission_semantic_input_sha256 WHERE a.source_key=? ORDER BY c.created_at, o.approval_id`).all(sourceKey) as { approval_id: string; state: string; suggested_projects_json: string | null }[];
  /** Routes for every item of an open review, each to one destination (null = not kept, [] = Only me) or as chosen per item. */
  const routes = (opened: PersonReviewResultsV1['review_open'], to: readonly string[] | null | ((item: PersonReviewResultsV1['review_open']['items'][number]) => readonly string[] | null) = []) =>
    opened.items.map(item => ({ signal_id: item.signal_id, project_ids: typeof to === 'function' ? to(item) : to }));
  return { ...f, person, sessions, create, call, reviewCall, outbox, grantProject, join, leave, listRoute, readers, folderDeliveries, browsed, watched, fullWindow: (value = true) => { windowFull = value; }, fakeProvider, sources, intake, processUntilIdle, pendingReview, routes, count, proposals, extracted: () => extracted, disconnect: () => { active = false; }, duringPull: (fn: () => void | Promise<void>) => { duringPull = fn; },
    duringExtract: (fn: (() => void | Promise<void>) | undefined) => { duringExtract = fn; }, failNextExtraction: (error: unknown = new Error('extraction failed')) => { failExtraction = error; },
    ledger, pulls: () => pulls, revise: (value: string) => { edition = value; },
    held: () => f.db.prepare('SELECT * FROM authority_live_source_held_extractions_v1').all() as { external_id: string; failure_stage: string; extraction_admission_sha256: string; review_lineage_id: string; review_input_sha256: string }[] };
}
function toolIsSynthetic(meeting: MeetingDocument) { return meeting.provenance.source.adapter_id === 'staging-synthetic-meeting'; }
/** The owner's held status: IDs and the allowlisted stage only. */
const heldError = (external: string, stage = 'unknown', next = 'An operator can authorize one more attempt.') =>
  `Meeting ${external} is held after extraction attempt 1 failed at ${stage}. Later meetings continue. ${next}`;
describe('personal meeting intake uses the shared processing path', () => {
  it('saves an employee recap in Only me, then extracts once and keeps the same unsent cards across retries', async () => {
    const f = await fixture(), directory = mkdtempSync(join(tmpdir(), 'echo-desktop-meeting-'));
    const gen = vi.fn(async (req: { schema: Readonly<Record<string, unknown>>; user_prompt: string }) => {
      const fields = req.schema.properties as Record<string, unknown>;
      if (fields.title) return { title: 'Library updates', summary: 'The reading group chose chapter three.' };
      return { tasks: req.user_prompt.includes('no more work') ? [] : [{ task: 'Send reading questions', context: '', owner: 'Other', due: req.user_prompt.includes('by Friday') ? '2026-12-04' : '' }] };
    });
    const capture = openDesktopMeetingProvider(directory, f.context.coordinates, { database: f.db, meeting_generation: {
      generation: { answer_model: 'fixture', planner_model: 'fixture', generation_adapter_id: 'fixture', timeout_ms: 10000, context_tokens: 16000, max_output_tokens: 4096 },
      structured_output: { generate: gen } } });
    const runtime = f.create([capture.provider]);
    const meeting = { id: 'capture-00000000-0000-4000-8000-000000000001', title: 'Library call',
      turns: [{ offset_ms: 1000, speaker: 'Microphone' as const, text: 'Chapter three is next. Other, send reading questions by Friday.' }], started_at: '2026-11-30T09:00:00.000Z', ended_at: '2026-11-30T09:01:00.000Z' };
    const submit = async (input = meeting) => {
      const result = await f.call(runtime, { operation: 'submit', meeting: input, project_id: null, retain: true }, 'other', 'desktop');
      if (result.status !== 'saved') throw new Error('Expected a saved recap');
      return result;
    };
    const draft = (context_id: string, actor = 'other') => f.call(runtime, { operation: 'draft_tasks', context_id }, actor, 'desktop');
    try {
      const note = await submit();
      expect(await submit()).toEqual(note);
      expect(gen).toHaveBeenCalledTimes(1);
      expect(f.count('authority_impact_items_v1')).toBe(0);
      const privateList = await f.listRoute().list({ access_token: 'other', request: { schema_version: 1, only_me: true } });
      expect(privateList.items).toContainEqual(expect.objectContaining({ ref: 'note:' + note.context_id, visibility: 'only_me' }));
      const status = (actor: string) => f.call(runtime, { operation: 'capture_status', context_ids: [note.context_id] }, actor, 'desktop');
      expect((await status('other')).meetings).toEqual([{ context_id: note.context_id, extracted: false, items: [] }]);
      expect((await status('owner')).meetings).toEqual([]);
      await expect(draft(note.context_id, 'owner')).rejects.toMatchObject({ code: 'not_found' });
      const shared = () => f.call(runtime, { operation: 'share_summary', context_id: note.context_id, project_id: project }, 'other', 'desktop');
      await expect(shared()).rejects.toMatchObject({ code: 'not_found' });
      f.grantProject(project, 'other');
      f.join(project, 'owner');
      const actor = f.sessions.authenticateAccess({ access_token: 'other' });
      const filing = { schema_version: 1, kind: 'echo-project-context-associate-v1', request_id: '00000000-0000-4000-8000-000000000099', project_id: project, context_id: note.context_id } as const;
      new SqliteProjectContextRepositoryV1(f.db).withWriteTransaction(tx => tx.associateContext(tx.captureAuthorization(actor, { operation: 'associate', request: filing }), filing));
      const projectList = () => f.listRoute().list({ access_token: 'owner', request: { schema_version: 1, project_id: project } });
      expect((await projectList()).items).toHaveLength(0);
      expect(await shared()).toEqual({ status: 'shared' });
      await shared();
      const visible = (await projectList()).items;
      expect(visible).toHaveLength(1);
      expect(visible[0]!.ref).not.toEqual('note:' + note.context_id);
      const sharedNote = visible[0]!;
      if (sharedNote.kind !== 'note') throw new Error('Expected a summary note');
      const copy = await f.listRoute().open({ access_token: 'owner', request: { schema_version: 1, ref: sharedNote.ref } });
      expect(copy).toMatchObject({ text: note.summary });
      await expect(draft(visible[0]!.ref.slice(5), 'owner')).rejects.toMatchObject({ code: 'not_found' });
      const [first, second] = await Promise.all([draft(note.context_id), draft(note.context_id)]);
      expect(first).toEqual(second);
      expect(first.items).toEqual([{ id: expect.any(String), state: 'draft' }]);
      expect((await status('other')).meetings[0]).toEqual(first);
      expect(f.count('authority_impact_items_v1')).toBe(1);
      expect(capture.meetingOrigin(first.items[0]!.id)).toBe(note.context_id);
      const items = new SqliteImpactItemsV1(f.db);
      expect(items.read(first.items[0]!.id)).toMatchObject({ expected: 'Send reading questions', due_on: '2026-12-04' });
      expect(await draft(note.context_id)).toEqual(first);
      expect((await f.reviewCall(runtime,{ operation: 'reviews' },'other')).reviews).toEqual([]);
      const empty = await submit({ ...meeting, id: 'capture-00000000-0000-4000-8000-000000000002',
        turns: [{ ...meeting.turns[0]!, text: 'There is no more work.' }] });
      const undated = await submit({ ...meeting, id: 'capture-00000000-0000-4000-8000-000000000004',
        turns: [{ ...meeting.turns[0]!, text: 'Send reading questions for the 20-second presentation.' }] });
      const undatedDraft = await draft(undated.context_id);
      expect(items.read(undatedDraft.items[0]!.id)).toMatchObject({ expected: 'Send reading questions', due_on: null });
      const checked = await draft(empty.context_id);
      expect(checked).toEqual({ context_id: empty.context_id, extracted: true, items: [] });
      const calls = gen.mock.calls.length;
      expect(await draft(empty.context_id)).toEqual(checked);
      expect(gen).toHaveBeenCalledTimes(calls);
      await expect(submit({ ...meeting, title: 'Different meeting' })).rejects.toMatchObject({ code: 'stale_access_state' });
    } finally { runtime.close(); capture.close(); f.db.close(); rmSync(directory, { recursive: true, force: true }); }
  });
  /** A meeting of the phrases given, all from the call, and a model port that records each request and answers with `answer`. */
  const spokenMeeting = (lines: readonly string[]) => ({ id: 'capture-00000000-0000-4000-8000-000000000021', title: 'Lab call', started_at: '2026-11-23T09:00:00.000Z', ended_at: '2026-11-23T09:01:00.000Z',
    turns: lines.map((text, index) => ({ offset_ms: index * 1000, speaker: 'Call audio' as const, text })) });
  const recordingModel = (answer: (request: { readonly schema: Readonly<Record<string, unknown>> }) => Record<string, unknown>, sizes = { context_tokens: 16000, max_output_tokens: 4096 }) => {
    const requests: { readonly user_prompt: string; readonly max_output_tokens: number }[] = [];
    return { requests, binding: { generation: { answer_model: 'fixture', planner_model: 'fixture', generation_adapter_id: 'fixture', timeout_ms: 10000, ...sizes },
      structured_output: { async generate(request: { readonly schema: Readonly<Record<string, unknown>>; readonly user_prompt: string; readonly max_output_tokens: number }) { requests.push(request); return answer(request); } } } };
  };
  it('reads a long meeting whole, in one call, and lets the engine write as much as it can', async () => {
    // About ninety thousand characters: a long lab meeting, which the model holds many times over.
    const meeting = spokenMeeting(Array.from({ length: 300 }, (_, index) => 'Turn ' + index + ' ' + 'x'.repeat(290)));
    const summary = 'The group went through three long updates. '.repeat(200).trim();
    const { requests, binding } = recordingModel(request => 'title' in (request.schema.properties as object) ? { title: 'Long lab call', summary } : { settled: '', tasks: [] },
      { context_tokens: 1_000_000, max_output_tokens: 128_000 });
    expect(await readMeetingModel(binding, meeting, 'summary', () => {})).toEqual({ title: 'Long lab call', summary });
    expect(await readMeetingModel(binding, meeting, 'tasks', () => {})).toEqual({ tasks: [] });
    expect(requests).toHaveLength(2);
    for (const request of requests) {
      expect(request.user_prompt).toContain('Turn 0 ');
      expect(request.user_prompt).toContain('Turn 299 ');
      expect(request.max_output_tokens).toBe(128_000);
    }
  });
  /** One captured meeting of the phrases given, over a model whose Draft tasks answers are scripted in order (the last repeats). */
  async function capturedMeeting(spoken: string | readonly string[], answers: readonly (readonly Record<string, string>[])[],
    options: { readonly admits?: boolean; readonly stagingReplay?: boolean; readonly when?: { readonly started_at: string; readonly ended_at: string; readonly time_zone: string } } = {}) {
    const f = await fixture(), directory = mkdtempSync(join(tmpdir(), 'echo-desktop-tasks-'));
    const schemas: Readonly<Record<string, unknown>>[] = [];
    const prompts: string[] = [];
    let admitted = 0;
    const answer = (request: { readonly schema: Readonly<Record<string, unknown>>; readonly system_prompt: string; readonly user_prompt: string }) => {
      prompts.push(request.system_prompt + '\n' + request.user_prompt);
      if ('title' in (request.schema.properties as object)) return { title: 'Presentation prep', summary: 'The group planned the presentation.' };
      schemas.push(request.schema);
      return { settled: 'Nothing was finished on the call.', tasks: answers[Math.min(schemas.length, answers.length) - 1] };
    };
    const capture = openDesktopMeetingProvider(directory, f.context.coordinates, { database: f.db, stagingReplay: options.stagingReplay === true, meeting_generation: {
      generation: { answer_model: 'fixture', planner_model: 'fixture', generation_adapter_id: 'fixture', timeout_ms: 10000, context_tokens: 16000, max_output_tokens: 4096 },
      // `admits`: a port like the native Claude session's, which refuses a plain call and has every outbound request admitted.
      structured_output: options.admits ? {
        async generate() { throw new Error('Native structured generation requires per-request admission'); },
        generate_with_admission: (request, admit) => admit({ model: request.model, body_sha256: `sha256:${'0'.repeat(64)}`, operation: 'messages' },
          async () => { admitted += 1; return { value: answer(request) }; }),
      } : { async generate(request) { return answer(request); } } } });
    const runtime = f.create([capture.provider]);
    const saved = await f.call(runtime, { operation: 'submit', project_id: null, retain: true, meeting: { id: 'capture-00000000-0000-4000-8000-000000000020', title: 'Lab call',
      turns: [spoken].flat().map((text, index) => ({ offset_ms: 1000 * (index + 1), speaker: 'Microphone' as const, text })),
      ...(options.when ?? { started_at: '2026-11-23T09:00:00.000Z', ended_at: '2026-11-23T09:01:00.000Z' }) } }, 'other', 'desktop');
    if (saved.status !== 'saved') throw new Error('Expected a saved recap');
    const { context_id } = saved;
    return { f, capture, context_id, runtime, schemas, prompts, admitted: () => admitted,
      draft: () => f.call(runtime, { operation: 'draft_tasks', context_id }, 'other', 'desktop'),
      status: async () => (await f.call(runtime, { operation: 'capture_status', context_ids: [context_id] }, 'other', 'desktop')).meetings,
      share: (project_id: string) => f.call(runtime, { operation: 'share_summary', context_id, project_id }, 'other', 'desktop'),
      close() { runtime.close(); capture.close(); f.db.close(); rmSync(directory, { recursive: true, force: true }); } };
  }
  /** A card Ask saved for `token` and filed as the Ask route files it (ADR-0059): about the item given, or about nothing. */
  function askCard(c: Awaited<ReturnType<typeof capturedMeeting>>, token: string, ordinal: number, task: string, about?: Readonly<Record<string, unknown>>) {
    const actor = c.f.sessions.authenticateAccess({ access_token: token });
    const draft = { item_id: askFollowUpItemIdV1('ask-request-' + token, ordinal), task, ...(about === undefined ? {} : { about }) };
    createAskFollowUpSinksV1({ items: new SqliteImpactItemsV1(c.f.db), people: new SqliteOpenItemPeopleV1(c.f.db) })(actor).save([draft]);
    c.capture.fileTasks(actor, [draft]);
    return draft.item_id;
  }
  /** The meeting's summary note as Ask cites it, once admitted as a person's source (the row admission writes). */
  const meetingNote = (c: Awaited<ReturnType<typeof capturedMeeting>>, context_id = c.context_id) => {
    const source_id = 'source:' + context_id.slice('ctx_'.length);
    c.f.db.prepare(`INSERT OR IGNORE INTO authority_sources_v1(organization_id,source_id,adapter_id,instance_id,external_id,custody_ref,access_policy_ref,analysis_policy)
      VALUES (?,?,'person','authority-inbox',?,'custody','policy','on_request')`).run(c.f.sessions.authenticateAccess({ access_token: 'other' }).organization_id, source_id, context_id);
    return { kind: 'source_revision', source_id, revision_id: 'revision-1' };
  };
  it.each([['found one task', true], ['found none', false]] as const)('files a card Ask drafted about the meeting on it, after the cards ECHO drafted, when ECHO %s (ADR-0059)', async (_name, found) => {
    const c = await capturedMeeting(VIDEOS, [found ? [videoTask] : []]);
    try {
      const drafted = (await c.draft()).items.map(item => item.id);
      const slides = askCard(c, 'other', 0, 'Ask Maya to send the slides', meetingNote(c));
      const alone = askCard(c, 'other', 1, 'Book the room');
      expect((await c.status())[0]).toEqual({ context_id: c.context_id, extracted: true, items: [...drafted, slides].map(id => ({ id, state: 'draft' })) });
      expect(c.capture.meetingOrigin(slides)).toBe(c.context_id);
      // A card about nothing stays in Follow-ups.
      expect(c.capture.meetingOrigin(alone)).toBeUndefined();
      // Someone else's card about this meeting is never filed on it: the meeting is not theirs.
      const theirs = askCard(c, 'owner', 0, 'Ask Maya to send the slides', meetingNote(c));
      expect(c.capture.meetingOrigin(theirs)).toBeUndefined();
      expect((await c.status())[0]!.items.map(item => item.id)).toEqual([...drafted, slides]);
      // Its page is named to Ask by its title, only for the person who recorded it.
      expect(c.capture.meetingTitle(c.f.sessions.authenticateAccess({ access_token: 'other' }), c.context_id)).toBe('Presentation prep');
      expect(c.capture.meetingTitle(c.f.sessions.authenticateAccess({ access_token: 'owner' }), c.context_id)).toBeUndefined();
      // A task about the summary copy the owner shared with a project is filed on the meeting the copy came from.
      c.f.grantProject(project, 'other');
      const filing = { schema_version: 1, kind: 'echo-project-context-associate-v1', request_id: '00000000-0000-4000-8000-000000000099', project_id: project, context_id: c.context_id } as const;
      new SqliteProjectContextRepositoryV1(c.f.db).withWriteTransaction(tx => tx.associateContext(tx.captureAuthorization(c.f.sessions.authenticateAccess({ access_token: 'other' }), { operation: 'associate', request: filing }), filing));
      expect(await c.share(project)).toEqual({ status: 'shared' });
      const copy = (await c.f.listRoute().list({ access_token: 'other', request: { schema_version: 1, project_id: project } })).items
        .map(item => item.ref).find(ref => ref.startsWith('note:') && ref !== 'note:' + c.context_id)!.slice('note:'.length);
      const deck = askCard(c, 'other', 2, 'Send the deck', meetingNote(c, copy));
      expect(c.capture.meetingOrigin(deck)).toBe(c.context_id);
    } finally { c.close(); }
  });
  const VIDEOS = 'Please leave a few short videos for the presentation. About twenty seconds each is fine, and recording them by hand works.';
  const videoTask = { task: 'Leave a few short videos for the presentation', context: '', owner: '', due: '' };
  it('replays the recorder’s transcript on staging without changing their saved recap or cards', async () => {
    const revised = { ...videoTask, context: 'About twenty seconds per clip.' };
    const c = await capturedMeeting(VIDEOS, [[], [videoTask], [revised]], { stagingReplay: true, admits: true });
    try {
      const { context_id } = c;
      expect(await c.f.call(c.runtime, { operation: 'replay_tasks', context_id }, 'other', 'desktop')).toEqual({ original: null, regenerated: [] });
      expect(await c.status()).toEqual([{ context_id, extracted: false, items: [] }]);
      const saved = await c.draft();
      const calls = c.admitted();
      for (const operation of ['replay_summary', 'replay_tasks'] as const) {
        await expect(c.f.call(c.runtime, { operation, context_id }, 'owner', 'desktop')).rejects.toMatchObject({ code: 'not_found' });
      }
      expect(c.admitted()).toBe(calls);
      const recap = { title: 'Presentation prep', summary: 'The group planned the presentation.' };
      expect(await c.f.call(c.runtime, { operation: 'replay_summary', context_id }, 'other', 'desktop')).toEqual({ original: recap, regenerated: recap });
      expect(await c.f.call(c.runtime, { operation: 'replay_tasks', context_id }, 'other', 'desktop')).toEqual({ original: [videoTask], regenerated: [revised] });
      expect(c.admitted()).toBe(calls + 2);
      expect(c.prompts.slice(-2)).toEqual([c.prompts[0], c.prompts[2]]);
      expect(await c.draft()).toEqual(saved);
      expect(c.admitted()).toBe(calls + 2);
      expect(c.f.count('authority_impact_items_v1')).toBe(1);
    } finally { c.close(); }
  });
  it('refuses replay outside staging even for the recorder', async () => {
    const c = await capturedMeeting(VIDEOS, [[]]);
    try {
      for (const operation of ['replay_summary', 'replay_tasks'] as const) {
        await expect(c.f.call(c.runtime, { operation, context_id: c.context_id }, 'other', 'desktop')).rejects.toMatchObject({ code: 'not_found' });
      }
      expect(c.prompts).toHaveLength(1);
      expect(c.f.count('authority_impact_items_v1')).toBe(0);
    } finally { c.close(); }
  });
  it('keeps every task the model proposes as it wrote it, with the owner and day it gave', async () => {
    const long = 'Update the visualization with a purple segmentation bar at the bottom, a thicker blue track, and separate rows for matching and tracking';
    const context = 'The clips are for the showcase. '.repeat(100).trim();
    // Nobody named Dana or said Friday. The model's word is taken; the meeting's owner reads every draft before Send.
    const booking = { task: 'Book the room', context: '', owner: 'Dana', due: '2026-11-27' };
    const proposed = [{ task: long, context, owner: '', due: '' }, booking, booking, { task: 'Send the agenda', context: '', owner: '', due: 'next Friday' }];
    const { binding } = recordingModel(() => ({ settled: '', tasks: proposed }));
    expect(await readMeetingModel(binding, spokenMeeting([VIDEOS]), 'tasks', () => {})).toEqual({ tasks: [
      { task: long, context, owner: '', due: '' },
      // A repeat is the owner's to dismiss.
      booking, booking,
      // A card's day is a calendar day; anything else the model wrote there is left out.
      { task: 'Send the agenda', context: '', owner: '', due: '' }] });
  });
  it('puts what someone who missed the meeting needs to know on the task itself, as one line', async () => {
    // The model's own sentence can arrive on two lines or decomposed; a follow-up's line holds neither.
    const c = await capturedMeeting(VIDEOS, [[{ ...videoTask, context: 'About twenty seconds per clip was suggested.\nRecording them by hand is fine for the café demo.' }, { ...videoTask, task: 'Book the room' }]]);
    try {
      const drafted = await c.draft();
      const lines = drafted.items.map(item => c.f.db.prepare('SELECT expected FROM authority_impact_items_v1 WHERE item_id=?').pluck().get(item.id));
      const withContext = 'Leave a few short videos for the presentation. About twenty seconds per clip was suggested. Recording them by hand is fine for the café demo.';
      // A task nothing more was said about stays its own short line.
      expect(lines).toEqual([withContext, 'Book the room']);
      // A structured answer holds only what its schema names, so the context is asked for there.
      expect(c.schemas[0]).toMatchObject({ properties: { tasks: { items: { required: expect.arrayContaining(['context']) } } } });
    } finally { c.close(); }
  });
  it('summarises and drafts through a model port that admits each request, as the native Claude session does', async () => {
    const c = await capturedMeeting(VIDEOS, [[videoTask]], { admits: true });
    try {
      expect((await c.draft()).items).toEqual([{ id: expect.any(String), state: 'draft' }]);
      // One admitted request for the summary and one for the draft.
      expect(c.admitted()).toBe(2);
    } finally { c.close(); }
  });
  it("tells the model the meeting's own weekday, day and time, which for an evening meeting is not the UTC day", async () => {
    // 4:07 pm on Monday Nov 23 in Los Angeles is already Nov 24 in UTC; "tomorrow" said there means Nov 24.
    const c = await capturedMeeting(VIDEOS, [[videoTask]], { when: { started_at: '2026-11-24T00:07:24.000Z', ended_at: '2026-11-24T00:44:00.000Z', time_zone: 'America/Los_Angeles' } });
    try {
      await c.draft();
      expect(c.prompts).toHaveLength(2);
      for (const prompt of c.prompts) {
        expect(prompt).toContain('Monday 2026-11-23 16:07');
        expect(prompt).toContain('America/Los_Angeles');
        expect(prompt).not.toContain('2026-11-24');
      }
    } finally { c.close(); }
  });
  it('joins a task and its context into one readable line', () => {
    const line = (task: string, context?: string) => meetingTaskLine({ task, owner: '', due: '', ...(context === undefined ? {} : { context }) });
    expect(line('Send the vendor list', 'Three vendors were named.')).toBe('Send the vendor list. Three vendors were named.');
    expect(line('Send the vendor list.', 'Three vendors were named.')).toBe('Send the vendor list. Three vendors were named.');
    expect(line('Send the vendor list:', 'the three named on the call.')).toBe('Send the vendor list: the three named on the call.');
    // No context, or a plan saved before tasks carried one: the task alone.
    expect(line('Send the vendor list', '')).toBe('Send the vendor list');
    expect(line('Send the vendor list')).toBe('Send the vendor list');
  });
  it('takes a selected Granola note through real transcript parsing, custody, extraction and private review', async () => {
    const f = await fixture();
    const base = f.fakeProvider('granola', GRANOLA_WATCH_CURSOR_POLICY_V1.source_adapter_id);
    const granola: PersonMeetingProviderV1 = { ...base, normalizer_version: GRANOLA_MEETING_NORMALIZER_VERSION_V1,
      source(setting, current) {
        const identity = { kind: 'meeting-source' as const, adapter_id: setting.source_adapter_id, instance_id: setting.source_adapter_instance_id, version: setting.source_adapter_version };
        const api = createGranolaMcpV1({ binding: { ...f.person, tool_id: 'granola', external_scope_id: folder,
          external_subject_id: 'fixture@example.test', read_grant_sha256: canonicalSha256('fixture grant') },
          async fetch(_url, init) {
            const request = JSON.parse(init.body as string);
            const detail = `<meetings_data count="1"><meeting id="${id}" title="Pilot plan" date="Oct 2, 2026 8:08 PM PDT" url="https://notes.granola.ai/d/${id}"><summary>Send the pilot plan.</summary></meeting></meetings_data>`;
            const transcript = JSON.stringify({ id, created_at: '2026-08-29T22:14:34.163-07:00', transcript: 'Send the pilot plan.' });
            expect(['get_meetings', 'get_meeting_transcript']).toContain(request.params.name);
            return Response.json({ jsonrpc: '2.0', id: request.id, result: { content: [{ type: 'text', text: request.params.name === 'get_meetings' ? detail : transcript }] } });
          } });
        return new GranolaWatchSourceV1(identity, setting, async () => ({ identity, api, current, verify: async () => current(), window: async () => [] }), current);
      },
    };
    const runtime = f.create([granola], { processor: llmProcessor(JSON.stringify({ signals: [extractedItem('action', 'Send the pilot plan.', ['T1'])] })) });
    try {
      const { pending, opened } = await f.pendingReview(runtime);
      expect(opened.items).toMatchObject([{ kind: 'action', text: 'Send the pilot plan.' }]);
      expect((await f.reviewCall(runtime, { operation: 'reviews' }, 'other')).reviews).toEqual([]);
      await f.call(runtime, { operation: 'import', meeting_id: id, project_id: null, retain: true });
      await f.processUntilIdle(runtime);
      expect((await f.reviewCall(runtime, { operation: 'reviews' })).reviews.map(row => row.approval_id)).toEqual([pending!.approval_id]);
    } finally { runtime.close(); f.db.close(); }
  });
  it.each([false, true])('observes one extraction by attempt and opaque meeting id, keeps its payloads out of operational metadata, and joins its approval or holds it (failed=%s)', async failed => {
    const f = await fixture(), events: CoreRuntimeObservationV1[] = [];
    const observation = { observer: (event: CoreRuntimeObservationV1) => { events.push(event); } };
    const runtime = f.create(undefined, { observation });
    const failures: unknown[] = [];
    try {
      await f.call(runtime, { operation: 'import', meeting_id: id, project_id: null, retain: true });
      const source = f.intake.list(f.person)[0]!;
      // A model payload reaches diagnostic sinks only (the staging LangSmith trace), never the operational observer.
      f.duringExtract(() => { observeCoreRuntimeDiagnosticV1({ kind: 'model_response', role: 'extraction', call_id: 1, value: 'PRIVATE EXTRACTION' }); });
      if (failed) f.failNextExtraction(new AdapterError('temporarily_unavailable', 'LLM output contained invalid or unsupported signal grounding at stage: evidence_quote', true));
      await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal, failure => { failures.push(failure); });
      await runtime.processing.settle!();
      expect(failures).toEqual([]);
      expect(f.extracted()).toBe(1);
      const extraction = events.find(event => event.phase === 'extraction' && event.event !== 'started')!;
      expect(extraction).toMatchObject({ attempt: 1, meeting_id: expect.stringMatching(/^[a-f0-9]{64}$/), event: failed ? 'failed' : 'succeeded' });
      if (failed) {
        expect(f.held()).toHaveLength(1);
        expect(events).toEqual(expect.arrayContaining([expect.objectContaining({ phase: 'worker_execution', result: 'held' })]));
        expect(events.some(event => event.phase === 'approval_staging')).toBe(false);
      } else {
        const [review] = (await f.reviewCall(runtime, { operation: 'reviews' })).reviews;
        const approval_id = coreRuntimeIdentityV1('approval', review!.approval_id);
        expect(events).toEqual(expect.arrayContaining([expect.objectContaining({ phase: 'approval_staging', event: 'succeeded', meeting_id: extraction.meeting_id, approval_id, result: 'published' })]));
        await observeCoreRuntimeV1('http_request', () => f.reviewCall(runtime, { operation: 'review_open', approval_id: review!.approval_id }), observation);
        expect(events).toEqual(expect.arrayContaining([expect.objectContaining({ phase: 'approval_review', event: 'succeeded', approval_id, approval_surface: 'desktop', result: 'returned' })]));
      }
      for (const text of ['PRIVATE EXTRACTION', 'TRANSCRIPT_SECRET_DO_NOT_SHARE', id, source.source_key]) expect(JSON.stringify(events)).not.toContain(text);
    } finally { runtime.close(); f.db.close(); }
  });

  it('exports one staging LangSmith trace per extraction through the service\'s tracing runtime, with the real processor\'s prompt, reply and token counts', async () => {
    const f = await fixture(), events: CoreRuntimeObservationV1[] = [];
    const tracing = stagingTracing({ observer: event => { events.push(event); } });
    // The model cites the note's unit in another spelling, which code corrects, and gives two reasons for its decision.
    const reply = JSON.stringify({ signals: [extractedItem('decision', 'Ship the cohort onboarding', ['[N1]']),
      extractedItem('rationale', 'The cohort is ready', ['T1']), extractedItem('rationale', 'Onboarding is written down', ['N1'])] });
    const runtime = f.create(undefined, { observation: tracing.scope, processor: llmProcessor(reply) });
    const signal = new AbortController().signal, failures: unknown[] = [], third = '00000000-0000-4000-8000-000000000004';
    try {
      // A meeting lane extracts one meeting in its own operation.
      await f.call(runtime, { operation: 'import', meeting_id: id, project_id: null, retain: true });
      await runtime.processing.pollAndStageAdmittedMeetings(signal, failure => { failures.push(failure); });
      await runtime.processing.settle!();
      // The staging canary runs passes one after another in one operation: each meeting still gets its own trace.
      await f.call(runtime, { operation: 'import', meeting_id: folder, project_id: null, retain: true });
      await f.call(runtime, { operation: 'import', meeting_id: third, project_id: null, retain: true });
      const [source] = f.intake.list(f.person);
      await observeCoreRuntimeRootV1('worker_execution', async () => {
        for (let pass = 0; pass < 2; pass++) await runtime.pollAndStageSource(source!.source_key, signal);
      }, tracing.scope);
      await tracing.close();
      expect(failures).toEqual([]);
      expect((await f.reviewCall(runtime, { operation: 'reviews' })).reviews).toHaveLength(3);
      const traces = await tracing.uploads();
      expect(traces.map(runs => [runs[0]!.name, runs[0]!.inputs, runs[0]!.outputs, runs.slice(1).map(run => run.name)])).toEqual([id, folder, third].map(meeting => [
        'ECHO meeting_extraction', { meeting, title: 'Test meeting' }, { decisions: 1, actions: 0, rationales: 2 }, ['model.extraction']]));
      const operations = traces.map(runs => runs[0]!.extra.metadata.echo_operation_id);
      expect([operations[0] === operations[1], operations[1] === operations[2]]).toEqual([false, true]);
      for (const [root, model] of traces) {
        expect(root!.extra.metadata).toMatchObject({ complete: true, result: 'completed', attempt: 1, model_corrections: { extraction_unit_id_respelled: 1 } });
        expect(model).toMatchObject({ parent_run_id: root!.id, outputs: { value: reply }, prompt_tokens: 900, completion_tokens: 60, total_tokens: 960,
          extra: { metadata: { usage: { cached_input_tokens: 300, reasoning_tokens: null } } } });
        // While staging tracing is on, the trace carries the meeting's own text, as research traces carry evidence text.
        expect(model!.inputs.user_prompt).toContain('TRANSCRIPT_SECRET_DO_NOT_SHARE');
      }
      // The trace links to its extraction's journey events by the opaque meeting id.
      const extracted = events.filter(event => event.phase === 'extraction' && event.event === 'succeeded');
      expect(traces.map(runs => runs[0]!.extra.metadata.echo_meeting_id)).toEqual(extracted.map(event => event.meeting_id));
      // Research's counts, which the release preflight reads, stay clean; meeting extraction's are reported apart.
      expect(JSON.parse(tracing.lines.at(-1)!)).toMatchObject({ exported: 0, failed: 0, dropped: 0, incomplete: 0, pending: 0,
        meeting_extraction: { exported: 3, failed: 0, dropped: 0, incomplete: 0, pending: 0 } });
      for (const text of [reply, 'TRANSCRIPT_SECRET_DO_NOT_SHARE', 'Ship the cohort', 'Test meeting', id, folder, third]) {
        expect(JSON.stringify([events, tracing.lines])).not.toContain(text);
      }
    } finally { await tracing.close(); runtime.close(); f.db.close(); }
  });

  it('exports a held extraction\'s staging trace with its error, keeping meeting text out of operational metadata and the status record', async () => {
    const f = await fixture(), events: CoreRuntimeObservationV1[] = [];
    const tracing = stagingTracing({ observer: event => { events.push(event); } });
    // The only item cites a unit the meeting does not have: code sets it aside, the extraction fails and the meeting is held.
    const reply = JSON.stringify({ signals: [extractedItem('decision', 'Adopt the private plan', ['T9'])] });
    const runtime = f.create(undefined, { observation: tracing.scope, processor: llmProcessor(reply) });
    const failures: unknown[] = [];
    try {
      await f.call(runtime, { operation: 'import', meeting_id: id, project_id: null, retain: true });
      await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal, failure => { failures.push(failure); });
      await runtime.processing.settle!();
      await tracing.close();
      expect(failures).toEqual([]);
      expect(f.held()).toEqual([expect.objectContaining({ external_id: id })]);
      expect(events).toEqual(expect.arrayContaining([expect.objectContaining({ phase: 'worker_execution', result: 'held' })]));
      const [[root, model, ...rest] = []] = await tracing.uploads();
      expect(rest).toEqual([]);
      expect(root).toMatchObject({ name: 'ECHO meeting_extraction', error: 'failed', inputs: { meeting: id, title: 'Test meeting' },
        extra: { metadata: { complete: true, attempt: 1, model_corrections: { extraction_item_set_aside: 1 } } } });
      expect(root).not.toHaveProperty('outputs');
      expect(root!.events!.map(event => event.name)).toEqual(['extraction.started', 'grounding.skipped', 'grounding.failed', 'extraction.failed']);
      expect(model).toMatchObject({ name: 'model.extraction', parent_run_id: root!.id, outputs: { value: reply }, prompt_tokens: 900 });
      expect(JSON.parse(tracing.lines.at(-1)!)).toMatchObject({ exported: 0, failed: 0, meeting_extraction: { exported: 1, failed: 0, incomplete: 0 } });
      for (const text of [reply, 'Adopt the private plan', 'TRANSCRIPT_SECRET_DO_NOT_SHARE', 'Test meeting', id]) {
        expect(JSON.stringify([events, tracing.lines])).not.toContain(text);
      }
    } finally { await tracing.close(); runtime.close(); f.db.close(); }
  });

  it('reviews hidden sources without selecting or connecting a provider', async () => {
    const f = await fixture();
    const runtime = f.create([{ ...f.fakeProvider('meeting-fixture', 'fixture-meeting-source'), listed: false }]);
    expect(await runtime.tools('owner')).toEqual([]);
    await expect(f.reviewCall(runtime, { operation: 'reviews', tool_id: 'meeting-fixture' } as never)).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(f.reviewCall(runtime, { operation: 'home' } as never)).rejects.toMatchObject({ code: 'invalid_request' });
    // Reviews are only the reviews route's: the meetings route knows no review operation.
    for (const operation of ['reviews', 'review_open', 'review']) await expect(f.call(runtime, { operation } as never, 'owner', 'meeting-fixture')).rejects.toMatchObject({ code: 'invalid_request' });
    await f.call(runtime, { operation: 'import', meeting_id: id, project_id: null, retain: true }, 'owner', 'meeting-fixture');
    await f.processUntilIdle(runtime);
    const [pending] = (await f.reviewCall(runtime, { operation: 'reviews' })).reviews;
    const opened = await f.reviewCall(runtime, { operation: 'review_open', approval_id: pending!.approval_id });
    f.disconnect();
    const listing = await f.reviewCall(runtime, { operation: 'reviews' });
    expect(listing.reviews.map(row => row.approval_id)).toEqual([pending!.approval_id]);
    expect(await f.reviewCall(runtime, { operation: 'review_open', approval_id: pending!.approval_id })).toEqual(opened);
    await expect(f.reviewCall(runtime, { operation: 'review_open', approval_id: pending!.approval_id }, 'other')).rejects.toMatchObject({ code: 'not_found' });
    const decision = { operation: 'review' as const, approval_id: pending!.approval_id, command_id: 'neutral-review', snapshot_sha256: opened.snapshot_sha256,
      action: 'approve' as const, routes: f.routes(opened), owners: [] };
    await expect(f.reviewCall(runtime, decision, 'other')).rejects.toMatchObject({ code: 'not_found' });
    await expect(f.reviewCall(runtime, { ...decision, snapshot_sha256: canonicalSha256('outdated') })).rejects.toMatchObject({ code: 'stale_access_state' });
    for (let attempt = 0; attempt < 2; attempt++) await expect(f.reviewCall(runtime, decision)).resolves.toEqual({ status: 'publishing', decided_on: 'desktop' });
  });

  it('submits a custom synthetic meeting through extraction, one human review and one after-record trigger, surviving retries', async () => {
    const f = await fixture(), storage = new Database(':memory:');
    try {
      f.grantProject();
      const provider = createStagingSyntheticPersonalMeetingProviderV1({ custom_store: new StagingSyntheticMeetingStoreV1(storage) });
      const calls: AfterApprovedRecordEventV1[] = [];
      const create = () => f.create([provider], { approval_core: { after_record: (_db, event) => { calls.push(event); } } });
      let runtime = create();
      expect(await runtime.tools('owner')).toEqual([]);
      const meeting = { id: 'synthetic-custom-cohort-review', title: 'Cohort rehearsal', notes: 'Ship the cohort onboarding.', transcript: 'Synthetic speaker: ship the cohort onboarding.' };
      const submit = { operation: 'submit', meeting, project_id: project, retain: true } as const;
      await expect(f.call(runtime, submit, 'owner', 'synthetic')).resolves.toEqual({ status: 'queued', meeting_id: meeting.id });
      await f.call(runtime, submit, 'owner', 'synthetic');
      expect(calls).toEqual([]);
      const intake = new SqlitePersonMeetingIntakeV1(f.db, provider.cursor);
      expect(intake.checkpoint(intake.list()[0]!.source_key).manual).toEqual([meeting.id]);
      // Restart the shared runtime before processing the durable queue.
      runtime = create();
      for (let i = 0; i < 3; i++) await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal);
      const [pending] = (await f.reviewCall(runtime, { operation: 'reviews' })).reviews;
      expect(pending).toMatchObject({ title: 'SYNTHETIC STAGING - Cohort rehearsal', status: 'pending', project_ids: [project] });
      expect(f.extracted()).toBe(1); expect(calls).toEqual([]);
      expect((await f.reviewCall(runtime, { operation: 'reviews' }, 'other')).reviews).toEqual([]);
      const opened = await f.reviewCall(runtime, { operation: 'review_open', approval_id: pending!.approval_id });
      const approve = { operation: 'review', approval_id: pending!.approval_id, snapshot_sha256: opened.snapshot_sha256,
        command_id: 'synthetic-review-1', action: 'approve', routes: f.routes(opened, [project]), owners: [] } as const;
      await f.reviewCall(runtime, approve);
      // Publishing after a fresh runtime still uses the synthetic source's cursor policy.
      runtime = create();
      await runtime.processing.appendFinalizedApprovalsToV4(new AbortController().signal);
      expect(calls).toHaveLength(1);
      await f.call(runtime, submit, 'owner', 'synthetic');
      await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal);
      await runtime.processing.appendFinalizedApprovalsToV4(new AbortController().signal);
      expect(f.extracted()).toBe(1); expect(calls).toHaveLength(1);
      expect((await f.reviewCall(runtime, { operation: 'reviews' })).reviews).toHaveLength(1);
      expect(f.db.prepare("SELECT source_custodian_assurance FROM authority_live_source_admission_v2 WHERE source_adapter_id='staging-synthetic-meeting'").pluck().get()).toBe('staging_synthetic');
    } finally { storage.close(); }
  });

  it('refuses custom submissions by employees, outside a joined project, or without the staging capability', async () => {
    const f = await fixture(), storage = new Database(':memory:');
    try {
      const provider = createStagingSyntheticPersonalMeetingProviderV1({ custom_store: new StagingSyntheticMeetingStoreV1(storage) });
      const runtime = f.create([provider]);
      const submit = { operation: 'submit', meeting: { id: 'synthetic-custom-one', title: 'Test', notes: 'Ship the cohort onboarding.', transcript: '' }, project_id: null, retain: true } as const;
      await expect(f.call(runtime, submit, 'other', 'synthetic')).rejects.toMatchObject({ code: 'unauthorized' });
      f.grantProject(foreignProject, 'other');
      await expect(f.call(runtime, { ...submit, project_id: foreignProject }, 'owner', 'synthetic')).rejects.toMatchObject({ code: 'unauthorized' });
      await expect(f.call(f.create(), submit, 'owner', 'synthetic')).rejects.toMatchObject({ code: 'not_found' });
      await expect(f.call(f.create([createStagingSyntheticPersonalMeetingProviderV1({})]), submit, 'owner', 'synthetic')).rejects.toMatchObject({ code: 'not_found' });
      expect(storage.prepare('SELECT count(*) FROM staging_custom_meetings_v1').pluck().get()).toBe(0);
      expect(f.intake.list()).toHaveLength(0);
    } finally { storage.close(); }
  });
  it('refuses an import suggestion for a project the person is not in', async () => {
    const f = await fixture(), runtime = f.create(); f.grantProject(foreignProject, 'other');
    await expect(f.call(runtime, { operation: 'import', meeting_id: id, project_id: foreignProject, retain: true })).rejects.toMatchObject({ code: 'unauthorized' });
    expect(f.count('authority_person_meeting_suggestions_v1')).toBe(0);
    expect(f.count('authority_person_meeting_sources_v2')).toBe(0);
  });
  it('keeps a review visible after its suggested project is left, and offers only readable suggestions', async () => {
    const f = await fixture(), runtime = f.create(); f.grantProject();
    await f.call(runtime, { operation: 'import', meeting_id: id, project_id: project, retain: true });
    await f.processUntilIdle(runtime);
    const [pending] = (await f.reviewCall(runtime, { operation: 'reviews' })).reviews;
    expect(pending).toMatchObject({ status: 'pending', project_ids: [project] });
    f.db.prepare("UPDATE authority_project_memberships_v1 SET status='revoked',revoked_at=? WHERE project_id=?").run(new Date().toISOString(), project);
    expect((await f.reviewCall(runtime, { operation: 'reviews' })).reviews).toEqual([{ ...pending, project_ids: [] }]);
    const opened = await f.reviewCall(runtime, { operation: 'review_open', approval_id: pending!.approval_id });
    expect(opened.suggested_projects).toEqual([]);
    // The left project is no longer a suggestion: every item starts Only me.
    expect(opened.items.map(item => item.project_ids)).toEqual(opened.items.map(() => []));
    await expect(f.reviewCall(runtime, { operation: 'review', approval_id: pending!.approval_id, snapshot_sha256: opened.snapshot_sha256, command_id: 'approve-left-project', action: 'approve', routes: f.routes(opened, [project]), owners: [] })).rejects.toMatchObject({ code: 'unauthorized' });
    await expect(f.reviewCall(runtime, { operation: 'review', approval_id: pending!.approval_id, snapshot_sha256: opened.snapshot_sha256, command_id: 'approve-only-me', action: 'approve', routes: f.routes(opened, []), owners: [] })).resolves.toEqual({ status: 'publishing', decided_on: 'desktop' });
  });
  it('routes each stored source to the provider that owns its adapter id', async () => {
    const f = await fixture(); f.grantProject();
    const runtime = f.create([f.fakeProvider('granola', 'granola-person-mcp'), f.fakeProvider('notes', 'notes-person-mcp')]);
    await f.call(runtime, { operation: 'import', meeting_id: id, project_id: null, retain: true });
    // A project choice is only a suggestion; each tool account still has its own source.
    await f.call(runtime, { operation: 'import', meeting_id: id, project_id: project, retain: true }, 'owner', 'notes');
    const granola = (await f.call(runtime, { operation: 'home' })).sources;
    const notes = (await f.call(runtime, { operation: 'home' }, 'owner', 'notes')).sources;
    expect(granola).toHaveLength(1); expect(notes).toHaveLength(1);
    expect(granola[0]?.source_key).not.toBe(notes[0]?.source_key);
    await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal);
    await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal);
    expect(new Set(f.sources.filter(call => call.tool_id === 'granola').map(call => call.source_key))).toEqual(new Set([granola[0]!.source_key]));
    expect(new Set(f.sources.filter(call => call.tool_id === 'notes').map(call => call.source_key))).toEqual(new Set([notes[0]!.source_key]));
    expect((await f.reviewCall(runtime, { operation: 'reviews' })).reviews).toHaveLength(2);
    await expect(f.call(runtime, { operation: 'home' }, 'owner', 'calendar')).rejects.toMatchObject({ code: 'not_found' });
  });

  it('keeps two people importing the same meeting in independent private custody and review', async () => {
    const f = await fixture(), runtime = f.create();
    for (const token of ['owner', 'other']) await f.call(runtime, { operation: 'import', meeting_id: id, project_id: null, retain: true }, token);
    const owner = await f.call(runtime, { operation: 'home' });
    const other = await f.call(runtime, { operation: 'home' }, 'other');
    expect(owner.sources[0]?.source_key).not.toBe(other.sources[0]?.source_key);
    await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal);
    await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal);
    const a = (await f.reviewCall(runtime, { operation: 'reviews' })).reviews;
    const b = (await f.reviewCall(runtime, { operation: 'reviews' }, 'other')).reviews;
    expect(a).toHaveLength(1); expect(b).toHaveLength(1); expect(a[0]?.approval_id).not.toBe(b[0]?.approval_id);
    await expect(f.reviewCall(runtime, { operation: 'review_open', approval_id: a[0]!.approval_id }, 'other')).rejects.toMatchObject({ code: 'not_found' });
    const originals = new SqlitePersonOriginalContextRetrievalV1(f.db, f.sessions, f.person.organization_id);
    for (const token of ['owner', 'other']) expect(originals.deskSearch({ access_token: token, scope: { kind: 'global' }, query: 'cohort' }).items).toHaveLength(1);
    const opened = await f.reviewCall(runtime, { operation: 'review_open', approval_id: a[0]!.approval_id });
    await f.reviewCall(runtime, { operation: 'review', approval_id: a[0]!.approval_id, snapshot_sha256: opened.snapshot_sha256,
      command_id: 'review-first-importer', action: 'reject', routes: [], owners: [] });
    const scope = { kind: 'global' } as const;
    for (const token of ['owner', 'other']) {
      const citation = originals.deskSearch({ access_token: token, scope, kinds: ['imported_meeting'] }).items[0]!.citation;
      expect(originals.read({ access_token: token, scope, citation }).imported_meeting_review).toBe(token === 'owner' ? 'reviewed' : 'not_reviewed');
      expect(() => originals.read({ access_token: token === 'owner' ? 'other' : 'owner', scope, citation })).toThrow();
    }
  });

  it('browses without retention; imports once across clients/restart and approves without Slack', async () => {
    const f = await fixture(), runtime = f.create();
    await f.call(runtime, { operation: 'open', meeting_id: id });
    expect(f.db.prepare('SELECT count(*) AS n FROM authority_person_meeting_sources_v2').get()).toEqual({ n: 0 });
    await f.call(runtime, { operation: 'import', meeting_id: id, project_id: null, retain: true });
    await f.call(f.create(), { operation: 'import', meeting_id: id, project_id: null, retain: true });
    const home = await f.call(runtime, { operation: 'home' }); expect(home.sources[0]?.pending_imports).toEqual([id]);
    await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal);
    const reviews = await f.reviewCall(runtime, { operation: 'reviews' }); expect(reviews.reviews).toHaveLength(1); expect(f.extracted()).toBe(1);
    expect((await f.reviewCall(runtime, { operation: 'reviews' }, 'other')).reviews).toEqual([]);
    const review = await f.reviewCall(runtime, { operation: 'review_open', approval_id: reviews.reviews[0]!.approval_id });
    await expect(f.reviewCall(runtime, { operation: 'review', approval_id: review.review.approval_id, snapshot_sha256: review.snapshot_sha256, command_id: 'invalid command id', action: 'approve', routes: f.routes(review), owners: [] })).rejects.toMatchObject({ code: 'invalid_request' });
    expect(f.db.prepare('SELECT count(*) FROM authority_approval_decisions_v1').pluck().get()).toBe(0);
    f.disconnect();
    await f.reviewCall(runtime, { operation: 'review', approval_id: review.review.approval_id, snapshot_sha256: review.snapshot_sha256, command_id: 'approve-once', action: 'approve', routes: f.routes(review), owners: [] });
    await f.create().processing.recoverV4Appends(new AbortController().signal);
    expect((await f.reviewCall(runtime, { operation: 'reviews' })).reviews[0]?.status).toBe('approved');
    expect(f.record.prepare('SELECT count(*) AS n FROM organization_record_log').get()).toEqual({ n: 1 });
  });
  it('honors cancellation while the queued meeting is being fetched', async () => {
    const f = await fixture(), runtime = f.create();
    await f.call(runtime, { operation: 'import', meeting_id: id, project_id: null, retain: true });
    const home = await f.call(runtime, { operation: 'home' });
    f.duringPull(async () => { await f.call(runtime, { operation: 'cancel_import', source_key: home.sources[0]!.source_key, meeting_id: id }); });
    const before = f.db.prepare('SELECT count(*) FROM authority_source_revisions_v1').pluck().get();
    await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal);
    expect(f.db.prepare('SELECT count(*) FROM authority_source_revisions_v1').pluck().get()).toBe(before);
    expect(f.extracted()).toBe(0);
  });
  it('refuses custody when a connection is revoked during fetch', async () => {
    const f = await fixture(), runtime = f.create();
    await f.call(runtime, { operation: 'import', meeting_id: id, project_id: null, retain: true });
    f.duringPull(f.disconnect);
    const before = f.db.prepare('SELECT count(*) AS n FROM authority_source_revisions_v1').get();
    await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal);
    expect(f.db.prepare('SELECT count(*) AS n FROM authority_source_revisions_v1').get()).toEqual(before); expect(f.extracted()).toBe(0);
  });
  it('lists and cites imported originals for their importer alone, in global and Only me scope and never in project scope, without releasing transcripts', async () => {
    const f = await fixture(), runtime = f.create(); f.grantProject(); f.join(project, 'reader-a');
    await f.call(runtime, { operation: 'import', meeting_id: id, project_id: project, retain: true });
    await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal);
    const originals = new SqlitePersonOriginalContextRetrievalV1(f.db, f.sessions, f.person.organization_id);
    const list = f.listRoute();
    // Only me lists it (ADR-0049), filed in no project.
    const page = await list.list({ access_token: 'owner', request: { schema_version: 1, only_me: true } });
    expect(page.items).toHaveLength(1); expect(page.items[0]).toMatchObject({ kind: 'imported_meeting', title: 'Imported meeting: Test meeting', visibility: 'only_me', projects: [] });
    // A suggested project's list holds no unapproved note either.
    expect((await list.list({ access_token: 'owner', request: { schema_version: 1, project_id: project } })).items).toEqual([]);
    const opened = await list.open({ access_token: 'owner', request: { schema_version: 1, ref: page.items[0]!.ref as PersonOpenRefV1 } });
    expect(JSON.stringify(opened)).toContain('Ship the cohort'); expect(JSON.stringify(opened)).not.toContain('TRANSCRIPT_SECRET');
    // A suggested project grants nothing: its scope holds no unapproved notes, for its members or the importer.
    for (const token of ['owner', 'reader-a']) {
      expect(originals.deskSearch({ access_token: token, scope: { kind: 'project', project_id: project }, query: 'cohort', kinds: ['imported_meeting'] }).items).toEqual([]);
    }
    const search = originals.deskSearch({ access_token: 'owner', scope: { kind: 'global' }, query: 'cohort', kinds: ['imported_meeting'] });
    expect(search.items).toHaveLength(1); expect(search.items[0]).toMatchObject({ kind: 'imported_meeting', label: 'Imported meeting: Test meeting' });
    expect(originals.deskOpen({ access_token: 'owner', scope: { kind: 'global' }, citation: search.items[0]!.citation }).items[0]?.text).toContain('Ship the cohort');
    for (const token of ['other', 'reader-a']) {
      expect(originals.deskSearch({ access_token: token, scope: { kind: 'global' }, query: 'cohort' }).items).toEqual([]);
      expect(() => originals.deskOpen({ access_token: token, scope: { kind: 'global' }, citation: search.items[0]!.citation })).toThrow();
      await expect(list.open({ access_token: token, request: { schema_version: 1, ref: page.items[0]!.ref as PersonOpenRefV1 } })).rejects.toMatchObject({ code: 'not_found' });
      expect((await list.list({ access_token: token, request: { schema_version: 1, only_me: true } })).items).toEqual([]);
    }
    expect(originals.deskSearch({ access_token: 'owner', scope: { kind: 'global' }, query: 'TRANSCRIPT_SECRET_DO_NOT_SHARE' }).items).toEqual([]);
    f.db.prepare("UPDATE authority_project_memberships_v1 SET status='revoked',revoked_at=? WHERE project_id=?").run(new Date().toISOString(), project);
    // Project scope itself still needs current project membership; the importer's own notes do not.
    expect(() => originals.deskSearch({ access_token: 'owner', scope: { kind: 'project', project_id: project }, query: 'cohort' })).toThrow();
    expect(originals.deskSearch({ access_token: 'owner', scope: { kind: 'global' }, query: 'cohort', kinds: ['imported_meeting'] }).items).toHaveLength(1);
    expect(JSON.stringify(await list.open({ access_token: 'owner', request: { schema_version: 1, ref: page.items[0]!.ref as PersonOpenRefV1 } }))).toContain('Ship the cohort');
  });
  it.each([undefined, '2026-10-02T15:00:00.000Z'])('dates imported notes by their meeting when recorded and by their arrival, and counts them where a date cannot test them (started: %s)', async started => {
    const f = await fixture(started === undefined ? {} : { started }), runtime = f.create();
    await f.call(runtime, { operation: 'import', meeting_id: id, project_id: null, retain: true });
    await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal);
    const originals = new SqlitePersonOriginalContextRetrievalV1(f.db, f.sessions, f.person.organization_id);
    const scope = { kind: 'global' } as const;
    const [note] = originals.deskSearch({ access_token: 'owner', scope, query: 'cohort', kinds: ['imported_meeting'] }).items;
    expect(note!.dates).toEqual({ ...(started === undefined ? {} : { occurred: started }), received: note!.received_at });
    const arrived = note!.received_at.slice(0, 10);
    const read = (filter: { readonly since: string; readonly until: string; readonly date_field?: 'occurred' | 'approved' | 'received' | 'due' | 'any' }) => {
      const listed = originals.deskSearch({ access_token: 'owner', scope, source: 'meeting', ...filter });
      expect(listed).not.toHaveProperty('notice');
      return { items: listed.items.length, unchecked: listed.unchecked };
    };
    const day = (value: string) => ({ since: value, until: value });
    const recorded = started === undefined ? ['received'] : ['occurred', 'received'];
    // Imported notes are never approved, and only a meeting's actions are due.
    for (const date_field of ['approved', 'due'] as const) expect(read({ ...day(arrived), date_field })).toEqual({ items: 0, unchecked: { count: 1, dates: recorded } });
    expect(read({ ...day(arrived), date_field: 'received' })).toEqual({ items: 1, unchecked: undefined });
    expect(read({ ...day(arrived), date_field: 'any' })).toEqual({ items: 1, unchecked: undefined });
    if (started === undefined) {
      // No field is the meeting's time, as before: notes without one are counted, never a notice.
      expect(read(day('2026-10-02'))).toEqual({ items: 0, unchecked: { count: 1, dates: ['received'] } });
      expect(read({ ...day('2026-10-02'), date_field: 'occurred' })).toEqual({ items: 0, unchecked: { count: 1, dates: ['received'] } });
    } else {
      expect(read(day('2026-10-02'))).toEqual({ items: 1, unchecked: undefined });
      expect(read({ ...day('2026-10-02'), date_field: 'any' })).toEqual({ items: 1, unchecked: undefined });
    }
    // Someone who cannot read the import never has it counted.
    expect(originals.deskSearch({ access_token: 'other', scope, source: 'meeting', ...day(arrived), date_field: 'approved' })).not.toHaveProperty('unchecked');
  });
  it.each([false, true])('never shares the transcript from an approval, and keeps the importer\'s notes readable (project audience: %s)', async (sharedWithProject) => {
    const f = await fixture(), runtime = f.create();
    f.grantProject(); f.join(project, 'reader-a'); f.grantProject(projectB); f.join(projectB, 'reader-b');
    await f.call(runtime, { operation: 'import', meeting_id: id, project_id: project, retain: true });
    await f.processUntilIdle(runtime);
    const [pending] = (await f.reviewCall(runtime, { operation: 'reviews' })).reviews;
    const review = await f.reviewCall(runtime, { operation: 'review_open', approval_id: pending!.approval_id });
    await f.reviewCall(runtime, { operation: 'review', approval_id: pending!.approval_id, snapshot_sha256: review.snapshot_sha256,
      command_id: 'approve-no-transcript', action: 'approve', routes: f.routes(review, sharedWithProject ? [projectB] : []), owners: [] });
    await runtime.processing.recoverV4Appends(new AbortController().signal);
    f.disconnect(); // Reading retained evidence must not require a provider connection.
    expect(JSON.parse(f.record.prepare('SELECT canonical_envelope FROM organization_record_log').pluck().get() as string).body.human_act_resolution_ref).not.toHaveProperty('share_transcript');
    const originals = new SqlitePersonOriginalContextRetrievalV1(f.db, f.sessions, f.person.organization_id);
    const scope = { kind: 'global' } as const;
    const notes = originals.deskSearch({ access_token: 'owner', scope, query: 'cohort', kinds: ['imported_meeting'] });
    expect(notes.items).toHaveLength(1);
    expect(JSON.stringify(notes.items)).not.toContain('TRANSCRIPT_SECRET');
    expect(originals.deskOpen({ access_token: 'owner', scope, citation: notes.items[0]!.citation }).items[0]?.kind).toBe('imported_meeting');
    for (const token of ['owner', 'reader-a', 'reader-b', 'other']) {
      expect(originals.deskSearch({ access_token: token, scope, query: 'TRANSCRIPT_SECRET_DO_NOT_SHARE' }).items).toEqual([]);
    }
  });
  it('keeps a meeting the watch delivers private to its importer, with the watch\'s project frozen only as a suggestion', async () => {
    const f = await fixture(); f.grantProject(); f.join(project, 'reader-a'); f.grantProject(projectB); f.join(projectB, 'reader-b');
    const home = await f.call(f.create(), { operation: 'home' });
    await f.call(f.create(), { operation: 'watch', watch: 'folder', folder_id: folder, project_id: project, retain: true, settings_sha256: home.settings_sha256 });
    expect(f.watched).toEqual([{ watch: 'folder', folder_id: folder }]);
    await f.create().processing.pollAndStageAdmittedMeetings(new AbortController().signal); // baseline
    f.folderDeliveries.push(id);
    await f.create().processing.pollAndStageAdmittedMeetings(new AbortController().signal);
    expect(f.folderDeliveries).toEqual([]); expect(f.extracted()).toBe(1);
    const [source] = (await f.call(f.create(), { operation: 'home' })).sources;
    expect(f.intake.suggestions(source!.source_key, id)).toEqual([project]);
    expect(JSON.parse(f.outbox(source!.source_key)[0]!.suggested_projects_json!)).toEqual([project]);
    expect(await f.readers()).toEqual(['owner']);
    const watched = await f.call(f.create(), { operation: 'home' });
    await f.call(f.create(), { operation: 'watch', watch: 'folder', folder_id: folder, project_id: projectB, retain: true, settings_sha256: watched.settings_sha256 });
    expect((await f.call(f.create(), { operation: 'home' })).sources[0]).toMatchObject({ watch: 'folder', folder_id: folder, project_id: projectB });
    f.join(project, 'reader-b');
    expect(await f.readers()).toEqual(['owner']);
  });
  it('watches the meetings the person captured with no folder and no project', async () => {
    const f = await fixture(); f.grantProject(); f.join(project, 'reader-a');
    const home = await f.call(f.create(), { operation: 'home' });
    for (const invalid of [{ watch: 'folder', folder_id: null, project_id: null }, { watch: 'mine', folder_id: folder, project_id: null }, { watch: 'off', folder_id: null, project_id: project }] as const) {
      await expect(f.call(f.create(), { operation: 'watch', ...invalid, retain: true, settings_sha256: home.settings_sha256 })).rejects.toMatchObject({ code: 'invalid_request' });
    }
    await expect(f.call(f.create(), { operation: 'watch', watch: 'mine', folder_id: null, project_id: null, retain: true, settings_sha256: home.settings_sha256 })).resolves.toEqual({ status: 'saved' });
    expect(f.watched).toEqual([{ watch: 'mine', folder_id: null }]);
    expect((await f.call(f.create(), { operation: 'home' })).sources).toEqual([expect.objectContaining({ watch: 'mine', folder_id: null, project_id: null, baseline: false })]);
    await f.create().processing.pollAndStageAdmittedMeetings(new AbortController().signal); // baseline
    expect((await f.call(f.create(), { operation: 'home' })).sources[0]).toMatchObject({ watch: 'mine', baseline: true, error: null });
    f.folderDeliveries.push(id);
    await f.create().processing.pollAndStageAdmittedMeetings(new AbortController().signal);
    const [source] = (await f.call(f.create(), { operation: 'home' })).sources;
    expect(f.intake.suggestions(source!.source_key, id)).toEqual([]);
    expect((await f.reviewCall(f.create(), { operation: 'reviews' })).reviews).toEqual([expect.objectContaining({ status: 'pending', project_ids: [] })]);
    expect(await f.readers()).toEqual(['owner']);
  });
  it('makes no review of a meeting with no decision and no action, and keeps it in its importer\'s context', async () => {
    const f = await fixture({ reasonsOnly: true }), runtime = f.create(); f.grantProject(); f.join(project, 'reader-a');
    await f.call(runtime, { operation: 'import', meeting_id: id, project_id: project, retain: true });
    await f.processUntilIdle(runtime);
    const [source] = (await f.call(runtime, { operation: 'home' })).sources;
    expect([f.extracted(), source!.pending_imports, source!.error, f.proposals(source!.source_key)]).toEqual([1, [], null, 0]);
    expect((await f.reviewCall(runtime, { operation: 'reviews' })).reviews).toEqual([]);
    expect(await f.readers()).toEqual(['owner']);
    // With no card to wait for, its notes have nothing to review rather than staying "Not reviewed yet".
    const originals = new SqlitePersonOriginalContextRetrievalV1(f.db, f.sessions, f.person.organization_id);
    const scope = { kind: 'global' } as const;
    const citation = originals.deskSearch({ access_token: 'owner', scope, kinds: ['imported_meeting'] }).items[0]!.citation;
    expect(originals.read({ access_token: 'owner', scope, citation }).imported_meeting_review).toBe('nothing_to_review');
  });
  it('keeps a private import with the importer even while a folder is watched', async () => {
    const f = await fixture(); f.grantProject(); f.join(project, 'reader-a');
    const home = await f.call(f.create(), { operation: 'home' });
    await f.call(f.create(), { operation: 'watch', watch: 'folder', folder_id: folder, project_id: project, retain: true, settings_sha256: home.settings_sha256 });
    await f.create().processing.pollAndStageAdmittedMeetings(new AbortController().signal); // baseline
    await f.call(f.create(), { operation: 'import', meeting_id: id, project_id: null, retain: true });
    await f.processUntilIdle(f.create());
    expect(f.extracted()).toBe(1);
    const [source] = (await f.call(f.create(), { operation: 'home' })).sources;
    expect(f.intake.suggestions(source!.source_key, id)).toEqual([]);
    expect(await f.readers()).toEqual(['owner']);
  });
  it('keeps a note imported with projects readable by its importer alone, recording the projects as suggestions', async () => {
    const f = await fixture(), runtime = f.create(); f.grantProject(); f.join(project, 'reader-a'); f.grantProject(projectB); f.join(projectB, 'reader-b');
    await f.call(runtime, { operation: 'import', meeting_id: id, project_id: project, retain: true });
    // The project choice waits as pending until processing consumes the queued import.
    expect(f.count('authority_person_meeting_suggestions_v1')).toBe(0);
    expect(f.count('authority_person_meeting_pending_suggestions_v1')).toBe(1);
    await f.processUntilIdle(runtime);
    const [source] = (await f.call(runtime, { operation: 'home' })).sources;
    expect(f.intake.suggestions(source!.source_key, id)).toEqual([project]);
    expect(f.count('authority_person_meeting_pending_suggestions_v1')).toBe(0);
    expect(await f.readers()).toEqual(['owner']);
    const revisions = f.count('authority_source_revisions_v1');
    await f.call(runtime, { operation: 'import', meeting_id: id, project_id: projectB, retain: true });
    expect(await f.readers()).toEqual(['owner']);
    await f.processUntilIdle(f.create());
    // The unchanged revision is re-admitted as a duplicate; that admission consumes the queued import and promotes B.
    expect(f.count('authority_source_revisions_v1')).toBe(revisions); expect(f.extracted()).toBe(1);
    expect(f.intake.suggestions(source!.source_key, id)).toEqual([project, projectB].sort());
    expect(f.count('authority_person_meeting_pending_suggestions_v1')).toBe(0);
    expect(await f.readers()).toEqual(['owner']);
  });
  it('grants nothing to the project of a cancelled import when the note is re-imported privately', async () => {
    const f = await fixture(), runtime = f.create(); f.grantProject(); f.join(project, 'reader-a');
    await f.call(runtime, { operation: 'import', meeting_id: id, project_id: project, retain: true });
    const [queued] = (await f.call(runtime, { operation: 'home' })).sources;
    await f.call(runtime, { operation: 'cancel_import', source_key: queued!.source_key, meeting_id: id });
    await f.call(runtime, { operation: 'import', meeting_id: id, project_id: null, retain: true });
    await f.processUntilIdle(runtime);
    expect(f.extracted()).toBe(1);
    expect(f.count('authority_person_meeting_suggestions_v1')).toBe(0);
    expect(f.count('authority_person_meeting_pending_suggestions_v1')).toBe(0);
    expect(await f.readers()).toEqual(['owner']);
  });
  it('grants nothing to the project of a cancelled import when the folder later delivers the note', async () => {
    const f = await fixture(); f.grantProject(); f.join(project, 'reader-a'); f.grantProject(projectB); f.join(projectB, 'reader-b');
    const home = await f.call(f.create(), { operation: 'home' });
    await f.call(f.create(), { operation: 'watch', watch: 'folder', folder_id: folder, project_id: projectB, retain: true, settings_sha256: home.settings_sha256 });
    await f.create().processing.pollAndStageAdmittedMeetings(new AbortController().signal); // baseline
    await f.call(f.create(), { operation: 'import', meeting_id: id, project_id: project, retain: true });
    const [queued] = (await f.call(f.create(), { operation: 'home' })).sources;
    await f.call(f.create(), { operation: 'cancel_import', source_key: queued!.source_key, meeting_id: id });
    f.folderDeliveries.push(id);
    await f.create().processing.pollAndStageAdmittedMeetings(new AbortController().signal);
    expect(f.folderDeliveries).toEqual([]); expect(f.extracted()).toBe(1);
    expect(f.intake.suggestions(queued!.source_key, id)).toEqual([projectB]);
    expect(f.count('authority_person_meeting_pending_suggestions_v1')).toBe(0);
    expect(await f.readers()).toEqual(['owner']);
  });
  it.each([false, true])('grants, stages and parks nothing when the import is cancelled while its admitted meeting is being extracted (extraction fails: %s)', async (fails) => {
    const f = await fixture(), runtime = f.create(); f.grantProject(); f.join(project, 'reader-a');
    await f.call(runtime, { operation: 'import', meeting_id: id, project_id: project, retain: true });
    const [queued] = (await f.call(runtime, { operation: 'home' })).sources;
    if (fails) f.failNextExtraction();
    f.duringExtract(async () => {
      // The meeting is already admitted; the cancel lands before the cursor advance.
      expect(f.count('authority_person_meeting_pending_suggestions_v1')).toBe(1);
      await expect(f.call(runtime, { operation: 'cancel_import', source_key: queued!.source_key, meeting_id: id })).resolves.toEqual({ status: 'cancelled' });
    });
    await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal);
    expect(f.extracted()).toBe(1);
    expect(f.intake.checkpoint(queued!.source_key).manual).toEqual([]);
    expect(f.count('authority_person_meeting_suggestions_v1')).toBe(0);
    expect(f.count('authority_person_meeting_pending_suggestions_v1')).toBe(0);
    expect((await f.reviewCall(runtime, { operation: 'reviews' })).reviews).toEqual([]);
    expect(f.held()).toEqual([]);
    expect(await f.readers()).toEqual(['owner']);
  });
  it.each([false, true])('keeps the paid result and an import queued during its extraction (extraction fails: %s)', async (fails) => {
    const f = await fixture(), runtime = f.create(), b = '00000000-0000-4000-8000-000000000004'; f.grantProject(); f.grantProject(projectB);
    const poll = async () => { await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal); return (await f.call(runtime, { operation: 'home' })).sources[0]!; };
    const reviews = async () => (await f.reviewCall(runtime, { operation: 'reviews' })).reviews.length;
    await f.call(runtime, { operation: 'import', meeting_id: id, project_id: project, retain: true });
    if (fails) f.failNextExtraction();
    f.duringExtract(async () => { f.duringExtract(undefined); await f.call(runtime, { operation: 'import', meeting_id: b, project_id: projectB, retain: true }); });
    const source = await poll();
    expect(source.pending_imports).toEqual([b]);
    expect(f.extracted()).toBe(1);
    expect(await reviews()).toBe(fails ? 0 : 1);
    expect(f.held()).toEqual(fails ? [expect.objectContaining({ external_id: id, failure_stage: 'unknown' })] : []);
    // The advance consumed A's import only: B's project choice waits for B.
    expect(f.intake.suggestions(source.source_key, id)).toEqual([project]);
    expect(f.count('authority_person_meeting_pending_suggestions_v1')).toBe(1);
    expect((await poll()).pending_imports).toEqual([]);
    expect(f.extracted()).toBe(2);
    expect(await reviews()).toBe(fails ? 1 : 2);
  });
  it.each([false, true])('keeps the paid result when another queued import is cancelled during its extraction (extraction fails: %s)', async (fails) => {
    const f = await fixture(), runtime = f.create(), x = '00000000-0000-4000-8000-000000000004';
    for (const meeting_id of [id, x]) await f.call(runtime, { operation: 'import', meeting_id, project_id: null, retain: true });
    const [queued] = (await f.call(runtime, { operation: 'home' })).sources;
    if (fails) f.failNextExtraction();
    f.duringExtract(async () => { f.duringExtract(undefined); await f.call(runtime, { operation: 'cancel_import', source_key: queued!.source_key, meeting_id: x }); });
    await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal);
    expect(f.intake.checkpoint(queued!.source_key).manual).toEqual([]);
    expect(f.extracted()).toBe(1);
    expect((await f.reviewCall(runtime, { operation: 'reviews' })).reviews).toHaveLength(fails ? 0 : 1);
    // A failure parks with its own stage, not the blocked path's not_recorded.
    expect(f.held()).toEqual(fails ? [expect.objectContaining({ external_id: id, failure_stage: 'unknown' })] : []);
  });
  it('advances past a re-staged meeting whose first advance never ran, after another import is cancelled', async () => {
    const f = await fixture(), runtime = f.create(), x = '00000000-0000-4000-8000-000000000004', stopping = new AbortController();
    for (const meeting_id of [id, x]) await f.call(runtime, { operation: 'import', meeting_id, project_id: null, retain: true });
    const [queued] = (await f.call(runtime, { operation: 'home' })).sources;
    // The freeze fails while the poll is stopping: the candidate stays queued and nothing advances.
    refusal.next = 1; f.duringExtract(() => { f.duringExtract(undefined); stopping.abort(); });
    await expect(runtime.processing.pollAndStageAdmittedMeetings(stopping.signal)).rejects.toThrow();
    expect(f.intake.checkpoint(queued!.source_key).manual).toEqual([id, x]);
    await f.call(runtime, { operation: 'cancel_import', source_key: queued!.source_key, meeting_id: x });
    await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal);
    expect(f.intake.checkpoint(queued!.source_key).manual).toEqual([]);
    expect((await f.reviewCall(runtime, { operation: 'reviews' })).reviews).toHaveLength(1);
    expect(f.extracted()).toBe(1);
  });
  it('runs one pass per source at a time: a poll skips a source in flight and a targeted pass waits for it', async () => {
    const f = await fixture(), runtime = f.create(), signal = new AbortController().signal;
    const advances = vi.spyOn(SqliteAuthorityMeetingProcessingStateV1.prototype, 'advanceCursor');
    try {
      await f.call(runtime, { operation: 'import', meeting_id: id, project_id: null, retain: true });
      const [setting] = f.intake.list();
      let release!: () => void, targeted = false;
      const gate = new Promise<void>(resolve => { release = resolve; });
      f.duringExtract(() => { f.duringExtract(undefined); return gate; });
      const periodic = runtime.processing.pollAndStageAdmittedMeetings(signal);
      let pass: Promise<void> | undefined;
      try {
        await vi.waitFor(() => expect(f.extracted()).toBe(1));
        pass = runtime.pollAndStageSource(setting!.source_key, signal).then(() => { targeted = true; });
        await runtime.processing.pollAndStageAdmittedMeetings(signal);
        // A waiter whose caller gives up leaves without registering a pass.
        const stop = new AbortController(), abandoned = runtime.pollAndStageSource(setting!.source_key, stop.signal);
        stop.abort(); await expect(abandoned).rejects.toThrow();
        expect([f.pulls(), targeted]).toEqual([1, false]);
        release(); await Promise.all([periodic, pass]);
        expect([f.extracted(), f.pulls(), f.proposals(setting!.source_key), advances.mock.calls.length]).toEqual([1, 1, 1, 1]);
      } finally { release(); await Promise.allSettled([periodic, pass]); }
    } finally { advances.mockRestore(); }
  });
  it('lets a second runtime on another handle find the extraction in flight: no error, park or cursor move', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'person-runtime-'));
    try {
      const f = await fixture({ path: join(directory, 'authority.sqlite') }), first = f.create();
      const handle = new Database(join(directory, 'authority.sqlite')); handle.pragma('foreign_keys=ON'); handle.pragma('busy_timeout=5000');
      try {
        const second = f.create(undefined, { database: handle });
        await f.call(first, { operation: 'import', meeting_id: id, project_id: null, retain: true });
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        f.duringExtract(() => { f.duringExtract(undefined); return gate; });
        const running = first.processing.pollAndStageAdmittedMeetings(new AbortController().signal);
        try {
          await vi.waitFor(() => expect(f.extracted()).toBe(1));
          await second.processing.pollAndStageAdmittedMeetings(new AbortController().signal);
          const [source] = (await f.call(second, { operation: 'home' })).sources;
          expect([source!.error, source!.pending_imports, f.held(), f.extracted()]).toEqual([null, [id], [], 1]);
          // The head in flight elsewhere backs its source off instead of being pulled again at once.
          const pulls = f.pulls(); await second.processing.pollAndStageAdmittedMeetings(new AbortController().signal);
          expect(f.pulls()).toBe(pulls);
          release(); await running;
          expect(f.proposals(source!.source_key)).toBe(1);
        } finally { release(); await Promise.allSettled([running]); }
      } finally { handle.close(); }
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
  it('runs sources in detached lanes, never one source twice, and reports a failing lane without stalling the others', async () => {
    const f = await fixture(), b = '00000000-0000-4000-8000-000000000004', failures: unknown[] = [];
    let settles = 0;
    // The notes tool's source throws a non-Error before any pull.
    const runtime = f.create([f.fakeProvider('granola', 'granola-person-mcp'), { ...f.fakeProvider('notes', 'notes-person-mcp'), source() { throw 'boom'; } }]);
    for (const [meeting_id, token, tool] of [[id, 'owner', 'granola'], [b, 'owner', 'granola'], [id, 'other', 'granola'], [id, 'owner', 'notes']] as const) {
      await f.call(runtime, { operation: 'import', meeting_id, project_id: null, retain: true }, token, tool);
    }
    let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
    f.duringExtract(() => gate);
    try {
      await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal, failure => { failures.push(failure); }, () => { settles++; });
      await vi.waitFor(() => expect([f.extracted(), settles]).toEqual([2, 1]));
      // Let the failed lane's queued top-up run while both successful extractions remain held.
      await new Promise<void>(resolve => setImmediate(resolve));
      // Two sources extract at once; the failed lane's free slot never starts the owner's second import beside its first.
      expect([f.extracted(), f.pulls(), failures, settles]).toEqual([2, 2, ['boom'], 1]);
      release(); await runtime.processing.settle?.();
      // The owner's lane topped up with its second import as it settled; every settled lane said so.
      expect([f.extracted(), failures, settles]).toEqual([3, ['boom'], 4]);
    } finally { release(); await runtime.processing.settle?.(true); }
  });
  it('starts no more passes than the lane count and tops up as one settles', async () => {
    const f = await fixture(), runtime = f.create(undefined, { meeting_lanes: 2 });
    for (const token of ['owner', 'other', 'reader-a']) await f.call(runtime, { operation: 'import', meeting_id: id, project_id: null, retain: true }, token);
    let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
    f.duringExtract(() => gate);
    try {
      await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal, () => undefined);
      await vi.waitFor(() => expect(f.extracted()).toBe(2));
      // Another poll cannot fill an occupied lane while its extraction is held.
      await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal, () => undefined);
      expect([f.extracted(), f.pulls()]).toEqual([2, 2]);
      release(); await runtime.processing.settle?.();
      expect(f.extracted()).toBe(3);
    } finally { release(); await runtime.processing.settle?.(true); }
  });
  it('starts no lane once shutdown has asked it to stop', async () => {
    const f = await fixture(), runtime = f.create();
    await f.call(runtime, { operation: 'import', meeting_id: id, project_id: null, retain: true });
    await runtime.processing.settle?.(true);
    await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal, () => undefined);
    await runtime.processing.settle?.();
    expect(f.extracted()).toBe(0);
  });
  it('settles only after the top-up a settling lane starts', async () => {
    const f = await fixture(), runtime = f.create(), b = '00000000-0000-4000-8000-000000000004';
    for (const meeting_id of [id, b]) await f.call(runtime, { operation: 'import', meeting_id, project_id: null, retain: true });
    // `settled` runs after the lane has left the in-flight set and before its top-up starts the next import.
    let settling: Promise<unknown> | undefined;
    await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal, () => undefined,
      () => { settling ??= runtime.processing.settle!().then(() => f.count('authority_live_approval_outbox_v2')); });
    await vi.waitFor(() => expect(settling).toBeDefined());
    expect(await settling).toBe(2);
  });
  it('starts no lane for a minute after a transient provider failure, then resumes', async () => {
    const f = await fixture(), runtime = f.create(undefined, { meeting_lanes: 1 });
    for (const token of ['owner', 'other']) await f.call(runtime, { operation: 'import', meeting_id: id, project_id: null, retain: true }, token);
    const cycle = async () => { await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal, () => undefined); await runtime.processing.settle?.(); };
    f.failNextExtraction(new AdapterError('timeout', 'provider timed out', true));
    // Neither the failed lane's top-up nor the next cycle starts the other person's import.
    await cycle(); await cycle();
    expect([f.extracted(), f.held()]).toEqual([1, [expect.objectContaining({ failure_stage: 'timeout' })]]);
    const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000);
    try { await cycle(); expect(f.extracted()).toBe(2); } finally { later.mockRestore(); }
  });
  it.each([false, true])('retries an unbilled first failure once, automatically, from the head of its queue (the retry fails: %s)', async (failsAgain) => {
    const f = await fixture(), runtime = f.create();
    const poll = async () => { await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal); return (await f.call(runtime, { operation: 'home' })).sources[0]!; };
    await f.call(runtime, { operation: 'import', meeting_id: id, project_id: null, retain: true });
    f.failNextExtraction(providerStatusError('OpenRouter', 429, true));
    // Not parked, still queued, no operator wording: one grant for the exact key.
    expect(await poll()).toMatchObject({ pending_imports: [id], error: null });
    const [attempt] = f.ledger.listLatest();
    expect([f.held(), attempt]).toEqual([[], expect.objectContaining({ attempt: 1, outcome: 'failed', failure_code: 'rate_limited', retry_authorized: true })]);
    await poll();
    expect(f.extracted()).toBe(1);
    const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000);
    try {
      if (failsAgain) f.failNextExtraction(providerStatusError('OpenRouter', 503, true));
      // The next poll re-runs it and consumes the grant; a second unbilled failure parks it.
      expect((await poll()).pending_imports).toEqual([]);
      expect(f.extracted()).toBe(2);
      expect((await f.reviewCall(runtime, { operation: 'reviews' })).reviews).toHaveLength(failsAgain ? 0 : 1);
      expect(f.held()).toEqual(failsAgain ? [expect.objectContaining({ external_id: id, failure_stage: 'temporarily_unavailable' })] : []);
      expect(f.ledger.inspect(attempt!)).toMatchObject({ attempt: 2, outcome: failsAgain ? 'failed' : 'succeeded', retry_authorized: false });
    } finally { later.mockRestore(); }
  });
  it('holds a meeting refused as past the model\'s context window as input_too_long at once: unbilled, but never retried', async () => {
    const f = await fixture(), runtime = f.create();
    const poll = async () => { await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal); return (await f.call(runtime, { operation: 'home' })).sources[0]!; };
    await f.call(runtime, { operation: 'import', meeting_id: id, project_id: null, retain: true });
    f.failNextExtraction(new ExtractionInputTooLongError('OpenRouter'));
    // The same meeting would be refused again: parked now, with no retry grant and no second model call.
    expect((await poll()).pending_imports).toEqual([]);
    const [attempt] = f.ledger.listLatest();
    expect([f.held(), attempt]).toEqual([[expect.objectContaining({ external_id: id, failure_stage: 'input_too_long' })],
      expect.objectContaining({ attempt: 1, outcome: 'failed', failure_code: 'permanently_rejected', retry_authorized: false })]);
    const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000);
    try { await poll(); expect(f.extracted()).toBe(1); } finally { later.mockRestore(); }
  });
  it('consumes an import whose extraction failed and records its project choice, as for a staged one', async () => {
    const f = await fixture(), runtime = f.create(); f.grantProject(); f.join(project, 'reader-a');
    await f.call(runtime, { operation: 'import', meeting_id: id, project_id: project, retain: true });
    f.failNextExtraction();
    await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal);
    const [held] = (await f.call(runtime, { operation: 'home' })).sources;
    expect(held).toMatchObject({ pending_imports: [], error: heldError(id) });
    expect(f.intake.suggestions(held!.source_key, id)).toEqual([project]);
    expect(f.count('authority_person_meeting_pending_suggestions_v1')).toBe(0);
    expect(await f.readers()).toEqual(['owner']);
  });
  it.each(['granola', 'synthetic'] as const)('parks a failed meeting and stages the next one in its %s source on the next poll', async (tool) => {
    const f = await fixture(), storage = new Database(':memory:');
    try {
      const runtime = tool === 'granola' ? f.create() : f.create([createStagingSyntheticPersonalMeetingProviderV1({ custom_store: new StagingSyntheticMeetingStoreV1(storage) })]);
      const [a, b] = tool === 'granola' ? [id, '00000000-0000-4000-8000-000000000004'] : ['synthetic-custom-held-a', 'synthetic-custom-next-b'];
      for (const meeting_id of [a, b]) {
        await f.call(runtime, tool === 'granola' ? { operation: 'import', meeting_id, project_id: null, retain: true }
          : { operation: 'submit', meeting: { id: meeting_id, title: meeting_id, notes: 'Ship the cohort onboarding.', transcript: '' }, project_id: null, retain: true }, 'owner', tool);
      }
      const poll = async () => { await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal); return (await f.call(runtime, { operation: 'home' }, 'owner', tool)).sources[0]; };
      f.failNextExtraction();
      // No backoff: the held meeting's source stays eligible for the next queued meeting.
      expect(await poll()).toMatchObject({ pending_imports: [b], error: heldError(a) });
      expect(f.held()).toEqual([expect.objectContaining({ external_id: a, failure_stage: 'unknown' })]);
      expect(await poll()).toMatchObject({ pending_imports: [], error: heldError(a) });
      expect((await f.reviewCall(runtime, { operation: 'reviews' })).reviews).toHaveLength(1);
      expect(f.extracted()).toBe(2);
    } finally { storage.close(); }
  });
  it('keeps a held meeting parked across a restart with no model call, and parks a legacy blocked head as not_recorded', async () => {
    const f = await fixture();
    const importAndPoll = async () => {
      const runtime = f.create();
      await f.call(runtime, { operation: 'import', meeting_id: id, project_id: null, retain: true });
      await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal);
      return (await f.call(runtime, { operation: 'home' })).sources[0];
    };
    f.failNextExtraction();
    const source = await importAndPoll();
    const [row] = f.held();
    const key = { admission_sha256: row!.extraction_admission_sha256, review_lineage_id: row!.review_lineage_id, review_input_sha256: row!.review_input_sha256 };
    // The parked revision is rebuilt from source custody, as an operator retry reads it.
    const state = new SqliteAuthorityMeetingProcessingStateV1(f.db, GRANOLA_WATCH_CURSOR_POLICY_V1, 'llm', undefined, source!.source_key);
    const [listed] = await state.listHeldExtractions();
    expect(listed).toMatchObject({ external_id: id, key, attempt: 1, failure_stage: 'unknown' });
    expect((await state.readHeldMeeting(listed!)).provenance).toMatchObject({ external_id: id, canonical_revision: listed!.revision_id });
    // A new runtime on the same Authority and ledger: importing the meeting again spends nothing.
    expect(await importAndPoll()).toMatchObject({ pending_imports: [], error: heldError(id) });
    expect(f.held()).toEqual([expect.objectContaining({ external_id: id, failure_stage: 'unknown' })]);
    expect(f.ledger.history(key)).toHaveLength(1);
    expect(f.ledger.inspect(key)).toEqual({ attempt: 1, outcome: 'failed', failure_code: 'unknown', reserved_at: expect.any(String), retry_authorized: false });
    // Before parking existed, a failed head had a ledger attempt and no held row.
    f.db.prepare('DELETE FROM authority_live_source_held_extractions_v1').run();
    expect(await importAndPoll()).toMatchObject({ pending_imports: [], error: heldError(id, 'not_recorded') });
    expect(f.held()).toEqual([expect.objectContaining({ external_id: id, failure_stage: 'not_recorded' })]);
    expect(f.extracted()).toBe(1);
  });
  it('drops the held row when a newer revision of the meeting becomes a candidate', async () => {
    const f = await fixture(), runtime = f.create();
    const importAndPoll = async () => {
      await f.call(runtime, { operation: 'import', meeting_id: id, project_id: null, retain: true });
      await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal);
    };
    f.failNextExtraction();
    await importAndPoll();
    expect(f.held()).toHaveLength(1);
    f.revise(' (edited)');
    await importAndPoll();
    expect(f.held()).toEqual([]);
    expect((await f.reviewCall(runtime, { operation: 'reviews' })).reviews).toHaveLength(1);
    expect(f.extracted()).toBe(2);
  });
  it('re-runs from custody only the held meeting whose exact key an operator authorized, once', async () => {
    const f = await fixture(), runtime = f.create(), b = '00000000-0000-4000-8000-000000000004';
    const poll = () => runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal);
    // A fresh runtime reads the status from durable rows alone.
    const error = async () => (await f.call(f.create(), { operation: 'home' })).sources[0]!.error;
    for (const meeting_id of [id, b]) await f.call(runtime, { operation: 'import', meeting_id, project_id: null, retain: true });
    f.failNextExtraction(); await poll();
    f.failNextExtraction(); await poll();
    const row = (external: string) => f.held().find(held => held.external_id === external)!;
    const key = { admission_sha256: row(id).extraction_admission_sha256, review_lineage_id: row(id).review_lineage_id, review_input_sha256: row(id).review_input_sha256 };
    const heldB = row(b);
    expect(await error()).toBe(heldError(id));
    // A grant for another key of A's lineage does not trigger A.
    const other = { ...key, review_input_sha256: `sha256:${'f'.repeat(64)}` }, claim = f.ledger.reserve(other);
    if (claim.status !== 'reserved') throw new Error('test reservation failed');
    f.ledger.complete({ key: other, ...claim, outcome: 'failed', failure_code: 'unknown' });
    expect(f.ledger.authorizeRetry({ key: other, expected_attempt: 1, expected_outcome: 'failed' })).toBe('authorized');
    await poll();
    expect(f.extracted()).toBe(2);
    expect(f.ledger.authorizeRetry({ key, expected_attempt: 1, expected_outcome: 'failed' })).toBe('authorized');
    expect(await error()).toBe(heldError(id, 'unknown', 'A retry is authorized and runs on the next check.'));
    const pulls = f.pulls();
    // An import queued during the retry's model call does not discard its paid result.
    f.duringExtract(async () => { f.duringExtract(undefined); await f.call(runtime, { operation: 'import', meeting_id: b, project_id: null, retain: true }); });
    await poll();
    expect(f.pulls()).toBe(pulls); expect(f.extracted()).toBe(3);
    expect(f.held()).toEqual([heldB]);
    expect((await f.reviewCall(runtime, { operation: 'reviews' })).reviews).toHaveLength(1);
    expect(await error()).toBe(heldError(b));
    // The grant is spent.
    expect(f.ledger.inspect(key)).toMatchObject({ attempt: 2, outcome: 'succeeded', retry_authorized: false });
    await poll();
    expect(f.extracted()).toBe(3);
  });
  it('lets a queued import stage when an authorized retry cannot reserve', async () => {
    const f = await fixture(), runtime = f.create(), b = '00000000-0000-4000-8000-000000000004';
    const poll = () => runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal);
    await f.call(runtime, { operation: 'import', meeting_id: id, project_id: null, retain: true });
    f.failNextExtraction(); await poll();
    // A granted held key that no longer matches custody: the retry refuses before reserving.
    const [row] = f.held(), key = { admission_sha256: row!.extraction_admission_sha256, review_lineage_id: row!.review_lineage_id, review_input_sha256: `sha256:${'f'.repeat(64)}` };
    f.db.prepare('UPDATE authority_live_source_held_extractions_v1 SET review_input_sha256 = ?').run(key.review_input_sha256);
    const claim = f.ledger.reserve(key);
    if (claim.status !== 'reserved') throw new Error('test reservation failed');
    f.ledger.complete({ key, ...claim, outcome: 'failed', failure_code: 'unknown' });
    f.ledger.authorizeRetry({ key, expected_attempt: 1, expected_outcome: 'failed' });
    await f.call(runtime, { operation: 'import', meeting_id: b, project_id: null, retain: true });
    await poll(); await poll();
    expect((await f.reviewCall(runtime, { operation: 'reviews' })).reviews).toHaveLength(1);
    expect(f.extracted()).toBe(2);
    expect(f.held()).toEqual([expect.objectContaining({ external_id: id })]);
  });
  it('forgets a held meeting the person cancels', async () => {
    const f = await fixture(), runtime = f.create();
    await f.call(runtime, { operation: 'import', meeting_id: id, project_id: null, retain: true });
    f.failNextExtraction();
    await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal);
    const [source] = (await f.call(runtime, { operation: 'home' })).sources;
    await f.call(runtime, { operation: 'cancel_import', source_key: source!.source_key, meeting_id: id });
    expect(f.held()).toEqual([]);
    expect((await f.call(runtime, { operation: 'home' })).sources[0]!.error).toBeNull();
  });
  it('records and freezes an in-flight re-import\'s project when the cursor advance drops the meeting', async () => {
    const f = await fixture(), runtime = f.create(); f.grantProject(); f.join(project, 'reader-a'); f.grantProject(projectB); f.join(projectB, 'reader-b');
    await f.call(runtime, { operation: 'import', meeting_id: id, project_id: project, retain: true });
    f.duringExtract(async () => {
      f.duringExtract(undefined);
      await f.call(runtime, { operation: 'import', meeting_id: id, project_id: projectB, retain: true });
      expect(f.count('authority_person_meeting_pending_suggestions_v1')).toBe(2);
      expect(f.count('authority_person_meeting_suggestions_v1')).toBe(0);
    });
    await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal);
    const [source] = (await f.call(runtime, { operation: 'home' })).sources;
    expect(source!.pending_imports).toEqual([]);
    expect(f.intake.suggestions(source!.source_key, id)).toEqual([project, projectB].sort());
    expect(JSON.parse(f.outbox(source!.source_key)[0]!.suggested_projects_json!)).toEqual([project, projectB].sort());
    expect(f.count('authority_person_meeting_pending_suggestions_v1')).toBe(0);
    expect(f.extracted()).toBe(1);
    expect(await f.readers()).toEqual(['owner']);
  });
  it('opens a valid transcript-only imported meeting with no releasable body', async () => {
    const f = await fixture({ transcriptOnly: true }), runtime = f.create();
    await f.call(runtime, { operation: 'import', meeting_id: id, project_id: null, retain: true });
    await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal);
    const list = f.listRoute();
    const page = await list.list({ access_token: 'owner', request: { schema_version: 1, only_me: true } });
    expect(page.items).toHaveLength(1);
    const opened = await list.open({ access_token: 'owner', request: { schema_version: 1, ref: page.items[0]!.ref as PersonOpenRefV1 } });
    expect(opened).toMatchObject({ text: '', next_cursor: null });
    expect(JSON.stringify(opened)).not.toContain('TRANSCRIPT_SECRET_DO_NOT_SHARE');
    const originals = new SqlitePersonOriginalContextRetrievalV1(f.db, f.sessions, f.person.organization_id);
    const release = originals.deskSearch({ access_token: 'owner', scope: { kind: 'global' }, kinds: ['imported_meeting'] });
    expect(release).toMatchObject({ items: [], release: { released_atoms: [] }, truncated: false });
    expect(() => originals.revalidateDeskRelease({ access_token: 'owner', release })).not.toThrow();
  });
  it('lists readable meeting evidence past transcript-only imports', async () => {
    const f = await fixture(), storage = new Database(':memory:');
    try {
      const provider = createStagingSyntheticPersonalMeetingProviderV1({ custom_store: new StagingSyntheticMeetingStoreV1(storage) });
      const runtime = f.create([provider]);
      // Newer transcript-only imports must not consume the evidence limit or
      // hide the older notes. The transcripts have no sharing approval.
      for (let index = 0; index < 5; index++) {
        const meeting = { id: `synthetic-custom-inventory-${index}`, title: `Inventory meeting ${index}`, notes: index < 2 ? 'Ship the cohort onboarding.' : '', transcript: 'TRANSCRIPT_SECRET_DO_NOT_SHARE' };
        await f.call(runtime, { operation: 'submit', meeting, project_id: null, retain: true }, 'owner', 'synthetic');
        await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal);
      }
      const listed = await f.listRoute().list({ access_token: 'owner', request: { schema_version: 1, only_me: true } });
      expect(listed.items).toHaveLength(5);
      const originals = new SqlitePersonOriginalContextRetrievalV1(f.db, f.sessions, f.person.organization_id);
      for (const limit of [1, 2]) {
        const release = originals.deskSearch({ access_token: 'owner', scope: { kind: 'global' }, kinds: ['imported_meeting'], limit });
        expect(release.items).toHaveLength(limit);
        expect(release.truncated).toBe(limit === 1);
        expect(release.release.released_atoms.every(atom => atom.text.includes('Ship the cohort onboarding.'))).toBe(true);
        expect(JSON.stringify(release)).not.toContain('TRANSCRIPT_SECRET_DO_NOT_SHARE');
        expect(() => originals.revalidateDeskRelease({ access_token: 'owner', release })).not.toThrow();
      }
    } finally { storage.close(); }
  });
  it('saves a pending watch before the background baseline finishes, survives restart, and retains no history', async () => {
    const f = await fixture(), runtime = f.create(); f.grantProject();
    const home = await f.call(runtime, { operation: 'home' });
    await expect(f.call(runtime, { operation: 'watch', watch: 'folder', folder_id: folder, project_id: project, retain: true, settings_sha256: home.settings_sha256 })).resolves.toEqual({ status: 'saved' });
    expect((await f.call(runtime, { operation: 'home' })).sources[0]).toMatchObject({ watch: 'folder', folder_id: folder, project_id: project, baseline: false });
    const before = f.db.prepare('SELECT count(*) FROM authority_source_revisions_v1').pluck().get();
    let started!: () => void, release!: () => void;
    const startedPull = new Promise<void>(resolve => { started = resolve; });
    const finishPull = new Promise<void>(resolve => { release = resolve; });
    f.duringPull(async () => { started(); await finishPull; });
    const restarted = f.create();
    const scan = restarted.processing.pollAndStageAdmittedMeetings(new AbortController().signal);
    await startedPull;
    try { expect((await f.call(restarted, { operation: 'home' })).sources[0]?.baseline).toBe(false); }
    finally { release(); await scan; }
    expect((await f.call(restarted, { operation: 'home' })).sources[0]).toMatchObject({ baseline: true, pending_imports: [], error: null });
    expect(f.db.prepare('SELECT count(*) FROM authority_source_revisions_v1').pluck().get()).toBe(before);
    expect(f.extracted()).toBe(0);
  });
  it('discards an in-flight baseline when the person stops the watch', async () => {
    const f = await fixture(), runtime = f.create(); f.grantProject();
    const home = await f.call(runtime, { operation: 'home' });
    await f.call(runtime, { operation: 'watch', watch: 'mine', folder_id: null, project_id: project, retain: true, settings_sha256: home.settings_sha256 });
    const pending = await f.call(runtime, { operation: 'home' });
    expect(pending.sources[0]?.baseline).toBe(false);
    f.duringPull(async () => { await f.call(runtime, { operation: 'watch', watch: 'off', folder_id: null, project_id: null, retain: true, settings_sha256: pending.settings_sha256 }); });
    const before = f.db.prepare('SELECT count(*) FROM authority_source_revisions_v1').pluck().get();
    await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal);
    expect((await f.call(runtime, { operation: 'home' })).sources[0]).toMatchObject({ watch: 'off', folder_id: null, project_id: null, baseline: false });
    expect(f.db.prepare('SELECT count(*) FROM authority_source_revisions_v1').pluck().get()).toBe(before);
    expect(f.extracted()).toBe(0);
  });
  it('uses compare-and-set across clients and permits stopping after project access is revoked', async () => {
    const f = await fixture(), runtime = f.create(); f.grantProject();
    const home = await f.call(runtime, { operation: 'home' });
    const watch = { operation: 'watch' as const, watch: 'folder' as const, folder_id: folder, project_id: project, retain: true as const, settings_sha256: home.settings_sha256 };
    await f.call(runtime, watch);
    await expect(f.call(f.create(), watch)).rejects.toMatchObject({ code: 'stale_access_state' });
    const next = await f.call(runtime, { operation: 'home' }); expect(next.sources[0]?.baseline).toBe(false);
    f.db.prepare("UPDATE authority_project_memberships_v1 SET status='revoked',revoked_at=? WHERE project_id=?").run(new Date().toISOString(), project);
    await f.call(runtime, { operation: 'watch', watch: 'off', folder_id: null, project_id: null, retain: true, settings_sha256: next.settings_sha256 });
    expect((await f.call(runtime, { operation: 'home' })).sources[0]).toMatchObject({ watch: 'off', folder_id: null, project_id: null });
  });
  it('changes only the suggestion of an unchanged watch, so its change detection carries on', async () => {
    const f = await fixture(); f.grantProject(); f.grantProject(projectB);
    const home = await f.call(f.create(), { operation: 'home' });
    await f.call(f.create(), { operation: 'watch', watch: 'folder', folder_id: folder, project_id: project, retain: true, settings_sha256: home.settings_sha256 });
    await f.create().processing.pollAndStageAdmittedMeetings(new AbortController().signal); // baseline
    const watched = await f.call(f.create(), { operation: 'home' });
    const [source] = watched.sources;
    expect(source).toMatchObject({ project_id: project, baseline: true });
    const checkpoint = f.intake.checkpoint(source!.source_key);
    await f.call(f.create(), { operation: 'watch', watch: 'folder', folder_id: folder, project_id: projectB, retain: true, settings_sha256: watched.settings_sha256 });
    const changed = await f.call(f.create(), { operation: 'home' });
    expect(changed.sources).toEqual([expect.objectContaining({ watch: 'folder', folder_id: folder, project_id: projectB, baseline: true })]);
    expect(changed.settings_sha256).not.toBe(watched.settings_sha256);
    expect(f.intake.checkpoint(source!.source_key)).toEqual(checkpoint);
    // The next meeting the watch delivers takes the new suggestion.
    f.folderDeliveries.push(id);
    await f.create().processing.pollAndStageAdmittedMeetings(new AbortController().signal);
    expect(f.intake.suggestions(source!.source_key, id)).toEqual([projectB]);
  });
  it('refuses at Save a watch whose window cannot be listed completely, and names no meeting cap when the worker fails later', async () => {
    const f = await fixture(), runtime = f.create();
    const home = await f.call(runtime, { operation: 'home' });
    const mine = { operation: 'watch' as const, watch: 'mine' as const, folder_id: null, project_id: null, retain: true as const, settings_sha256: home.settings_sha256 };
    f.fullWindow();
    await expect(f.call(runtime, mine)).rejects.toMatchObject({ code: 'unavailable' });
    expect((await f.call(runtime, { operation: 'home' })).sources).toEqual([]);
    f.fullWindow(false);
    await expect(f.call(runtime, mine)).resolves.toEqual({ status: 'saved' });
    expect(f.watched).toEqual([{ watch: 'mine', folder_id: null }, { watch: 'mine', folder_id: null }]);
    // A window has no meeting count of its own; a listing that fails later is a connection matter.
    f.duringPull(() => { throw new AuthorityOperationError('unavailable', 'Granola operation could not be completed'); });
    await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal);
    const [failing] = (await f.call(runtime, { operation: 'home' })).sources;
    expect(failing).toMatchObject({ baseline: false, error: 'Meeting intake needs attention. Check the connection and folder access.' });
  });
  it('leaves no status behind when the person stops a failing watch', async () => {
    const f = await fixture(), runtime = f.create();
    const home = await f.call(runtime, { operation: 'home' });
    await f.call(runtime, { operation: 'watch', watch: 'mine', folder_id: null, project_id: null, retain: true, settings_sha256: home.settings_sha256 });
    f.duringPull(() => { throw new AuthorityOperationError('unavailable', 'Granola operation could not be completed'); });
    await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal);
    const failing = await f.call(runtime, { operation: 'home' });
    expect(failing.sources[0]).toMatchObject({ error: expect.stringContaining('needs attention'), checked_at: expect.any(String) });
    await f.call(runtime, { operation: 'watch', watch: 'off', folder_id: null, project_id: null, retain: true, settings_sha256: failing.settings_sha256 });
    expect((await f.call(runtime, { operation: 'home' })).sources[0]).toMatchObject({ watch: 'off', error: null, checked_at: null });
  });
  /** One runtime over the real Granola provider, a fake Nango, and a fake Granola with two accounts, each already holding one meeting. */
  async function granolaRuntime() {
    const f = await fixture(), connections = new Database(':memory:');
    const accounts = { a: { email: 'a@example.test', workspace: '00000000-0000-4000-8000-0000000000a1', meeting: id },
      b: { email: 'b@example.test', workspace: '00000000-0000-4000-8000-0000000000b1', meeting: '00000000-0000-4000-8000-0000000000b2' } };
    let signedIn = accounts.a;
    const mcp: string[] = [];
    const granolaFetch: typeof fetch = async (_url, init) => {
      const request = JSON.parse(String(init?.body)), { name, arguments: args } = request.params;
      mcp.push(name);
      const meeting = `id="${signedIn.meeting}" title="Pilot plan" date="Oct 2, 2026 8:08 PM PDT" url="https://notes.granola.ai/d/${signedIn.meeting}"`;
      const text = name === 'get_account_info' ? JSON.stringify({ email: signedIn.email, active_workspace: { id: signedIn.workspace, display_name: 'Fixture' }, mcp_note_access: { scopes: ['personal', 'public'] } })
        : name === 'list_meeting_folders' ? JSON.stringify({ count: 0, folders: [] })
        : name === 'search_meetings' ? `<pagination has_more="false" total_count="1" completion_status="exhausted" />\n\n<meetings_data count="1"><meeting ${meeting} captured_by_me="true" updated_at="2026-10-02T20:38:00.000-07:00" /></meetings_data>`
        : name === 'get_meetings' ? `<meetings_data count="1"><meeting ${meeting}><summary>Send the pilot plan.</summary></meeting></meetings_data>`
        : JSON.stringify({ id: args.meeting_id, created_at: '2026-08-29T22:14:34.163-07:00', transcript: 'Send the pilot plan.' });
      return Response.json({ jsonrpc: '2.0', id: request.id, result: { content: [{ type: 'text', text }] } });
    };
    const nango = fakeConfluenceNangoV1();
    const granola = openGranolaPersonMeetingProviderV1({ state_directory: 'unused', sessions: f.sessions, resources: { coordinates: f.context.coordinates },
      nango_authorization: () => 'unused', seams: { database: connections, nango: nango.nango, fetch: granolaFetch } });
    const runtime = f.create([granola.provider], { processor: llmProcessor(JSON.stringify({ signals: [extractedItem('action', 'Send the pilot plan.', ['T1'])] })) });
    const tool = async (verb: 'connect' | 'status' | 'disconnect', body: Record<string, unknown> = {}, headers: Record<string, string> = { authorization: 'Bearer owner' }) => {
      const response = await runtime.applications.find(application => application.routes.some(route => route.route_id === `granola-${verb}`))!.accept({ route_id: `granola-${verb}`, method: 'POST',
        path: `/v1/person/tools/granola/${verb}`, headers, content_type: 'application/json', raw_body: Buffer.from(JSON.stringify({ schema_version: 1, ...body })) });
      if (!('body' in response)) throw new Error('Expected JSON');
      return response.body as Record<string, unknown>;
    };
    const connectAs = async (account: typeof signedIn) => { signedIn = account; const { attempt } = await tool('connect'); nango.finish(); return tool('status', { attempt }); };
    const watchMine = async () => f.call(runtime, { operation: 'watch', watch: 'mine', folder_id: null, project_id: null, retain: true, settings_sha256: (await f.call(runtime, { operation: 'home' })).settings_sha256 });
    return { f, accounts, mcp, runtime, tool, connectAs, watchMine,
      /** Holds Nango's next deletion of a connection open until the returned function is called. */
      holdDeletion() { let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; }); vi.mocked(nango.nango.disconnect).mockImplementationOnce(() => held); return release; },
      /** The connection as the person's tools list reads it, and their Granola sources as the meetings home lists them. */
      status: async () => (await runtime.tools('owner'))[0]!.personal_status, sources: async () => (await f.call(runtime, { operation: 'home' })).sources,
      close() { runtime.close(); granola.close(); connections.close(); f.db.close(); } };
  }
  it('stops the watch when the person disconnects Granola, so another account starts as its own source and what was kept stays', async () => {
    const { f, accounts, mcp, runtime, tool, connectAs, watchMine, close } = await granolaRuntime();
    const pass = () => runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal);
    // What ECHO keeps of the person's meetings: the retained originals, their reviews and records, and the notes in the person's own list.
    const kept = async () => ({ originals: f.db.prepare('SELECT * FROM authority_source_revisions_v1 ORDER BY revision_id').all(),
      records: f.record.prepare('SELECT canonical_envelope FROM organization_record_log').all(),
      reviews: await f.reviewCall(runtime, { operation: 'reviews' }), listed: (await f.listRoute().list({ access_token: 'owner', request: { schema_version: 1, only_me: true } })).items });
    try {
      // Account A: one meeting kept and approved into a record, then a watch on the person's meetings, with its baseline taken.
      expect(await connectAs(accounts.a)).toMatchObject({ status: 'complete' });
      const { pending, opened } = await f.pendingReview(runtime);
      await f.reviewCall(runtime, { operation: 'review', approval_id: pending!.approval_id, snapshot_sha256: opened.snapshot_sha256, command_id: 'approve-kept', action: 'approve', routes: f.routes(opened), owners: [] });
      await runtime.processing.recoverV4Appends(new AbortController().signal);
      await watchMine(); await pass();
      const [former] = (await f.call(runtime, { operation: 'home' })).sources;
      expect(former).toMatchObject({ watch: 'mine', baseline: true, error: null });
      const before = await kept();
      expect(before).toMatchObject({ originals: [expect.anything()], records: [expect.anything()], reviews: { reviews: [expect.objectContaining({ status: 'approved' })] }, listed: [expect.objectContaining({ kind: 'imported_meeting' })] });

      // The person disconnects, then connects account B.
      expect(await tool('disconnect')).toEqual({ schema_version: 1, connected: false });
      expect(await runtime.tools('owner')).toMatchObject([{ tool_id: 'granola', personal_status: 'unlinked' }]);
      expect(await connectAs(accounts.b)).toMatchObject({ status: 'complete' });
      mcp.length = 0;
      // Past the former watch's next check, so a pass on its source would run now.
      const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 301_000);
      try { await pass(); await pass(); } finally { later.mockRestore(); }
      const passes = [...mcp];
      // The former account's source is off and quiet. Left on, its watch would fail every pass: account B cannot read it.
      expect(await f.call(runtime, { operation: 'home' })).toMatchObject({ connected: true, email: accounts.b.email,
        sources: [{ source_key: former!.source_key, watch: 'off', baseline: false, pending_imports: [], checked_at: null, error: null }] });
      expect(passes).toEqual([]);

      // Saved again, the watch is account B's own source with a fresh baseline: the meeting B already held is not imported.
      await watchMine(); await pass(); await pass();
      const sources = (await f.call(runtime, { operation: 'home' })).sources;
      expect(sources).toHaveLength(2);
      expect(sources.find(source => source.source_key === former!.source_key)).toMatchObject({ watch: 'off', error: null });
      const fresh = sources.find(source => source.source_key !== former!.source_key)!;
      expect(fresh).toMatchObject({ watch: 'mine', baseline: true, pending_imports: [], error: null });
      // Its baseline marked the meeting B already held as seen, and read none of it.
      expect(f.intake.checkpoint(fresh.source_key)).toMatchObject({ seen: { [accounts.b.meeting]: expect.any(String) } });
      expect(mcp.filter(name => name === 'get_meetings' || name === 'get_meeting_transcript')).toEqual([]);
      expect(await kept()).toEqual(before);
    } finally { close(); }
  });
  it('stops the watch before it disconnects Granola: when the watch cannot be stopped, the connection stays as it was and a retry finishes', async () => {
    const { f, accounts, tool, connectAs, watchMine, status, sources, close } = await granolaRuntime();
    try {
      await connectAs(accounts.a); await watchMine();
      f.db.exec("CREATE TRIGGER watch_write_fails BEFORE UPDATE ON authority_person_meeting_sources_v2 BEGIN SELECT RAISE(ABORT, 'synthetic watch write failure'); END");
      await expect(tool('disconnect')).rejects.toThrow('synthetic watch write failure');
      expect(await status()).toBe('linked');
      f.db.exec('DROP TRIGGER watch_write_fails');
      expect(await tool('disconnect')).toEqual({ schema_version: 1, connected: false });
      expect(await status()).toBe('unlinked');
      expect(await sources()).toMatchObject([{ watch: 'off' }]);
    } finally { close(); }
  });
  it('has stopped the watch when the Disconnect then fails, as when the session ends while Granola\'s grant is being deleted', async () => {
    const { f, accounts, tool, connectAs, watchMine, holdDeletion, status, sources, close } = await granolaRuntime();
    try {
      await connectAs(accounts.a); await watchMine();
      const release = holdDeletion(), disconnecting = tool('disconnect');
      const ended = vi.spyOn(f.sessions, 'authenticateAccess').mockImplementation(() => { throw new AuthorityOperationError('unauthorized', 'person authentication failed'); });
      release();
      await expect(disconnecting).rejects.toMatchObject({ code: 'unauthorized' });
      ended.mockRestore();
      // Signed in again, the person finds the watch off and the connection stopped, still pinned, for a Disconnect to finish.
      expect(await sources()).toMatchObject([{ watch: 'off' }]);
      expect(await status()).toBe('revoked');
    } finally { close(); }
  });
  it('keeps a watch that was saved after a newer reconnect when a slow Disconnect finishes', async () => {
    const { accounts, tool, connectAs, watchMine, holdDeletion, status, sources, close } = await granolaRuntime();
    try {
      await connectAs(accounts.a);
      const release = holdDeletion(), disconnecting = tool('disconnect');
      // While Nango is still deleting the former grant, the person connects the same account again and saves a watch.
      expect(await connectAs(accounts.a)).toMatchObject({ status: 'complete' });
      await watchMine();
      release();
      expect(await disconnecting).toEqual({ schema_version: 1, connected: false });
      expect(await status()).toBe('linked');
      expect(await sources()).toMatchObject([{ watch: 'mine' }]);
    } finally { close(); }
  });
  it('leaves an unauthenticated Disconnect to Granola\'s routes: their own answer, the watch still on and the connection as it was', async () => {
    const { f, accounts, tool, connectAs, watchMine, status, sources, close } = await granolaRuntime();
    try {
      await connectAs(accounts.a); await watchMine();
      // No session at all.
      await expect(tool('disconnect', {}, {})).rejects.toMatchObject({ code: 'unauthorized', message: 'person authentication failed' });
      // A session the Authority refuses. The answer is still Granola's own: its routes check the body before the session.
      const refused = vi.spyOn(f.sessions, 'authenticateAccess').mockImplementation(() => { throw new AuthorityOperationError('unauthorized', 'synthetic refused session'); });
      await expect(tool('disconnect')).rejects.toMatchObject({ code: 'unauthorized', message: 'synthetic refused session' });
      await expect(tool('disconnect', { schema_version: 2 })).rejects.toMatchObject({ code: 'invalid_request', message: 'Granola connection request is invalid' });
      refused.mockRestore();
      expect(await status()).toBe('linked');
      expect(await sources()).toMatchObject([{ watch: 'mine' }]);
    } finally { close(); }
  });
  it('imports a note saved to A and then B before processing as one source and one extraction, freezing both projects', async () => {
    const f = await fixture(), runtime = f.create(); f.grantProject(); f.grantProject(projectB);
    await f.call(runtime, { operation: 'import', meeting_id: id, project_id: project, retain: true });
    await f.call(runtime, { operation: 'import', meeting_id: id, project_id: projectB, retain: true });
    await f.processUntilIdle(runtime);
    expect(f.count('authority_person_meeting_sources_v2')).toBe(1);
    const [source] = (await f.call(runtime, { operation: 'home' })).sources;
    expect(f.extracted()).toBe(1);
    expect(f.proposals(source!.source_key)).toBe(1);
    expect(f.intake.suggestions(source!.source_key, id)).toEqual([project, projectB].sort());
    const [proposal] = f.outbox(source!.source_key);
    expect(JSON.parse(proposal!.suggested_projects_json!)).toEqual([project, projectB].sort());
    expect((await runtime.approvals()).proposal(proposal!.approval_id)!.project_ids).toEqual([project, projectB].sort());
    expect((await f.reviewCall(runtime, { operation: 'reviews' })).reviews.map(review => review.project_ids)).toEqual([[project, projectB].sort()]);
    expect(f.count('authority_person_meeting_pending_suggestions_v1')).toBe(0);
  });
  it('shows a failed first freeze on its source and re-freezes it on a later tick with no new import', async () => {
    const f = await fixture(), runtime = f.create(); f.grantProject();
    await f.call(runtime, { operation: 'import', meeting_id: id, project_id: project, retain: true });
    refusal.next = 1;
    try { await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal); } finally { refusal.next = 0; }
    const [source] = (await f.call(runtime, { operation: 'home' })).sources;
    // The cursor advanced past the import (it cannot cork intake) and recorded its project choice.
    expect(source).toMatchObject({ pending_imports: [], error: expect.stringContaining('needs attention') });
    expect(f.intake.suggestions(source!.source_key, id)).toEqual([project]);
    expect(f.outbox(source!.source_key)).toEqual([expect.objectContaining({ state: 'queued', suggested_projects_json: null })]);
    expect((await f.reviewCall(runtime, { operation: 'reviews' })).reviews).toEqual([]);
    // The retry waits out the source's backoff; it needs no new import and no provider access.
    f.disconnect();
    await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal);
    expect(f.outbox(source!.source_key)[0]).toMatchObject({ state: 'queued' });
    const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000);
    try { await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal); } finally { later.mockRestore(); }
    const [frozen] = f.outbox(source!.source_key);
    expect(frozen).toMatchObject({ state: 'staged' });
    expect(JSON.parse(frozen!.suggested_projects_json!)).toEqual([project]);
    expect((await f.call(runtime, { operation: 'home' })).sources[0]).toMatchObject({ error: null });
    expect((await f.reviewCall(runtime, { operation: 'reviews' })).reviews).toEqual([expect.objectContaining({ approval_id: frozen!.approval_id, project_ids: [project] })]);
    // A frozen source with nothing to import drops out of the poll.
    await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal);
    expect(f.extracted()).toBe(1);
  });
  it('keeps a repeated freeze failure visible on its source', async () => {
    const f = await fixture(), runtime = f.create(); f.grantProject();
    await f.call(runtime, { operation: 'import', meeting_id: id, project_id: project, retain: true });
    refusal.next = 2;
    try {
      await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal);
      const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000);
      try { await runtime.processing.pollAndStageAdmittedMeetings(new AbortController().signal); } finally { later.mockRestore(); }
    } finally { refusal.next = 0; }
    const [source] = (await f.call(runtime, { operation: 'home' })).sources;
    expect(source).toMatchObject({ pending_imports: [], error: expect.stringContaining('needs attention') });
    expect(f.outbox(source!.source_key)).toEqual([expect.objectContaining({ state: 'queued', suggested_projects_json: null })]);
  });
  it('keeps the frozen suggestions when the note is saved to another project after staging', async () => {
    const f = await fixture(), runtime = f.create(); f.grantProject(); f.grantProject(projectB); f.join(projectB, 'reader-b');
    await f.call(runtime, { operation: 'import', meeting_id: id, project_id: project, retain: true });
    await f.processUntilIdle(runtime);
    await f.call(runtime, { operation: 'import', meeting_id: id, project_id: projectB, retain: true });
    await f.processUntilIdle(runtime);
    const [source] = (await f.call(runtime, { operation: 'home' })).sources;
    expect(f.extracted()).toBe(1);
    const proposals = f.outbox(source!.source_key);
    expect(proposals).toHaveLength(1);
    expect(JSON.parse(proposals[0]!.suggested_projects_json!)).toEqual([project]);
    expect((await f.reviewCall(runtime, { operation: 'reviews' })).reviews[0]?.project_ids).toEqual([project]);
    expect((await runtime.approvals()).proposal(proposals[0]!.approval_id)!.project_ids).toEqual([project]);
    expect(f.intake.suggestions(source!.source_key, id)).toEqual([project, projectB].sort());
    expect(await f.readers()).toEqual(['owner']);
  });
  it('approves into the chosen project through the route', async () => {
    const f = await fixture(), runtime = f.create(); f.grantProject(); f.grantProject(projectB);
    const { pending, opened } = await f.pendingReview(runtime, project);
    const list = f.listRoute();
    const imported = (await list.list({ access_token: 'owner', request: { schema_version: 1, only_me: true } })).items;
    expect(imported).toEqual([expect.objectContaining({ kind: 'imported_meeting', title: 'Imported meeting: Test meeting', visibility: 'only_me', projects: [] })]);
    const originals = new SqlitePersonOriginalContextRetrievalV1(f.db, f.sessions, f.person.organization_id);
    const scope = { kind: 'global' } as const;
    const citation = originals.deskSearch({ access_token: 'owner', scope, kinds: ['imported_meeting'] }).items[0]!.citation;
    const evidence = createPersonSourceEvidenceRouteV1({ originals });
    const read = () => evidence.readSource({ access_token: 'owner', request: { schema_version: 1, scope, citation } as never });
    const before = read();
    expect(before).toMatchObject({ citation: { label: 'Imported meeting: Test meeting' }, imported_meeting_review: 'not_reviewed' });
    // A partial item selection is not a completed review; the core refuses it atomically.
    await expect(f.reviewCall(runtime, { operation: 'review', approval_id: pending!.approval_id, snapshot_sha256: opened.snapshot_sha256,
      command_id: 'partial-b', action: 'approve', routes: f.routes(opened, [projectB]).slice(1), owners: [] })).rejects.toMatchObject({ code: 'invalid_request' });
    expect(read()).toEqual(before);
    await expect(f.reviewCall(runtime, { operation: 'review', approval_id: pending!.approval_id, snapshot_sha256: opened.snapshot_sha256, command_id: 'approve-b', action: 'approve', routes: f.routes(opened, [projectB]), owners: [] }))
      .resolves.toEqual({ status: 'publishing', decided_on: 'desktop' });
    expect(read()).toEqual({ ...before, imported_meeting_review: 'reviewed' });
    expect(originals.checkSourceRevisions({ access_token: 'owner', citations: [citation] })).toEqual(['same']);
    const body = JSON.parse(f.db.prepare('SELECT body_json FROM authority_approval_decisions_v1').pluck().get() as string);
    expect(body).toMatchObject({ surface: 'desktop', request: { routes: f.routes(opened, [projectB]), owners: [] }, evidence: { kind: 'person-session' } });
    expect(Object.keys(body.request).sort()).toEqual(['action', 'approval_id', 'command_id', 'owners', 'routes', 'snapshot_sha256']);
    await runtime.processing.recoverV4Appends(new AbortController().signal);
    const envelope = JSON.parse(f.record.prepare('SELECT canonical_envelope FROM organization_record_log').pluck().get() as string);
    expect(envelope.body.human_act_resolution_ref.audience_project_ids).toEqual([projectB]);
    expect((await f.reviewCall(runtime, { operation: 'reviews' })).reviews[0]).toMatchObject({ status: 'approved', project_ids: [projectB], decided_on: 'desktop',
      records: [{ approval_id: approvalRecordIdV2(pending!.approval_id, [projectB]), project_ids: [projectB] }] });
    // Approval publishes a separate record; the source keeps its neutral provenance label and private audience.
    expect((await list.list({ access_token: 'owner', request: { schema_version: 1, only_me: true } })).items).toEqual(imported);
    const source = await list.open({ access_token: 'owner', request: { schema_version: 1, ref: imported[0]!.ref as PersonOpenRefV1 } });
    expect(source).toMatchObject({ item: imported[0] });
    expect(JSON.stringify(source)).toContain('Ship the cohort');
    expect(JSON.stringify(source)).not.toContain('TRANSCRIPT_SECRET');
    expect(read()).toEqual({ ...before, imported_meeting_review: 'reviewed' });
    f.revise(' (edited)');
    await f.call(runtime, { operation: 'import', meeting_id: id, project_id: null, retain: true });
    await f.processUntilIdle(runtime);
    const newer = originals.deskSearch({ access_token: 'owner', scope, kinds: ['imported_meeting'] }).items[0]!.citation;
    expect(newer.revision_id).not.toBe(citation.revision_id);
    expect(originals.read({ access_token: 'owner', scope, citation: newer }).imported_meeting_review).toBe('not_reviewed');
    expect(read()).toEqual({ ...before, imported_meeting_review: 'reviewed' });
  });
  it('opens a pending review as items with their suggested destinations and proposed owners, and a decided one as chosen', async () => {
    const f = await fixture({ ownedAction: true, actions: 1 }), runtime = f.create(); f.grantProject(); f.grantProject(projectB);
    const { pending, opened } = await f.pendingReview(runtime, project);
    expect(Object.keys(opened).sort()).toEqual(['items', 'participants', 'reasons', 'records', 'review', 'snapshot_sha256', 'suggested_projects']);
    expect(opened.items).toEqual([
      { signal_id: 'decision-1', kind: 'decision', text: 'Ship the cohort onboarding.', subject: null, status: 'decided', due_at: null, due_on: null, quotes: [], owner: null, owner_editable: false, project_ids: [project] },
      { signal_id: 'act-1', kind: 'action', text: 'Send the pilot plan.', subject: null, status: null, due_at: null, due_on: null, quotes: [], owner: 'Rafael Moreno', owner_editable: true, project_ids: [project] },
      { signal_id: 'act-2', kind: 'action', text: 'Follow up on item 2.', subject: null, status: null, due_at: null, due_on: null, quotes: [], owner: null, owner_editable: false, project_ids: [project] },
    ]);
    expect(opened).toMatchObject({ reasons: [], records: [], suggested_projects: [{ project_id: project, name: 'ECHO' }], review: { status: 'pending', records: [] } });
    // Mixed destinations: THERM-like project B for the decision, both for the owned action, the other action not kept.
    const routes = f.routes(opened, item => ({ 'decision-1': [projectB], 'act-1': [project, projectB].sort(), 'act-2': null })[item.signal_id] ?? null);
    await f.reviewCall(runtime, { operation: 'review', approval_id: pending!.approval_id, snapshot_sha256: opened.snapshot_sha256, command_id: 'approve-mixed', action: 'approve',
      routes, owners: [{ signal_id: 'act-1', owner: 'Rafael M.' }] });
    const publishing = await f.reviewCall(runtime, { operation: 'review_open', approval_id: pending!.approval_id });
    expect(publishing.items.map(item => [item.signal_id, item.project_ids, item.owner, item.owner_editable])).toEqual([
      ['decision-1', [projectB], null, false], ['act-1', [project, projectB].sort(), 'Rafael M.', false], ['act-2', null, null, false]]);
    expect(publishing.records).toEqual([]);
    expect(publishing.suggested_projects.map(entry => entry.project_id)).toEqual([project, projectB].sort());
    await runtime.processing.recoverV4Appends(new AbortController().signal);
    const approved = await f.reviewCall(runtime, { operation: 'review_open', approval_id: pending!.approval_id });
    const records = [{ approval_id: approvalRecordIdV2(pending!.approval_id, [projectB]), project_ids: [projectB] },
      { approval_id: approvalRecordIdV2(pending!.approval_id, [project, projectB].sort()), project_ids: [project, projectB].sort() }];
    expect(approved.records).toEqual(records);
    expect(approved.review).toMatchObject({ status: 'approved', project_ids: [project, projectB].sort(), records });
    expect((await f.reviewCall(runtime, { operation: 'reviews' })).reviews[0]!.records).toEqual(records);
    // A destination the reviewer can no longer read keeps its route but loses its name.
    f.leave(projectB, 'owner');
    const later = await f.reviewCall(runtime, { operation: 'review_open', approval_id: pending!.approval_id });
    expect(later.items[0]!.project_ids).toEqual([projectB]);
    expect(later.suggested_projects.map(entry => entry.project_id)).toEqual([project]);
  });
  // One deadline, one day (ADR-0053). "By November 20" in a Tokyo meeting is stored as noon there, 03:00 UTC: still the
  // 19th for a reviewer in Los Angeles, so a review says the meeting's own day beside the instant.
  it("says an action's deadline as its day in the meeting's own time zone, on the proposal and on the approved decision", async () => {
    const f = await fixture({ ownedAction: true, actions: 1, started: '2026-11-17T01:00:00.000Z', timezone: 'Asia/Tokyo',
      // The second deadline's year has three digits in its local form: no calendar day says it, and nothing fails.
      due: { 'act-1': '2026-11-20T03:00:00.000Z', 'act-2': '0999-11-20T03:00:00.000Z' } }), runtime = f.create(); f.grantProject();
    const { pending, opened } = await f.pendingReview(runtime, project);
    const days = (review: typeof opened) => review.items.map(item => [item.signal_id, item.due_at, item.due_on]);
    const stated = [['decision-1', null, null], ['act-1', '2026-11-20T03:00:00.000Z', '2026-11-20'], ['act-2', '0999-11-20T03:00:00.000Z', null]];
    expect(opened.review.status).toBe('pending');
    expect(days(opened)).toEqual(stated);
    await f.reviewCall(runtime, { operation: 'review', approval_id: pending!.approval_id, snapshot_sha256: opened.snapshot_sha256, command_id: 'approve-tokyo', action: 'approve',
      routes: f.routes(opened, [project]), owners: [{ signal_id: 'act-1', owner: 'Rafael Moreno' }] });
    await runtime.processing.recoverV4Appends(new AbortController().signal);
    const approved = await f.reviewCall(runtime, { operation: 'review_open', approval_id: pending!.approval_id });
    expect(approved.review.status).toBe('approved');
    expect(days(approved)).toEqual(stated);
    // The client's own check of what the Authority sent accepts both.
    for (const review of [opened, approved]) expect(() => validatePersonReviewResultV1('review_open', review)).not.toThrow();
  });
  it('keeps an item for the reviewer alone inside a project: the decided item and its record say private, and a private route needs a project', async () => {
    const f = await fixture({ ownedAction: true, actions: 1 }), runtime = f.create(); f.grantProject(); f.grantProject(projectB);
    const { pending, opened } = await f.pendingReview(runtime, project);
    // No suggestion is private: a pending item names projects only.
    expect(opened.items.every(item => !('private' in item))).toBe(true);
    const review = { operation: 'review' as const, approval_id: pending!.approval_id, snapshot_sha256: opened.snapshot_sha256, action: 'approve' as const, owners: [] };
    for (const [command_id, to] of [['private-only-me', []], ['private-not-kept', null]] as const) {
      await expect(f.reviewCall(runtime, { ...review, command_id, routes: f.routes(opened, to).map(route => ({ ...route, private: true as const })) })).rejects.toMatchObject({ code: 'invalid_request' });
    }
    expect(f.count('authority_approval_decisions_v1')).toBe(0);
    const routes = f.routes(opened, item => ({ 'decision-1': [project], 'act-1': [project], 'act-2': [] })[item.signal_id] ?? null)
      .map(route => route.signal_id === 'decision-1' ? { ...route, private: true as const } : route);
    await f.reviewCall(runtime, { ...review, command_id: 'approve-private', routes });
    await runtime.processing.recoverV4Appends(new AbortController().signal);
    const approved = await f.reviewCall(runtime, { operation: 'review_open', approval_id: pending!.approval_id });
    expect(approved.items.map(item => [item.signal_id, item.project_ids, item.private])).toEqual([['decision-1', [project], true], ['act-1', [project], undefined], ['act-2', [], undefined]]);
    expect(approved.items.filter(item => 'private' in item).map(item => item.signal_id)).toEqual(['decision-1']);
    const records = [{ approval_id: approvalRecordIdV2(pending!.approval_id, [project], true), project_ids: [project], private: true },
      { approval_id: approvalRecordIdV2(pending!.approval_id, [project]), project_ids: [project] }, { approval_id: approvalRecordIdV2(pending!.approval_id, []), project_ids: [] }];
    expect(approved.records).toEqual(records);
    expect(approved.review).toMatchObject({ status: 'approved', project_ids: [project], records });
    expect((await f.reviewCall(runtime, { operation: 'reviews' })).reviews[0]!.records).toEqual(records);
  });
  it('opens a review by one of its published records\' own approval ids (a run\'s event_ref), for its reviewer only', async () => {
    const f = await fixture({ ownedAction: true, actions: 1 }), runtime = f.create(); f.grantProject(); f.grantProject(projectB);
    const { pending, opened } = await f.pendingReview(runtime, project);
    const routes = f.routes(opened, item => ({ 'decision-1': [projectB], 'act-1': [], 'act-2': null })[item.signal_id] ?? null);
    await f.reviewCall(runtime, { operation: 'review', approval_id: pending!.approval_id, snapshot_sha256: opened.snapshot_sha256, command_id: 'approve-split', action: 'approve', routes, owners: [] });
    const recordIds = [approvalRecordIdV2(pending!.approval_id, [projectB]), approvalRecordIdV2(pending!.approval_id, [])];
    // While the approval publishes, no record exists yet to name it.
    await expect(f.reviewCall(runtime, { operation: 'review_open', approval_id: recordIds[0]! })).rejects.toMatchObject({ code: 'not_found' });
    await runtime.processing.recoverV4Appends(new AbortController().signal);
    const byProposal = await f.reviewCall(runtime, { operation: 'review_open', approval_id: pending!.approval_id });
    expect(byProposal.records.map(record => record.approval_id)).toEqual(recordIds);
    for (const id of recordIds) {
      const byRecord = await f.reviewCall(runtime, { operation: 'review_open', approval_id: id });
      // The proposal's own review, under its approval id: the desktop decides and links by that.
      expect(byRecord).toEqual(byProposal);
      expect(byRecord.review.approval_id).toBe(pending!.approval_id);
    }
    // Another member opens it by neither id, as if neither existed.
    for (const id of [pending!.approval_id, ...recordIds]) {
      await expect(f.reviewCall(runtime, { operation: 'review_open', approval_id: id }, 'other')).rejects.toMatchObject({ code: 'not_found' });
    }
    // A decision never takes a record id, and an id that names no record of theirs opens nothing.
    await expect(f.reviewCall(runtime, { operation: 'review', approval_id: recordIds[1]!, snapshot_sha256: opened.snapshot_sha256, command_id: 'reject-record', action: 'reject', routes: [], owners: [] }))
      .rejects.toMatchObject({ code: 'not_found' });
    await expect(f.reviewCall(runtime, { operation: 'review_open', approval_id: `apr_${'e'.repeat(64)}` })).rejects.toMatchObject({ code: 'not_found' });
    expect(f.count('authority_approval_decisions_v1')).toBe(1);
  });
  it('opens a rejected review with nothing kept', async () => {
    const f = await fixture({ ownedAction: true }), runtime = f.create(); f.grantProject();
    const { pending, opened } = await f.pendingReview(runtime, project);
    await f.reviewCall(runtime, { operation: 'review', approval_id: pending!.approval_id, snapshot_sha256: opened.snapshot_sha256, command_id: 'reject-it', action: 'reject', routes: [], owners: [] });
    const rejected = await f.reviewCall(runtime, { operation: 'review_open', approval_id: pending!.approval_id });
    expect(rejected.items.map(item => [item.project_ids, item.owner, item.owner_editable])).toEqual([[null, null, false], [null, null, false]]);
    expect(rejected).toMatchObject({ suggested_projects: [], records: [], review: { status: 'rejected', project_ids: [], records: [] } });
    const originals = new SqlitePersonOriginalContextRetrievalV1(f.db, f.sessions, f.person.organization_id);
    const scope = { kind: 'global' } as const;
    const citation = originals.deskSearch({ access_token: 'owner', scope, kinds: ['imported_meeting'] }).items[0]!.citation;
    expect(originals.read({ access_token: 'owner', scope, citation })).toMatchObject({ imported_meeting_review: 'reviewed', atom: { label: 'Imported meeting: Test meeting' } });
    expect(f.record.prepare('SELECT count(*) FROM organization_record_log').pluck().get()).toBe(0);
  });
  it('forwards the after_record hook from the runtime passthrough', async () => {
    const calls: AfterApprovedRecordEventV1[] = [];
    const f = await fixture(), runtime = f.create(undefined, { approval_core: { after_record: (tx, event) => { expect(tx.inTransaction).toBe(true); calls.push(event); } } });
    const { pending, opened } = await f.pendingReview(runtime);
    await f.reviewCall(runtime, { operation: 'review', approval_id: pending!.approval_id, snapshot_sha256: opened.snapshot_sha256, command_id: 'approve-hooked', action: 'approve', routes: f.routes(opened), owners: [] });
    await runtime.processing.appendFinalizedApprovalsToV4(new AbortController().signal);
    await runtime.processing.appendFinalizedApprovalsToV4(new AbortController().signal);
    expect(calls).toEqual([expect.objectContaining({ approval_id: approvalRecordIdV2(pending!.approval_id, []), proposal_approval_id: pending!.approval_id,
      record_sha256: f.record.prepare('SELECT record_sha256 FROM organization_record_log').pluck().get() })]);
  });
  it('crash between append and receipt at restart: one record, one receipt, one hook', async () => {
    const calls: AfterApprovedRecordEventV1[] = [];
    const after_record = (_tx: unknown, event: AfterApprovedRecordEventV1) => { calls.push(event); };
    const f = await fixture();
    const crashing = f.create(undefined, { approval_core: { after_record }, record_append: { async append(input) { await f.context.record_append.append(input); throw new Error('crash after append'); } } });
    const { pending, opened } = await f.pendingReview(crashing);
    await f.reviewCall(crashing, { operation: 'review', approval_id: pending!.approval_id, snapshot_sha256: opened.snapshot_sha256, command_id: 'approve-crash', action: 'approve', routes: f.routes(opened), owners: [] });
    // A row failure does not fail recovery; the row stays unpublished for the next pass.
    await crashing.processing.recoverV4Appends(new AbortController().signal);
    expect(calls).toEqual([]);
    crashing.close();
    const restarted = f.create(undefined, { approval_core: { after_record } });
    await restarted.processing.recoverV4Appends(new AbortController().signal);
    await restarted.processing.recoverV4Appends(new AbortController().signal);
    expect(f.record.prepare('SELECT count(*) FROM organization_record_log').pluck().get()).toBe(1);
    expect(f.db.prepare('SELECT count(*) FROM authority_approval_decisions_v1 WHERE receipt_json IS NOT NULL').pluck().get()).toBe(1);
    expect(calls).toEqual([expect.objectContaining({ approval_id: approvalRecordIdV2(pending!.approval_id, []), proposal_approval_id: pending!.approval_id })]);
  });
  it('returns an earlier decision and writes no second row', async () => {
    const f = await fixture(), runtime = f.create();
    const { pending, opened } = await f.pendingReview(runtime);
    const review = { operation: 'review' as const, approval_id: pending!.approval_id, snapshot_sha256: opened.snapshot_sha256, command_id: 'reject-once', action: 'reject' as const, routes: [], owners: [] };
    await expect(f.reviewCall(runtime, review)).resolves.toEqual({ status: 'rejected', decided_on: 'desktop' });
    await expect(f.reviewCall(runtime, review)).resolves.toEqual({ status: 'rejected', decided_on: 'desktop' });
    await expect(f.reviewCall(runtime, { ...review, command_id: 'approve-later', action: 'approve', routes: f.routes(opened) })).resolves.toEqual({ status: 'rejected', decided_on: 'desktop' });
    await expect(f.reviewCall(runtime, { ...review, command_id: 'approve-stale', action: 'approve', routes: f.routes(opened), snapshot_sha256: canonicalSha256('other') })).resolves.toEqual({ status: 'rejected', decided_on: 'desktop' });
    expect(f.count('authority_approval_decisions_v1')).toBe(1);
  });
  it('approves into two projects with a confirmed owner through the route', async () => {
    const f = await fixture({ ownedAction: true }), runtime = f.create(); f.grantProject(); f.grantProject(projectB);
    const { pending, opened } = await f.pendingReview(runtime, project);
    expect(opened.items.find(item => item.signal_id === 'act-1')).toMatchObject({ text: 'Send the pilot plan.', due_at: null, owner: 'Rafael Moreno', owner_editable: true });
    expect(opened.suggested_projects).toEqual([{ project_id: project, name: 'ECHO' }]);
    await expect(f.reviewCall(runtime, { operation: 'review', approval_id: pending!.approval_id, command_id: 'c1', snapshot_sha256: opened.snapshot_sha256,
      action: 'approve', routes: f.routes(opened, [project, projectB].sort()), owners: [{ signal_id: 'act-1', owner: 'Rafael Moreno' }] }))
      .resolves.toEqual({ status: 'publishing', decided_on: 'desktop' });
  });
  it('returns the earlier decision when Slack decided first', async () => {
    const f = await fixture(), runtime = f.create();
    const { pending, opened } = await f.pendingReview(runtime);
    const slackReview = validateApprovalDecisionRequestV1('slack', { approval_id: pending!.approval_id, command_id: 'slack:k', snapshot_sha256: opened.snapshot_sha256,
      action: 'approve', routes: f.routes(opened), owners: [] });
    (await runtime.approvals()).decide('slack', slackReview, () => ({ actor: f.person, evidence: { kind: 'slack-click', sha256: canonicalSha256('slack click') } }));
    expect((await f.reviewCall(runtime, { operation: 'review_open', approval_id: pending!.approval_id })).review.decided_on).toBe('slack');
    await expect(f.reviewCall(runtime, { operation: 'review', approval_id: pending!.approval_id, command_id: 'c2', snapshot_sha256: opened.snapshot_sha256,
      action: 'reject', routes: [], owners: [] })).resolves.toEqual({ status: 'publishing', decided_on: 'slack' });
  });
  it('names the first decision, the action count and the meeting time on review rows', async () => {
    const f = await fixture({ ownedAction: true, started: '2026-10-06T16:00:00.000Z' }), runtime = f.create();
    await f.call(runtime, { operation: 'import', meeting_id: id, project_id: null, retain: true });
    await f.processUntilIdle(runtime);
    const [row] = (await f.reviewCall(runtime, { operation: 'reviews' })).reviews;
    expect(row).toMatchObject({ first_line: 'Ship the cohort onboarding.', action_count: 1, meeting_at: '2026-10-06T16:00:00.000Z' });
    expect((await f.reviewCall(runtime, { operation: 'review_open', approval_id: row!.approval_id })).review).toEqual(row);
    const g = await fixture(), plain = g.create();
    await g.call(plain, { operation: 'import', meeting_id: id, project_id: null, retain: true });
    await g.processUntilIdle(plain);
    expect((await g.reviewCall(plain, { operation: 'reviews' })).reviews).toEqual([expect.objectContaining({ first_line: 'Ship the cohort onboarding.', action_count: 0, meeting_at: null })]);
  });
  it('counts every action on a review row, past 40, and the Authority still accepts its own list', async () => {
    const f = await fixture({ actions: 41 }), runtime = f.create();
    await f.call(runtime, { operation: 'import', meeting_id: id, project_id: null, retain: true });
    await f.processUntilIdle(runtime);
    const [row] = (await f.reviewCall(runtime, { operation: 'reviews' })).reviews;
    expect(row).toMatchObject({ first_line: 'Ship the cohort onboarding.', action_count: 41 });
    expect((await f.reviewCall(runtime, { operation: 'review_open', approval_id: row!.approval_id })).review).toEqual(row);
  });
  it('approvals() returns one core per runtime', async () => {
    const f = await fixture(), runtime = f.create();
    const core = await runtime.approvals();
    expect(await runtime.approvals()).toBe(core);
    expect(await f.create().approvals()).not.toBe(core);
  });
});

// ADR-0055: a list that outgrows its response pages, it never fails. The transport bound is one response's, so a reviewer's
// list is answered a page at a time in its own order: undecided first, then newest.
describe('the reviews list pages at its transport bound', () => {
  type Fixture = Awaited<ReturnType<typeof fixture>>;
  type Runtime = ReturnType<Fixture['create']>;
  const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
  /** Imports and processes `count` more meetings, from the `from`-th on: each a proposal titled 'Test meeting' and then `title`. */
  async function propose(f: Fixture, runtime: Runtime, count: number, title: string, from = 0) {
    f.revise(title);
    for (let index = from; index < from + count; index++) {
      await f.call(runtime, { operation: 'import', meeting_id: `00000000-0000-4000-8000-${String(100_000 + index).padStart(12, '0')}`, project_id: null, retain: true });
      await f.processUntilIdle(runtime);
    }
  }
  /** Proposals made in one instant: only their approval ids order them, so a page always ends between two of the same time. */
  async function proposeAt(time: string, f: Fixture, runtime: Runtime, count: number, title: string, from = 0) {
    vi.useFakeTimers({ toFake: ['Date'] });
    try { vi.setSystemTime(new Date(time)); await propose(f, runtime, count, title, from); } finally { vi.useRealTimers(); }
  }
  const reject = (f: Fixture, runtime: Runtime, approval_id: string) => f.reviewCall(runtime, { operation: 'review', approval_id, command_id: `reject-${approval_id.slice(4, 36)}`,
    snapshot_sha256: f.db.prepare('SELECT approved_snapshot_sha256 FROM authority_live_approval_outbox_v2 WHERE approval_id=?').pluck().get(approval_id) as string,
    action: 'reject', routes: [], owners: [] });
  /** Every page from the start (or from `cursor`) to the last, each read with the cursor the page before it gave. */
  async function walk(f: Fixture, runtime: Runtime, cursor?: string) {
    const pages: PersonReviewResultsV1['reviews'][] = [];
    do {
      const page: PersonReviewResultsV1['reviews'] = await f.reviewCall(runtime, { operation: 'reviews', ...(cursor === undefined ? {} : { cursor }) });
      pages.push(page); cursor = page.next_cursor;
    } while (cursor !== undefined);
    return pages;
  }
  /** A reviewer whose list is one undecided proposal per length given, in the list's order: each titled 'Test meeting' and that many more characters. */
  async function listed(...pads: readonly number[]) {
    const f = await fixture(), runtime = f.create();
    // The list is newest first, so its first row is the last one made.
    for (const [index, pad] of pads.entries()) await proposeAt(`2026-11-01T10:00:0${pads.length - index}.000Z`, f, runtime, 1, 'T'.repeat(pad), index);
    return { f, runtime };
  }
  /** The padding `rows` of `listed`'s rows have between them when their `{"reviews":[…]}` is the response bound to the byte. */
  async function filling(rows: number) {
    // One row with no padding. Every row is as long before its padding: its id is as long, and the rest is the same.
    const { f, runtime } = await listed(0), [row] = (await f.reviewCall(runtime, { operation: 'reviews' })).reviews;
    return PERSON_TOOL_COLLECTION_RESPONSE_MAX_BYTES_V1 - bytes({ reviews: [] }) - (rows - 1) - rows * bytes(row);
  }
  /** An extraction whose one decision reads `line`: the first line of the proposal's row. */
  const deciding = (line: string): DecisionProcessorBundleV1 => ({ processor_adapter_id: 'llm', assert_admission_commitments() {},
    current_commitments: instance_id => ({ adapter_id: 'llm', instance_id, version: '1.0.0', configuration_sha256: canonicalSha256('processor'), credential_reference_sha256: canonicalSha256('ref') }),
    create_processor(admission) {
      const identity = { kind: 'decision-processor' as const, adapter_id: 'llm', instance_id: admission.processor.instance_id, version: admission.processor.version };
      return { identity, validateConfig: () => ({ ok: true, errors: [] }), healthCheck: async () => ({ status: 'healthy', checked_at: new Date().toISOString() }),
        async extract(meeting) {
          return { ...decisions, meeting_id: meeting.id, meeting_revision: meeting.provenance.canonical_revision, processor: identity,
            signals: decisions.signals.map(signal => ({ ...signal, text: line, evidence: signal.evidence.map(evidence => ({ ...evidence, meeting_id: meeting.id })) })) };
        } };
    } });

  it("answers a reviewer whose proposals are past the bound in pages, each within it, with every proposal once and in the list's order", async () => {
    const f = await fixture(), runtime = f.create();
    // 24 rows of 100 KB: ten fit one response, eleven do not.
    await proposeAt('2026-11-01T10:00:00.000Z', f, runtime, 12, 'T'.repeat(100_000));
    await proposeAt('2026-11-01T10:00:01.000Z', f, runtime, 12, 'T'.repeat(100_000), 12);
    const core = await runtime.approvals();
    // Every third one is decided: a decided one follows every undecided one, whenever it was made.
    for (const [index, view] of core.proposals(f.person).entries()) if (index % 3 === 0) await reject(f, runtime, view.approval_id);
    // The one read with no bound, which the pages must add up to.
    const whole = core.proposals(f.person).map(view => ({ approval_id: view.approval_id, status: view.status }));
    expect(whole.map(row => row.status)).toEqual([...Array.from({ length: 16 }, () => 'pending'), ...Array.from({ length: 8 }, () => 'rejected')]);

    const pages = await walk(f, runtime);
    const rows = pages.flatMap(page => page.reviews);
    expect(bytes({ reviews: rows })).toBeGreaterThan(2 * PERSON_TOOL_COLLECTION_RESPONSE_MAX_BYTES_V1);
    // Each page is a whole valid response within the bound, and as full as the bound lets it be.
    for (const page of pages) {
      expect(() => validatePersonReviewResultV1('reviews', page)).not.toThrow();
      expect(bytes(page)).toBeLessThanOrEqual(PERSON_TOOL_COLLECTION_RESPONSE_MAX_BYTES_V1);
    }
    expect(pages.map(page => page.reviews.length)).toEqual([10, 10, 4]);
    // The first page has a cursor and holds undecided proposals only; the last page has no cursor key at all.
    expect(pages[0]!.next_cursor).toMatch(/^[A-Za-z0-9_-]{1,512}$/);
    expect(pages[0]!.reviews.every(row => row.status === 'pending')).toBe(true);
    expect(pages.map(page => Object.keys(page))).toEqual([['reviews', 'next_cursor'], ['reviews', 'next_cursor'], ['reviews']]);
    // Every proposal exactly once, in the order one unbounded read gives.
    expect(rows.map(row => ({ approval_id: row.approval_id, status: row.status }))).toEqual(whole);
    expect(new Set(rows.map(row => row.approval_id)).size).toBe(24);
    // The cursor is this reviewer's: nobody else can read on with it.
    await expect(f.reviewCall(runtime, { operation: 'reviews', cursor: pages[0]!.next_cursor! }, 'other')).rejects.toMatchObject({ code: 'invalid_request' });
  });

  it('never loses a proposal decided between two page reads: it comes again where the list has it now', async () => {
    const f = await fixture(), runtime = f.create();
    await proposeAt('2026-11-01T10:00:00.000Z', f, runtime, 14, 'T'.repeat(100_000));
    const whole = (await runtime.approvals()).proposals(f.person).map(view => view.approval_id);
    const first = await f.reviewCall(runtime, { operation: 'reviews' });
    expect(first.reviews.map(row => row.approval_id)).toEqual(whole.slice(0, 10));
    // One the first page already gave, and one it has not reached, are decided before the next page is read.
    const [seen, unseen] = [whole[2]!, whole[11]!];
    await reject(f, runtime, seen); await reject(f, runtime, unseen);
    const rest = (await walk(f, runtime, first.next_cursor)).flatMap(page => page.reviews);
    // The undecided ones left, then the two decided ones: nothing is skipped, and only the one already given comes twice.
    expect(rest.map(row => [row.approval_id, row.status])).toEqual([[whole[10], 'pending'], [whole[12], 'pending'], [whole[13], 'pending'],
      ...[seen, unseen].sort().map(approval_id => [approval_id, 'rejected'])]);
    expect(new Set([...first.reviews, ...rest].map(row => row.approval_id))).toEqual(new Set(whole));
  });

  it('answers a short list in one page with no cursor key, as it did before the list paged', async () => {
    const f = await fixture(), runtime = f.create();
    const { pending } = await f.pendingReview(runtime);
    const page = await f.reviewCall(runtime, { operation: 'reviews' });
    expect(page).toEqual({ reviews: [pending] });
    expect(Object.keys(page)).toEqual(['reviews']);
    expect(Object.keys(await f.reviewCall(runtime, { operation: 'reviews' }, 'other'))).toEqual(['reviews']);
  });

  // The last page sends no cursor, so it keeps no room for one: what was one response before the list paged still is.
  it('answers a list that fills one response to the byte in one page, with no cursor key and no row cut', async () => {
    const padding = await filling(2), { f, runtime } = await listed(500_000, padding - 500_000);
    const page = await f.reviewCall(runtime, { operation: 'reviews' });
    expect(Object.keys(page)).toEqual(['reviews']);
    expect(page.reviews.map(row => row.title.length)).toEqual([500_000, padding - 500_000].map(pad => 'Test meeting'.length + pad));
    expect(bytes(page)).toBe(PERSON_TOOL_COLLECTION_RESPONSE_MAX_BYTES_V1);
  });

  it('pages a list one byte past one response: two pages within the bound, a cursor on the first only, each row once and whole', async () => {
    const padding = await filling(2) + 1, { f, runtime } = await listed(500_000, padding - 500_000);
    const pages = await walk(f, runtime), rows = pages.flatMap(page => page.reviews);
    expect(bytes({ reviews: rows })).toBe(PERSON_TOOL_COLLECTION_RESPONSE_MAX_BYTES_V1 + 1);
    expect(pages.map(page => Object.keys(page))).toEqual([['reviews', 'next_cursor'], ['reviews']]);
    for (const page of pages) expect(bytes(page)).toBeLessThanOrEqual(PERSON_TOOL_COLLECTION_RESPONSE_MAX_BYTES_V1);
    expect(rows.map(row => row.approval_id)).toEqual((await runtime.approvals()).proposals(f.person).map(view => view.approval_id));
  });

  it('keeps room for the cursor on a page with a row left: two rows that fill a last page are not one page when a third follows', async () => {
    const padding = await filling(2), { f, runtime } = await listed(500_000, padding - 500_000, 0);
    const pages = await walk(f, runtime), rows = pages.flatMap(page => page.reviews);
    // The second row has no room beside the first page's cursor, so it starts the next page, whole. No row is cut.
    expect(pages.map(page => page.reviews.length)).toEqual([1, 2]);
    expect(pages.map(page => Object.keys(page))).toEqual([['reviews', 'next_cursor'], ['reviews']]);
    for (const page of pages) expect(bytes(page)).toBeLessThanOrEqual(PERSON_TOOL_COLLECTION_RESPONSE_MAX_BYTES_V1);
    expect(bytes({ reviews: rows.slice(0, 2) })).toBe(PERSON_TOOL_COLLECTION_RESPONSE_MAX_BYTES_V1);
    expect(rows.map(row => row.approval_id)).toEqual((await runtime.approvals()).proposals(f.person).map(view => view.approval_id));
  });

  it('refuses a cursor it did not write for this reviewer and this list, as an invalid request that says why', async () => {
    const f = await fixture(), runtime = f.create();
    const { pending } = await f.pendingReview(runtime);
    const refused = { code: 'invalid_request', message: 'Review cursor is not one this list gave' };
    for (const cursor of ['not a cursor!', 'not-a-cursor', 'AAAA', 'c'.repeat(512)]) await expect(f.reviewCall(runtime, { operation: 'reviews', cursor })).rejects.toMatchObject(refused);
    // A place before every row of the list: read with the reviewer's own cursor, it gives the list.
    const place = { rank: 0 as const, created_at: '9999-12-31T23:59:59.999Z', approval_id: `apr_${'0'.repeat(64)}` };
    expect(await f.reviewCall(runtime, { operation: 'reviews', cursor: encodePersonReviewsCursorV1(f.person, place) })).toEqual({ reviews: [pending] });
    // The same place under another reviewer's cursor, and another list's cursor, are not this list's.
    const other = { ...f.person, principal_id: 'prn_00000000-0000-4000-8000-000000000011', membership_id: 'mem_00000000-0000-4000-8000-000000000012' };
    await expect(f.reviewCall(runtime, { operation: 'reviews', cursor: encodePersonReviewsCursorV1(other, place) })).rejects.toMatchObject(refused);
    expect(await f.reviewCall(runtime, { operation: 'reviews', cursor: encodePersonReviewsCursorV1(other, place) }, 'other')).toEqual({ reviews: [] });
    await expect(f.reviewCall(runtime, { operation: 'reviews', cursor: encodePersonListCursorV1({ scope: { kind: 'only_me' }, organization_id: f.person.organization_id, membership_id: f.person.membership_id },
      PERSON_LIST_START_V1) })).rejects.toMatchObject(refused);
    // A cursor that is no text at all is no review request.
    await expect(f.reviewCall(runtime, { operation: 'reviews', cursor: 5 } as never)).rejects.toMatchObject({ code: 'invalid_request', message: 'Invalid review request' });
  });

  it('leaves a single row that fills the last page to the byte whole', async () => {
    const pad = await filling(1), { f, runtime } = await listed(pad);
    const page = await f.reviewCall(runtime, { operation: 'reviews' });
    expect(Object.keys(page)).toEqual(['reviews']);
    expect(page.reviews.map(row => row.title.length)).toEqual(['Test meeting'.length + pad]);
    expect(bytes(page)).toBe(PERSON_TOOL_COLLECTION_RESPONSE_MAX_BYTES_V1);
  });

  it('cuts a row that fills a last page when a row follows it, by no more than the cursor its page then carries takes', async () => {
    const pad = await filling(1), { f, runtime } = await listed(pad, 0);
    const [large, small] = (await runtime.approvals()).proposals(f.person);
    const pages = await walk(f, runtime);
    // Both proposals are listed, once each and in the list's order: the first page is the large row and the cursor.
    expect(pages.map(page => page.reviews.map(row => row.approval_id))).toEqual([[large!.approval_id], [small!.approval_id]]);
    expect(pages.map(page => Object.keys(page))).toEqual([['reviews', 'next_cursor'], ['reviews']]);
    // The row gave up what the cursor takes and no more: its page ends within a character of the bound, and never past it.
    expect(bytes(pages[0])).toBeLessThanOrEqual(PERSON_TOOL_COLLECTION_RESPONSE_MAX_BYTES_V1);
    expect(bytes(pages[0])).toBeGreaterThan(PERSON_TOOL_COLLECTION_RESPONSE_MAX_BYTES_V1 - 8);
    const cut = pages[0]!.reviews[0]!;
    expect(cut.title.endsWith('…')).toBe(true);
    expect(large!.title.startsWith(cut.title.slice(0, -1))).toBe(true);
    expect(cut.first_line).toBe('Ship the cohort onboarding.');
  });

  it('keeps a proposal whose row alone is past the bound on the list, its title cut to fit a page', async () => {
    const f = await fixture(), runtime = f.create();
    // Characters of every JSON width: four bytes, two (escaped) and one. The whole title is past one response by itself.
    const title = `Test meeting${'😀"\\T'.repeat(130_000)}`;
    await proposeAt('2026-11-01T10:00:00.000Z', f, runtime, 1, title.slice('Test meeting'.length));
    await proposeAt('2026-11-01T10:00:01.000Z', f, runtime, 1, '', 1);
    const core = await runtime.approvals();
    const [small, large] = core.proposals(f.person);
    expect([small!.title, large!.title]).toEqual(['Test meeting', title]);
    expect(bytes(title)).toBeGreaterThan(PERSON_TOOL_COLLECTION_RESPONSE_MAX_BYTES_V1);

    const pages = await walk(f, runtime);
    for (const page of pages) {
      expect(() => validatePersonReviewResultV1('reviews', page)).not.toThrow();
      expect(bytes(page)).toBeLessThanOrEqual(PERSON_TOOL_COLLECTION_RESPONSE_MAX_BYTES_V1);
    }
    // Both proposals are listed, once each: the large one is never dropped. It does not fit after the small one, so it
    // starts the next page, and there it is cut.
    expect(pages.map(page => page.reviews.map(row => row.approval_id))).toEqual([[small!.approval_id], [large!.approval_id]]);
    // Its title is the start of the whole one, cut between characters and marked as cut. The first line is short, so the
    // title has the room it leaves: the page ends within a character of the bound. The rest of the row is whole.
    const cut = pages[1]!.reviews[0]!;
    expect(cut.title.endsWith('…')).toBe(true);
    expect(title.startsWith(cut.title.slice(0, -1))).toBe(true);
    expect(bytes(pages[1])).toBeGreaterThan(PERSON_TOOL_COLLECTION_RESPONSE_MAX_BYTES_V1 - 8);
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(cut.title)).toBe(false);
    expect(cut).toMatchObject({ status: 'pending', first_line: 'Ship the cohort onboarding.', action_count: 0 });
    // Only the list's row is cut: the proposal an opened review reads keeps its whole title.
    expect(core.proposal(large!.approval_id)!.title).toBe(title);
  });

  it('cuts the first line with the title when the two together are past the bound, and the row fills its page', async () => {
    const line = 'L'.repeat(600_000), title = `Test meeting${'T'.repeat(600_000)}`;
    // The one decision is as long as the title: neither is past a page alone, the two together are.
    const f = await fixture(), runtime = f.create(undefined, { processor: deciding(line) });
    await propose(f, runtime, 1, title.slice('Test meeting'.length));
    const [view] = (await runtime.approvals()).proposals(f.person);
    expect(view!.title).toBe(title);

    const [page, ...more] = await walk(f, runtime);
    expect(more).toEqual([]);
    expect(() => validatePersonReviewResultV1('reviews', page)).not.toThrow();
    // Each text keeps half the room of a page: together they fill it, and never pass it.
    expect(bytes(page)).toBeLessThanOrEqual(PERSON_TOOL_COLLECTION_RESPONSE_MAX_BYTES_V1);
    expect(bytes(page)).toBeGreaterThan(PERSON_TOOL_COLLECTION_RESPONSE_MAX_BYTES_V1 - 1024);
    const [cut] = page!.reviews;
    expect(cut).toMatchObject({ approval_id: view!.approval_id, status: 'pending' });
    for (const [kept, whole] of [[cut!.title, title], [cut!.first_line!, line]] as const) {
      expect(kept.endsWith('…')).toBe(true);
      expect(whole.startsWith(kept.slice(0, -1))).toBe(true);
    }
  });

  it('cuts only the first line when it alone is past the bound: a short title is whole, and the line has the room it leaves', async () => {
    const line = 'L'.repeat(1_100_000);
    const f = await fixture(), runtime = f.create(undefined, { processor: deciding(line) });
    await propose(f, runtime, 1, '');
    const [page, ...more] = await walk(f, runtime);
    expect(more).toEqual([]);
    const [cut] = page!.reviews;
    expect(cut!.title).toBe('Test meeting');
    expect(cut!.first_line!.endsWith('…')).toBe(true);
    expect(line.startsWith(cut!.first_line!.slice(0, -1))).toBe(true);
    expect(bytes(page)).toBeLessThanOrEqual(PERSON_TOOL_COLLECTION_RESPONSE_MAX_BYTES_V1);
    expect(bytes(page)).toBeGreaterThan(PERSON_TOOL_COLLECTION_RESPONSE_MAX_BYTES_V1 - 8);
  });
});

/** One item of a model reply, with every field the extraction schema asks for; a rationale supports the first decision. */
function extractedItem(kind: 'decision' | 'action' | 'rationale', text: string, units: readonly string[]) {
  return { kind, text, status: kind === 'decision' ? 'decided' : 'unresolved', owner: null, due_at: null, confidence: null, evidence_units: units,
    supports_decision_indexes: kind === 'rationale' ? [0] : [] };
}
/** The real decision processor for each person's source, over a fake provider that answers `reply` with token counts. */
function llmProcessor(reply: string): DecisionProcessorBundleV1 {
  const llm = (instance_id: string) => new LlmDecisionProcessor({ adapter_id: 'llm', instance_id, settings: { model: 'fixture-model' } }, { identityEndpoint: null,
    validateProviderConfig: () => [], client: { provider: 'fixture', verifyModel: async () => {},
      generateStructured: async () => ({ content: reply, inputTokens: 900, outputTokens: 60, totalTokens: 960, cachedInputTokens: 300, stopReason: 'stop' }) } });
  return { processor_adapter_id: 'llm', assert_admission_commitments() {}, create_processor: admission => llm(admission.processor.instance_id),
    current_commitments: instance_id => ({ adapter_id: 'llm', instance_id, version: llm(instance_id).identity.version, configuration_sha256: canonicalSha256('processor'), credential_reference_sha256: canonicalSha256('ref') }) };
}
/**
 * The service's staging LangSmith tracing runtime, opened from a private selection file around operational metadata
 * (`existing`), with uploads accepted locally; `uploads()` reads back each uploaded trace, root first.
 */
function stagingTracing(existing: CoreRuntimeObservationScopeV1) {
  const directory = mkdtempSync(join(tmpdir(), 'echo-langsmith-')), path = join(directory, 'tracing.json');
  writeFileSync(path, JSON.stringify({ project: 'echo-staging', region: 'us', api_key: 'fixture-langsmith-key', expires_at: null }), { mode: 0o600 });
  const forms: FormData[] = [], lines: string[] = [];
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, options) => { forms.push(options!.body as FormData); return new Response('', { status: 202 }); });
  const runtime = createLangSmithRuntimeV1({ path, authority_url: STAGING_AUTHORITY_ORIGIN_V1, release_sha: 'a'.repeat(40), existing, write: line => { lines.push(line); } });
  runtime.start();
  return { scope: runtime.scope!, lines,
    async close() { try { await runtime.close(); } finally { fetcher.mockRestore(); rmSync(directory, { recursive: true, force: true }); } },
    uploads: () => Promise.all(forms.map(uploadedRuns)) };
}
