import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Answer, OpenItemView } from '../../src/shared/protocol.js';
import { chatDraft } from './changes-fixture.js';
import { ACCOUNT, asking as askingWith, byTestId, click, elements, fail, flush, Held, ok, plainHooks, project, render, rpcFor, storeLifecycle, text, type Node } from './harness.js';

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../../src/renderer/api.js', () => ({ rpc, dropFile: vi.fn() }));
vi.mock('preact/hooks', original => plainHooks(original));

const DRAFT = 'itm_chat-0001';
const me = { membership_id: ACCOUNT.membership_id, name: 'Fixture', active: true };
const sam = { membership_id: 'mem_00000000-0000-4000-8000-000000000007', display_name: 'Sam Lee' };
const pat = { membership_id: 'mem_00000000-0000-4000-8000-000000000009', display_name: 'Pat Kim' };
const ownedBy = (person: typeof sam) => ({ ...person, name: person.display_name, active: true, match: 'picked' as const });
const drafted = (): OpenItemView => chatDraft(1, { expected: 'Update the pricing page', created_at: '2026-11-18T10:00:00.000Z' });
const answer: Answer = {
  scope: { kind: 'global' }, sources: [], outcome: 'answered', receipt: { looked_through: 1 }, follow_ups: [DRAFT],
  parts: [{ question: 'Give the pricing page to Sam', status: 'answered', statements: [{ text: 'Nobody picked up the pricing page update.', citation_indexes: [], private: false }],
    blocks: [{ kind: 'text', statements: [0] }] }],
};

type Runs = { operation: string } & Record<string, unknown>;
let held: Held;
let card: OpenItemView | null;
let refuse: ReturnType<typeof fail> | null;
let itemReads: number;
let failReads: boolean;
/** What another window does to the card as a send reaches the Authority, before it answers. */
let meanwhile: (() => void) | null;
/** The Authority delivers to this owner, whatever the send names (to prove the card says what it reports). */
let deliverTo: typeof sam | null;
let others: Map<string, OpenItemView>;
let meetingItems: string[];
storeLifecycle(new Date('2026-11-18T12:00:00'));
beforeEach(() => {
  held = new Held();
  card = drafted();
  refuse = null;
  itemReads = 0;
  failReads = false;
  meanwhile = null;
  deliverTo = null;
  others = new Map();
  meetingItems = [];
  rpc.mockReset();
  rpc.mockImplementation(rpcFor(held, {
    'tools.meetings': params => (params.request as { operation: string }).operation === 'capture_status'
      ? ok({ meetings: [{ context_id: 'ctx_' + 'c'.repeat(64), extracted: true, items: meetingItems.map(id => ({ id, state: 'draft' })) }] }) : fail('invalid_request'),
    'people.directory': () => ok([sam]),
    'clipboard.writeText': () => ok(null),
    'open.ref': () => ok({ kind: 'note', content: { context_id: 'ctx_' + 'c'.repeat(64), title: 'Private meeting', text: 'Recap', received_at: '2026-11-18T12:00:00Z', audience: 'only-me', project_ids: [] } }),
    runs: params => {
      const request = params.request as Runs;
      switch (request.operation) {
        case 'home': return ok({ send: [], items: [], waiting: 0, drafts: card?.state === 'unsent' ? [card] : [] });
        case 'item':
          if (request.item_id !== DRAFT) return others.has(request.item_id as string) ? ok(others.get(request.item_id as string)) : fail('not_found');
          itemReads += 1;
          if (failReads) return fail('unavailable', { retryable: true });
          return card ? ok(card) : fail('not_found');
        case 'assign': {
          card = { ...card!, owner: { ...sam, name: sam.display_name, active: true, match: 'picked' }, owner_set_at: '2026-11-18T12:00:00.000Z', owner_set_by: me };
          return ok({ owner: { membership_id: sam.membership_id, name: sam.display_name, active: true } });
        }
        case 'edit': {
          if (refuse) return refuse;
          card = { ...card!, ...(request.expected === undefined ? {} : { expected: request.expected as string }), ...(request.due_on === undefined ? {} : { due_on: request.due_on as string | null }) };
          return ok({ expected: card.expected, due_on: card.due_on });
        }
        case 'send_item': {
          if (meanwhile) { meanwhile(); meanwhile = null; }
          if (refuse) return refuse;
          const include = request.include as boolean;
          const pick = [sam, pat].find(person => person.membership_id === request.owner_membership_id);
          if (deliverTo) card = { ...card!, owner: ownedBy(deliverTo) };
          else if (pick) card = { ...card!, owner: ownedBy(pick) };
          card = { ...card!, state: include ? 'open' : 'not_relevant', sent_at: '2026-11-18T12:00:00.000Z', state_set_at: '2026-11-18T12:00:00.000Z', state_set_by: me,
            send_included: include, waits_on: 'owner', can: { set_state: true, assign: true, edit: include, send: false } };
          return ok({ state: card.state });
        }
        default: return fail('unavailable', { retryable: true });
      }
    },
  }, () => ({ active: [project(1, 30, { name: 'Apollo' })], archived: [] })));
});

const runs = (operation: string) => rpc.mock.calls.filter(([name, params]) => name === 'runs' && (params as { request: Runs }).request.operation === operation)
  .map(([, params]) => (params as { request: Runs }).request);

async function answered() {
  const asked = await askingWith(rpc, held, 'Nobody picked up the pricing page update. Give it to Sam, due Friday.');
  asked.release(ok(answer));
  await flush();
  return asked;
}

it('skips document intent when only private ECHO reviews are enabled', async () => {
  held.hold('app.status')(ok({ signed_in: true, account: ACCOUNT, document_reviews: true }));
  held.hold('account.integrations')(ok({ enabled: [] }));
  const asked = await askingWith(rpc, held, 'Update Inventory.csv and ask Sam to update pricing.');
  const request = rpc.mock.calls.find(([method]) => method === 'ask.run')![1];
  expect(request).not.toHaveProperty('document_review');
  asked.release(ok(answer));
  await flush();
  expect(byTestId(asked.thread(), 'ask-follow-up')).toHaveLength(1);
});

it('keeps both cards visible and stops the document handoff if the account changes while saving the note', async () => {
  const initial = held.hold('app.status');
  initial(ok({ signed_in: true, account: ACCOUNT, document_reviews: true }));
  const text = 'Update Inventory.csv with 92 rollers';
  const asked = await askingWith(rpc, held, text + ' and ask Sam to update pricing.');
  const document_update = { text, request_id: crypto.randomUUID() };
  asked.release(ok({ ...answer, document_update }));
  await flush();
  const { store, thread } = asked;
  expect(byTestId(thread(), 'ask-document')).toHaveLength(1);
  expect(byTestId(thread(), 'ask-follow-up')).toHaveLength(1);
  const submitted = held.hold('notes.submit');
  const review = store.startAskDocumentReview(store.getState().timeline.turns.at(-1)!);
  await flush();
  expect(rpc).toHaveBeenCalledWith('notes.submit', expect.objectContaining({ ...document_update, audience: { kind: 'only-me' }, project_ids: [] }));
  const switched = held.hold('app.status');
  const refresh = store.refreshStatus();
  switched(ok({ signed_in: false, account: null }));
  await refresh;
  submitted(ok({ request_id: document_update.request_id, context_id: 'ctx_' + '1'.repeat(64) }));
  expect(await review).toBeNull();
  expect(rpc.mock.calls.some(([name]) => name === 'source.reviewFolder')).toBe(false);
});

const cardOf = (tree: unknown): Node => byTestId(tree, 'ask-follow-up')[0]!;

describe('an Ask from a recorded meeting\'s page stays on it (ADR-0059)', () => {
  const meeting = 'ctx_' + 'c'.repeat(64);
  const choices = { ...answer, outcome: 'clarify' as const, parts: [], follow_ups: undefined, question: 'Also ask Maya to send the slides.',
    choices: [{ label: 'The agenda slides', question: 'Ask Maya to send the agenda slides.' }, { label: 'The pricing slides', question: 'Ask Maya to send the pricing slides.' }] };
  async function onMeeting() {
    const { startStore } = await import('./harness.js');
    const store = await startStore();
    await store.openCapturedSummary(meeting, false);
    store.meetingRecorded(meeting);
    const { Bar } = await import('../../src/renderer/screens/ask.js');
    return { store, bar: () => render(Bar({ state: store.getState() })) };
  }

  it('runs with the meeting still on screen, and stays there when every task it drafted was filed on the meeting', async () => {
    card = null;
    const { store, bar } = await onMeeting();
    expect(store.needsCount()).toBe(0);
    meetingItems = [DRAFT];
    const release = held.hold('ask.run');
    void store.ask('Also ask Maya to send the slides.');
    await flush();
    expect(store.getState().ask?.onPage).toBe(meeting);
    expect(store.askOnScreen()).toBe(false);
    expect(store.getState().reader?.ref.id).toBe(meeting);
    expect(text(byTestId(bar(), 'page-asking'))).toContain('Asking about Private meeting');
    card = drafted();
    release(ok(answer));
    await flush();
    expect(store.getState().ask).toBeNull();
    expect(store.getState().reader?.ref.id).toBe(meeting);
    expect(store.getState().timeline.turns.at(-1)?.answer.follow_ups).toEqual([DRAFT]);
    expect(byTestId(bar(), 'page-asking')).toHaveLength(0);
    expect(store.needsCount()).toBe(1);
    await store.readAskCards([DRAFT]);
    await store.sendAskCard(DRAFT, false);
    await flush();
    expect(store.needsCount()).toBe(0);
  });

  it.each([
    ['an answer with no task', { ...answer, follow_ups: undefined }],
    ['a task filed elsewhere', answer],
  ])('opens Ask for %s, as anywhere else', async (_name, reply) => {
    const { store } = await onMeeting();
    const release = held.hold('ask.run');
    void store.ask('What did we agree?');
    await flush();
    release(ok(reply));
    await flush();
    expect(store.getState().ask?.onPage).toBeUndefined();
    expect(store.askOnScreen()).toBe(true);
  });

  it('opens Ask with the error when it fails', async () => {
    const { store } = await onMeeting();
    const release = held.hold('ask.run');
    void store.ask('Also ask Maya to send the slides.');
    await flush();
    release(fail('unavailable', { retryable: true }));
    await flush();
    expect(store.askOnScreen()).toBe(true);
    expect(store.getState().ask?.failed).toMatchObject({ failure: { code: 'unavailable' } });
  });

  it('asks its question just above the bar, and a choice goes on asking there', async () => {
    const { store, bar } = await onMeeting();
    let release = held.hold('ask.run');
    void store.ask('Also ask Maya to send the slides.');
    await flush();
    release(ok(choices));
    await flush();
    expect(store.askOnScreen()).toBe(false);
    const asked = byTestId(bar(), 'page-question');
    expect(text(asked)).toContain('Which one do you mean?');
    expect(byTestId(asked[0], 'choice').map(text)).toEqual(['The agenda slides', 'The pricing slides']);
    meetingItems = [DRAFT];
    release = held.hold('ask.run');
    click(byTestId(asked[0], 'choice')[0]);
    await flush();
    expect(store.getState().ask?.onPage).toBe(meeting);
    release(ok(answer));
    await flush();
    expect(store.getState().ask).toBeNull();
    expect(store.getState().reader?.ref.id).toBe(meeting);
  });

  it('marks a task Ask added to the meeting, and opens the answer that drafted it from there', async () => {
    const { store } = await onMeeting();
    meetingItems = [DRAFT];
    const release = held.hold('ask.run');
    void store.ask('Also ask Maya to send the slides.');
    await flush();
    release(ok(answer));
    await flush();
    await store.readAskCards([DRAFT]);
    const { AskFollowUps } = await import('../../src/renderer/screens/ask-follow-ups.js');
    const cards = () => render(AskFollowUps({ state: store.getState(), ids: [DRAFT], meeting: true }));
    expect(text(byTestId(cards(), 'ask-follow-up-line'))).toContain('Added by ECHO');
    click(byTestId(cards(), 'see-answer')[0]);
    await flush();
    expect(store.askOnScreen()).toBe(true);
    others.set('itm_meeting', { ...drafted(), item_id: 'itm_meeting' });
    await store.readAskCards(['itm_meeting']);
    const drafts = render(AskFollowUps({ state: store.getState(), ids: ['itm_meeting'], meeting: true }));
    expect(text(byTestId(drafts, 'ask-follow-up-line'))).not.toContain('Added by ECHO');
  });

  it('comes on screen from the sidebar\'s Ask while it runs', async () => {
    const { store } = await onMeeting();
    const release = held.hold('ask.run');
    void store.ask('Also ask Maya to send the slides.');
    await flush();
    expect(await store.returnToAsk()).toBe(true);
    expect(store.askOnScreen()).toBe(true);
    release(ok(answer));
    await flush();
  });

  it('opens Ask with the error when the question cannot be saved', async () => {
    const { store } = await onMeeting();
    const fallback = rpc.getMockImplementation()!;
    rpc.mockImplementation(async (method: string, params: unknown) => method === 'timeline.put' ? fail('unavailable') : fallback(method, params));
    await store.ask('Also ask Maya to send the slides.');
    await flush();
    expect(store.askOnScreen()).toBe(true);
    expect(store.getState().ask?.failed).toMatchObject({ failure: { code: 'not_saved' } });
  });

  it('ends with the page: leaving the meeting drops the Ask and stops it', async () => {
    const { store } = await onMeeting();
    held.hold('ask.run');
    void store.ask('Also ask Maya to send the slides.');
    await flush();
    store.closeReader();
    expect(store.getState().ask).toBeNull();
    expect(rpc.mock.calls.some(([method]) => method === 'ask.cancel')).toBe(true);
  });

  it('stays on screen when brought there while its task is being looked for on the meeting', async () => {
    const { store } = await onMeeting();
    meetingItems = [DRAFT];
    const release = held.hold('ask.run');
    void store.ask('Also ask Maya to send the slides.');
    await flush();
    const status = held.hold('tools.meetings');
    release(ok(answer));
    await flush();
    expect(await store.returnToAsk()).toBe(true);
    status(ok({ meetings: [{ context_id: meeting, extracted: true, items: [{ id: DRAFT, state: 'draft' }] }] }));
    await flush();
    expect(store.askOnScreen()).toBe(true);
  });

  it('opens the answer from "See answer" over the meeting, so Back returns to it', async () => {
    const { store } = await onMeeting();
    meetingItems = [DRAFT];
    const release = held.hold('ask.run');
    void store.ask('Also ask Maya to send the slides.');
    await flush();
    release(ok(answer));
    await flush();
    store.openAnswerOfTask(DRAFT);
    await flush();
    expect(store.askOnScreen()).toBe(true);
    expect(store.getState().reader?.ref.id).toBe(meeting);
    store.closeAsk();
    expect(store.getState().reader?.ref.id).toBe(meeting);
  });

  it('opens its question in Ask on request', async () => {
    const { store, bar } = await onMeeting();
    const release = held.hold('ask.run');
    void store.ask('Also ask Maya to send the slides.');
    await flush();
    release(ok(choices));
    await flush();
    click(byTestId(byTestId(bar(), 'page-question')[0], 'page-open-ask')[0]);
    expect(store.askOnScreen()).toBe(true);
    expect(store.getState().ask?.clarify).toMatchObject({ kind: 'choices' });
  });
});

describe('an answer that drafted a follow-up (ADR-0053)', () => {
  it('lets the meeting owner assign a draft from its private summary after closing Ask', async () => {
    const { store } = await answered();
    store.closeAsk();
    await store.openCapturedSummary('ctx_' + 'c'.repeat(64), false);
    expect(store.getState().ask).toBeNull();
    expect(store.getState().reader?.ref.kind).toBe('note');
    await store.readAskCards([DRAFT]);
    store.toggleOwnerPicker(DRAFT);
    await flush();
    expect(store.getState().askCards.picker).toMatchObject({ item_id: DRAFT, results: [sam] });
    await store.pickFollowUpOwner(sam);
    expect(runs('assign')).toMatchObject([{ item_id: DRAFT, owner_membership_id: sam.membership_id }]);
    await store.openFollowUp(DRAFT);
    expect(store.followUpShown()?.kind).toBe('item');
    await store.openCapturedSummary('ctx_' + 'c'.repeat(64), false);
    expect(store.followUpShown()).toBeNull();
    expect(store.getState().reader?.ref.id).toBe('ctx_' + 'c'.repeat(64));
  });

  it('names the meeting page an Ask is asked from, only for a meeting the person recorded (ADR-0059)', async () => {
    const meeting = 'ctx_' + 'c'.repeat(64);
    const sent = () => rpc.mock.calls.filter(([name]) => name === 'ask.run').map(([, params]) => params as { readonly meeting?: string });
    const { store } = await answered();
    expect(sent().at(-1)).not.toHaveProperty('meeting');
    store.closeAsk();
    await store.openCapturedSummary(meeting, false);
    let release = held.hold('ask.run');
    void store.ask('Also ask Maya to send the slides.');
    await flush();
    expect(sent().at(-1)).not.toHaveProperty('meeting');
    release(ok(answer)); await flush();
    store.closeAsk();
    store.meetingRecorded(meeting);
    release = held.hold('ask.run');
    void store.ask('Also ask Maya to send the slides.');
    await flush();
    expect(sent().at(-1)).toMatchObject({ meeting });
    release(ok(answer)); await flush();
  });

  it('says in the bar which meeting the page is, once it is known as one the person recorded, and only there', async () => {
    const meeting = 'ctx_' + 'c'.repeat(64);
    const { Bar } = await import('../../src/renderer/screens/ask.js');
    const hint = () => byTestId(render(Bar({ state: store.getState() })), 'ask-field')[0]!.props.placeholder;
    const { store } = await answered();
    store.closeAsk();
    await store.openCapturedSummary(meeting, false);
    expect(hint()).toBe('Ask ECHO');
    const before = store.getState();
    store.meetingRecorded(meeting);
    expect(store.getState()).not.toBe(before);
    expect(hint()).toBe('Ask about Private meeting');
    store.closeReader();
    expect(hint()).toBe('Ask ECHO');
  });

  it('keeps only the draft\'s id on its turn, shows it under the answer while it is read, then as a follow-ups row', async () => {
    const { store, thread } = await answered();
    expect(store.getState().timeline.turns.at(-1)!.answer.follow_ups).toEqual([DRAFT]);
    expect(JSON.stringify(store.getState().timeline.turns)).not.toContain('Update the pricing page');
    expect(cardOf(thread()).props['data-status']).toBe('loading');
    await store.readAskCards([DRAFT]);
    const shown = cardOf(thread());
    expect(shown.props['data-status']).toBe('loaded');
    expect(text(byTestId(shown, 'ask-follow-up-title'))).toBe('Update the pricing page');
    expect(text(byTestId(shown, 'ask-follow-up-line'))).toBe('From this chat · No owner yet · Due Nov 20');
    expect(text(shown)).toContain('Pick owner');
    expect(byTestId(shown, 'ask-follow-up-send')).toEqual([]);
    expect(byTestId(shown, 'ask-follow-up-edit')).toHaveLength(1);
    expect(byTestId(shown, 'ask-follow-up-dismiss')).toHaveLength(1);
    expect(runs('item')).toEqual([{ schema_version: 1, operation: 'item', item_id: DRAFT, read: 'rows' }]);
  });

  it('says when it is gone for you, and when it could not be read, with Try again', async () => {
    const { store, thread } = await answered();
    failReads = true;
    await store.readAskCards([DRAFT]);
    const failed = cardOf(thread());
    expect(failed.props['data-status']).toBe('failed');
    expect(text(failed)).toContain('Couldn\'t load this follow-up');
    failReads = false;
    click(elements(failed).find(node => node.type === 'button' && text(node) === 'Try again'));
    await flush();
    expect(cardOf(thread()).props['data-status']).toBe('loaded');
    card = null;
    await store.readAskCards([DRAFT]);
    expect(cardOf(thread()).props['data-status']).toBe('gone');
    expect(text(cardOf(thread()))).toBe('You no longer see this follow-up');
  });

  it('picks its owner, edits its line and date, then sends it on its own: it reads as sent, and Home is read again', async () => {
    const { store, thread } = await answered();
    await store.readAskCards([DRAFT]);
    store.toggleOwnerPicker(DRAFT);
    await flush();
    expect(store.getState().askCards.picker).toMatchObject({ item_id: DRAFT, results: [sam] });
    expect(byTestId(thread(), 'owner-picker')).toHaveLength(1);
    await store.pickFollowUpOwner({ membership_id: sam.membership_id, display_name: sam.display_name });
    await flush();
    expect(runs('assign')).toEqual([{ schema_version: 1, operation: 'assign', item_id: DRAFT, owner_membership_id: sam.membership_id }]);
    expect(text(byTestId(thread(), 'ask-follow-up-said'))).toBe('Owner changed to Sam');
    expect(text(byTestId(thread(), 'ask-follow-up-send'))).toBe('Send to Sam');

    expect(await store.editAskCard(DRAFT, { expected: '  Update the pricing page for the new tiers ', due_on: '2026-11-21' })).toBe(true);
    expect(await store.editAskCard(DRAFT, { expected: 'Update the pricing page for the new tiers', due_on: '2026-11-21' })).toBe(true);
    expect(runs('edit')).toEqual([{ schema_version: 1, operation: 'edit', item_id: DRAFT, expected: 'Update the pricing page for the new tiers', due_on: '2026-11-21' }]);
    expect(text(byTestId(thread(), 'ask-follow-up-title'))).toBe('Update the pricing page for the new tiers');
    expect(text(byTestId(thread(), 'ask-follow-up-line'))).toBe('From this chat · For Sam · Due Nov 21');
    expect(text(byTestId(thread(), 'ask-follow-up-said'))).toBe('Saved');

    const homes = runs('home').length;
    click(byTestId(thread(), 'ask-follow-up-send')[0]);
    await flush();
    const [send] = runs('send_item');
    expect(send).toMatchObject({ schema_version: 1, operation: 'send_item', item_id: DRAFT, include: true });
    expect(send).toHaveProperty('owner_membership_id', sam.membership_id);
    const shown = cardOf(thread());
    expect(shown.props['data-state']).toBe('open');
    expect(text(byTestId(shown, 'ask-follow-up-line'))).toBe('From this chat · Sent to Sam · Due Nov 21');
    expect(text(byTestId(shown, 'ask-follow-up-said'))).toBe('Sent to Sam');
    expect(byTestId(shown, 'ask-follow-up-send')).toEqual([]);
    expect(runs('home').length).toBeGreaterThan(homes);
  });

  it('replays a send whose outcome was unknown under the same command, and a new click after it went under a new one', async () => {
    const { store } = await answered();
    await store.readAskCards([DRAFT]);
    card = { ...card!, owner: { ...sam, name: sam.display_name, active: true, match: 'picked' } };
    await store.readAskCards([DRAFT]);
    refuse = fail('timeout', { retryable: true, mutation_outcome: 'unknown' });
    await store.sendAskCard(DRAFT, true);
    await flush();
    expect(store.getState().askCards.cards[DRAFT]!.said).toEqual({ words: 'Not sent. Try again.', error: true });
    refuse = null;
    await store.sendAskCard(DRAFT, true);
    await flush();
    const [first, again] = runs('send_item');
    expect(again!.command_id).toBe(first!.command_id);
    expect(store.getState().askCards.cards[DRAFT]!.item!.state).toBe('open');
  });

  it('dismisses it on its own, even with no owner', async () => {
    const { store, thread } = await answered();
    await store.readAskCards([DRAFT]);
    click(byTestId(thread(), 'ask-follow-up-dismiss')[0]);
    await flush();
    expect(runs('send_item')).toMatchObject([{ operation: 'send_item', item_id: DRAFT, include: false }]);
    const shown = cardOf(thread());
    expect(shown.props['data-state']).toBe('not_relevant');
    expect(text(byTestId(shown, 'ask-follow-up-line'))).toBe('From this chat · Dismissed');
    expect(text(shown).match(/Dismissed/gu)).toHaveLength(1);

    card = { ...card!, state: 'open', owner: ownedBy(sam) };
    await store.readAskCards([DRAFT]);
    expect(cardOf(thread()).props['data-state']).toBe('open');
    expect(text(cardOf(thread()))).not.toContain('Dismissed');
  });

  it('writes each draft\'s line into Copy answer, never one dismissed', async () => {
    const { store } = await answered();
    await store.readAskCards([DRAFT]);
    const id = store.getState().timeline.turns.at(-1)!.id;
    expect(await store.copyAnswer(id)).toBe(true);
    const copied = () => (rpc.mock.calls.filter(([name]) => name === 'clipboard.writeText').at(-1)![1] as { text: string }).text;
    expect(copied()).toContain('**Follow-ups**\n\n- Update the pricing page');
    await store.sendAskCard(DRAFT, false);
    await flush();
    await store.copyAnswer(id);
    expect(copied()).not.toContain('Follow-ups');
  });
});

describe('review fixes: a send binds what you saw, a stale card waits, and a lost reply is settled by what happened', () => {
  it('sends to the owner its button names, even when another window changed the owner since, and then says the owner ECHO reports', async () => {
    card = { ...drafted(), owner: ownedBy(sam) };
    const { store, thread } = await answered();
    await store.readAskCards([DRAFT]);
    expect(text(byTestId(thread(), 'ask-follow-up-send'))).toBe('Send to Sam');
    card = { ...card, owner: ownedBy(pat) };
    click(byTestId(thread(), 'ask-follow-up-send')[0]);
    await flush();
    expect(runs('send_item')).toMatchObject([{ item_id: DRAFT, include: true, owner_membership_id: sam.membership_id }]);
    expect(text(byTestId(thread(), 'ask-follow-up-said'))).toBe('Sent to Sam');
    expect(text(byTestId(thread(), 'ask-follow-up-line'))).toMatch(/^From this chat · Sent to Sam/u);
    expect(runs('send_item').every(request => request.include === true)).toBe(true);
  });

  it('a send whose reply was lost names the owner the read again shows: it rests on what ECHO reports', async () => {
    card = { ...drafted(), owner: ownedBy(sam) };
    const { store, thread } = await answered();
    await store.readAskCards([DRAFT]);
    deliverTo = pat;
    // It went, but its reply was lost.
    meanwhile = () => { card = { ...card!, owner: ownedBy(pat), state: 'open', sent_at: '2026-11-18T12:00:00.000Z', state_set_at: '2026-11-18T12:00:00.000Z',
      state_set_by: me, send_included: true }; };
    refuse = fail('timeout', { retryable: true, mutation_outcome: 'unknown' });
    await store.sendAskCard(DRAFT, true);
    await flush();
    expect(text(byTestId(thread(), 'ask-follow-up-said'))).toBe('Sent to Pat');
    expect(text(byTestId(thread(), 'ask-follow-up-line'))).toMatch(/^From this chat · Sent to Pat/u);
  });

  it('says a card it could not read again could not be refreshed, and offers nothing on the stale copy but Try again', async () => {
    card = { ...drafted(), owner: ownedBy(sam) };
    const { store, thread } = await answered();
    await store.readAskCards([DRAFT]);
    failReads = true;
    await store.readAskCards([DRAFT]);
    const shown = cardOf(thread());
    expect(text(shown)).toContain('Couldn\'t refresh this follow-up');
    for (const id of ['ask-follow-up-send', 'ask-follow-up-edit', 'ask-follow-up-dismiss']) expect(byTestId(shown, id)).toEqual([]);
    expect(elements(shown).filter(node => node.type === 'button').map(text)).toContain('Try again');
    await store.sendAskCard(DRAFT, true);
    await store.sendAskCard(DRAFT, false);
    expect(await store.editAskCard(DRAFT, { expected: 'Something else' })).toBe(false);
    store.toggleOwnerPicker(DRAFT);
    expect(store.getState().askCards.picker).toBeNull();
    expect(runs('send_item')).toEqual([]);
    expect(runs('edit')).toEqual([]);
    failReads = false;
    await store.readAskCards([DRAFT]);
    expect(byTestId(cardOf(thread()), 'ask-follow-up-send')).toHaveLength(1);
  });

  it('never says Sent when a send whose reply was lost finds the card dismissed meanwhile, and keeps no command to replay', async () => {
    card = { ...drafted(), owner: ownedBy(sam) };
    const { store, thread } = await answered();
    await store.readAskCards([DRAFT]);
    meanwhile = () => { card = { ...card!, state: 'not_relevant', sent_at: '2026-11-18T12:00:00.000Z', state_set_at: '2026-11-18T12:00:00.000Z', send_included: false,
      can: { ...card!.can, send: false, edit: false } }; };
    refuse = fail('timeout', { retryable: true, mutation_outcome: 'unknown' });
    await store.sendAskCard(DRAFT, true);
    await flush();
    const said = store.getState().askCards.cards[DRAFT]!.said!;
    expect(said).toEqual({ words: 'Not sent: it was dismissed meanwhile', error: true });
    expect(text(byTestId(thread(), 'ask-follow-up-said'))).not.toMatch(/^Sent/u);
    expect(store.getState().askCards.cards[DRAFT]!.send).toBeNull();
  });

  it('never says Dismissed when a dismissal whose reply was lost finds the card sent meanwhile', async () => {
    card = { ...drafted(), owner: ownedBy(sam) };
    const { store } = await answered();
    await store.readAskCards([DRAFT]);
    meanwhile = () => { card = { ...card!, owner: ownedBy(pat), state: 'open', sent_at: '2026-11-18T12:00:00.000Z', state_set_at: '2026-11-18T12:00:00.000Z',
      send_included: true }; };
    refuse = fail('timeout', { retryable: true, mutation_outcome: 'unknown' });
    await store.sendAskCard(DRAFT, false);
    await flush();
    expect(store.getState().askCards.cards[DRAFT]!.said).toEqual({ words: 'Not dismissed: it was sent to Pat meanwhile', error: true });
  });
});

describe('second review: what Send did is decided by send_included, and named as sent', () => {
  it('a send whose reply was lost, dismissed by its owner before the read, still says it was sent, and what happened since', async () => {
    card = { ...drafted(), owner: ownedBy(sam) };
    const { store, thread } = await answered();
    await store.readAskCards([DRAFT]);
    meanwhile = () => { card = { ...card!, state: 'not_relevant', sent_at: '2026-11-18T12:00:00.000Z', state_set_at: '2026-11-18T12:05:00.000Z',
      state_set_by: { ...sam, name: sam.display_name, active: true }, send_included: true, can: { ...card!.can, send: false } }; };
    refuse = fail('timeout', { retryable: true, mutation_outcome: 'unknown' });
    await store.sendAskCard(DRAFT, true);
    await flush();
    expect(store.getState().askCards.cards[DRAFT]!.said).toEqual({ words: 'Sent to Sam. It has since been dismissed' });
    expect(store.getState().askCards.cards[DRAFT]!.send).toBeNull();
    expect(text(byTestId(thread(), 'ask-follow-up-said'))).not.toMatch(/Not sent/u);
  });

  it('a confirmed send says it went to the owner it named, though its owner handed it on at once; the card shows who has it now', async () => {
    card = { ...drafted(), owner: ownedBy(sam) };
    const { store, thread } = await answered();
    await store.readAskCards([DRAFT]);
    // The send is confirmed; Sam hands it to Pat before the card reads it again.
    const handOn = vi.fn(() => { card = { ...card!, owner: { ...ownedBy(pat), match: 'reassigned' }, owner_set_at: '2026-11-18T12:01:00.000Z',
      owner_set_by: { ...sam, name: sam.display_name, active: true } }; });
    rpc.mockImplementation(((base: (method: string, params: Record<string, unknown>) => unknown) => async (method: string, params: Record<string, unknown>) => {
      const reply = await base(method, params);
      if (method === 'runs' && (params.request as Runs).operation === 'send_item') handOn();
      return reply;
    })(rpc.getMockImplementation()! as (method: string, params: Record<string, unknown>) => unknown));
    await store.sendAskCard(DRAFT, true);
    await flush();
    expect(handOn).toHaveBeenCalled();
    expect(text(byTestId(thread(), 'ask-follow-up-said'))).toBe('Sent to Sam');
    expect(text(byTestId(thread(), 'ask-follow-up-line'))).toMatch(/^From this chat · With Pat/u);
  });
});

describe('a refresh of a card that a change overtook is let go (read generations)', () => {
  const cardState = (store: { getState(): { askCards: { cards: Record<string, { item: OpenItemView | null; loading: boolean; said: unknown }> } } }, id = DRAFT) =>
    store.getState().askCards.cards[id]!;

  /** Ask answered, its card read once; then a refresh of it whose read is held, answering `old` when released. */
  async function refreshing(start: OpenItemView) {
    card = start;
    const asked = await answered();
    await asked.store.readAskCards([DRAFT]);
    const release = held.hold('runs');
    void asked.store.readAskCards([DRAFT]);
    await flush();
    expect(cardState(asked.store).loading).toBe(true);
    return { ...asked, release: (answer: OpenItemView = start) => release(ok(answer)) };
  }

  it('1 and 3: a send during a refresh stays sent when the earlier read answers later, settled, offering what a sent card offers', async () => {
    const { store, thread, release } = await refreshing({ ...drafted(), owner: ownedBy(sam) });
    await store.sendAskCard(DRAFT, true);
    await flush();
    expect(cardState(store).item!.state).toBe('open');
    expect(cardState(store).loading).toBe(false);
    release();
    await flush();
    expect(cardState(store).item!.state).toBe('open');
    expect(cardState(store).loading).toBe(false);
    expect(cardState(store).said).toEqual({ words: 'Sent to Sam' });
    const shown = cardOf(thread());
    expect(shown.props['data-state']).toBe('open');
    expect(byTestId(shown, 'ask-follow-up-send')).toEqual([]);
    expect(byTestId(shown, 'ask-follow-up-dismiss')).toEqual([]);
    expect(byTestId(shown, 'ask-follow-up-edit')).toHaveLength(1);
  });

  it('2: an edit during a refresh keeps the new line and date when the earlier read answers later', async () => {
    const { store, release } = await refreshing(drafted());
    expect(await store.editAskCard(DRAFT, { expected: 'Update the pricing page for Pro', due_on: '2026-11-27' })).toBe(true);
    release();
    await flush();
    expect(cardState(store).item).toMatchObject({ expected: 'Update the pricing page for Pro', due_on: '2026-11-27' });
    expect(cardState(store).loading).toBe(false);
  });

  it('2: an owner pick during a refresh keeps the new owner when the earlier read answers later', async () => {
    const { store, release } = await refreshing(drafted());
    store.toggleOwnerPicker(DRAFT);
    await flush();
    await store.pickFollowUpOwner({ membership_id: sam.membership_id, display_name: sam.display_name });
    await flush();
    release();
    await flush();
    expect(cardState(store).item!.owner.membership_id).toBe(sam.membership_id);
    expect(cardState(store).loading).toBe(false);
  });

  it('4: only the card that changed lets its refresh go; another card in the same answer takes its own', async () => {
    card = { ...drafted(), owner: ownedBy(sam) };
    const other = chatDraft(2, { owner: ownedBy(sam) });
    others.set(other.item_id, other);
    const { store } = await answered();
    await store.readAskCards([DRAFT, other.item_id]);
    const first = held.hold('runs');
    const second = held.hold('runs');
    void store.readAskCards([DRAFT, other.item_id]);
    await flush();
    await store.sendAskCard(DRAFT, true);
    await flush();
    first(ok({ ...drafted(), owner: ownedBy(sam) }));
    second(ok({ ...other, expected: 'Chat task 2, changed elsewhere' }));
    await flush();
    expect(cardState(store).item!.state).toBe('open');
    expect(cardState(store, other.item_id).item!.expected).toBe('Chat task 2, changed elsewhere');
    expect(cardState(store, other.item_id).loading).toBe(false);
  });

  it('5: a refresh with no change during it still applies', async () => {
    const { store, release } = await refreshing(drafted());
    release({ ...drafted(), expected: 'Changed elsewhere' });
    await flush();
    expect(cardState(store).item!.expected).toBe('Changed elsewhere');
    expect(cardState(store).loading).toBe(false);
  });

  it('6: a change that fails during a refresh leaves the card settled at once, as read again, and the earlier read is let go', async () => {
    const { store, thread, release } = await refreshing({ ...drafted(), owner: ownedBy(sam) });
    refuse = fail('unavailable', { retryable: false });
    await store.sendAskCard(DRAFT, true);
    await flush();
    expect(cardState(store).loading).toBe(false);
    expect(cardState(store).item!.state).toBe('unsent');
    expect(cardState(store).said).toMatchObject({ error: true });
    release();
    await flush();
    expect(cardState(store).loading).toBe(false);
    expect(byTestId(cardOf(thread()), 'ask-follow-up-send')).toHaveLength(1);
  });
});
