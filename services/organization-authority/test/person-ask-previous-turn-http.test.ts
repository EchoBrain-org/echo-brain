import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PERSON_ANSWER_PATH_V7, createPersonAskProgressDecoderV3, type PersonAnswerPreviousV1,
} from '@echo-brain/organization-api';
import type { StructuredGenerationInput, StructuredGenerationPort } from '@echo-brain/organization-authority-kernel/answer-composition/structured-generation-v1';
import { SqlitePersonImportedMeetingsV1 } from '../src/adapters/persistence/sqlite/person-imported-meetings-v1.js';
import { SqlitePersonOriginalContextRetrievalV1 } from '../src/adapters/persistence/sqlite/person-original-context-retrieval-v1.js';
import { askClient, auditBodies, closeAskServers, decodeAll, fromOpened, myOpenTasksPlanner, streamedAnswer, ticket, v7 } from './fixtures/ask-over-http.js';
import { sentFixture } from './fixtures/open-items.js';

/**
 * The asker's previous turn over HTTP (ADR-0047): `POST /v7/person/ask` takes
 * it, plain and streamed, and hands it to the V8 Ask, which resolves a
 * follow-up before research or asks which one, audited as `clarify`.
 */

afterEach(closeAskServers);

const PREVIOUS: PersonAnswerPreviousV1 = {
  purpose: 'follow_up', question: 'What is blocking the launch?', asked_at: '2026-10-24T17:05:00.000Z',
  statements: [{ text: 'ECHO-12 blocks the launch: the checklist is not done.', citation_indexes: [0] }], citations: [ticket],
};
const QUESTION = 'what are the details on that ticket?';
const RESOLVED = 'What are the details on ECHO-12?';
const CHOICES = [{ label: 'ECHO-12', question: RESOLVED }, { label: 'ECHO-14', question: 'What are the details on ECHO-14?' }];

/** The resolver's replies in order, a resolver call known by its schema's `resolution`; every other call goes to `inner`. */
function withResolver(replies: unknown[], inner: StructuredGenerationPort) {
  const resolver: StructuredGenerationInput[] = [];
  const model: StructuredGenerationPort = { async generate(input) {
    if ((input.schema.properties as Readonly<Record<string, unknown>>).resolution === undefined) return inner.generate(input);
    resolver.push(input);
    return replies.shift();
  } };
  return { model, resolver };
}
const ask =askClient({ path: PERSON_ANSWER_PATH_V7, question: QUESTION });
const body = (previous: unknown = PREVIOUS, question = QUESTION) => ({ schema_version: 3, question, previous });

describe('the previous turn on /v7 (ADR-0047)', () => {
  it('reopens a saved imported-note citation for a follow-up after its display label changes', async () => {
    const f = await sentFixture();
    const originals = new SqlitePersonOriginalContextRetrievalV1(f.db, f.openItemsOptions.sessions, f.person.organization_id);
    const saved = originals.deskSearch({ access_token: 'ari', scope: { kind: 'global' }, kinds: ['imported_meeting'] }).items[0]!;
    const previous = { purpose: 'follow_up', question: 'What did the pilot notes say?', asked_at: PREVIOUS.asked_at,
      statements: [{ text: 'The pilot notes discuss the rollout.', citation_indexes: [0] }],
      citations: [{ citation: saved.citation, kind: 'imported_meeting', label: saved.label.replace('Imported meeting:', 'Imported meeting (unapproved):'), visibility: saved.visibility, ref: saved.ref }] };
    const rows = SqlitePersonImportedMeetingsV1.prototype.rows;
    const label = vi.spyOn(SqlitePersonImportedMeetingsV1.prototype, 'rows').mockImplementation(function (this: SqlitePersonImportedMeetingsV1, ...args) {
      return rows.apply(this, args).map(row => ({ ...row, title: `Meeting source: ${row.title}` }));
    });
    try {
      const research = fromOpened('The imported notes discuss the pilot rollout.');
      const resolved = 'What are the details in the pilot notes?';
      const { model } = withResolver([{ resolution: 'resolved', question: resolved, about: [1] }], research);
      const answer = await streamedAnswer(await ask(await v7(f, model), { token: 'ari', body: body(previous, 'what are the details?') }));
      expect(answer.outcome).toBe('answered');
      expect(research.steps[0]).toMatchObject({ opened: [expect.objectContaining({ kind: 'imported_meeting', provenance: { kind: 'source_revision' } })] });
      expect(JSON.parse(research.writer[0]!.user_prompt)).toMatchObject({ evidence: [expect.objectContaining({ kind: 'imported_meeting', provenance: { kind: 'source_revision' } })] });
      expect(research.writer[0]!.system_prompt).toContain('Imported meeting notes (kind "imported_meeting", provenance.kind "source_revision")');
      expect(answer.citations).toEqual([expect.objectContaining({ citation: expect.objectContaining(saved.citation), label: `Meeting source: ${saved.label}` })]);
    } finally { label.mockRestore(); }
  });

  it('resolves a follow-up before research, starts from the ticket it points to, and names the question it answered', async () => {
    const f = await sentFixture();
    const research = fromOpened();
    const { model, resolver } = withResolver([{ resolution: 'resolved', question: RESOLVED, about: [1] }], research);
    const answer = await streamedAnswer(await ask(await v7(f, model), { body: body() }));
    expect(answer).toMatchObject({ outcome: 'answered', question: RESOLVED, parts: [{ question: RESOLVED }] });
    expect(resolver).toHaveLength(1);
    // The ticket was opened through the asker's own Jira connection before research's first step, which saw the full question.
    expect(f.openCitation.mock.calls.filter(([name]) => name === 'mina')).toEqual([['mina', ticket.citation]]);
    expect(research.steps[0]).toMatchObject({ question: RESOLVED, opened: [expect.objectContaining({ id: 'E1' })] });
    const [audit] = auditBodies(f, 'echo-person-agentic-ask-audit-v1');
    expect(audit).toMatchObject({ outcome: 'answered', model_calls: 3, generations: [{ role: 'answer' }, { role: 'step' }, { role: 'answer' }] });
  });

  it('streams a follow-up that asks which one, and audits it as clarify, with no read', async () => {
    const f = await sentFixture();
    const { model } = withResolver([{ resolution: 'clarify', choices: CHOICES }], { generate: async () => { throw new Error('no research expected'); } });
    const response = await ask(await v7(f, model), { body: body() });
    const events = decodeAll(createPersonAskProgressDecoderV3(), await response.text());
    expect(events.map(event => event.type)).toEqual(['stage', 'answer']);
    const terminal = events.at(-1)!;
    if (terminal.type !== 'answer') throw new Error('expected the answer event');
    expect(terminal.response).toEqual({ schema_version: 8, kind: 'echo-clean-person-answer-v8', scope: { kind: 'global' }, outcome: 'clarify', citations: [], parts: [], question: QUESTION, choices: CHOICES });
    expect(terminal.receipt).toMatchObject({ looked_through: 0, rows: [] });
    // The fixture's own setup opened items as Ari; the asker opened nothing.
    expect(f.openCitation.mock.calls.filter(([name]) => name === 'mina')).toEqual([]);
    expect(auditBodies(f, 'echo-person-agentic-ask-audit-v1')).toEqual([expect.objectContaining({ outcome: 'clarify', rounds: 0, model_calls: 1, citation_count: 0, receipt_digests: [] })]);
  });

  it('answers a question that stands alone as asked, naming it, and never resolves an Ask without the previous turn', async () => {
    const f = await sentFixture();
    const tasks = myOpenTasksPlanner();
    const { model, resolver } = withResolver([{ resolution: 'same' }], tasks.model);
    const base = await v7(f, model);
    const followed = await streamedAnswer(await ask(base, { body: body(PREVIOUS, 'What are my open tasks?') }));
    expect(followed).toMatchObject({ outcome: 'answered', question: 'What are my open tasks?' });
    tasks.reset();
    const plain = await streamedAnswer(await ask(base, { body: { schema_version: 3, question: 'What are my open tasks?' } }));
    expect(plain).not.toHaveProperty('question');
    expect(plain.parts).toEqual(followed.parts);
    expect(resolver).toHaveLength(1);
  });
});
