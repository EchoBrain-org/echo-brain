// A follow-ups list's owner line as the store keeps it (One place to look v1, F3 and F4): the filter lives in the list, so it
// survives an item page and Back, is reset when the list opens afresh, and Send and Dismiss act only on the rows it shows.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FollowUpList } from '../../src/renderer/store.js';
import type { OpenItemView } from '../../src/shared/protocol.js';
import { chatDraft, followUp, id, ME, MINA, RAFAEL, sent } from './changes-fixture.js';
import { EMPTY_SUMMARY, fail, flush, Held, ok, rpcFor, show, startStore, storeLifecycle } from './harness.js';

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../../src/renderer/api.js', () => ({ rpc, dropFile: vi.fn() }));

/** One of your meeting's follow-ups, not sent yet, for `owner`; `match: 'approver'` when ECHO found no one (Pick owner). */
const unsent = (n: number, owner: typeof MINA, match: 'name' | 'approver' = 'name'): OpenItemView => followUp(n, {
  approver: ME, owner: { ...owner, match }, state: 'unsent', sent_at: null, state_set_at: null, state_set_by: null, send_included: null, waits_on: 'approver',
});
const RECORD = followUp(1).decision!.record_sha256;
let rows: OpenItemView[];
let sends: { items: { item_id: string; include: boolean }[] }[];
let changedStates: { item_id: string; state: OpenItemView['state'] }[];
let laterDismissal: string | null;
let stateFailure: string | null;
let readFailure: string | null;
let pageSize: number;

storeLifecycle();
beforeEach(() => {
  // Two for Mina, one for Rafael, and one ECHO found no owner for.
  rows = [unsent(1, MINA), unsent(2, MINA), unsent(3, RAFAEL), unsent(4, ME, 'approver')];
  sends = [];
  changedStates = [];
  laterDismissal = null;
  stateFailure = null;
  readFailure = null;
  pageSize = Infinity;
  rpc.mockReset();
  rpc.mockImplementation(rpcFor(new Held(), {
    runs: params => {
      const request = params.request as {
        operation: string; states?: string[]; cursor?: string; item_id?: string; items?: { item_id: string; include: boolean }[]; state?: OpenItemView['state']; owner_membership_id?: string;
      };
      if (request.operation === 'items') {
        const items = rows.filter(item => !request.states || request.states.includes(item.state));
        const count = (state: OpenItemView['state']) => rows.filter(item => item.state === state).length;
        const start = Number(request.cursor ?? 0);
        return ok({ items: items.slice(start, start + pageSize), next_cursor: start + pageSize < items.length ? String(start + pageSize) : null, stages: [], summary: { ...EMPTY_SUMMARY, unsent: count('unsent'), open: count('open'), done: count('done'), not_relevant: count('not_relevant'), decisions: 1 } });
      }
      if (request.operation === 'item') {
        if (readFailure === request.item_id) return fail('timeout', { retryable: true, mutation_outcome: 'unknown' });
        const found = rows.find(item => item.item_id === request.item_id);
        return found ? ok(found) : fail('not_found');
      }
      if (request.operation === 'send') {
        sends.push({ items: request.items! });
        rows = rows.map(item => {
          const sent = request.items!.find(entry => entry.item_id === item.item_id);
          return sent ? { ...item, state: sent.include ? 'open' : 'not_relevant', sent_at: '2026-10-14T11:00:00.000Z', state_set_at: '2026-10-14T11:00:00.000Z' } : item;
        });
        return ok({ sent: request.items!.filter(entry => entry.include).length, not_relevant: 0 });
      }
      if (request.operation === 'assign') {
        const to = [MINA, RAFAEL, ME].find(person => person.membership_id === request.owner_membership_id)!;
        rows = rows.map(item => (item.item_id === request.item_id ? { ...item, owner: { ...to, match: 'picked' }, owner_set_at: '2026-10-14T11:00:00.000Z', owner_set_by: ME } : item));
        return ok({});
      }
      if (request.operation === 'set_state') {
        changedStates.push({ item_id: request.item_id!, state: request.state! });
        if (stateFailure === request.item_id) return fail('timeout', { retryable: true, mutation_outcome: 'unknown' });
        rows = rows.map(item => (item.item_id === request.item_id ? { ...item, state: request.state!, state_set_at: '2026-10-14T11:00:00.000Z', state_set_by: ME } : item));
        if (laterDismissal === request.item_id) rows[0] = { ...rows[0]!, state_set_at: '2026-10-14T11:01:00.000Z' };
        return ok({ state: request.state, state_set_at: '2026-10-14T11:00:00.000Z' });
      }
      return fail('unavailable', { retryable: true });
    },
  }, () => ({ active: [], archived: [] })));
});

type Store = Awaited<ReturnType<typeof startStore>>;
const list = (store: Store) => store.followUpShown() as FollowUpList;
const ticked = (store: Store) => Object.keys(list(store).ticks).filter(id => list(store).ticks[id]).sort();

/** Signed in, on the meeting's follow-ups, every row ticked by its first read. */
async function meeting(): Promise<Store> {
  const store = await startStore();
  await store.openFollowUps('record', RECORD, 'Pilot planning');
  await flush();
  expect(ticked(store)).toEqual([id(1), id(2), id(3), id(4)]);
  return store;
}

describe('a follow-ups list\'s owner filter', () => {
  it('unticks the rows it hides, so Send sends only the ticked rows you see', async () => {
    const store = await meeting();
    store.filterOwner(MINA.membership_id);
    expect(list(store).owner).toBe(MINA.membership_id);
    expect(ticked(store)).toEqual([id(1), id(2)]);
    await store.sendTicked(true);
    expect(sends.map(send => send.items)).toEqual([[{ item_id: id(1), include: true }, { item_id: id(2), include: true }]]);
    // Its rows went to Mina: still hers, so the filter holds.
    expect(list(store).owner).toBe(MINA.membership_id);
    expect(list(store).said).toEqual({ words: 'Sent 2 to Mina' });
  });

  it('never sends a ticked row it hides, however it came to be ticked', async () => {
    const store = await meeting();
    store.filterOwner('none');
    expect(ticked(store)).toEqual([id(4)]);
    // Ticked behind the filter's back: it does not show, so it does not go.
    store.tickFollowUp(id(3));
    await store.sendTicked(false);
    expect(sends.map(send => send.items)).toEqual([[{ item_id: id(4), include: false }]]);
  });

  it('shows everyone again when picked again or on All, ticking nothing back', async () => {
    const store = await meeting();
    store.filterOwner(RAFAEL.membership_id);
    store.filterOwner(RAFAEL.membership_id);
    expect(list(store).owner).toBeUndefined();
    expect(ticked(store)).toEqual([id(3)]);
    store.filterOwner(MINA.membership_id);
    store.filterOwner(null);
    expect(list(store).owner).toBeUndefined();
    expect(ticked(store)).toEqual([]);
  });

  it('survives a row\'s page and Back, and is reset when the list opens afresh', async () => {
    const store = await meeting();
    store.filterOwner(MINA.membership_id);
    await store.openFollowUp(id(2), rows[1]!);
    await flush();
    expect(store.followUpShown()?.kind).toBe('item');
    store.closeFollowUp();
    await flush();
    expect(list(store)).toMatchObject({ kind: 'list', owner: MINA.membership_id, opened: id(2) });
    // Opened again from where it was opened over (its meeting's line, Home's Send row): Back to it, as it was.
    await store.openFollowUps('record', RECORD, 'Pilot planning');
    expect(list(store).owner).toBe(MINA.membership_id);
    // Closed, then opened afresh: everyone's.
    store.closeFollowUp();
    await store.openFollowUps('record', RECORD, 'Pilot planning');
    await flush();
    expect(list(store).owner).toBeUndefined();
    store.filterOwner(MINA.membership_id);
    await store.openYourFollowUps();
    await flush();
    expect(list(store)).toMatchObject({ scope: 'involved' });
    expect(list(store).owner).toBeUndefined();
  });

  it('falls back to everyone\'s for good once none of the rows read is that owner\'s: a later read bringing one back filters nothing', async () => {
    // Yours, its Done folded: Mina, Rafael and you each hold one open.
    rows = [sent(1, MINA), sent(2, RAFAEL), sent(3, ME)];
    const store = await startStore();
    await store.openYourFollowUps();
    await flush();
    store.filterOwner(MINA.membership_id);
    // Her one row marked done on its page, then Back: the list is read again as far as it shows (its current work), so none of hers.
    await store.openFollowUp(id(1), rows[0]!);
    await flush();
    await store.setFollowUpState('done');
    store.closeFollowUp();
    await flush();
    expect(list(store).items.map(item => item.item_id)).toEqual([id(2), id(3)]);
    expect(list(store).owner).toBeUndefined();
    // Done opened: her done row is read back in, and everyone's still show, as All said they would.
    store.toggleClosedGroup('done');
    await flush();
    expect(list(store).items.map(item => item.item_id)).toEqual([id(2), id(3), id(1)]);
    expect(list(store).owner).toBeUndefined();
  });

  it('falls back to everyone\'s too when its owner\'s last row is given to someone else from the list', async () => {
    const store = await meeting();
    store.filterOwner(RAFAEL.membership_id);
    store.toggleOwnerPicker(id(3));
    await flush();
    await store.pickFollowUpOwner({ membership_id: MINA.membership_id, display_name: MINA.name });
    expect(list(store).items.find(item => item.item_id === id(3))?.owner.membership_id).toBe(MINA.membership_id);
    expect(list(store).owner).toBeUndefined();
  });

  it('does nothing while a change is on its way', async () => {
    const store = await meeting();
    const sending = store.sendTicked(true);
    store.filterOwner(MINA.membership_id);
    expect(list(store).owner).toBeUndefined();
    await sending;
  });
});


describe('selection and bulk dismissal', () => {
  async function yours() {
    const store = await startStore();
    await store.openYourFollowUps();
    await flush();
    return store;
  }

  it('selects only visible eligible rows and Clear selection removes their ticks without writing', async () => {
    rows = [unsent(1, MINA), sent(2, MINA), sent(3, RAFAEL), chatDraft(1),
      sent(4, MINA, { state: 'done' }), sent(5, MINA, { can: { set_state: false, assign: false, edit: false, send: false } })];
    const store = await yours();
    store.filterOwner(MINA.membership_id);
    store.selectFollowUps(true);
    expect(ticked(store)).toEqual([id(1), id(2)]);
    store.tickFollowUp(id(3));
    store.tickFollowUp(id(5));
    expect(ticked(store)).toEqual([id(1), id(2)]);
    store.filterOwner(null);
    expect(ticked(store)).toEqual([id(1), id(2)]);
    store.selectFollowUps(true);
    expect(ticked(store)).toEqual([id(1), id(2), id(3), 'itm_chat-0001']);
    expect(store.tickedRows(list(store), 'send').map(row => row.item_id)).toEqual([id(1)]);
    store.selectFollowUps(false);
    expect(ticked(store)).toEqual([]);
    expect(sends).toEqual([]);
    expect(changedStates).toEqual([]);
  });

  it('selects only the project rows already loaded, leaving a later page unchecked', async () => {
    rows = [sent(1, MINA), sent(2, MINA), sent(3, RAFAEL)];
    pageSize = 2;
    const store = await startStore();
    await store.openFollowUps('project', 'project', 'Pilot');
    store.selectFollowUps(true);
    expect(ticked(store)).toEqual([id(1), id(2)]);
    await store.moreFollowUps();
    expect(ticked(store)).toEqual([id(1), id(2)]);
    store.selectFollowUps(true);
    expect(ticked(store)).toEqual([id(1), id(2), id(3)]);
  });

  it('dismisses selected unsent and Open rows, and reopens only the confirmed Open dismissals on Undo', async () => {
    rows = [unsent(1, MINA), sent(2, MINA), sent(3, RAFAEL), sent(4, RAFAEL, { state: 'done' })];
    const store = await yours();
    store.selectFollowUps(true);
    await store.sendTicked(false);
    expect(sends).toEqual([{ items: [{ item_id: id(1), include: false }] }]);
    expect(changedStates).toEqual([2, 3].map(n => ({ item_id: id(n), state: 'not_relevant' })));
    expect(list(store).summary?.not_relevant).toBe(3);
    expect(list(store).items).toEqual([]);
    expect(list(store).said).toEqual({ words: 'Dismissed 3 · See Dismissed for other items.', undo: true });
    expect(list(store).undoDismissals?.map(item => item.item_id)).toEqual([id(2), id(3)]);
    expect(ticked(store)).toEqual([]);
    await store.undoFollowUp();
    expect(changedStates.slice(2)).toEqual([2, 3].map(n => ({ item_id: id(n), state: 'open' })));
    expect(list(store).items.map(item => item.item_id)).toEqual([id(2), id(3)]);
    expect(list(store).said).toEqual({ words: 'Reopened 2' });
  });

  it('stops on a failed Open dismissal, keeps remaining selections, and says how many went', async () => {
    rows = [sent(1, MINA), sent(2, MINA), sent(3, RAFAEL)];
    stateFailure = id(2);
    const store = await yours();
    store.selectFollowUps(true);
    await store.sendTicked(false);
    expect(changedStates).toEqual([1, 2].map(n => ({ item_id: id(n), state: 'not_relevant' })));
    expect(list(store).said).toEqual({ words: 'Dismissed · 2 not dismissed, try again', error: true, undo: true });
    expect(ticked(store)).toEqual([id(2), id(3)]);
    expect(store.getState().followUps?.changed).toBe(true);
  });

  it('does not carry a draft selection over to the open task after Send and Back', async () => {
    const store = await meeting();
    await store.openFollowUp(id(1), rows[0]!);
    await store.sendFollowUp(true);
    store.closeFollowUp();
    await flush();
    expect(rows[0]!.state).toBe('open');
    expect(ticked(store)).toEqual([id(2), id(3), id(4)]);
    await store.sendTicked(false);
    expect(changedStates).toEqual([]);
  });

  it('clears a selected open row when a reread changes its owner', async () => {
    rows = [sent(1, MINA)];
    const store = await yours();
    store.selectFollowUps(true);
    rows[0] = { ...rows[0]!, owner: { ...RAFAEL, match: 'reassigned' }, owner_set_at: '2026-10-14T11:00:00.000Z', owner_set_by: ME };
    await show(store);
    await flush();
    expect(list(store).items[0]?.owner.membership_id).toBe(RAFAEL.membership_id);
    expect(ticked(store)).toEqual([]);
  });

  it('does not dismiss an Open row reassigned since selection, even without an owner filter', async () => {
    rows = [sent(1, MINA)];
    const store = await yours();
    store.selectFollowUps(true);
    rows[0] = { ...rows[0]!, owner: { ...RAFAEL, match: 'reassigned' }, owner_set_at: '2026-10-14T11:00:00.000Z', owner_set_by: ME };
    await store.sendTicked(false);
    expect(changedStates).toEqual([]);
    expect(list(store).said).toEqual({ words: 'That changed meanwhile.', error: true });
  });

  it('never reopens a later dismissal by the same person on another device', async () => {
    rows = [sent(1, MINA)];
    const store = await yours();
    store.selectFollowUps(true);
    laterDismissal = id(1);
    await store.sendTicked(false);
    expect(list(store).said?.undo).toBeUndefined();
    await store.undoFollowUp();
    expect(changedStates).toEqual([{ item_id: id(1), state: 'not_relevant' }]);
  });

  it('does not count a failed preflight read as a dismissal whose reply was lost', async () => {
    rows = [sent(1, MINA)];
    const store = await yours();
    store.selectFollowUps(true);
    rows[0] = { ...rows[0]!, state: 'not_relevant' };
    readFailure = id(1);
    await store.sendTicked(false);
    expect(changedStates).toEqual([]);
    expect(list(store).said?.error).toBe(true);
    expect(store.getState().followUps?.changed).toBe(false);
  });

  it('does not dismiss a row that changed since selection or reopen one that changed since dismissal', async () => {
    rows = [sent(1, MINA), sent(2, MINA)];
    const store = await yours();
    store.tickFollowUp(id(1));
    rows[0] = { ...rows[0]!, state: 'done' };
    await store.sendTicked(false);
    expect(changedStates).toEqual([]);
    expect(list(store).said).toEqual({ words: 'That changed meanwhile.', error: true });
    store.tickFollowUp(id(2));
    await store.sendTicked(false);
    expect(list(store).said?.undo).toBe(true);
    rows[1] = { ...rows[1]!, state: 'done', state_set_by: MINA };
    await store.undoFollowUp();
    expect(changedStates).toEqual([{ item_id: id(2), state: 'not_relevant' }]);
    expect(list(store).said).toEqual({ words: '1 not reopened. See Dismissed.', error: true });
  });
});
