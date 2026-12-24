import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Answer, AnswerSource, AskReceipt, ConnectedTool, Expect } from '../../src/shared/protocol.js';
import { Folder, Plug } from '../../src/renderer/screens/icons.js';
import {
  ACCOUNT, asking as askingWith, byTestId, elements, fail, flush, Held, latestTurn, ok, paneTurn, plainHooks, project, render, rpcFor, storeLifecycle, text,
} from './harness.js';

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../../src/renderer/api.js', () => ({ rpc, dropFile: vi.fn() }));
vi.mock('preact/hooks', original => plainHooks(original));

const EXPECT: Expect = { authority: ACCOUNT.authority, membership_id: ACCOUNT.membership_id };
const apollo = project(1, 30, { name: 'Apollo' });
const thermal = project(9, 21, { name: 'Thermal recovery', role: 'member' });
const cited: AnswerSource = { kind: 'project', label: 'Apollo', project_id: apollo.project_id };
const unlisted: AnswerSource = { kind: 'project', label: 'Thermal recovery', project_id: thermal.project_id };
const mara: AnswerSource = { kind: 'person', label: 'Mara Lind', membership_id: 'mem_0f1e2d3c-4b5a-4968-8778-695a4b3c2d1e' };
const jira: AnswerSource = { kind: 'tool', label: 'Jira', tool_id: 'jira' };
const therm: AnswerSource = { kind: 'container', tool_id: 'jira', label: 'Thermal', permalink: 'https://example.atlassian.net/browse/THERM', container: 'jira_project', key: 'THERM' };
const space: AnswerSource = { kind: 'container', tool_id: 'confluence', label: 'Thermal team', permalink: 'https://example.atlassian.net/wiki/spaces/THT', container: 'confluence_space' };
const answering = (sources: readonly AnswerSource[], receipt: AskReceipt = { looked_through: 0 }): Answer => ({
  scope: { kind: 'global' }, sources, outcome: 'answered', receipt,
  parts: [{ question: 'Who leads Thermal recovery?', status: 'answered',
    statements: [{ text: 'Thermal recovery is led by Mara.', citation_indexes: sources.map((_, index) => index), private: false }], blocks: [{ kind: 'text', statements: [0] }] }],
});

let held: Held;
let projectReads: (() => unknown)[];
let tools: ConnectedTool[];
storeLifecycle(new Date('2026-10-19T11:00:00.000Z'));
beforeEach(() => {
  held = new Held();
  projectReads = [];
  tools = [];
  rpc.mockReset();
  rpc.mockImplementation(rpcFor(held, {
    'projects.read': () => (projectReads.shift() ?? (() => fail('not_found')))(),
    'account.tools': () => ok({ tools }),
    'source.openExternal': () => ok(null),
  }, () => ({ active: [apollo], archived: [] })));
});

const called = (method: string) => rpc.mock.calls.filter(([name]) => name === method).map(([, params]) => params as Record<string, unknown>);

const heading = (tree: unknown) => text(elements(tree).filter(node => node.props.class === 'section-label'));
const drawn = (tree: unknown) => elements(tree).filter(node => node.type === 'path').map(node => node.props.d);

const asking = (question = 'Who leads Thermal recovery?') => askingWith(rpc, held, question);

describe('your workspace and your tools\' containers open beside Ask (research tool contract v1)', () => {
  it('shows a project by its name while Ask runs, with nothing read and no Open; once answered, Open goes to the project, from its sidebar row', async () => {
    const first = await asking();
    first.release(ok(answering([cited])));
    await flush();
    const { store, pane } = first;
    const earlier = paneTurn(store)!;
    const release = held.hold('ask.run');
    void store.ask('And who else?');
    await flush();
    const before = rpc.mock.calls.length;
    store.chooseSource(0, null, earlier);
    await flush();
    expect(rpc.mock.calls).toHaveLength(before);
    const shown = pane();
    expect(heading(shown)).toBe('Project');
    expect(text(byTestId(shown, 'pane-project').flatMap(node => elements(node).filter(child => child.type === 'h2')))).toBe('Apollo');
    expect(byTestId(shown, 'source-open')).toEqual([]);
    store.openFullPage();
    expect(store.getState().ask?.asking).not.toBeNull();

    vi.advanceTimersByTime(3_000);
    release(ok(answering([cited], { looked_through: 1 })));
    await flush();
    store.chooseSource(0, null, earlier);
    expect(store.paneTarget()?.sources).toEqual([cited]);
    expect(byTestId(pane(), 'source-open')).toHaveLength(1);
    store.openFullPage();
    await flush();
    expect(store.getState().ask).toBeNull();
    expect(store.getState().route).toEqual({ page: 'project', project: apollo });
    expect(store.getState().barScope).toEqual({ kind: 'project', project_id: apollo.project_id });
    expect(called('projects.read')).toEqual([]);
    expect(called('ask.cancel')).toEqual([]);
  });

  it.each([
    { outcome: 'opens it in place of Ask', reply: () => ok(thermal), opened: true, route: { page: 'project', project: thermal }, toast: null },
    { outcome: 'says you no longer have access, by its name, over the answer', reply: () => fail('not_found'), opened: false, route: { page: 'home' }, toast: 'You no longer have access to Thermal recovery' },
    { outcome: 'says why it could not be read, over the answer', reply: () => fail('unavailable', { retryable: true }), opened: false, route: { page: 'home' }, toast: 'ECHO is unavailable right now. Try again.' },
  ])('reads a project past the sidebar\'s pages on its own once Open is chosen, and $outcome', async ({ reply, opened, route, toast }) => {
    projectReads = [reply];
    const { store, release, pane } = await asking();
    release(ok(answering([unlisted])));
    await flush();
    store.chooseSource(0, null, paneTurn(store));
    await flush();
    expect(called('projects.read')).toEqual([]);
    expect(byTestId(pane(), 'source-open')).toHaveLength(1);
    const answer = latestTurn(store);
    store.openFullPage();
    await flush();
    expect(called('projects.read')).toEqual([{ expect: EXPECT, project_id: thermal.project_id }]);
    // Ask goes only once the project is read: a project that could not be read leaves the answer as it was. The timeline stays either way.
    expect(store.getState().ask === null).toBe(opened);
    expect(latestTurn(store)).toEqual(answer);
    expect(store.getState().route).toEqual(route);
    expect(store.getState().toast).toBe(toast);
  });

  it('keeps Ask while it reads the project, and drops the read once you asked again', async () => {
    const { store, release } = await asking();
    release(ok(answering([unlisted])));
    await flush();
    store.chooseSource(0, null, paneTurn(store));
    const read = held.hold('projects.read');
    store.openFullPage();
    await flush();
    expect(store.getState().ask).not.toBeNull();
    expect(latestTurn(store)?.answer.sources).toEqual([unlisted]);
    const again = held.hold('ask.run');
    void store.ask('Who else is in Thermal recovery?');
    await flush();
    read(ok(thermal));
    await flush();
    expect(store.getState().route).toEqual({ page: 'home' });
    expect(store.getState().ask?.asking?.question).toBe('Who else is in Thermal recovery?');
    again(ok(answering([unlisted])));
    await flush();
  });

  it('drops a project read that lands once you moved on', async () => {
    const { store, release } = await asking();
    release(ok(answering([unlisted])));
    await flush();
    store.chooseSource(0, null, paneTurn(store));
    const read = held.hold('projects.read');
    store.openFullPage();
    await flush();
    void store.openOnlyMe();
    await flush();
    read(ok(thermal));
    await flush();
    expect(store.getState().route).toEqual({ page: 'only-me' });
    expect(store.getState().toast).toBeNull();
  });

  it('shows a person by their name alone, with nothing read and no Open, even once the answer came', async () => {
    const { store, release, pane, thread } = await asking();
    release(ok(answering([mara])));
    await flush();
    const before = rpc.mock.calls.length;
    store.chooseSource(0, null, paneTurn(store));
    await flush();
    expect(rpc.mock.calls).toHaveLength(before);
    const shown = pane();
    expect(heading(shown)).toBe('Person');
    expect(text(byTestId(shown, 'pane-person'))).toBe('Mara Lind');
    expect(byTestId(shown, 'source-open')).toEqual([]);
    store.openFullPage();
    expect(store.getState().ask).not.toBeNull();
    expect(byTestId(thread(), 'source-row')).toEqual([]);
    store.toggleSourceList(paneTurn(store));
    expect(text(byTestId(thread(), 'source-row'))).toBe('1Mara Lind');
  });

  it('shows a tool by its name alone, never a connection Tools read earlier; Open goes to Tools', async () => {
    tools = [{ tool_id: 'jira', name: 'Jira', status: 'revoked' }];
    const { store, release, pane, thread } = await asking();
    release(ok(answering([jira])));
    await flush();
    store.toggleSourceList(paneTurn(store));
    const [row] = byTestId(thread(), 'source-row');
    expect(text(row)).toBe('1Jira');
    expect(drawn(row)).toEqual(drawn(render(Plug())));
    const before = rpc.mock.calls.length;
    store.chooseSource(0, null, paneTurn(store));
    await flush();
    expect(rpc.mock.calls).toHaveLength(before);
    expect(heading(pane())).toBe('Tool');
    expect(text(byTestId(pane(), 'pane-tool'))).toBe('Jira');
    expect(byTestId(pane(), 'pane-tool-status')).toEqual([]);
    expect(byTestId(pane(), 'source-open')).toHaveLength(1);
    store.openFullPage();
    await flush();
    expect(store.getState().ask).toBeNull();
    expect(store.getState().route).toEqual({ page: 'tools' });
    expect(store.getState().tools?.items).toEqual(tools);

    // The connection may have changed since Tools read it, and the answer says it as the Authority read it for this Ask.
    const again = held.hold('ask.run');
    void store.ask('Is Jira connected?');
    await flush();
    again(ok(answering([jira])));
    await flush();
    store.chooseSource(0, null, paneTurn(store));
    expect(text(byTestId(pane(), 'pane-tool'))).toBe('Jira');
    expect(byTestId(pane(), 'pane-tool-status')).toEqual([]);
  });

  it('names a container\'s tool and key on its source row and beside Ask, and opens it in its tool, never on a page of ECHO\'s', async () => {
    const { store, release, pane, thread } = await asking();
    release(ok(answering([therm, space])));
    await flush();
    store.toggleSourceList(paneTurn(store));
    const rows = byTestId(thread(), 'source-row');
    expect(rows.map(text)).toEqual(['1ThermalJira · THERM', '2Thermal teamConfluence']);
    expect(drawn(rows[0])).toEqual(drawn(render(Folder())));
    expect(drawn(rows[1])).toEqual(drawn(render(Folder())));
    const before = rpc.mock.calls.length;
    store.chooseSource(0, null, paneTurn(store));
    await flush();
    expect(rpc.mock.calls).toHaveLength(before);
    const shown = pane();
    expect(heading(shown)).toBe('Jira · Project');
    expect(text(byTestId(shown, 'pane-container-meta'))).toBe('Jira · THERM');
    expect(byTestId(shown, 'source-open')).toEqual([]);
    const [open] = byTestId(shown, 'open-container-source');
    expect(text(open)).toBe('Open in Jira');
    await (open!.props.onClick as () => Promise<void>)();
    expect(called('source.openExternal')).toEqual([{ kind: 'container', permalink: 'https://example.atlassian.net/browse/THERM' }]);
    store.chooseSource(1, null, paneTurn(store));
    expect(heading(pane())).toBe('Confluence · Space');
    expect(text(byTestId(pane(), 'pane-container-meta'))).toBe('Confluence');
  });
});
