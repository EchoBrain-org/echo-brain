import { canonicalSha256, sha256Digest } from '@echo-brain/federation-protocol';
import { validatePersonAnswerResponseV8 } from '@echo-brain/organization-api';
import { describe, expect, it, vi } from 'vitest';
import { createAgenticAskV5 } from '../../src/answer-composition/agentic-ask-v1.js';
import type { StructuredGenerationInput } from '../../src/answer-composition/structured-generation-v1.js';
import type { EvidenceDeskItemV2, EvidenceDeskPortV2, EvidenceDeskResultV2 } from '../../src/shared/evidence-desk-v2.js';
import { writerReply } from './fixtures/agentic-scenarios.js';

const checked = { checked_at: '2026-10-05T00:00:00.000Z' };
const text = 'The approved launch plan says EVT begins Tuesday.';
const citation = (body: string) => ({ kind: 'page' as const, tool_id: 'knowledge', external_scope_id: 'site-one', page_id: 'page-one', section_id: 's1', version: '17', permalink: 'https://knowledge.example.test/wiki/pages/viewpage.action?pageId=1', text_sha256: sha256Digest(body) });
const inventory: EvidenceDeskItemV2 = Object.freeze({ id: 'opaque-page-section', kind: 'page', label: 'Launch plan, section 1', visibility: 'only_me', receipt_sha256: canonicalSha256('page-inventory'), citation: citation('') });
const opened: EvidenceDeskItemV2 = Object.freeze({ ...inventory, text, receipt_sha256: canonicalSha256('page-open'), citation: citation(text) });
const pageResult = (item: EvidenceDeskItemV2): EvidenceDeskResultV2 => ({ items: [item], truncated: false, receipt_digests: [item.receipt_sha256] });
const fixtureGeneration = { generation_adapter_id: 'fixture', planner_model: 'fixture', answer_model: 'fixture', timeout_ms: 30_000, context_tokens: 32_768, max_output_tokens: 8_000 };

describe('Agentic Ask live pages', () => {
  it('discovers metadata then opens a request-owned page section and emits a V8 answer', async () => {
    const desk: EvidenceDeskPortV2 = {
      scope: { kind: 'global' },
      live_sources: [{ source_id: 'page', kind: 'page', selector: 'pages', description: 'Live knowledge pages.', metadata_only_list: true, tool_id: 'knowledge' }],
      search: vi.fn(async () => pageResult(inventory)),
      list: vi.fn(async () => pageResult(inventory)),
      open: vi.fn(async input => { expect(input.item).toBe(inventory.id); return pageResult(opened); }),
      revalidate: vi.fn(async () => checked),
    };
    const replies = [
      { parts: [{ question: 'When does EVT start?', notes: '', needs: [{ need: 'EVT date', status: 'open', evidence: [] }] }], actions: [{ tool: 'search', args: { source: 'pages', query: 'EVT start' } }] },
      { parts: [{ question: 'When does EVT start?', notes: '', needs: [{ need: 'EVT date', status: 'open', evidence: [] }] }], actions: [{ tool: 'open', args: { id: 'E1' } }] },
      { parts: [{ question: 'When does EVT start?', notes: '', needs: [{ need: 'EVT date', status: 'found', evidence: ['E1'] }] }], actions: [{ tool: 'finish', args: {} }] },
      writerReply([{ text: 'EVT begins Tuesday.', evidence: ['E1'] }]),
    ];
    const prompts: string[] = [];
    const answer = await createAgenticAskV5({ desk, model: { generate: async input => { prompts.push(input.user_prompt); return replies.shift()!; } }, audit: { append: () => undefined }, generation: fixtureGeneration }).answer({ question: 'When does EVT start?' });
    expect(validatePersonAnswerResponseV8(answer)).toMatchObject({ schema_version: 8, outcome: 'answered', citations: [{ citation: opened.citation, kind: 'page' }] });
    expect(desk.search).toHaveBeenCalledWith(expect.objectContaining({ query: 'EVT start', kinds: ['page'] }));
    expect(desk.open).toHaveBeenCalledTimes(1);
    expect(JSON.parse(prompts[0]!).source_catalog).toEqual(expect.arrayContaining([expect.objectContaining({ source: 'pages', tool_id: 'knowledge', metadata_only_list: true })]));
  });

  it('keeps generic metadata returned beside an open so a bounded reader can continue', async () => {
    const continuationCitation = (section: string, body: string) => ({ kind: 'page' as const, tool_id: 'knowledge', external_scope_id: 'site-one', page_id: 'long-plan', section_id: section, version: '17', permalink: 'https://knowledge.example.test/wiki/pages/viewpage.action?pageId=2', text_sha256: sha256Digest(body) });
    const start: EvidenceDeskItemV2 = Object.freeze({ id: 'start', kind: 'page', label: 'Long launch plan', visibility: 'team', receipt_sha256: canonicalSha256('start'), citation: continuationCitation('inventory', '') });
    const first: EvidenceDeskItemV2 = Object.freeze({ id: 'body-1', kind: 'page', label: 'Long launch plan', text: 'The opening section establishes the program.', visibility: 'team', receipt_sha256: canonicalSha256('body-1'), citation: continuationCitation('s1', 'The opening section establishes the program.') });
    const next: EvidenceDeskItemV2 = Object.freeze({ id: 'continue-1', kind: 'page', label: 'Continue Long launch plan', visibility: 'team', receipt_sha256: canonicalSha256('continue-1'), citation: continuationCitation('continue:1', '') });
    const secondText = 'The later section says EVT begins Tuesday.';
    const second: EvidenceDeskItemV2 = Object.freeze({ id: 'body-2', kind: 'page', label: 'Long launch plan', text: secondText, visibility: 'team', receipt_sha256: canonicalSha256('body-2'), citation: continuationCitation('s2', secondText) });
    const desk: EvidenceDeskPortV2 = {
      scope: { kind: 'global' },
      live_sources: [{ source_id: 'page', kind: 'page', selector: 'pages', description: 'Live knowledge pages.', metadata_only_list: true, tool_id: 'knowledge' }],
      search: vi.fn(async () => pageResult(start)),
      list: vi.fn(async () => pageResult(start)),
      open: vi.fn(async input => input.item === start.id
        ? ({ items: [first, next], truncated: false, receipt_digests: [first.receipt_sha256, next.receipt_sha256] })
        : input.item === next.id
          ? pageResult(second)
          : (() => { throw new Error('unexpected request-owned handle'); })()),
      revalidate: vi.fn(async () => checked),
    };
    const replies = [
      { parts: [{ question: 'When does EVT start?', notes: '', needs: [{ need: 'EVT date', status: 'open', evidence: [] }] }], actions: [{ tool: 'list', args: { source: 'pages' } }] },
      { parts: [{ question: 'When does EVT start?', notes: '', needs: [{ need: 'EVT date', status: 'open', evidence: [] }] }], actions: [{ tool: 'open', args: { id: 'E1' } }] },
      { parts: [{ question: 'When does EVT start?', notes: '', needs: [{ need: 'EVT date', status: 'open', evidence: [] }] }], actions: [{ tool: 'open', args: { id: 'E3' } }] },
      { parts: [{ question: 'When does EVT start?', notes: '', needs: [{ need: 'EVT date', status: 'found', evidence: ['E4'] }] }], actions: [{ tool: 'finish', args: {} }] },
      writerReply([{ text: 'EVT begins Tuesday.', evidence: ['E4'] }]),
    ];
    const prompts: string[] = [];
    const answer = await createAgenticAskV5({ desk, model: { generate: async input => { prompts.push(input.user_prompt); return replies.shift()!; } }, audit: { append: () => undefined }, generation: fixtureGeneration }).answer({ question: 'When does EVT start?' });
    expect(answer).toMatchObject({ outcome: 'answered', citations: [{ citation: second.citation }] });
    expect(desk.list).toHaveBeenCalledWith(expect.objectContaining({ source: 'page' }));
    expect(desk.open).toHaveBeenNthCalledWith(1, expect.objectContaining({ item: start.id }));
    expect(desk.open).toHaveBeenNthCalledWith(2, expect.objectContaining({ item: next.id }));
    const afterFirstOpen = JSON.parse(prompts[2]!);
    expect(afterFirstOpen.last_results.at(-1)).toMatchObject({ tool: 'open', opened: ['E2'], results: ['E3'] });
    expect(afterFirstOpen.seen).toContainEqual(expect.objectContaining({ id: 'E3', title: next.label }));
  });
});


it('plans two registered page providers without a provider-specific selector or routing branch, and takes a source id for its selector', async () => {
  const descriptors = [
    { source_id: 'knowledge-a', selector: 'handbook', kind: 'page' as const, description: 'Company handbook pages.', metadata_only_list: true },
    { source_id: 'knowledge-b', selector: 'runbooks', kind: 'page' as const, description: 'Operational runbook pages.', metadata_only_list: true },
  ];
  const items = descriptors.map((descriptor, index): EvidenceDeskItemV2 => ({ ...inventory, id: descriptor.source_id, source_id: descriptor.source_id, label: descriptor.description,
    citation: { ...citation(''), tool_id: descriptor.source_id, page_id: `page-${index}` },
  }));
  const desk: EvidenceDeskPortV2 = {
    scope: { kind: 'global' }, live_sources: descriptors,
    list: vi.fn(async input => input.cursor === undefined ? { ...pageResult(items[0]!), next_cursor: 'page-2' } : { items: [], truncated: false, receipt_digests: [] }),
    search: vi.fn(async input => { expect(input.source).toBe('knowledge-b'); expect(input.kinds).toEqual(['page']); return pageResult(items[1]!); }),
    open: vi.fn(async input => { const item = items.find(value => value.id === input.item)!; if (item.citation.kind !== 'page') throw new Error('Expected a page fixture'); return pageResult({ ...item, text, citation: { ...item.citation, text_sha256: sha256Digest(text) } }); }),
    revalidate: vi.fn(async () => checked),
  };
  const part = (status: 'open' | 'found') => [{ question: 'Compare the two plans.', notes: '', needs: [{ need: 'Both plans', status, evidence: status === 'found' ? ['E1', 'E2'] : [] }] }];
  const replies = [
    { parts: part('open'), actions: [{ tool: 'list', args: { source: 'handbook' } }, { tool: 'list', args: { source: 'knowledge-a' } }, { tool: 'search', args: { source: 'runbooks', query: 'launch plan' } }] },
    { parts: part('open'), actions: [{ tool: 'open', args: { id: 'E1' } }, { tool: 'open', args: { id: 'E2' } }] },
    { parts: part('found'), actions: [{ tool: 'finish', args: {} }] },
    writerReply([{ text: 'Both plans say EVT begins Tuesday.', evidence: ['E1', 'E2'] }]),
  ];
  const prompts: StructuredGenerationInput[] = [];
  const answer = await createAgenticAskV5({ desk, model: { generate: async input => { prompts.push(input); return replies.shift()!; } }, audit: { append: () => undefined }, generation: fixtureGeneration }).answer({ question: 'Compare the two plans.' });
  expect(answer).toMatchObject({ schema_version: 8, outcome: 'answered' });
  expect(answer.citations.map(value => value.citation.kind === 'page' ? value.citation.tool_id : undefined)).toEqual(['knowledge-a', 'knowledge-b']);
  expect(JSON.parse(prompts[0]!.user_prompt).source_catalog.map((value: { source: string }) => value.source)).toEqual(['meetings', 'documents', 'handbook', 'runbooks']);
  expect(vi.mocked(desk.list).mock.calls.map(([input]) => [input.source, input.cursor])).toEqual([['knowledge-a', undefined], ['knowledge-a', 'page-2']]);
  expect(desk.search).toHaveBeenCalledOnce(); expect(desk.open).toHaveBeenCalledTimes(2);
});
