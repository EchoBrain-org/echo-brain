import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ListItem } from '../../src/shared/protocol.js';
import { ACCOUNT, fail, flush, Held, ok, project, rpcFor, show, startStore, storeLifecycle, wake } from './harness.js';

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../../src/renderer/api.js', () => ({ rpc, dropFile: vi.fn() }));
const apollo = project(1, 30, { name: 'Apollo' }), beacon = project(2, 29, { name: 'Beacon' });
const row = (title: string, extra: Partial<ListItem> = {}): ListItem => ({ ref: { kind: 'note', id: `ctx_${title}` }, title,
  added_at: '2026-10-20T10:00:00.000Z', visibility: 'only-me', projects: [], ...extra });
const note = row('Supplier call notes', { projects: ['Apollo'] });
const meeting = row('Pricing review', { ref: { kind: 'meeting', id: `sha256:${'7'.repeat(64)}` } });
let held: Held;
let signedIn: boolean;
storeLifecycle();
beforeEach(() => {
  held = new Held(); signedIn = true;
  rpc.mockReset();
  rpc.mockImplementation(rpcFor(held, {
    'app.status': () => ok(signedIn ? { signed_in: true, account: ACCOUNT } : { signed_in: false, account: null }),
    'projects.read': () => ok(apollo),
    'projects.change': () => ok(null),
    'list.page': () => ok({ items: [meeting, note], next_cursor: null, meetings_held: false }),
    'notes.submit': params => ok({ request_id: params.request_id, audience: params.audience }),
    'open.ref': () => ok({ kind: 'note', content: { context_id: note.ref.id, title: note.title, text: 'Supplier called.', received_at: note.added_at,
      audience: 'only-me', project_ids: [apollo.project_id] } }),
  }, () => ({ active: [apollo, beacon], archived: [] })));
});
const calls = (method: string) => rpc.mock.calls.filter(([name]) => name === method).map(([, params]) => params);
const override = (method: string, reply: (params: Record<string, unknown>) => unknown) => {
  const fallback = rpc.getMockImplementation()!;
  rpc.mockImplementation(async (name, params) => name === method ? reply(params) : fallback(name, params));
};

describe('Only me reads and changes', () => {
  it('reads a long note page by page, each page added to the last', async () => {
    override('open.ref', params => ok({ kind: 'note', content: { context_id: note.ref.id, title: note.title, text: params.cursor ? ' second page' : 'first page',
      received_at: note.added_at, audience: 'only-me', project_ids: [] }, next_cursor: params.cursor ? null : 'p2' }));
    const store = await startStore(); await store.openOnlyMe(); await store.openListItem(note); await flush();
    expect(store.getState().reader).toMatchObject({ content: { text: 'first page' }, importedNext: 'p2' });
    store.moreImportedMeeting(); await flush();
    expect(calls('open.ref')[1]).toMatchObject({ ref: note.ref, cursor: 'p2' });
    expect(store.getState().reader).toMatchObject({ content: { text: 'first page second page' }, importedNext: null });
  });

  it('renames a project in every loaded row without dropping the rows More read', async () => {
    const rows = Array.from({ length: 11 }, (_, index) => row(`Note ${index}`, { added_at: new Date(Date.parse('2026-10-20T10:00:00Z') - index * 3600000).toISOString(), projects: index === 2 || index === 10 ? ['Apollo'] : [] }));
    override('projects.change', () => {
      for (const index of [2, 10]) rows[index] = { ...rows[index]!, projects: ['Apollo 2'] };
      return ok(null);
    });
    override('list.page', params => ok({ items: params.cursor ? rows.slice(10) : rows.slice(0, 10), next_cursor: params.cursor ? null : 'c2', meetings_held: false }));
    const store = await startStore();
    await store.openOnlyMe(); await store.moreList(); await flush();
    expect(store.getState().list?.items).toHaveLength(11);
    store.toggleProjectSettings(apollo, 'sidebar'); store.beginProjectRename(); store.setProjectRename('Apollo 2'); store.confirmProjectSetting(); await flush();
    expect(store.getState().toast).toBe('Renamed to Apollo 2');
    expect(store.getState().route).toEqual({ page: 'only-me' });
    expect(store.getState().list?.items).toHaveLength(11);
    expect([2, 10].map(index => store.getState().list?.items[index]?.projects)).toEqual([['Apollo 2'], ['Apollo 2']]);
    expect(calls('list.page')).toHaveLength(3);
    expect(calls('list.page')[2]).not.toHaveProperty('cursor');
  });

  it('opens an item by ref, can file it elsewhere but cannot remove it from Only me, and keeps the list on Back', async () => {
    const store = await startStore(); await store.openOnlyMe(); await store.openListItem(note); await flush();
    const reader = store.getState().reader!;
    expect(reader.from).toEqual({ kind: 'only-me' });
    expect(calls('open.ref')[0].ref).toEqual(note.ref);
    expect(store.hasReaderMenu(reader)).toBe(true);
    expect(store.canFile(reader)).toBe(true);
    expect(store.removableFrom()).toBeNull();
    expect(store.projectChoices().map(project => project.name)).toEqual(['Beacon']);
    expect(store.hasReaderMenu({ ...reader, ref: meeting.ref })).toBe(false);
    store.closeReader();
    expect(store.getState().route).toEqual({ page: 'only-me' });
    expect(store.getState().list?.items).toEqual([meeting, note]);
  });

  it('a recovered document receipt after Back replaces older pages and invalidates an outstanding More', async () => {
    override('app.status', () => ok({ signed_in: true, account: ACCOUNT, document_reviews: true }));
    const old = row('Schedule', { ref: { kind: 'document', id: 'doc_old' } });
    const saved = row('Schedule', { ref: { kind: 'document', id: 'doc_saved' } });
    const store = await startStore();
    held.hold('list.page')(ok({ items: [note], next_cursor: 'page2' }));
    await store.openOnlyMe();
    held.hold('list.page')(ok({ items: [old], next_cursor: 'page3' }));
    await store.moreList();
    await store.openListItem(note);
    const receipt = held.hold('documents.review');
    const opening = store.reviewNote({ op: 'open', context_id: note.ref.id });
    store.closeReader();
    const third = held.hold('list.page');
    const more = store.moreList();
    const fresh = held.hold('list.page');
    receipt(ok({ kind: 'saved', document: { document_id: saved.ref.id } }));
    await opening;
    expect(store.getState().list?.items).toEqual([]);
    fresh(ok({ items: [saved, note], next_cursor: null }));
    await flush();
    third(ok({ items: [meeting], next_cursor: 'page4' }));
    await more;
    expect(store.getState().list).toMatchObject({ items: [saved, note], next: null });
    expect(store.getState().reader).toBeNull();
  });

  it('drops an unsent correction when the draft changes and keeps a late receipt out of another account', async () => {
    let member: string = ACCOUNT.membership_id;
    override('app.status', () => ok({ signed_in: true, account: { ...ACCOUNT, membership_id: member }, document_reviews: true }));
    const store = await startStore();
    await store.openPrivateNoteFromHome(note.ref.id, ACCOUNT);
    const open = { op: 'open', context_id: note.ref.id } as const;
    store.setReviewCorrection({ token: 'original', replacements: ['Friday'] });
    held.hold('documents.review')(ok({ kind: 'draft', token: 'new' }));
    await store.reviewNote(open);
    expect(store.getState().reader?.correction).toBeUndefined();
    store.setReviewCorrection({ token: 'new', replacements: ['Saturday'] });
    const receipt = held.hold('documents.review');
    const opening = store.reviewNote(open);
    member = 'other';
    await store.refreshStatus();
    expect(store.getState().reader).toBeNull();
    await store.openOnlyMe();
    const reads = calls('list.page').length;
    receipt(ok({ kind: 'saved' }));
    await opening;
    expect(calls('list.page')).toHaveLength(reads);
  });

  it('hands back a review call that finished after its note was left, without touching another note', async () => {
    override('app.status', () => ok({ signed_in: true, account: ACCOUNT, document_reviews: true }));
    const store = await startStore();
    await store.openPrivateNoteFromHome(note.ref.id, ACCOUNT);
    const draft = ok({ kind: 'draft', token: 'new' });
    const reply = held.hold('documents.review');
    const preparing = store.reviewNote({ op: 'prepare', context_id: note.ref.id, document_id: 'doc_schedule' });
    store.goHome();
    reply(draft);
    expect(await preparing).toEqual(draft);
    expect(store.getState().reader).toBeNull();
  });

  it('reads Home\'s private notes with Home, on a return and after a private save here, never on a timer', async () => {
    override('app.status', () => ok(signedIn ? { signed_in: true, account: ACCOUNT, document_reviews: true } : { signed_in: false, account: null }));
    const store = await startStore();
    const reads = () => calls('list.page').filter(params => (params.scope as { kind: string }).kind === 'only-me').length;
    expect(store.getState().privateNotes).toEqual([note]);
    expect(reads()).toBe(1);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(reads()).toBe(1);
    await show(store); await flush();
    expect(reads()).toBe(2);
    store.openCapture(); store.setComposeText('Move the review to Thursday.'); await store.sendCompose(); await flush();
    expect(reads()).toBe(3);
    override('list.page', () => fail('unavailable'));
    await show(store); await flush();
    expect(store.getState().privateNotes).toEqual([note]);
    signedIn = false; await store.refreshStatus(); await flush();
    expect(store.getState().privateNotes).toEqual([]);
  });

  it('signals arriving private notes, refreshes Home and the open list, and uses the Authority clock', async () => {
    vi.setSystemTime(new Date('2030-01-01T00:00:00.000Z'));
    let latest = note.added_at;
    let privateRows = [note];
    override('app.status', () => ok({ signed_in: true, account: ACCOUNT, document_reviews: true }));
    override('projects.activity', () => ok({ items: [], latest_private_note_at: latest }));
    override('list.page', () => ok({ items: privateRows, next_cursor: null, meetings_held: false }));
    const store = await startStore();
    expect(store.getState().news.size).toBe(0);
    latest = '2026-10-20T10:00:01.000Z';
    const phone = row('Phone note', { added_at: latest });
    privateRows = [phone, note];
    await wake(); await flush();
    expect(store.getState().news.has('only-me')).toBe(true);
    expect(store.getState().privateNotes).toEqual(privateRows);
    expect(store.needsCount()).toBe(0);
    expect(calls('notice.show')).toEqual([]);
    await store.openOnlyMe();
    expect(store.getState().news.has('only-me')).toBe(false);
    latest = '2026-10-20T10:00:02.000Z';
    privateRows = [row('Second phone note', { added_at: latest }), ...privateRows];
    await wake(); await flush();
    expect(store.getState().list?.items).toEqual(privateRows);
    expect(store.getState().news.size).toBe(0);
  });

  it('leaves a note quiet when the list showed it before the activity check', async () => {
    let latest: string | null = null;
    override('projects.activity', () => ok({ items: [], latest_private_note_at: latest }));
    const store = await startStore();
    latest = note.added_at;
    await store.openOnlyMe();
    expect(store.getState().list?.items).toContainEqual(note);
    store.goHome();
    await wake(); await flush();
    expect(store.getState().news.has('only-me')).toBe(false);
  });

  it.each([true, false])('acknowledges an arrival under Ask only if the feed becomes visible (revealed %s)', async revealed => {
    let latest: string | null = null;
    override('projects.activity', () => ok({ items: [], latest_private_note_at: latest }));
    override('list.page', () => ok({ items: latest ? [note] : [], next_cursor: null, meetings_held: false }));
    const store = await startStore();
    await store.openOnlyMe();
    override('ask.run', () => fail('unavailable'));
    await store.ask('What changed?');
    expect(store.askOnScreen()).toBe(true);
    latest = note.added_at;
    await wake(); await flush();
    expect(store.getState().news.has('only-me')).toBe(true);
    if (revealed) {
      store.closeAsk();
      expect(store.getState().list?.items).toEqual([note]);
    }
    store.goHome();
    expect(store.getState().news.has('only-me')).toBe(!revealed);
  });

  it('retries a failed capture feed read at the next activity check', async () => {
    let latest: string | null = null;
    let failed = false;
    const phone = row('Phone note');
    override('projects.activity', () => ok({ items: [], latest_private_note_at: latest }));
    override('list.page', () => failed ? fail('unavailable') : ok({ items: latest === null ? [] : [phone], next_cursor: null, meetings_held: false }));
    const store = await startStore();
    await store.openOnlyMe();
    latest = phone.added_at;
    failed = true;
    await wake(); await flush();
    expect(store.getState().list?.items).toEqual([]);
    failed = false;
    await wake(); await flush();
    expect(store.getState().list?.items).toEqual([phone]);
  });

  it('keeps a local capture quiet and detects a later remote capture without Home reviews enabled', async () => {
    let latest: string | null = null;
    override('projects.activity', () => ok({ items: [], latest_private_note_at: latest }));
    override('notes.submit', params => {
      latest = '2026-10-20T10:00:01.000Z';
      return ok({ request_id: params.request_id, audience: params.audience, received_at: latest });
    });
    const store = await startStore();
    store.openCapture(); store.setComposeText('Saved here'); await store.sendCompose();
    await wake(); await flush();
    expect(store.getState().news.size).toBe(0);
    expect(calls('list.page')).toEqual([]);
    latest = '2026-10-20T10:00:02.000Z';
    await wake(); await flush();
    expect(store.getState().news.has('only-me')).toBe(true);
    expect(calls('list.page')).toEqual([]);
  });

  it('dots a shared capture from another device, refreshes its opened feed, and keeps teammate dots on a local save', async () => {
    let ownAt: string | null = null;
    let otherAt: string | null = null;
    let feed: ListItem[] = [];
    override('projects.activity', () => ok({ items: [{ project_id: apollo.project_id, latest_at: otherAt, latest_own_note_at: ownAt }], latest_private_note_at: null }));
    override('list.page', () => ok({ items: feed, next_cursor: null, meetings_held: false }));
    override('notes.submit', params => {
      ownAt = new Date(Date.now() + 4000).toISOString();
      return ok({ request_id: params.request_id, audience: params.audience, received_at: ownAt });
    });
    const store = await startStore();
    ownAt = new Date(Date.now() + 1000).toISOString();
    feed = [row('Captured elsewhere', { added_at: ownAt, visibility: 'project' })];
    await wake(); await flush();
    expect([...store.getState().news]).toEqual([apollo.project_id]);
    await store.openProject(apollo);
    expect(store.getState().news.size).toBe(0);
    ownAt = new Date(Date.now() + 2000).toISOString();
    feed = [row('Another capture', { added_at: ownAt, visibility: 'project' }), ...feed];
    await wake(); await flush();
    expect(store.getState().list?.items).toEqual(feed);
    store.goHome();
    otherAt = new Date(Date.now() + 3000).toISOString();
    await wake(); await flush();
    expect([...store.getState().news]).toEqual([apollo.project_id]);
    store.openCapture(); store.setComposeText('Saved here'); store.openProjects(); store.tickProject(apollo); store.closeProjects(); await store.sendCompose();
    await wake(); await flush();
    expect([...store.getState().news]).toEqual([apollo.project_id]);
  });

  it('drops a late private-note activity reply after switching accounts', async () => {
    let member: string = ACCOUNT.membership_id;
    override('app.status', () => ok({ signed_in: true, account: { ...ACCOUNT, membership_id: member } }));
    override('projects.activity', () => ok({ items: [], latest_private_note_at: null }));
    const store = await startStore();
    const activity = held.hold('projects.activity');
    await wake(); await flush();
    member = 'other-member';
    await store.refreshStatus(); await flush();
    activity(ok({ items: [], latest_private_note_at: new Date(Date.now() + 1000).toISOString() }));
    await flush();
    expect(store.getState().news.size).toBe(0);
    expect(store.getState().privateNotes).toEqual([]);
  });

  it('leaves Home\'s private notes unread while document reviews are off', async () => {
    const store = await startStore();
    await show(store); await flush();
    expect(calls('list.page')).toEqual([]);
    expect(store.getState().privateNotes).toEqual([]);
  });

  it('signing out clears Only me and its reader; signing in again lands on Home', async () => {
    const store = await startStore(); await store.openOnlyMe(); await store.openListItem(note);
    signedIn = false; await store.refreshStatus(); await flush();
    expect(store.getState()).toMatchObject({ route: { page: 'home' }, list: null, reader: null, barScope: { kind: 'global' } });
    signedIn = true; await store.refreshStatus(); await flush();
    expect(store.getState()).toMatchObject({ route: { page: 'home' }, list: null, reader: null });
  });

  it('a quiet save read holds the old meetings until the index is ready', async () => {
    const responses = [
      { items: [meeting, note], next_cursor: null, meetings_held: false },
      { items: [row('Held notes'), note], next_cursor: null, meetings_held: true },
      { items: [row('Indexed notes'), row('Held notes'), meeting, note], next_cursor: null, meetings_held: false },
    ];
    override('list.page', () => ok(responses.shift()));
    const store = await startStore(); await store.openOnlyMe();
    store.openCompose(); store.setComposeText('Held notes'); await store.sendCompose(); await flush();
    expect(calls('list.page')).toHaveLength(2);
    expect(store.getState().list?.items).toEqual([meeting, note]);
    store.openCompose(); store.setComposeText('Indexed notes'); await store.sendCompose(); await flush();
    expect(store.getState().list?.items.map(row => row.title)).toEqual(['Indexed notes', 'Held notes', 'Pricing review', 'Supplier call notes']);
  });

  it('Try again reads an unavailable list again without signing out', async () => {
    let first = true;
    override('list.page', () => first ? (first = false, fail('unavailable', { retryable: true })) : ok({ items: [note], next_cursor: null, meetings_held: false }));
    const store = await startStore(); await store.openOnlyMe();
    expect(store.getState().list).toMatchObject({ failure: { code: 'unavailable' }, items: [] });
    await store.retryList(); await flush();
    expect(store.getState().list?.items).toEqual([note]);
    expect(store.getState().list?.failure).toBeUndefined();
    expect(calls('list.page')).toHaveLength(2);
    expect(store.getState().status?.signed_in).toBe(true);
  });

  it.each(['project', 'only-me'] as const)('a refused %s list checks the account once per visit and does not sign out the same account', async scope => {
    override('list.page', () => fail('unauthorized'));
    const store = await startStore(); const before = calls('app.status').length;
    if (scope === 'project') await store.openProject(apollo); else await store.openOnlyMe();
    await flush();
    expect(store.getState().list?.failure?.code).toBe(scope === 'project' ? 'not_found' : 'unauthorized');
    expect(store.getState().status?.signed_in).toBe(true);
    expect(calls('app.status')).toHaveLength(before + 1);
    if (scope === 'project') await store.retryList();
    await vi.advanceTimersByTimeAsync(1000); await flush();
    expect(calls('app.status')).toHaveLength(before + 1);
  });
});
