import { canonicalSha256 } from '@echo-brain/federation-protocol';
import { validatePersonResearchEvalReadResponseV1 } from '@echo-brain/organization-api';
import { AuthorityOperationError } from '@echo-brain/organization-authority-kernel/domain/errors';
import { AgenticAskStalledErrorV1 } from '@echo-brain/organization-authority-kernel/answer-composition/agentic-ask-v1';
import type { StructuredGenerationInput } from '@echo-brain/organization-authority-kernel/answer-composition/structured-generation-v1';
import { describe, expect, it, vi } from 'vitest';
import { createPersonResearchEvalV1, RETAINED_RESULT_REREAD_MS_V1, RETAINED_RESULT_TTL_MS_V1 } from '../src/composition/person-research-eval-v1.js';
import type { CreatePersonResearchEvalOptionsV1 } from '../src/composition/person-research-eval-v1.js';
import { PersonRecordSearchIndexLagV1 } from '../src/composition/person-record-search-route.js';
import { JIRA_PROJECTS_LIVE_CONNECTOR_V1 } from '../src/composition/person-live-connector-registry-v1.js';

// One deliberately broken definition beside the real ones: a question brief that also names starting evidence.
vi.mock('@echo-brain/organization-authority-kernel/answer-composition/agentic-trigger-definitions-v1', async importOriginal => {
  const real = await importOriginal<typeof import('@echo-brain/organization-authority-kernel/answer-composition/agentic-trigger-definitions-v1')>();
  const ask = real.AGENTIC_TRIGGER_DEFINITIONS_V1.find(definition => definition.name === 'ask')!;
  const started = { ...ask, name: 'ask_with_start', brief: (event: unknown, scope: Parameters<typeof ask.brief>[1]) => ({ ...ask.brief(event, scope), starting: [{ citation: { kind: 'approved_record' }, if_unreadable: 'fail' as const }] }) };
  return { ...real, AGENTIC_TRIGGER_DEFINITIONS_V1: Object.freeze([...real.AGENTIC_TRIGGER_DEFINITIONS_V1, started]) };
});

const record = { kind: 'approved_record' as const, atom_id: canonicalSha256('atom'), record_sha256: canonicalSha256('record'), policy_id: 'project-members-readable-person-v1' as const };
const PROJECT = 'prj_00000000-0000-4000-8000-000000000001' as const;
const OTHER_PROJECT = 'prj_00000000-0000-4000-8000-000000000002' as const;
const member = (name: string) => ({ organization_id: 'organization-1', principal_id: `principal-${name}`, membership_id: `member-${name}`, session_family_id: `family-${name}` });
const ask = (question: string) => ({ schema_version: 1 as const, trigger: 'ask', budget: 'live' as const, input: { question } });
const approved = (extra: { readonly budget?: 'live' | 'background'; readonly project_id?: `prj_${string}` } = {}) => ({ schema_version: 1 as const, trigger: 'approved_record', input: { record }, ...extra });
/** The record route's open of `record`: one readable decision. */
const openedRecord = () => ({
  response: { schema_version: 2, kind: 'echo-person-record-search-v2', items: [] },
  release: { active_pointer: { generation_id: canonicalSha256('generation'), manifest_sha256: canonicalSha256('manifest'), retrieval_contract_sha256: canonicalSha256('contract'), record_head: { position: 1, record_sha256: record.record_sha256 } }, record_read_audit_row_sha256: canonicalSha256('record read') },
  desk_items: [{ atom_id: record.atom_id, record_sha256: record.record_sha256, item_kind: 'decision', text: 'Approved: firmware shows two decimals.', policy_id: record.policy_id, record_position: 1, envelope_sha256: canonicalSha256('envelope'), atom_order: 0, audience_project_count: 1, label: 'Pricing review', list_label: 'Approved: firmware shows two decimals. (Pricing review)', visibility: 'project' }],
});

/** No records, no originals: research finishes as unusable and the writer is skipped, which is enough to exercise the registry. */
function harness(options: { readonly generate?: (input: StructuredGenerationInput) => Promise<unknown>; readonly openRecord?: () => unknown; readonly recordProjects?: () => readonly string[];
  readonly extra?: Partial<CreatePersonResearchEvalOptionsV1> } = {}) {
  let clock = 1_000_000;
  let revoked = false;
  const deskSearch = vi.fn(() => ({ items: [], truncated: false, receipt: canonicalSha256('inventory') }));
  const deskAuthorize = vi.fn((_input: { readonly access_token: string; readonly scope: unknown }) => { if (revoked) throw new AuthorityOperationError('unauthorized', 'grant revoked'); return { checked_at: '2026-10-06T00:00:00.000Z' }; });
  const openDeskCitation = vi.fn(options.openRecord ?? (() => { throw new AuthorityOperationError('not_found', 'record is not readable'); }));
  const recordProjects = vi.fn(options.recordProjects ?? (() => { throw new AuthorityOperationError('not_found', 'record is not readable'); }));
  const tokens = new Map([['token-a', member('a')], ['token-b', member('b')], ['token-renewed', member('a')]]);
  const audits: unknown[] = [];
  const generate = vi.fn(options.generate ?? (async () => ({ parts: [{ question: 'Q', needs: [{ need: 'fact', status: 'not_found', evidence: [] }], notes: '' }], actions: [{ tool: 'finish', args: {} }] })));
  const dependencies = {
    authority_id: 'authority-1', organization_id: 'organization-1', state_lineage_id: 'lineage-1',
    sessions: { authenticateAccess: ({ access_token }: { readonly access_token: string }) => {
      const value = tokens.get(access_token);
      if (value === undefined) throw new AuthorityOperationError('unauthorized', 'person authentication failed');
      return value;
    } },
    originals: {
      deskAuthorize,
      deskSearch,
      revalidateDeskRelease: () => ({ checked_at: '2026-10-06T00:00:00.000Z' }),
    },
    records: {
      initializeDesk: () => { throw new PersonRecordSearchIndexLagV1(); },
      openDeskCitation,
      recordProjects,
      revalidateBatchRelease: () => ({ checked_at: '2026-10-06T00:00:00.000Z' }),
    },
    model: { generate },
    generation: { generation_adapter_id: 'fixture', planner_model: 'fixture', answer_model: 'fixture', timeout_ms: 30_000, context_tokens: 32_768, max_output_tokens: 8_000 },
    audit: { forRequest: () => ({ append: (entry: unknown) => { audits.push(entry); } }), forLiveRequest: () => ({ record: async () => canonicalSha256('release') }),
      forWorkspaceRequest: () => ({ record: () => canonicalSha256('workspace release') }) },
    now: () => clock,
    ...options.extra,
  } as unknown as CreatePersonResearchEvalOptionsV1;
  const application = createPersonResearchEvalV1(dependencies);
  const read = async (token: string, run_id: string) => validatePersonResearchEvalReadResponseV1(await application.read({ access_token: token, request: { schema_version: 1, run_id } }));
  const settled = async (token: string, run_id: string) => {
    let value = await read(token, run_id);
    await vi.waitFor(async () => { if (value.status === 'running') value = await read(token, run_id); expect(value.status).not.toBe('running'); });
    return value;
  };
  return { application, generate, audits, revokeToken: (token: string) => { tokens.delete(token); }, reassignToken: (token: string, name: string) => { tokens.set(token, member(name)); }, read, settled, deskSearch, deskAuthorize, openDeskCitation, recordProjects, revoke: () => { revoked = true; }, advance: (ms: number) => { clock += ms; } };
}

describe('staging research evaluation runs', () => {
  it('does not bind broad evidence or accept client citations for the document update task', async () => {
    const h = harness();
    try {
      await expect(h.application.start({ access_token: 'token-a', request: {
        schema_version: 1, trigger: 'document_update', input: { note: record, document: record },
      } })).rejects.toMatchObject({ code: 'invalid_request', message: 'Use the dedicated review workflow for this trigger' });
      expect(h.deskAuthorize).not.toHaveBeenCalled();
      expect(h.openDeskCitation).not.toHaveBeenCalled();
      expect(h.generate).not.toHaveBeenCalled();
    } finally { h.application.close(); }
  });

  it('injects the candidate harness only after binding the authenticated person and retains result ownership', async () => {
    const catalogs: string[][] = [];
    const run = vi.fn(async (session: Parameters<NonNullable<CreatePersonResearchEvalOptionsV1['research_driver']>['run']>[0]) => {
      catalogs.push((session.initial.source_catalog as { source: string }[]).map(value => value.source));
      expect(JSON.stringify(session.initial)).not.toContain('token-a');
      await session.model_request({ model: 'claude-fixture', body_sha256: canonicalSha256('request'), operation: 'messages' }, async () => ({ value: true }));
      await session.call('finish', { completed: false, parts: [{ question: 'Projects', notes: 'No data was read.', needs: [{ need: 'projects', kind: 'which_items', status: 'open', evidence: [] }] }] });
    });
    const h = harness({ extra: { research_driver: { run }, workspace: { projects: {} as never, grants: () => [], people: { people: () => new Map() } as never, tools: async () => [] } } });
    const started = await h.application.start({ access_token: 'token-a', request: ask('What are my projects?') });
    expect(await h.settled('token-a', started.run_id)).toMatchObject({ status: 'completed', ask: { response: { schema_version: 8 } } });
    expect(catalogs[0]).toEqual(expect.arrayContaining(['projects', 'people', 'tools']));
    expect(run).toHaveBeenCalledOnce();
    await expect(h.read('token-b', started.run_id)).rejects.toMatchObject({ code: 'not_found' });
    h.revoke();
    await expect(h.read('token-a', started.run_id)).resolves.toMatchObject({ status: 'failed', error: { code: 'unauthorized' } });
  });

  it('runs an Ask in the background and delivers its research result, readable again only briefly', async () => {
    const h = harness();
    const receipt = await h.application.start({ access_token: 'token-a', request: ask('Why is DVT on hold?') });
    expect(receipt).toMatchObject({ kind: 'echo-person-research-eval-run-v1', status: 'running' });
    const result = await h.settled('token-a', receipt.run_id);
    expect(result).toMatchObject({ status: 'completed', research: { kind: 'echo-agentic-research-result-v1', trigger: 'ask', stop: { reason: 'unusable_step' } }, ask: { writer_evidence: [], response: { schema_version: 8 } } });
    expect(result).not.toHaveProperty('rendered');
    expect((await h.read('token-a', receipt.run_id)).status).toBe('completed');
    h.advance(RETAINED_RESULT_REREAD_MS_V1 + 1);
    await expect(h.read('token-a', receipt.run_id)).rejects.toMatchObject({ code: 'not_found' });
    expect(h.audits).toHaveLength(1);
    expect(JSON.stringify(h.audits)).not.toContain('DVT');
  });

  it('asks a question as /v7 does, on the workspace and tool containers, while a task reads only what task research reads (research tool contract v1)', async () => {
    const catalogs: string[][] = [];
    const empty = { items: [], truncated: false, receipt_digests: [] };
    const containers = vi.fn(async () => ({ tool_id: 'jira', search: vi.fn(async () => empty), open: vi.fn(async () => empty), list: vi.fn(async () => empty), revalidate: vi.fn(async () => {}), assertCurrent: vi.fn(() => {}) }));
    const h = harness({
      generate: async (input: StructuredGenerationInput) => {
        const prompt = JSON.parse(input.user_prompt) as { readonly source_catalog?: readonly { readonly source: string }[] };
        if (prompt.source_catalog !== undefined) catalogs.push(prompt.source_catalog.map(entry => entry.source));
        return { parts: [{ question: 'Q', needs: [{ need: 'fact', status: 'not_found', evidence: [] }], notes: '' }], actions: [{ tool: 'finish', args: {} }] };
      },
      openRecord: openedRecord, recordProjects: () => [PROJECT],
      extra: {
        live_sources: [{ ...JIRA_PROJECTS_LIVE_CONNECTOR_V1, application: { source: containers } }],
        workspace: { projects: {} as never, grants: () => [], people: { people: () => new Map() } as never, tools: async () => [] },
      },
    });
    const question = await h.application.start({ access_token: 'token-a', request: ask('What are the current projects?') });
    expect(await h.settled('token-a', question.run_id)).toMatchObject({ status: 'completed', ask: { response: { schema_version: 8 } } });
    expect(catalogs[0]).toEqual(expect.arrayContaining(['projects', 'people', 'tools', 'jira_projects']));
    expect(containers).toHaveBeenCalledOnce();
    catalogs.length = 0;
    const task = await h.application.start({ access_token: 'token-a', request: approved() });
    await h.settled('token-a', task.run_id);
    for (const source of ['projects', 'people', 'tools', 'jira_projects']) expect(catalogs.flat()).not.toContain(source);
    expect(containers).toHaveBeenCalledOnce();
  });

  it('records a deadline as a timed_out failure and frees the person for another run', async () => {
    const h = harness({ generate: async () => { throw new AgenticAskStalledErrorV1("read", 120_000); } });
    const run = await h.application.start({ access_token: 'token-a', request: ask('Too slow?') });
    await vi.waitFor(() => expect(h.generate).toHaveBeenCalled());
    const beforeRead = h.deskAuthorize.mock.calls.length;
    expect(await h.settled('token-a', run.run_id)).toMatchObject({ status: 'failed', error: { code: 'timed_out', message: 'The research run reached its deadline' } });
    expect(h.deskAuthorize).toHaveBeenCalledTimes(beforeRead);
    await expect(h.application.start({ access_token: 'token-a', request: ask('Again?') })).resolves.toMatchObject({ status: 'running' });
  });

  it('refuses a second run while one is running for the same person, but not for another person', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const h = harness({ generate: async () => { await gate; return { parts: [{ question: 'Q', needs: [{ need: 'f', status: 'not_found', evidence: [] }], notes: '' }], actions: [{ tool: 'finish', args: {} }] }; } });
    const first = await h.application.start({ access_token: 'token-a', request: ask('First?') });
    await expect(h.application.start({ access_token: 'token-a', request: ask('Second?') })).rejects.toMatchObject({ code: 'conflict' });
    const other = await h.application.start({ access_token: 'token-b', request: ask('Other?') });
    expect((await h.read('token-a', first.run_id)).status).toBe('running');
    release();
    expect((await h.settled('token-a', first.run_id)).status).toBe('completed');
    expect((await h.settled('token-b', other.run_id)).status).toBe('completed');
  });

  it('rechecks access before releasing a finished result', async () => {
    const h = harness();
    const run = await h.application.start({ access_token: 'token-a', request: ask('Still mine?') });
    await vi.waitFor(() => expect(h.audits).toHaveLength(1));
    h.revoke();
    expect(await h.read('token-a', run.run_id)).toMatchObject({ status: 'failed', error: { code: 'unauthorized' } });
    await expect(h.read('token-a', run.run_id)).rejects.toMatchObject({ code: 'not_found' });
  });

  it("never shows one person's run to another", async () => {
    const h = harness();
    const run = await h.application.start({ access_token: 'token-a', request: ask('Mine?') });
    await expect(h.read('token-b', run.run_id)).rejects.toMatchObject({ code: 'not_found' });
    expect((await h.settled('token-a', run.run_id)).status).toBe('completed');
  });

  it('drops an unread result after it expires', async () => {
    const h = harness();
    const run = await h.application.start({ access_token: 'token-a', request: ask('Later?') });
    await vi.waitFor(() => expect(h.generate).toHaveBeenCalled());
    await new Promise(resolve => setTimeout(resolve, 20));
    h.advance(RETAINED_RESULT_TTL_MS_V1 + 1);
    await expect(h.read('token-a', run.run_id)).rejects.toMatchObject({ code: 'not_found' });
  });

  it("runs an approved record as the person who started it, in the record's project, on the background budget", async () => {
    const h = harness({ recordProjects: () => [PROJECT], openRecord: openedRecord });
    const run = await h.application.start({ access_token: 'token-a', request: approved() });
    const result = await h.settled('token-a', run.run_id);
    expect(result).toMatchObject({ status: 'completed', research: { trigger: 'approved_record', budget: { profile: 'background' }, items: [expect.objectContaining({ id: 'E1', text: 'Approved: firmware shows two decimals.' })] } });
    expect(result).not.toHaveProperty('ask');
    expect(h.recordProjects).toHaveBeenCalledWith({ access_token: 'token-a', record_sha256: record.record_sha256 });
    expect(h.recordProjects.mock.invocationCallOrder[0]).toBeLessThan(h.deskAuthorize.mock.invocationCallOrder[0]!);
    expect(h.deskAuthorize).toHaveBeenCalledWith(expect.objectContaining({ access_token: 'token-a', scope: { kind: 'project', project_id: PROJECT } }));
    expect(h.openDeskCitation).toHaveBeenCalledWith(expect.objectContaining({ access_token: 'token-a', atom_id: record.atom_id, project_id: PROJECT }));
    expect(JSON.parse(h.generate.mock.calls[0]![0].user_prompt)).toMatchObject({ task: expect.stringMatching(/^A PM just approved record E1\. Find the tickets, PRD sections and documents in this project /u) });
    expect(h.audits).toEqual([expect.objectContaining({ trigger: 'approved_record', budget: 'background' })]);
  });

  it("returns an approved record's rendered impact card with the trimmed bundle it was written from", async () => {
    const card = { decided: [{ id: 'E1', text: 'The display shows two decimals.' }], affected: [] };
    const step = { parts: [{ question: 'Q', needs: [{ need: 'fact', status: 'not_found', evidence: [] }], notes: '' }], actions: [{ tool: 'finish', args: {} }] };
    const h = harness({ recordProjects: () => [PROJECT], openRecord: openedRecord, generate: async input => input.system_prompt.startsWith('You write the content of an impact card') ? card : step });
    const run = await h.application.start({ access_token: 'token-a', request: approved() });
    const result = await h.settled('token-a', run.run_id);
    expect(result).toMatchObject({
      status: 'completed', research: { kind: 'echo-agentic-research-result-v1', trigger: 'approved_record' },
      rendered: { status: 'assessed', decided: [{ text: 'The display shows two decimals.', citation_index: 0 }], affected: [], people: [], citations: [{ citation: { kind: 'approved_record', atom_id: record.atom_id } }] },
    });
    expect(result).not.toHaveProperty('ask');
    expect(result.research).not.toHaveProperty('server');
    expect(result.research).not.toHaveProperty('gathered_for');
    expect(h.audits).toEqual([expect.objectContaining({ trigger: 'approved_record', outcome: 'partial' })]);
  });

  it('reads everything the approver can read for a record in no project, or in more than one', async () => {
    for (const projects of [[], [PROJECT, OTHER_PROJECT]]) {
      const h = harness({ recordProjects: () => projects, openRecord: openedRecord });
      const run = await h.application.start({ access_token: 'token-a', request: approved({ budget: 'live' }) });
      expect(await h.settled('token-a', run.run_id), JSON.stringify(projects)).toMatchObject({ status: 'completed', research: { trigger: 'approved_record', budget: { profile: 'live' } } });
      expect(h.deskAuthorize).toHaveBeenCalledWith(expect.objectContaining({ scope: { kind: 'global' } }));
      expect(h.openDeskCitation).toHaveBeenCalledWith(expect.not.objectContaining({ project_id: expect.anything() }));
    }
  });

  it('reports an approved record the person cannot read as not_found, before any desk or model call', async () => {
    const h = harness();
    const run = await h.application.start({ access_token: 'token-a', request: approved() });
    expect(await h.settled('token-a', run.run_id)).toMatchObject({ status: 'failed', error: { code: 'not_found', message: 'Starting evidence is not available' } });
    expect(h.recordProjects).toHaveBeenCalledTimes(1);
    expect(h.deskAuthorize).not.toHaveBeenCalled();
    expect(h.generate).not.toHaveBeenCalled();
  });

  it("refuses an unknown trigger, input its definition rejects, a scope for a record's run, and a question brief Ask's writer would not run as given, before any run starts", async () => {
    const h = harness({ recordProjects: () => [PROJECT] });
    for (const request of [
      { schema_version: 1 as const, trigger: 'drift', input: {} },
      { schema_version: 1 as const, trigger: 'check', input: { record } },
      { schema_version: 1 as const, trigger: 'approved_record', input: { record: { ...record, kind: 'ticket' } } },
      // Sweeps are retired (SVC-2): a well-formed sweep is an unknown trigger now.
      { schema_version: 1 as const, trigger: 'sweep', input: { findings: [{ finding: 'Two decimals shipped', expected: 'Record updated', citations: [record] }] } },
      { schema_version: 1 as const, trigger: 'ask', input: { question: 'Who\u0007 owns it?' } },
      approved({ project_id: PROJECT }),
      { schema_version: 1 as const, trigger: 'ask_with_start', input: { question: 'Why?' } },
    ]) await expect(h.application.start({ access_token: 'token-a', request }), JSON.stringify(request)).rejects.toMatchObject({ code: 'invalid_request' });
    expect(h.recordProjects).not.toHaveBeenCalled();
    expect(h.generate).not.toHaveBeenCalled();
    expect(h.audits).toEqual([]);
    await expect(h.application.start({ access_token: 'token-a', request: ask('Still free?') })).resolves.toMatchObject({ status: 'running' });
  });

  it('stops running research on close', async () => {
    const seen: AbortSignal[] = [];
    const h = harness({ generate: async input => { seen.push(input.signal!); return new Promise((_resolve, reject) => input.signal!.addEventListener('abort', () => reject(input.signal!.reason), { once: true })); } });
    await h.application.start({ access_token: 'token-a', request: ask('Long?') });
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    h.application.close();
    expect(seen[0]!.aborted).toBe(true);
  });

  it.each([true, false])('preserves a terminal research result when its reader cancels during source revalidation (the check throws: %s)', async throws => {
    const h = harness();
    const run = await h.application.start({ access_token: 'token-a', request: ask('Download again?') });
    await h.settled('token-a', run.run_id);
    const controller = new AbortController();
    h.deskAuthorize.mockImplementationOnce(() => {
      controller.abort();
      if (throws) throw controller.signal.reason;
      return { checked_at: '2026-10-06T00:00:00.000Z' };
    });
    await expect(h.application.read({ access_token: 'token-a', request: { schema_version: 1, run_id: run.run_id }, signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(await h.read('token-a', run.run_id)).toMatchObject({ status: 'completed', research: { trigger: 'ask' } });
    h.application.close();
  });

  it.each([
    ['with a timeout as its reason', new DOMException('reader deadline', 'TimeoutError'), undefined],
    ["while a nested call reports its own AbortError", undefined, new DOMException('fetch stopped', 'AbortError')],
  ])('preserves a terminal research result when its reader cancels %s', async (_case, reason, nested) => {
    const h = harness();
    const run = await h.application.start({ access_token: 'token-a', request: ask('Download again?') });
    await h.settled('token-a', run.run_id);
    const controller = new AbortController();
    h.deskAuthorize.mockImplementationOnce(() => { controller.abort(reason); throw nested ?? controller.signal.reason; });
    await expect(h.application.read({ access_token: 'token-a', request: { schema_version: 1, run_id: run.run_id }, signal: controller.signal })).rejects.toBe(nested ?? reason);
    expect(await h.read('token-a', run.run_id)).toMatchObject({ status: 'completed', research: { trigger: 'ask' } });
    h.application.close();
  });

  it.each([
    [new Error('socket closed'), 'stale_access_state', true, false],
    [new AuthorityOperationError('unauthorized', 'grant revoked'), 'unauthorized', true, false],
    [new AuthorityOperationError('unauthorized', 'grant revoked'), 'unauthorized', true, true],
    [new DOMException('provider gave up', 'AbortError'), 'stale_access_state', false, false],
  ])('refuses and drops a result when its access check fails with %s as %s (the reader cancelled: %s, with that error as the reason: %s)', async (thrown, code, cancelled, asReason) => {
    const h = harness();
    const run = await h.application.start({ access_token: 'token-a', request: ask('Checked?') });
    await h.settled('token-a', run.run_id);
    const controller = new AbortController();
    h.deskAuthorize.mockImplementationOnce(() => { if (cancelled) controller.abort(asReason ? thrown : undefined); throw thrown; });
    expect(await h.application.read({ access_token: 'token-a', request: { schema_version: 1, run_id: run.run_id }, signal: controller.signal })).toMatchObject({ status: 'failed', error: { code } });
    await expect(h.read('token-a', run.run_id)).rejects.toMatchObject({ code: 'not_found' });
    h.application.close();
  });

  it('never releases a result that a close or its expiry dropped while its read fence was in flight', async () => {
    for (const lapse of ['close', 'expiry'] as const) {
      const h = harness();
      const run = await h.application.start({ access_token: 'token-a', request: ask('Gone meanwhile?') });
      await h.settled('token-a', run.run_id);
      h.deskAuthorize.mockImplementationOnce(() => {
        if (lapse === 'close') h.application.close(); else h.advance(RETAINED_RESULT_REREAD_MS_V1);
        return { checked_at: '2026-10-06T00:00:00.000Z' };
      });
      await expect(h.read('token-a', run.run_id), lapse).rejects.toMatchObject({ code: 'not_found' });
      h.application.close();
    }
  });

  it.each(['ended', "another person's"])('rechecks the reading session after the execution source fence before releasing payloads (now %s)', async lapse => {
    const h = harness();
    const run = await h.application.start({ access_token: 'token-a', request: ask('Session race?') });
    await h.settled('token-a', run.run_id);
    h.deskAuthorize.mockImplementationOnce(() => {
      if (lapse === 'ended') h.revokeToken('token-renewed'); else h.reassignToken('token-renewed', 'b');
      return { checked_at: '2026-10-06T00:00:00.000Z' };
    });
    await expect(h.read('token-renewed', run.run_id)).rejects.toMatchObject({ code: 'unauthorized' });
    await expect(h.read('token-a', run.run_id)).rejects.toMatchObject({ code: 'not_found' });
    h.application.close();
  });

  it('withholds a completed research result after source-access revocation', async () => {
    const h = harness();
    const complete = await h.application.start({ access_token: 'token-a', request: ask('Still permitted?') });
    await vi.waitFor(() => expect(h.audits).toHaveLength(1));
    h.revoke();
    const refused = await h.settled('token-a', complete.run_id);
    expect(refused).toMatchObject({ status: 'failed', error: { code: 'unauthorized' } });
    expect(refused).not.toHaveProperty('research');
    h.application.close();

    const missing = harness();
    const unopened = await missing.application.start({ access_token: 'token-a', request: approved() });
    const failed = await missing.settled('token-a', unopened.run_id);
    expect(failed).toMatchObject({ status: 'failed', error: { code: 'not_found' } });
    expect(failed).not.toHaveProperty('research');
    missing.application.close();
  });
});
