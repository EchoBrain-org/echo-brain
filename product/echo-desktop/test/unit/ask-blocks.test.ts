import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Answer, ArrangedBlock, TimelineTurn } from '../../src/shared/protocol.js';
import { MAX_COPY_CHARACTERS } from '../../src/shared/protocol.js';
import { blocksAnswer } from '../fixtures/authority.js';
import { answerView } from '../../src/host/views.js';
import { Folder, KindMark, OnePerson, Ticket } from '../../src/renderer/screens/icons.js';
import {
  ACCOUNT, asking as askingWith, byClass, byTestId, byType, classes, click, elements, fail, fileOf, flush, Held, ok, paneTurn, plainHooks, project, render, rpcFor,
  startStore, storeLifecycle, text, timelineFiles, type Handler, type Node,
} from './harness.js';
import { askLine } from './ask-line.js';

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../../src/renderer/api.js', () => ({ rpc, dropFile: vi.fn() }));
vi.mock('preact/hooks', original => plainHooks(original));

const GLOBAL = { kind: 'global' } as const;
const QUESTION = 'Can THERM start PVT?';
const therm = (): Answer => answerView(askLine(blocksAnswer(QUESTION, GLOBAL)), GLOBAL);
function pagesAnswer(count: number): Answer {
  const citations = Array.from({ length: count }, (_, at) => ({ kind: 'page', label: `Page ${at + 1}`, visibility: 'team', citation: {
    kind: 'page', tool_id: 'confluence', external_scope_id: '22222222-3333-4444-8555-666666666666', page_id: String(41_000 + at), section_id: 'summary', version: '1',
    permalink: `https://example.atlassian.net/wiki/pages/viewpage.action?pageId=${41_000 + at}`, text_sha256: `sha256:${'0'.repeat(64)}` } }));
  const statements = citations.map((_, at) => ({ text: `Page ${at + 1} applies.`, citation_indexes: [at], private: false }));
  return answerView(askLine({ schema_version: 8, kind: 'echo-clean-person-answer-v8', scope: GLOBAL, outcome: 'answered', citations, parts: [{
    question: QUESTION, status: 'answered', statements,
    blocks: [{ kind: 'answer', statements: [0] }, { kind: 'points', ordered: false, statements: statements.slice(1).map((_, at) => at + 1) }],
  }] }), GLOBAL);
}
const changed = (change: (blocks: ArrangedBlock[]) => ArrangedBlock[], answer = therm()): Answer =>
  ({ ...answer, parts: [{ ...answer.parts[0]!, blocks: change([...answer.parts[0]!.blocks!]) }] });
const NOW = new Date(2026, 10, 2, 12);

let held: Held;
let checked: Handler | null;
// The fixture's days are this year's.
storeLifecycle(NOW);
beforeEach(() => {
  held = new Held();
  checked = null;
  rpc.mockReset();
  rpc.mockImplementation(rpcFor(held, {
    'clipboard.writeText': () => ok(null),
    'ask.check': params => (checked ? checked(params) : { ok: false, failure: { code: 'not_supported', retryable: false } }),
  }, () => ({ active: [], archived: [] })));
});

async function answered(answer: Answer) {
  const { store, release, thread } = await askingWith(rpc, held, QUESTION);
  release(ok(answer));
  await flush();
  return { store, thread };
}

const shownAnswer = async (answer: Answer) => byTestId((await answered(answer)).thread(), 'answer').at(-1)!;

/** Six turns of 500 pages each, oldest first: more sources than one check request's 1 MiB body holds. */
function sixTurns(): TimelineTurn[] {
  return Array.from({ length: 6 }, (_, at) => kept(String(at + 1), pagesAnswer(500), 6 - at, at === 5 ? QUESTION : `Which pages applied ${at}?`));
}

function kept(id: string, answer: Answer, days = 1, question = QUESTION): TimelineTurn {
  const turn = `00000000-0000-4000-8000-${id.padStart(12, '0')}`;
  return { id: turn, asked_at: new Date(NOW.getTime() - days * 24 * 60 * 60_000).toISOString(), text: question,
    question, scope: GLOBAL, answer, authored: true, typed: question, follows: null, thread: turn, carried: [] };
}

const finding = (states: Readonly<Record<string, string>>): Handler => params => ok({ items: (params.items as { citation: Record<string, unknown> }[]).map(({ citation }) =>
  ({ state: states[String(citation.page_id ?? citation.ticket_id)] ?? 'same' })) });

async function reopenedWith(check: Handler, ...turns: TimelineTurn[]) {
  timelineFiles.set(fileOf(ACCOUNT), turns.map(turn => ({ ...turn, thread: turns[0]!.id })));
  checked = check;
  const store = await startStore();
  store.pickSuggestion({ question: QUESTION, turn: turns.at(-1)!.id });
  await flush();
  const screens = await import('../../src/renderer/screens/ask.js');
  return { store, thread: () => render(screens.AskView({ state: store.getState() })) };
}

const reopened = (states: Readonly<Record<string, string>>, ...turns: TimelineTurn[]) => reopenedWith(finding(states), ...turns);

/** What a part's blocks show, in order: each block's title, then the block, as its element and first class. */
const drawn = (layout: Node | undefined) => ([layout!.props.children].flat(6) as unknown[])
  .filter((node): node is Node => typeof node === 'object' && node !== null && 'props' in node).map(node => `${String(node.type)}.${classes(node)[0]}`);
const words = (node: Node) => text(byTestId(node, 'statement-text'));
const shape = (tree: unknown) => elements(tree).map(node => `${String(node.type)}:${String(node.props.d ?? node.props.r ?? '')}`).join(' ');
const iconOf = (card: Node | undefined) => shape(byClass(card, 'answer-card-icon')[0]!.props.children);

describe('an arranged part reads as its blocks', () => {
  it('draws each block in the writer\'s order under its title: the answer, a table, a timeline, a card, numbered steps, text and a quote', async () => {
    const { thread } = await answered(therm());
    const answer = byTestId(thread(), 'answer')[0]!;
    const [lead, rest] = byClass(answer, 'msg');
    expect(words(lead!)).toBe('Yes, PVT can start: the 72-hour soak passed on Oct 23.');
    expect(text(rest)).not.toContain('Yes, PVT can start');
    const [layout] = byClass(rest, 'answer-layout');
    expect(drawn(layout)).toEqual(['div.answer-table', 'h3.answer-heading', 'ol.answer-timeline', 'div.answer-card', 'h3.answer-heading',
      'ol.answer-bullets', 'h3.answer-heading', 'p.answer-paragraph', 'figure.answer-quote']);
    expect(byType(layout, 'h3').map(text)).toEqual(['Soak test', 'Before PVT', 'Open risk']);
    expect(byClass(layout, 'answer-paragraph').map(node => words(node))).toEqual(['Sensor self-heating is still unexplained, so the soak report keeps it on the PVT watch list.']);
    // Every other sentence is one item: two events, two facts, two steps, the text and the quote; the list statement is its table's rows.
    expect(byTestId(layout, 'statement')).toHaveLength(8);
    expect(byTestId(layout, 'answer-row')).toHaveLength(2);
  });

  it('shows no title over the paragraph right after the answer, and keeps every other block\'s', async () => {
    const shown = await shownAnswer(changed(blocks => [blocks[0]!, blocks[5]!, ...blocks.slice(1, 5), blocks[6]!]));
    const [layout] = byClass(shown, 'answer-layout');
    expect(drawn(layout).slice(0, 2)).toEqual(['p.answer-paragraph', 'div.answer-table']);
    expect(byType(layout, 'h3').map(text)).toEqual(['Soak test', 'Before PVT']);
    expect(text(shown)).not.toContain('Open risk');
  });

  it('highlights the claims and table row supported by a selected inline source, without citation controls', async () => {
    const { store, thread } = await answered(therm());
    const items = () => byTestId(thread(), 'statement');
    expect(byTestId(thread(), 'citation')).toHaveLength(0);
    click(byTestId(thread(), 'sources-toggle')[0]);
    const rows = () => byTestId(thread(), 'source-row');
    click(rows()[3]);
    expect(store.getState().sources).toMatchObject({ open: 3 });
    expect(byClass(thread(), 'answer-fact').map(node => classes(node).includes('on'))).toEqual([true, true]);
    expect(items().filter(node => classes(node).includes('on'))).toHaveLength(2);
    expect(byTestId(thread(), 'source-detail')).toHaveLength(1);
    click(rows()[5]);
    expect(store.getState().sources).toMatchObject({ open: 5 });
    expect(byTestId(thread(), 'answer-row').map(row => classes(row).includes('on'))).toEqual([false, true]);
    expect(items().filter(node => classes(node).includes('on'))).toHaveLength(0);
    click(byTestId(thread(), 'source-close')[0]);
    expect(byTestId(thread(), 'source-detail')).toHaveLength(0);
    expect(rows()).toHaveLength(6);
  });

  it('numbers points as steps when their order matters, and bullets them when it does not', async () => {
    const { thread } = await answered(therm());
    const [steps] = byClass(thread(), 'answer-steps');
    expect(steps!.type).toBe('ol');
    expect(classes(steps)).toEqual(['answer-bullets', 'answer-steps', 'selectable']);
    expect(byType(steps, 'li').map(node => words(node))).toEqual(['Freeze the firmware at 1.4.2.', 'Ship the build to the line.']);
    const unordered = changed(blocks => blocks.map(block => block.kind === 'points' ? { ...block, ordered: false } : block));
    const shown = await shownAnswer(unordered);
    expect(byClass(shown, 'answer-steps')).toEqual([]);
    expect(byClass(shown, 'answer-bullets').map(node => [node.type, byType(node, 'li').length])).toEqual([['ul', 2]]);
  });

  it('shows each event\'s day as a person reads it, in a <time> of its date, then what happened and who', async () => {
    const { thread } = await answered(therm());
    const [timeline] = byClass(thread(), 'answer-timeline');
    const events = byType(timeline, 'li');
    expect(events.map(node => text(byType(node, 'time')))).toEqual(['Oct 20', 'Oct 23']);
    expect(events.map(node => byType(node, 'time')[0]!.props.dateTime)).toEqual(['2026-10-20', '2026-10-23']);
    expect(events.map(node => words(node))).toEqual(['Approved the soak plan.', 'The 72-hour soak passed.']);
    expect(events.map(node => text(byClass(node, 'event-who')))).toEqual(['Noor Haddad', 'Noor Haddad']);
    const earlier = changed(blocks => blocks.map(block => block.kind !== 'timeline' ? block
      : { ...block, events: [{ date: '2025-12-30', text: 'Wrote the soak plan.' }, block.events[1]!] }));
    const [other] = byClass(await shownAnswer(earlier), 'answer-timeline');
    expect(byType(other, 'time').map(text)).toEqual(['Dec 30, 2025', 'Oct 23']);
    expect(byType(other, 'li').map(node => byClass(node, 'event-who').length)).toEqual([0, 1]);
  });

  it('heads a card with its kind\'s icon, its kind and its title, and shows its facts as label and value rows', async () => {
    const { thread } = await answered(therm());
    const [card] = byClass(thread(), 'answer-card');
    expect(card!.props).toMatchObject({ role: 'group', 'aria-label': 'Ticket THERM-48' });
    expect(text(byClass(card, 'answer-card-kind'))).toBe('Ticket');
    expect(text(byClass(card, 'answer-card-title'))).toBe('THERM-48');
    expect(iconOf(card)).toBe(shape(render(Ticket())));
    const facts = byClass(card, 'answer-fact');
    expect(facts.map(node => text(byType(node, 'dt')))).toEqual(['Status', 'Owner']);
    expect(facts.map(node => words(node))).toEqual(['In review', 'Tomas Okafor']);
    expect(byType(thread(), 'h3').map(text)).not.toContain('THERM-48');
    for (const [entity, word, icon] of [['person', 'Person', OnePerson()], ['project', 'Project', Folder()], ['decision', 'Decision', KindMark({ kind: 'approve' })]] as const) {
      const other = changed(blocks => blocks.map(block => block.kind === 'card' ? { ...block, entity } : block));
      const [drawnCard] = byClass(await shownAnswer(other), 'answer-card');
      expect(text(byClass(drawnCard, 'answer-card-kind'))).toBe(word);
      expect(iconOf(drawnCard)).toBe(shape(render(icon)));
    }
  });

  it('sets a quote apart with its source under it, and none when it names none', async () => {
    const { thread } = await answered(therm());
    const [quote] = byClass(thread(), 'answer-quote');
    expect(quote!.type).toBe('figure');
    expect(words(byType(quote, 'blockquote')[0]!)).toBe('Start PVT once the soak passes.');
    expect(byType(quote, 'figcaption').map(text)).toEqual(['Noor Haddad, Oct 23 review']);
    const unsourced = changed(blocks => blocks.map(block => block.kind === 'quote' ? { kind: 'quote', statements: block.statements, text: block.text } : block));
    const [other] = byClass(await shownAnswer(unsourced), 'answer-quote');
    expect(byType(other, 'figcaption')).toEqual([]);
  });

  it('widens a table of more than six columns in its own scroll box: the writer has no column cap (ADR-0051)', async () => {
    const columns = ['Item', 'Status', 'Owner', 'Due', 'Priority', 'Area', 'Build', 'Risk'];
    const wide = changed(blocks => blocks.map(block => block.kind !== 'table' ? block
      : { ...block, columns, rows: block.rows.map(row => ({ ...row, cells: columns.map((_, at) => row.cells[at] ?? `x${at}`) })) }));
    const [box] = byClass(byTestId((await answered(wide)).thread(), 'answer').at(-1), 'answer-table');
    expect(byType(box, 'table')[0]!.props.style).toEqual({ minWidth: '800px' });
    const [plain] = byClass(await shownAnswer(therm()), 'answer-table');
    expect(byType(plain, 'table')[0]!.props.style).toBeUndefined();
  });

  it('draws a table in its own box with a header cell per column, its title as the heading above it and its region\'s label, its caption only when it opens the answer', async () => {
    const { thread } = await answered(therm());
    const [box] = byClass(thread(), 'answer-table');
    expect(text(thread())).not.toContain('2 Jira tickets are open');
    expect(box!.props).toMatchObject({ role: 'region', tabIndex: 0, 'aria-label': '2 Jira tickets are open' });
    expect(byType(box, 'th').map(node => [text(node), node.props.scope])).toEqual([['Item', 'col'], ['Status', 'col'], ['Owner', 'col'], ['Due', 'col']]);
    const rows = byTestId(box, 'answer-row').map(row => byType(row, 'td'));
    expect(rows.map(row => text(byType(row[3], 'time')))).toEqual(['Nov 4', 'Oct 30']);
    const titled = changed(blocks => blocks.map(block => block.kind === 'table' ? { kind: 'table', title: 'Open tickets', statements: block.statements, columns: block.columns,
      rows: block.rows } : block));
    const later = await shownAnswer(titled);
    expect(drawn(byClass(later, 'answer-layout')[0]).slice(0, 2)).toEqual(['h3.answer-heading', 'div.answer-table']);
    expect(byType(later, 'h3')[0]!.props.children).toBe('Open tickets');
    expect(byClass(later, 'answer-table')[0]!.props['aria-label']).toBe('Open tickets');
    const base = therm();
    const [part] = base.parts;
    const table = part!.blocks![1]!;
    const opening: Answer = { ...base, parts: [{ ...part!, statements: [part!.statements[1]!], blocks: [{ ...table, statements: [0] } as ArrangedBlock] }] };
    const first = await shownAnswer(opening);
    expect(byClass(first, 'answer-lead').map(text)).toEqual(['2 Jira tickets are open']);
  });

  it('keeps each row free of numbered citations and shows dates as "Oct 14" in mono', async () => {
    const { thread } = await answered(therm());
    const cells = byTestId(thread(), 'answer-row').map(row => byType(row, 'td'));
    expect(byTestId(thread(), 'citation')).toHaveLength(0);
    expect(cells.map(row => text(row[0]).replace(/\d+$/u, ''))).toEqual(['THERM-52 · Thermal pad supplier', 'THERM-55 · Line fixture']);
    expect(elements(byTestId(thread(), 'answer')).filter(node => /only you/iu.test(String(node.props['aria-label'] ?? '')))).toEqual([]);
    const due = cells.map(row => row[3]!);
    expect(due.map(cell => text(byType(cell, 'time')))).toEqual(['Nov 4', 'Oct 30']);
    expect(due.map(cell => byType(cell, 'time')[0]!.props.dateTime)).toEqual(['2026-11-04', '2026-10-30']);
    expect(due.map(cell => classes(cell))).toEqual([['day'], ['day']]);
    expect(text(due[1])).toBe('Oct 30');
    expect(cells.map(row => [text(row[2]), classes(row[2])])).toEqual([['Tomas Okafor', ['short']], ['You', ['short']]]);
  });

  it('labels restricted rows of the answer and their source rows, without labelling live tickets', async () => {
    const base = therm();
    const [part] = base.parts;
    const mine: Answer['sources'][number] = { kind: 'record', label: 'My release review',
      record: { record_sha256: 'a'.repeat(64), policy_id: 'restricted-reviewer-person-v2' }, atom_id: 'b'.repeat(64), private: true };
    const note: Answer['sources'][number] = { kind: 'original', label: 'Private call notes', private: true,
      ref: { source_id: `source:${'c'.repeat(64)}`, revision_id: 'r1', source_sha256: `sha256:${'d'.repeat(64)}`,
        representation_sha256: `sha256:${'e'.repeat(64)}`, anchor_sha256: `sha256:${'f'.repeat(64)}` } };
    const sources = [base.sources[0]!, base.sources[3]!, mine, note];
    const answer: Answer = { ...base, sources, parts: [{ ...part!,
      statements: [{ text: '4 items are open: Soak test plan, THERM-48, my release review and call notes.', citation_indexes: [0, 1, 2, 3], private: true }],
      blocks: [{ kind: 'table', statements: [0], columns: ['Item', 'Status'], caption: '4 items are open', rows: [
        { cells: ['Soak test plan', 'Open'], citation_indexes: [0] }, { cells: ['THERM-48', 'Open'], citation_indexes: [1] },
        { cells: ['My release review', 'Open'], citation_indexes: [2] }, { cells: ['Private call notes', 'Open'], citation_indexes: [3] },
      ] }] }] };
    // The record is read for its name, as every cited meeting is; here it cannot be, and keeps its label.
    rpc.mockImplementation(rpcFor(held, { 'ask.record': () => fail('not_found') }, () => ({ active: [], archived: [] })));
    const { thread } = await answered(answer);
    expect(byTestId(thread(), 'answer-row').map(row => text(byTestId(row, 'statement-private')))).toEqual(['', '', 'Approver only', 'Only me']);
    click(byTestId(thread(), 'sources-toggle')[0]);
    expect(byTestId(thread(), 'source-row').map(row => text(byTestId(row, 'source-lock')))).toEqual(['', '', 'Approver only', 'Only me']);
  });
});

describe('a check of an arranged answer (ADR-0047)', () => {
  it('leaves out an item whose source you can no longer read, each on its own', async () => {
    // The soak plan and THERM-55 are no longer yours to read; THERM-48 still is.
    const { thread } = await reopened({ 31020: 'unreadable', 20055: 'unreadable', 20048: 'same' }, kept('1', therm()));
    const answer = byTestId(thread(), 'answer')[0]!;
    const [timeline] = byClass(answer, 'answer-timeline');
    expect(byType(timeline, 'li').map(node => [text(byType(node, 'time')), words(node)])).toEqual([['Oct 23', 'The 72-hour soak passed.']]);
    expect(byClass(answer, 'answer-fact').map(node => [words(node), classes(node)])).toEqual([
      ['In review', ['answer-fact']], ['Tomas Okafor', ['answer-fact']]]);
    expect(byTestId(answer, 'answer-row').map(row => text(byType(row, 'td')[0]).replace(/\d+$/u, ''))).toEqual(['THERM-52 · Thermal pad supplier']);
    expect(byType(answer, 'h3').map(text)).toEqual(['Soak test', 'Before PVT', 'Open risk']);
  });

  it('takes away a block left with nothing to show, and its title with it', async () => {
    // The readiness review and THERM-48 are no longer yours to read: the steps, the quote and the card cite nothing else.
    const { thread } = await reopened({ 31022: 'unreadable', 20048: 'unreadable' }, kept('2', therm()));
    const answer = byTestId(thread(), 'answer')[0]!;
    expect(drawn(byClass(answer, 'answer-layout')[0])).toEqual(['div.answer-table', 'h3.answer-heading', 'ol.answer-timeline', 'h3.answer-heading',
      'p.answer-paragraph']);
    expect(byType(answer, 'h3').map(text)).toEqual(['Soak test', 'Open risk']);
    expect(text(answer)).not.toContain('THERM-48');
  });

  it('asks about every source of an answer past what one check request\'s body holds, and leaves out what cites one past it you can no longer read', async () => {
    // Six turns of 500 pages, each a point of its own after the answer: page 500 is no longer yours to read. One request's 1 MiB holds fewer than 3,000.
    const { store, thread } = await reopened({ 41499: 'unreadable' }, ...sixTurns());
    const sizes = rpc.mock.calls.filter(([name]) => name === 'ask.check').map(([, params]) => (params as { items: unknown[] }).items.length);
    expect(sizes).toHaveLength(2);
    expect(sizes[0]! + sizes[1]!).toBe(3_000);
    const answer = byTestId(thread(), 'answer')[0]!;
    expect(byTestId(answer, 'statement').map(words)).toHaveLength(499);
    expect(text(answer)).not.toContain('Page 500 ');
    expect(await store.copyAnswer(store.getState().timeline.turns.at(-1)!.id)).toBe(true);
    const [markdown] = rpc.mock.calls.filter(([name]) => name === 'clipboard.writeText').map(([, params]) => (params as { text: string }).text);
    expect(markdown).toContain('Page 499 applies.');
    expect(markdown).not.toContain('Page 500 ');
  });

  it('keeps hidden what a request found you can no longer read when a later request of the check fails, and speaks for no turn', async () => {
    // Six turns of 500 pages, two requests: the first finds page 1 no longer yours to read, and the second fails.
    const sent: number[] = [];
    const first = finding({ 41000: 'unreadable' });
    const { store, thread } = await reopenedWith(params => {
      sent.push((params.items as unknown[]).length);
      return sent.length === 1 ? first(params) : { ok: false, failure: { code: 'unavailable', retryable: true } };
    }, ...sixTurns());
    expect(sent).toHaveLength(2);
    expect(sent[0]! + sent[1]!).toBe(3_000);
    const id = store.getState().timeline.turns.at(-1)!.id;
    expect(text(byTestId(thread(), 'answer')[0])).not.toContain('Page 1 applies.');
    expect(await store.copyAnswer(id)).toBe(true);
    const [markdown] = rpc.mock.calls.filter(([name]) => name === 'clipboard.writeText').map(([, params]) => (params as { text: string }).text);
    expect(markdown).toContain('Page 2 applies.');
    expect(markdown).not.toContain('Page 1 applies.');
    expect(store.getState().timeline.turns.at(-1)!.unreadable).toEqual([0]);
    expect(store.getState().timeline.checks[id]).toBeUndefined();
  });

  it('hides at once what such a check found unreadable, over a check of the turn still good that found it readable', async () => {
    // An earlier turn and the latest, each citing 500 pages, behind four older turns of 500: Ask opening checks them all, in two requests.
    const fillers = Array.from({ length: 4 }, (_, at) => kept(String(10 + at), pagesAnswer(500), 10 - at, `Which pages applied ${at}?`));
    const older = kept('1', pagesAnswer(500), 2, 'Which pages apply?');
    const latest = kept('2', pagesAnswer(500));
    const failing: number[] = [];
    let fails = false;
    const same = finding({});
    const { store } = await reopenedWith(params => {
      if (!fails) return same(params);
      const items = params.items as { asked_at: string; citation: Record<string, unknown> }[];
      failing.push(items.length);
      return failing.length > 1 ? { ok: false, failure: { code: 'unavailable', retryable: true } }
        : ok({ items: items.map(({ asked_at, citation }) => ({ state: asked_at === older.asked_at && citation.page_id === '41000' ? 'unreadable' : 'same' })) });
    }, ...fillers, older, latest);
    // Five and a half minutes on, opening the earlier turn checks it alone: its page 1 is readable.
    vi.setSystemTime(NOW.getTime() + 5.5 * 60_000);
    store.toggleTurn(older.id);
    await flush();
    expect(store.getState().timeline.checks[older.id]?.states[0]).toBe('same');
    // Half a minute later Ask opens again and checks both: its first request finds that page 1 unreadable, and its second fails.
    vi.setSystemTime(NOW.getTime() + 6 * 60_000);
    fails = true;
    store.closeAsk();
    store.pickSuggestion({ question: QUESTION, turn: latest.id });
    await flush();
    expect(failing.length).toBe(2);
    expect(failing[0]! + failing[1]!).toBe(3_000);
    expect(store.getState().timeline.checks[older.id]?.states[0]).toBe('unreadable');
    expect(store.getState().timeline.turns.find(turn => turn.id === older.id)!.unreadable).toEqual([0]);
    expect(await store.copyAnswer(older.id)).toBe(true);
    const markdown = rpc.mock.calls.filter(([name]) => name === 'clipboard.writeText').map(([, params]) => (params as { text: string }).text).at(-1)!;
    expect(markdown).toContain('Page 2 applies.');
    expect(markdown).not.toContain('Page 1 applies.');
  });
});

describe('every answer\'s sources start closed, as the one quiet line under it (ADR-0049)', () => {
  it('says how many on one line, closed, with no names, and opens onto a row per source on a click', async () => {
    const { store, thread } = await answered(therm());
    const [toggle] = byTestId(thread(), 'sources-toggle');
    expect(toggle!.props['aria-expanded']).toBe(false);
    expect(text(toggle)).toBe('6 sources');
    expect(byTestId(thread(), 'source-row')).toEqual([]);
    click(toggle);
    expect(byTestId(thread(), 'sources-toggle')[0]!.props['aria-expanded']).toBe(true);
    expect(byTestId(thread(), 'source-row').map(text)).toEqual(['Soak test plan', 'Soak test report', 'PVT readiness review', 'THERM-48 · Soak sign-off',
      'THERM-52 · Thermal pad supplier', 'THERM-55 · Line fixture']);
    click(byTestId(thread(), 'sources-toggle')[0]);
    expect(byTestId(thread(), 'source-row')).toEqual([]);
    expect(store.getState().sources?.listed).toEqual([]);
  });

  it('closes inline details with their list and keeps earlier list choices when a later answer arrives', async () => {
    const { store, thread } = await answered(therm());
    expect(byTestId(thread(), 'source-row')).toHaveLength(0);
    click(byTestId(thread(), 'sources-toggle')[0]);
    click(byTestId(thread(), 'source-row')[0]);
    expect(byTestId(thread(), 'source-detail')).toHaveLength(1);
    click(byTestId(thread(), 'sources-toggle')[0]);
    expect(store.paneTarget()).toBeNull();
    expect(byTestId(thread(), 'source-detail')).toHaveLength(0);
    click(byTestId(thread(), 'sources-toggle')[0]);
    expect(byTestId(thread(), 'source-detail')).toHaveLength(0);
    const again = held.hold('ask.run');
    void store.ask('And the soak report?');
    await flush();
    again(ok(therm()));
    await flush();
    expect(byTestId(thread(), 'sources-toggle').map(toggle => toggle.props['aria-expanded'])).toEqual([true, false]);
    expect(byTestId(thread(), 'source-row')).toHaveLength(6);
    click(byTestId(thread(), 'sources-toggle')[1]);
    expect(byTestId(thread(), 'source-row')).toHaveLength(12);
    click(byTestId(thread(), 'source-row')[6]);
    expect(byTestId(thread(), 'source-detail')).toHaveLength(1);
  });

  it('groups a long list into expandable source kinds, retaining selection indexes and closing a collapsed section', async () => {
    const base = pagesAnswer(12);
    const person = { kind: 'person', label: 'Mina', membership_id: 'member' } as const;
    const { store, thread } = await answered({ ...base, sources: [base.sources[0]!, person, ...base.sources.slice(2)] });
    click(byTestId(thread(), 'sources-toggle')[0]);
    const sections = () => byTestId(thread(), 'source-section');
    expect(sections().map(text)).toEqual(['11 pages', '1 person']);
    expect(byTestId(thread(), 'source-row')).toHaveLength(0);
    click(sections()[0]);
    expect(byTestId(thread(), 'source-row')).toHaveLength(11);
    click(byTestId(thread(), 'source-row')[9]);
    expect(store.paneTarget()).toMatchObject({ number: 10, sources: [base.sources[10]] });
    expect(byTestId(thread(), 'source-detail')).toHaveLength(1);
    click(sections()[0]);
    expect(store.paneTarget()).toBeNull();
    expect(byTestId(thread(), 'source-row')).toHaveLength(0);
  });

  it('temporarily hides the sidebar in Ask and restores the saved preference on exit', async () => {
    const { store } = await answered(therm());
    expect(store.getState().sidebarOpen).toBe(true);
    expect(store.sidebarShown()).toBe(false);
    store.toggleSidebar();
    expect(store.sidebarShown()).toBe(true);
    store.toggleSidebar();
    expect(store.sidebarShown()).toBe(false);
    expect(store.getState().sidebarOpen).toBe(true);
    expect(localStorage.setItem).not.toHaveBeenCalledWith('echo.sidebarOpen', expect.anything());
    store.closeAsk();
    expect(store.sidebarShown()).toBe(true);
  });

  it('says "1 source" for one', async () => {
    const base = therm();
    const single: Answer = { ...base, sources: base.sources.slice(0, 1), parts: [{ ...base.parts[0]!, statements: [{ text: 'One.', citation_indexes: [0], private: false }],
      blocks: [{ kind: 'text', statements: [0] }] }] };
    const { thread } = await answered(single);
    expect(text(byTestId(thread(), 'sources-toggle')[0])).toBe('1 source');
  });
});

describe('the line under an answer names where its sources are filed (ADR-0058)', () => {
  const APOLLO = project(1, 30, { name: 'Apollo' }), BEACON = project(2, 29, { name: 'Beacon' });
  const CASSINI = project(3, 28, { name: 'Cassini' }), DORADO = project(4, 27, { name: 'Dorado' });
  const sha = (seed: string) => `sha256:${seed.padStart(64, '0')}`;
  const meeting = (n: number, projects?: readonly string[], visibility = 'project') => ({ kind: 'decision', label: `Meeting ${n}`, visibility, ref: `meeting:${sha(`${n}`)}`,
    citation: { kind: 'approved_record', atom_id: sha(`a${n}`), record_sha256: sha(`${n}`), policy_id: visibility === 'approver_only' ? 'restricted-reviewer-person-v2' : 'project-members-readable-person-v1' },
    ...(projects === undefined ? {} : { projects }) });
  const note = (n: number, projects?: readonly string[], visibility = 'project') => ({ kind: 'note', label: `Note ${n}`, visibility, ref: `note:ctx_${String(n).padStart(64, '0')}`,
    citation: { kind: 'source_revision', source_id: `source:${String(n).padStart(64, 'c')}`, revision_id: `r${n}`, source_sha256: sha(`b${n}`), representation_sha256: sha(`d${n}`), anchor_sha256: sha(`e${n}`) },
    ...(projects === undefined ? {} : { projects }) });
  const ticket = { kind: 'ticket', label: 'THERM-48 · Soak sign-off', visibility: 'only_me', citation: { kind: 'ticket', tool_id: 'jira', external_scope_id: '11111111-1111-4111-8111-111111111111',
    ticket_id: '20048', permalink: 'https://example.atlassian.net/browse/THERM-48', text_sha256: sha('f') } };
  function filed(citations: readonly Record<string, unknown>[]): Answer {
    const statements = citations.map((cited, at) => ({ text: `Source ${at + 1} applies.`, citation_indexes: [at], private: cited.visibility === 'only_me' || cited.visibility === 'approver_only' }));
    return answerView(askLine({ schema_version: 8, kind: 'echo-clean-person-answer-v8', scope: GLOBAL, outcome: 'answered', citations, parts: [{ question: QUESTION, status: 'answered', statements,
      blocks: [{ kind: 'answer', statements: [0] }, ...(statements.length > 1 ? [{ kind: 'points', ordered: false, statements: statements.slice(1).map((_, at) => at + 1) }] : [])] }] }), GLOBAL);
  }
  const yours = (...active: typeof APOLLO[]) => rpc.mockImplementation(rpcFor(held, {
    'ask.record': () => fail('not_found'),
    'ask.check': params => (checked ? checked(params) : { ok: false, failure: { code: 'not_supported', retryable: false } }),
  }, () => ({ active, archived: [] })));
  const foot = (thread: () => unknown) => text(byTestId(thread(), 'sources-toggle').at(-1));

  it('names your projects after the count and before the time, "and" before the last: "2 sources · Apollo and Beacon · 20s"', async () => {
    yours(APOLLO, BEACON);
    const { release, thread } = await askingWith(rpc, held, QUESTION);
    vi.advanceTimersByTime(20_000);
    release(ok(filed([meeting(1, [APOLLO.project_id, BEACON.project_id]), note(2, [BEACON.project_id])])));
    await flush();
    expect(foot(thread)).toBe('2 sources · Apollo and Beacon · 20s');
  });

  it('says Only me for what only you read, never for a live item read with your own access, and nothing when nothing is filed', async () => {
    yours(APOLLO);
    expect(foot((await answered(filed([note(1, undefined, 'only_me')]))).thread)).toBe('1 source · Only me');
    expect(foot((await answered(filed([meeting(1, undefined, 'approver_only'), meeting(2, [APOLLO.project_id])]))).thread)).toBe('2 sources · Apollo and Approver only');
    expect(foot((await answered(filed([ticket, meeting(2)]))).thread)).toBe('2 sources');
  });

  it('lists three by name and more as how many; a project it cannot name is left out', async () => {
    yours(APOLLO, BEACON, CASSINI, DORADO);
    const unnamed = 'prj_99999999-1111-4111-8111-111111111111';
    expect(foot((await answered(filed([meeting(1, [CASSINI.project_id]), note(2, [APOLLO.project_id, unnamed]), meeting(3, [BEACON.project_id])]))).thread))
      .toBe('3 sources · Apollo, Beacon and Cassini');
    expect(foot((await answered(filed([meeting(1, [APOLLO.project_id, BEACON.project_id, CASSINI.project_id, DORADO.project_id]), note(2, undefined, 'only_me')]))).thread))
      .toBe('2 sources · Apollo, Beacon and 3 more');
    expect(foot((await answered(filed([meeting(1, [unnamed])]))).thread)).toBe('1 source');
  });

  const both = () => filed([meeting(1, [APOLLO.project_id]), note(2, [BEACON.project_id])]);

  it('names them on a kept turn as when it was answered', async () => {
    yours(APOLLO, BEACON);
    expect(foot((await reopened({}, kept('1', both()))).thread)).toBe('2 sources · Apollo and Beacon');
  });

  it('names only the places of the sources the page shows: one a check found gone takes its project with it', async () => {
    yours(APOLLO, BEACON);
    const gone = await reopenedWith(params => ok({ items: (params.items as { citation: Record<string, unknown> }[]).map(({ citation }) =>
      ({ state: citation.kind === 'source_revision' ? 'unreadable' : 'same' })) }), kept('2', both()));
    expect(foot(gone.thread)).toBe('1 source · Apollo');
  });

  it('shows the count alone for a turn kept before its sources said where they are filed', async () => {
    yours(APOLLO, BEACON);
    const answer = both();
    const before: Answer = { ...answer, sources: answer.sources.map(({ cited, ...source }) => ({ ...source, cited: (({ projects: _projects, ...rest }) => rest)(cited!) })) };
    expect(foot((await reopened({}, kept('3', before))).thread)).toBe('2 sources');
  });
});

describe('only actionable answer explanations are shown', () => {
  it('hides legacy partial coverage prose after its blocks without adding a retry button', async () => {
    const result = blocksAnswer(QUESTION, GLOBAL) as { parts: Record<string, unknown>[] };
    // Research stopped short: the answer says what it did not cover, and its part, as prose with no typed details, what was not found.
    const partial = answerView(askLine({ ...result, outcome: 'partial', notice: 'One of three THERM meetings in range was not read before the time limit.',
      parts: [{ ...result.parts[0], status: 'partial', gap: 'Who signs off PVT was not found in the evidence read.' }] }), GLOBAL);
    const { thread } = await answered(partial);
    expect(text(thread())).not.toContain('THERM meetings in range');
    expect(byTestId(thread(), 'answer-gap')).toHaveLength(0);
    expect(byTestId(thread(), 'ask-again')).toEqual([]);
  });

  it('keeps typed missing-part explanations and heads the factual parts with their questions', async () => {
    const base = therm();
    const answer: Answer = { ...base, outcome: 'partial', parts: [base.parts[0]!, { question: 'Who signs off PVT?', status: 'not_found', statements: [],
      gap: 'Not found: its sign-off. Some sentences did not fit.', gap_details: { not_found: 'Not found: its sign-off.' } }] };
    const shown = await shownAnswer(answer);
    expect(byClass(shown, 'answer-part')).toHaveLength(1);
    expect(byClass(shown, 'section-label').map(text)).toEqual([QUESTION]);
    expect(text(shown)).toContain('Not found: its sign-off.');
    expect(text(shown)).not.toContain('Some sentences did not fit.');
  });

  it('shows a completed not-found explanation, including a saved answer without typed details', async () => {
    const base = therm();
    const { thread } = await answered({ ...base, sources: [], outcome: 'not_found', parts: [{ question: QUESTION, status: 'not_found', statements: [], gap: 'Not found.' }] });
    expect(byTestId(thread(), 'answer-gap').map(text)).toEqual(['Not found.']);
    expect(byTestId(thread(), 'answer-empty')).toHaveLength(0);
  });

  it('says and copies that nothing you can see matched for a completed answer that says and explains nothing', async () => {
    const base = therm();
    const { thread } = await answered({ ...base, sources: [], outcome: 'not_found', parts: [{ question: QUESTION, status: 'not_found', statements: [] }] });
    expect(byTestId(thread(), 'answer-gap')).toHaveLength(0);
    expect(byTestId(thread(), 'answer-empty').map(text)).toEqual(['Nothing you can see matched.']);
    click(byTestId(thread(), 'copy-answer')[0]);
    await flush();
    expect(rpc.mock.calls.filter(([name]) => name === 'clipboard.writeText').at(-1)?.[1]).toEqual({ text: 'Nothing you can see matched.' });
  });
});

describe('Copy answer', () => {
  const copied = () => rpc.mock.calls.filter(([name]) => name === 'clipboard.writeText').map(([, params]) => (params as { text: string }).text);

  it('copies an arranged answer as Markdown, its sources numbered and named as the page shows them', async () => {
    const { store } = await answered(therm());
    expect(await store.copyAnswer(paneTurn(store))).toBe(true);
    const [markdown] = copied();
    expect(markdown).toMatch(/^Yes, PVT can start: the 72-hour soak passed on Oct 23\.\n\n/u);
    expect(markdown).toMatch(/\nSources\n\n1\. Soak test plan\n2\. Soak test report\n3\. PVT readiness review\n4\. THERM-48 · Soak sign-off\n5\. THERM-52 · Thermal pad supplier\n6\. THERM-55 · Line fixture$/u);
  });

  it('copies a long answer whole as Markdown', async () => {
    const base = therm();
    const long = 'x'.repeat(40_000);
    const { store } = await answered({ ...base, parts: [{ question: QUESTION, status: 'answered', statements: [{ text: long, citation_indexes: [0], private: false }],
      blocks: [{ kind: 'text', statements: [0] }] }] });
    expect(await store.copyAnswer(paneTurn(store))).toBe(true);
    expect(copied()[0]!.startsWith(`${long}\n\nSources\n`)).toBe(true);
  });

  it('copies the plain text when the Markdown is past what Copy answer takes', async () => {
    const base = therm();
    const long = 'x'.repeat(MAX_COPY_CHARACTERS - 10);
    const { store } = await answered({ ...base, parts: [{ question: QUESTION, status: 'answered', statements: [{ text: long, citation_indexes: [0], private: false }],
      blocks: [{ kind: 'text', statements: [0] }] }] });
    expect(await store.copyAnswer(paneTurn(store))).toBe(true);
    expect(copied()).toEqual([long]);
  });

  it('copies an old answer as the page shows it after its check: what it left out and the blocks it emptied gone, the rest renumbered', async () => {
    const { store } = await reopened({ 31022: 'unreadable', 20048: 'unreadable' }, kept('2', therm()));
    expect(await store.copyAnswer(store.getState().timeline.turns.at(-1)!.id)).toBe(true);
    const [markdown] = copied();
    for (const gone of ['Before PVT', 'THERM-48', '> Start PVT']) expect(markdown).not.toContain(gone);
    expect(markdown).toContain('\n### Open risk\n\nSensor self-heating is still unexplained, so the soak report keeps it on the PVT watch list.\n\nSources\n\n'
      + '1. Soak test plan\n2. Soak test report\n3. THERM-52 · Thermal pad supplier\n4. THERM-55 · Line fixture');
  });
});
