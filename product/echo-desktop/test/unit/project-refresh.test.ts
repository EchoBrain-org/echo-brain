import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectSummary } from '../../src/shared/protocol.js';
import { ACCOUNT, cover, fail, flush, Held, listed, moved, names, numbered, ok, ordered, project, reads, rpcFor, show, startStore, storeLifecycle, uncover } from './harness.js';

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../../src/renderer/api.js', () => ({ rpc, dropFile: vi.fn() }));

const apollo = project(1, 30, { name: 'Apollo' });
let membership: string;
let active: ProjectSummary[];
let archived: ProjectSummary[];
let jira: string;
let spaces: string[];
let held: Held;
const activeLists = () => rpc.mock.calls.filter(([method, params]) => method === 'projects.list' && (params as { status?: string }).status !== 'archived');

storeLifecycle();
beforeEach(() => {
  membership = 'member';
  active = [apollo];
  archived = [];
  jira = 'CURRENT';
  spaces = ['one', 'two'];
  held = new Held();
  rpc.mockReset();
  rpc.mockImplementation(rpcFor(held, {
    'app.status': () => ok({ signed_in: true, account: { ...ACCOUNT, membership_id: membership } }),
    'account.tools': () => ok({ tools: [{ tool_id: 'jira', status: 'linked' }, { tool_id: 'confluence', status: 'linked' }] }),
    'projects.toolRead': ({ tool_id }) => ok(tool_id === 'jira' ? reads([jira], true) : reads(tool_id === 'confluence' ? spaces : [])),
    'projects.toolChoices': () => ok({ items: spaces.map(id => ({ id, name: id, key: id })), next_cursor: null }),
    'projects.toolSet': params => { jira = (params.containers as string[])[0]!; return ok(reads([jira], true)); },
  }, () => ({ active, archived })));
});

const catalog = () => ok({ tools: [{ tool_id: 'jira', status: 'linked' }, { tool_id: 'confluence', status: 'linked' }] });

describe('project tool-read replies', () => {
  it('ignores a previous catalog before it can request a mapping', async () => {
    const store = await startStore();
    const stale = held.hold('account.tools');
    await store.openProject(apollo);
    await store.openProject(apollo);
    await flush();
    stale(catalog());
    await flush();
    expect(rpc.mock.calls.filter(([method]) => method === 'projects.toolRead')).toHaveLength(2);
    expect(store.getState().projectReads).toMatchObject({ available: true, jira: ['CURRENT'], confluence: ['one', 'two'] });
  });

  it('ignores the earlier opening of the same project, for tools and both mappings', async () => {
    const store = await startStore();
    const tools = held.hold('account.tools');
    const jiraReply = held.hold('projects.toolRead:jira');
    const confluence = held.hold('projects.toolRead:confluence');
    await store.openProject(apollo);
    tools(catalog());
    await flush();
    await store.openProject(apollo);
    await flush();
    expect(store.getState().projectReads).toMatchObject({ available: true, jira: ['CURRENT'], confluence: ['one', 'two'] });
    jiraReply(ok(reads(['OLD'], true)));
    confluence(ok(reads(['old'])));
    await flush();
    expect(store.getState().projectReads).toMatchObject({ available: true, jira: ['CURRENT'], confluence: ['one', 'two'] });
  });

  it('ignores the earlier opening while the later one still has its fields unknown', async () => {
    const store = await startStore();
    const first = ['account.tools', 'projects.toolRead:jira', 'projects.toolRead:confluence', 'projects.toolRead:granola'].map(method => held.hold(method));
    await store.openProject(apollo);
    first[0]!(catalog());
    await flush();
    const second = ['account.tools', 'projects.toolRead:jira', 'projects.toolRead:confluence', 'projects.toolRead:granola'].map(method => held.hold(method));
    await store.openProject(apollo);
    first[1]!(ok(reads(['OLD'], true)));
    first[2]!(ok(reads(['9'])));
    first[3]!(ok(reads(['old'])));
    await flush();
    expect(store.getState().projectReads).toEqual({ project_id: apollo.project_id, seq: expect.any(Number) });
    second[0]!(catalog());
    await flush();
    second[1]!(ok(reads(['NEW'], true)));
    await flush();
    expect(store.getState().projectReads).toMatchObject({ jira: ['NEW'] });
    second[2]!(ok(reads([])));
    second[3]!(ok(reads([])));
  });

  it('forgets project reads when the account changes and drops the old replies', async () => {
    const store = await startStore();
    const jiraReply = held.hold('projects.toolRead:jira');
    await store.openProject(apollo);
    membership = 'someone-else';
    await store.refreshStatus();
    await flush();
    expect(store.getState().projectReads).toBeNull();
    jiraReply(ok(reads(['PRIVATE'], true)));
    await flush();
    expect(store.getState().projectReads).toBeNull();
  });

  it('lets still-unknown tool fields finish after Save without replacing the saved field', async () => {
    const store = await startStore();
    const initialTools = held.hold('account.tools');
    const initialJira = held.hold('projects.toolRead:jira');
    const initialConfluence = held.hold('projects.toolRead:confluence');
    await store.openProject(apollo);
    initialTools(catalog());
    await flush();
    const sheetTools = held.hold('account.tools');
    const sheetConfluence = held.hold('projects.toolRead:confluence');
    store.openProjectTools(apollo);
    sheetTools(catalog());
    await flush();
    store.setProjectJira('SAVED');
    await store.saveProjectTools();
    initialJira(ok(reads(['OLD'], true)));
    initialConfluence(ok(reads(['one', 'two'])));
    sheetConfluence(ok(reads([])));
    await flush();
    expect(store.getState().projectReads).toMatchObject({ available: true, jira: ['SAVED'], confluence: ['one', 'two'] });
  });

  it('shows what the Authority has after a reload of a setting whose save was not confirmed', async () => {
    const store = await startStore();
    await store.openProject(apollo);
    await flush();
    store.openProjectTools(apollo);
    await flush();
    store.setProjectJira('NEW');
    held.hold('projects.toolSet:jira')(fail('timeout', { retryable: true, mutation_outcome: 'unknown' }));
    jira = 'NEW';
    await store.saveProjectTools();
    expect(store.getState().projectSettings?.jira?.status).toBe('failed');
    store.reloadProjectTool('jira');
    await flush();
    store.cancelProjectSettingsAction();
    expect(store.getState().projectReads?.jira).toEqual(['NEW']);
  });
});

/** Here a list changed elsewhere moves the projects fingerprint by itself; `moved` moves it by hand. */
describe('project lists on foreground refresh', () => {
  it('a role changed elsewhere empties the bar when your projects are asked for again', async () => {
    const store = await startStore();
    store.setBarText('apollo');
    active = [{ ...apollo, role: 'member' }];
    await store.loadProjects();
    expect(store.getState().projects.items[0]?.role).toBe('member');
    expect(store.getState().barText).toBe('');
  });

  it('says when your projects could not be read, and keeps the ones it has', async () => {
    const store = await startStore();
    held.hold('projects.list')(fail('unavailable', { retryable: true }));
    await store.loadProjects();
    expect(store.getState().projects).toMatchObject({ items: [apollo], loading: false, failure: { code: 'unavailable' } });
  });

  it('a list asked for by one account never lands in another', async () => {
    const theirs = await rpcFor(new Held(), {}, () => ({ active, archived }))('projects.list', {});
    const store = await startStore();
    const reading = held.hold('projects.list');
    const loading = store.loadProjects();
    await flush();
    membership = 'someone-else';
    active = [];
    await store.refreshStatus();
    await flush();
    reading(theirs);
    await loading;
    expect(store.getState().projects).toMatchObject({ items: [], loading: false });
  });

  it('a role changed elsewhere is a change of access: the refresh empties the bar', async () => {
    const store = await startStore();
    store.setBarText('apollo');
    expect(store.getState().barText).toBe('apollo');
    active = [{ ...apollo, role: 'member' }];
    await show(store);
    expect(store.getState().projects.items[0]?.role).toBe('member');
    expect(store.getState().barText).toBe('');
  });

  const created = (name: string) => project(900, 30, { name, project_id: `prj_${name.toLowerCase().padEnd(8, '0')}-1111-4111-8111-111111111111`, created_at: '2026-10-01T00:00:00.000Z' });
  async function refreshing() {
    active = numbered(3);
    const store = await startStore();
    const stale = held.hold('projects.list');
    moved.projects += 1;
    const done = show(store);
    await flush();
    return { store, stale, done };
  }

  it.each(['shown', 'resume'] as const)('a new project joins the list, read once, and the open project stays (%s)', async event => {
    active = numbered(13);
    const store = await startStore();
    await store.openProject(active[2]!);
    const before = activeLists().length;
    active = [created('New'), ...active];
    if (event === 'shown') await show(store);
    else { cover(store); uncover(store); await flush(); }
    expect(names(store.getState().projects.items)).toEqual(['New', ...names(numbered(13))]);
    // The change check's own read, which tells what you were added to, fills the sidebar.
    expect(activeLists().length - before).toBe(1);
    expect(store.getState().route.page).toBe('project');
  });

  it('a row archived elsewhere leaves the active list and shows only under Archived', async () => {
    active = numbered(13);
    const store = await startStore();
    const tenth = active[9]!;
    archived = [{ ...tenth, status: 'archived' }];
    active = [created('New'), ...active.filter(row => row !== tenth)];
    await show(store);
    expect(names(store.getState().projects.items)).toEqual(['New', ...names(numbered(13)).filter(name => name !== 'Project 10')]);
    expect(names(store.getState().archivedProjects.items)).toEqual(['Project 10']);
  });

  it.each([
    // Made at noon on the 16th: after Project 14 (the 17th), before Project 15 (midnight on the 16th).
    ['shows an older project you were added to, at its place', 22,
      (rows: ProjectSummary[]) => [...rows, { ...project(500, 16, { name: 'Joined' }), created_at: '2026-09-16T12:00:00.000Z' }]],
    ['shows a row renamed elsewhere by its new name', 13, (rows: ProjectSummary[]) => rows.map(row => row.name === 'Project 12' ? { ...row, name: 'Project 12, renamed' } : row)],
  ])('%s', async (_, count, change) => {
    active = numbered(count);
    const store = await startStore();
    active = change(active);
    await show(store);
    expect(names(store.getState().projects.items)).toEqual(names(ordered(active)));
  });

  it('a project made while the refresh was on its way stays in the sidebar', async () => {
    const { store, stale, done } = await refreshing();
    const fresh = created('Fresh');
    rpc.mockImplementation(rpcFor(held, {
      'projects.create': () => ok({ project_id: fresh.project_id }),
      'projects.read': () => ok(fresh),
    }, () => ({ active, archived })));
    store.openNewProject();
    store.setNewProjectName('Fresh');
    await store.createProject();
    await flush();
    expect(names(store.getState().projects.items)).toContain('Fresh');
    active = [fresh, ...active];
    stale(ok(listed(numbered(3))));
    await done;
    await flush();
    expect(names(store.getState().projects.items)).toEqual(['Fresh', ...names(numbered(3))]);
  });

  it('a project left while the refresh was on its way stays gone', async () => {
    const { store, stale, done } = await refreshing();
    rpc.mockImplementation(rpcFor(held, { 'projects.change': () => ok(null) }, () => ({ active, archived })));
    store.toggleProjectSettings(active[0]!, 'sidebar');
    store.askProjectSetting('leave');
    store.confirmProjectSetting();
    await flush();
    expect(names(store.getState().projects.items)).toEqual(['Project 2', 'Project 3']);
    const snapshot = listed(active);
    active = active.slice(1);
    stale(ok(snapshot));
    await done;
    await flush();
    expect(names(store.getState().projects.items)).toEqual(['Project 2', 'Project 3']);
  });

  it('waits for a read on its way, then reads again', async () => {
    active = numbered(3);
    const store = await startStore();
    const reading = held.hold('projects.list');
    const loading = store.loadProjects();
    await flush();
    active = [created('New'), ...active];
    await show(store);
    reading(ok(listed(numbered(3))));
    await loading;
    await flush();
    expect(names(store.getState().projects.items)).toEqual(['New', ...names(numbered(3))]);
  });

  it('drops the reply for an account that changed meanwhile', async () => {
    const { store, stale, done } = await refreshing();
    membership = 'someone-else';
    active = [];
    await store.refreshStatus();
    await flush();
    stale(ok(listed(numbered(3))));
    await done;
    await flush();
    expect(store.getState().projects).toMatchObject({ items: [], loading: false });
  });

  it('keeps what is shown when the refresh cannot reach ECHO, and shows the list once it can', async () => {
    active = numbered(3);
    const store = await startStore();
    held.hold('projects.list')(fail('transport_failed', { retryable: true }));
    moved.projects += 1;
    await show(store);
    expect(names(store.getState().projects.items)).toEqual(names(numbered(3)));
    expect(store.getState().projects.failure).toBeUndefined();
    rpc.mockImplementation(rpcFor(held, {}, () => ({ active, archived })));
    await store.loadProjects();
    expect(names(store.getState().projects.items)).toEqual(names(numbered(3)));
  });
});
