import { afterEach, describe, expect, it, vi } from 'vitest';
import { canonicalSha256, sha256Digest } from '@echo-brain/federation-protocol';
import { applyReviewChangesV1 } from '@echo-brain/organization-api';
import { openAuthorityDatabase } from '@echo-brain/organization-authority-kernel/adapters/persistence/sqlite/open-authority-database';
import { applyAuthorityBaseline } from '@echo-brain/organization-authority-kernel/adapters/persistence/sqlite/baseline';
import { createAgenticResearchV1 } from '@echo-brain/organization-authority-kernel/answer-composition/agentic-ask-v1';
import { DOCUMENT_UPDATE_TRIGGER_V1 } from '@echo-brain/organization-authority-kernel/answer-composition/agentic-trigger-definitions-v1';
import type { StructuredGenerationInput } from '@echo-brain/organization-authority-kernel/answer-composition/structured-generation-v1';
import type { PersonAccessAuthorization } from '@echo-brain/organization-authority-kernel/application/ports/person-access-authorization';
import { AuthorityOperationError } from '@echo-brain/organization-authority-kernel/domain/errors';
import type { EvidenceDeskItemV2, EvidenceDeskPortV2 } from '@echo-brain/organization-authority-kernel/shared/evidence-desk-v2';
import { SqlitePersonAgenticAskAuditV1 } from '../src/adapters/persistence/sqlite/person-agentic-ask-audit-v1.js';
import { proposeDocumentChangeV1 } from '../src/composition/document-proposal-v1.js';

const note = 'Move the review to Thursday. Leave training on Monday.';
const text = '# Schedule\r\n  Review: Wednesday  \r\nTraining: Monday\n';
const line = '  Review: Wednesday  ';
const scheduleEdit = { kind: 'edit', edits: [{ old: line, new: '  Review: Thursday  ' }], evidence: ['E1', 'E2'] };
const research = (evidence = ['E1', 'E2']) => ({
  parts: [{ question: 'Find one requested review date change.', needs: [{ need: 'Single line edit', status: 'found', evidence }], notes: '' }],
  actions: [{ tool: 'finish', args: {} }],
});
const generation = { generation_adapter_id: 'fixture', planner_model: 'fixture', answer_model: 'fixture', timeout_ms: 30_000, context_tokens: 32_768, max_output_tokens: 8_000 };
const context = { authority_id: 'authority_1', organization_id: 'org_1', state_lineage_id: 'lineage_1' };
const actor = { organization_id: context.organization_id, principal_id: 'person_1', membership_id: 'member_1', session_family_id: 'session_1' } as PersonAccessAuthorization;
const document_id = `doc_${'a'.repeat(64)}` as const;
const context_id = `ctx_${'b'.repeat(64)}`;
const databases: ReturnType<typeof openAuthorityDatabase>[] = [];
afterEach(() => { for (const database of databases.splice(0)) database.close(); });

function harness(replies: { plan?: unknown; edit?: unknown; afterResearch?: () => void; afterAudit?: () => void } = {}) {
  const database = openAuthorityDatabase(':memory:');
  databases.push(database);
  applyAuthorityBaseline(database);
  const store = new SqlitePersonAgenticAskAuditV1(database);
  const bindAudit = store.forRequest.bind(store);
  if (replies.afterAudit !== undefined) {
    vi.spyOn(store, 'forRequest').mockImplementation(binding => {
      const audit = bindAudit(binding);
      return { append(entry) { const receipt = audit.append(entry); replies.afterAudit?.(); return receipt; } };
    });
  }
  const generate = vi.fn(async (input: StructuredGenerationInput) => {
    if (input.system_prompt.startsWith('Research the task')) {
      replies.afterResearch?.();
      return replies.plan ?? research();
    }
    return replies.edit ?? scheduleEdit;
  });
  const rows = () => database.prepare("SELECT body_json FROM authority_person_read_decision_audit_v2 WHERE context_kind = 'answer_composition'").all() as { body_json: string }[];
  const input = { actor, note, text, context_id, document_id, filename: 'schedule.md', signal: new AbortController().signal, recheck: vi.fn() };
  const options = { ...context, generation, model: { generate }, audit: store };
  return { input, options, generate, rows, propose: () => proposeDocumentChangeV1(options, input) };
}

describe('private document proposal', () => {
  it('proposes one exact complete line and releases it through the content-free SQLite audit', async () => {
    const h = harness();
    const proposal = await h.propose();
    expect(proposal).toEqual({ kind: 'edit', changes: [{ line: 2, before: [line], after: ['  Review: Thursday  '] }] });
    if (proposal.kind !== 'edit') throw new Error('Expected a proposal');
    expect(applyReviewChangesV1(text, proposal.changes)).toBe('# Schedule\r\n  Review: Thursday  \r\nTraining: Monday\n');
    expect(h.generate).toHaveBeenCalledTimes(2);
    const [planner, writer] = h.generate.mock.calls.map(([input]) => input);
    expect(JSON.parse(planner!.user_prompt)).toMatchObject({ scope: 'the supplied starting items', source_catalog: [], opened: [
      { id: 'E1', text: note }, { id: 'E2', text },
    ] });
    expect(JSON.parse(writer!.user_prompt)).toEqual({ note: { id: 'E1', text: note }, document: { id: 'E2', filename: 'schedule.md', text } });
    for (const prompt of [planner!.user_prompt, writer!.user_prompt]) {
      expect(prompt).not.toContain(actor.principal_id);
      expect(prompt).not.toContain(document_id);
      expect(prompt).not.toContain(context_id);
    }
    const rows = h.rows();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.body_json).not.toMatch(/Thursday|Wednesday|Training|schedule\.md/u);
    expect(JSON.parse(rows[0]!.body_json)).toMatchObject({
      trigger: 'document_update', outcome: 'answered', rounds: 1, model_calls: 2, citation_count: 2,
      response_sha256: canonicalSha256(proposal), generations: [{ role: 'step' }, { role: 'answer' }],
    });
  });

  it.each([
    { edits: [{ old: 'Wednesday', new: 'Thursday' }], result: '# Schedule\r\n  Review: Thursday  \r\nTraining: Monday\n' },
    { edits: [{ old: line, new: line + '\n  Room: 4' }], result: '# Schedule\r\n' + line + '\r\n  Room: 4\r\nTraining: Monday\n' },
    { edits: [{ old: line + '\r\n', new: '' }], result: '# Schedule\r\nTraining: Monday\n' },
    { edits: [{ old: 'Training: Monday', new: 'Training: Tuesday' }, { old: '# Schedule', new: '# Plan' }], result: '# Plan\r\n' + line + '\r\nTraining: Tuesday\n' },
    { edits: [{ old: line, new: 'x'.repeat(40_000) }], result: '# Schedule\r\n' + 'x'.repeat(40_000) + '\r\nTraining: Monday\n' },
    { edits: [{ old: line, new: '   ' }], result: '# Schedule\r\n   \r\nTraining: Monday\n' },
  ])('proposes part of a line, added lines, a removed line, several places and a long or blank line', async ({ edits, result }) => {
    const h = harness({ edit: { ...scheduleEdit, edits } });
    const proposal = await h.propose();
    if (proposal.kind !== 'edit') throw new Error(JSON.stringify(proposal));
    expect(applyReviewChangesV1(text, proposal.changes)).toBe(result);
  });

  it.each([
    { text: text + line + '\n', edits: scheduleEdit.edits },
    { text, edits: [{ old: 'Review: Friday', new: 'Review: Thursday' }] },
    { text, edits: [{ old: line, new: line }] },
    { text, edits: [{ old: '', new: 'Review: Thursday' }] },
    { text, edits: [{ old: '# Schedule\r\n' + line, new: 'a' }, { old: line + '\r\nTraining', new: 'b' }] },
    { text, edits: [] },
  ])('stops for a repeated, missing, unchanged, empty or overlapping edit', async ({ text, edits }) => {
    const h = harness({ edit: { ...scheduleEdit, edits } });
    await expect(proposeDocumentChangeV1(h.options, { ...h.input, text })).resolves.toMatchObject({ kind: 'stopped' });
    expect(JSON.parse(h.rows()[0]!.body_json)).toMatchObject({ trigger: 'document_update', outcome: 'not_found' });
  });

  it('stops if the writer cites something outside the exact input or abstains', async () => {
    const unknown = harness({ edit: { ...scheduleEdit, evidence: ['E1', 'E17'] } });
    await expect(unknown.propose()).resolves.toMatchObject({ kind: 'stopped' });
    expect(unknown.generate).toHaveBeenCalledTimes(3);

    const conflicted = harness({ edit: { kind: 'stopped', edits: [], evidence: [] } });
    conflicted.input.note = 'Move the review to Thursday. Move the review to Friday.';
    await expect(conflicted.propose()).resolves.toMatchObject({ kind: 'stopped' });
    expect(conflicted.generate).toHaveBeenCalledTimes(2);
  });

  it('accepts a planner abstention and skips the writer', async () => {
    const h = harness({ plan: { ...research(), parts: [{ question: 'Conflicting instructions', needs: [], notes: '' }] } });
    h.input.note = 'Move the review to Thursday. Move the review to Friday.';
    await expect(h.propose()).resolves.toMatchObject({ kind: 'stopped', message: 'No clear change was found. Say what should change and where.' });
    expect(h.generate).toHaveBeenCalledOnce();
  });

  it.each(['search', 'open', 'list'])('refuses a %s action in the planner and skips the writer', async tool => {
    const h = harness({ plan: { ...research(), actions: [{ tool, args: { query: 'other files', id: 'E2', source: 'documents' } }] } });
    await expect(h.propose()).resolves.toMatchObject({ kind: 'stopped' });
    expect(h.generate).toHaveBeenCalledTimes(2);
    expect(h.generate.mock.calls.every(([input]) => input.system_prompt.startsWith('Research the task'))).toBe(true);
    expect(JSON.parse(h.rows()[0]!.body_json)).toMatchObject({ citation_count: 0, outcome: 'not_found' });
  });

  it('stops before inference when a complete input is missing or cannot fit the model', async () => {
    const h = harness();
    await expect(proposeDocumentChangeV1(h.options, { ...h.input, note: '' })).resolves.toMatchObject({ kind: 'stopped' });
    await expect(proposeDocumentChangeV1({ ...h.options, generation: { ...generation, context_tokens: 10_000 } },
      { ...h.input, text: 'x'.repeat(4_000) })).resolves.toMatchObject({ kind: 'stopped' });
    expect(h.generate).not.toHaveBeenCalled();
    expect(JSON.parse(h.rows()[0]!.body_json)).toMatchObject({ trigger: 'document_update', model_calls: 0, outcome: 'not_found' });
  });

  it.each(['starting read', 'before writer', 'after audit'])('suppresses the proposal if access changes at %s', async stage => {
    let stale = false;
    const revoke = () => { stale = true; };
    const h = harness({ ...(stage === 'before writer' ? { afterResearch: revoke } : {}), ...(stage === 'after audit' ? { afterAudit: revoke } : {}) });
    let checks = 0;
    h.input.recheck.mockImplementation(() => {
      checks += 1;
      if (stale || (stage === 'starting read' && checks > 1)) throw new AuthorityOperationError('conflict', 'The document changed');
    });
    await expect(h.propose()).rejects.toMatchObject({ code: 'conflict' });
    expect(h.generate).toHaveBeenCalledTimes(stage === 'starting read' ? 0 : stage === 'before writer' ? 1 : 2);
    expect(h.rows()).toHaveLength(stage === 'after audit' ? 1 : 0);
  });

  it.each(['missing', 'adjacent', 'different text', 'truncated', 'duplicate'])('refuses %s starting evidence before a model call', async fault => {
    const fixture = (kind: 'note' | 'document_passage', text: string): EvidenceDeskItemV2 => {
      const receipt = canonicalSha256({ kind, text });
      return { id: kind, kind, text, label: kind, visibility: 'only_me', receipt_sha256: receipt, citation: {
        kind: 'source_revision', source_id: `source:${receipt.slice(7)}`, revision_id: kind, source_sha256: sha256Digest(text),
        representation_sha256: receipt, anchor_sha256: receipt, ...(kind === 'note' ? {} : { document_id }),
      } };
    };
    const request = fixture('note', note);
    const document = fixture('document_passage', text);
    const changed = { ...document, text: 'Training: Monday', citation: { ...document.citation, anchor_sha256: canonicalSha256('adjacent') } } as EvidenceDeskItemV2;
    const items = new Map([[canonicalSha256(request.citation), [request]], [canonicalSha256(document.citation),
      fault === 'missing' ? [] : fault === 'adjacent' ? [changed] : fault === 'different text' ? [{ ...document, text: 'Training: Monday' }] :
      fault === 'duplicate' ? [document, document] : [document]]]);
    const denied = async () => { throw new Error('Unexpected desk access'); };
    const desk: EvidenceDeskPortV2 = {
      scope: { kind: 'global' }, search: denied, list: denied, open: denied, revalidate: async () => ({ checked_at: new Date().toISOString() }),
      openCitation: async ({ citation }) => ({ items: items.get(canonicalSha256(citation)) ?? [],
        truncated: fault === 'truncated' && canonicalSha256(citation) === canonicalSha256(document.citation), receipt_digests: [] }),
    };
    const generate = vi.fn();
    const runner = createAgenticResearchV1({ desk, model: { generate }, generation, audit: { append: vi.fn() } });
    const definition = DOCUMENT_UPDATE_TRIGGER_V1;
    const event = definition.parseEvent({ note: request.citation, document: document.citation });
    await expect(runner.renderWithResearch({
      trigger: definition.name, brief: definition.brief(event, desk.scope), trigger_input: event, renderer: definition.renderer!,
    })).rejects.toMatchObject({ code: 'not_found' });
    expect(generate).not.toHaveBeenCalled();
  });
});
