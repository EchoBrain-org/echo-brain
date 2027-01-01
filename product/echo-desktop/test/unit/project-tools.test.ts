import { beforeEach, describe, expect, it, vi } from 'vitest';
import { byTestId, fail, flush, Held, ok, plainHooks, project, reads, render, rpcFor, startStore, storeLifecycle, text } from './harness.js';

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../../src/renderer/api.js', () => ({ rpc, dropFile: vi.fn() }));
vi.mock('preact/hooks', original => plainHooks(original));

const apollo = project(1, 30, { name: 'Apollo' });
let held: Held;
let jira: string | null;
let spaces: string[];
const sets = (tool: string) => rpc.mock.calls.filter(([method, params]) => method === 'projects.toolSet' && (params as { tool_id: string }).tool_id === tool).map(([, params]) => (params as { containers: string[] | null }).containers);

storeLifecycle();
beforeEach(() => {
  held = new Held();
  jira = null;
  spaces = [];
  rpc.mockReset();
  rpc.mockImplementation(rpcFor(held, {
    'account.tools': () => ok({ tools: [{ tool_id: 'jira', name: 'Jira', status: 'linked' }, { tool_id: 'confluence', name: 'Confluence', status: 'linked' }] }),
    'projects.toolRead': ({ tool_id }) => ok(tool_id === 'jira' ? reads(jira ? [jira] : [], true) : reads(tool_id === 'confluence' ? spaces : [])),
    'projects.toolChoices': () => ok({ items: ['1', '2'].map(id => ({ id, name: `Space ${id}`, key: `S${id}` })), next_cursor: null }),
    'projects.toolSet': ({ tool_id, containers }) => {
      const picked = (containers as string[] | null) ?? [];
      if (tool_id === 'jira') jira = picked[0] ?? null; else spaces = picked;
      return ok(reads(picked, tool_id === 'jira'));
    },
  }, () => ({ active: [apollo], archived: [] })));
});

async function openTools() {
  const store = await startStore();
  await store.openProject(apollo);
  await flush();
  store.openProjectTools(apollo);
  await flush();
  return store;
}

describe('a Tools save the tool refused', () => {
  it('keeps the typed key to correct, says why, and leaves the bar alone', async () => {
    const store = await openTools();
    store.setBarText('what changed in KAN');
    store.setProjectJira('KANN');
    held.hold('projects.toolSet:jira')(fail('not_found', { mutation_outcome: 'not_submitted' }));
    await store.saveProjectTools();
    await flush();
    const setting = store.getState().projectSettings?.jira;
    expect(setting).toMatchObject({ status: 'ready', selected: ['KANN'], failure: { code: 'not_found' } });
    expect(setting?.writeFailed).not.toBe(true);
    expect(store.getState().barText).toBe('what changed in KAN');
    expect(store.getState().projectSettings?.tools?.saving).toBe(false);
    expect(store.projectToolsSavable(store.getState().projectSettings!)).toBe(true);
    expect(store.projectToolFailureWords(store.getState().projectSettings!, 'jira', 'Jira')).toBe('No Jira project with that key that you can see.');
  });

  it('is not offered for a key Jira could not have', async () => {
    const store = await openTools();
    store.setProjectJira(' kan ');
    expect(store.getState().projectSettings?.jira?.selected).toEqual(['KAN']);
    expect(store.projectToolsSavable(store.getState().projectSettings!)).toBe(true);
    store.setProjectJira('KAN OR ECHO');
    expect(store.projectToolChange(store.getState().projectSettings!, 'jira')).toBe('invalid');
    expect(store.projectToolsSavable(store.getState().projectSettings!)).toBe(false);
  });

  it('still needs a reload when the outcome is unknown', async () => {
    const store = await openTools();
    store.setProjectJira('KAN');
    held.hold('projects.toolSet:jira')(fail('timeout', { mutation_outcome: 'unknown' }));
    await store.saveProjectTools();
    await flush();
    expect(store.getState().projectSettings?.tools).toBeDefined();
    expect(store.projectToolsSavable(store.getState().projectSettings!)).toBe(false);
    expect(store.getState().projectSettings?.jira).toMatchObject({ status: 'failed', writeFailed: true });
    expect(store.projectToolFailureWords(store.getState().projectSettings!, 'jira', 'Jira')).toBe('The change could not be confirmed. Reload the setting before editing again.');
  });
});

describe('a Granola save the tool refused', () => {
  it('says a folder, not a space, could not be read', async () => {
    override('account.tools', () => ok({ tools: [{ tool_id: 'granola', name: 'Granola', status: 'linked' }] }));
    override('projects.toolChoices', () => ok({ items: [{ id: 'f1', name: 'Folder 1', key: 'f1' }], next_cursor: null }));
    const store = await openTools();
    store.toggleProjectPick('f1', 'granola');
    held.hold('projects.toolSet:granola')(fail('not_found', { mutation_outcome: 'not_submitted' }));
    await store.saveProjectTools();
    await flush();
    expect(store.getState().projectSettings?.granola).toMatchObject({ status: 'ready', selected: ['f1'], failure: { code: 'not_found' } });
    expect(store.projectToolFailureWords(store.getState().projectSettings!, 'granola', 'Granola')).toBe('A folder could not be read with your Granola connection.');
  });
});

describe('a mapped Confluence space this lead cannot see', () => {
  it('is listed as selected and can be unticked, and then cannot be ticked again', async () => {
    spaces = ['1', '77'];
    const store = await openTools();
    const confluence = store.getState().projectSettings!.confluence!;
    expect(confluence.choices.map(choice => choice.id)).toEqual(['1', '2']);
    expect(store.hiddenPicks(confluence)).toEqual(['77']);
    store.toggleProjectPick('77', 'confluence');
    expect(store.getState().projectSettings!.confluence!.selected).toEqual(['1']);
    store.toggleProjectPick('77', 'confluence');
    expect(store.getState().projectSettings!.confluence!.selected).toEqual(['1']);
    await store.saveProjectTools();
    await flush();
    expect(sets('confluence')).toEqual([['1']]);
  });
});

describe('what Save says', () => {
  it('names only the tool it changed', async () => {
    jira = 'KAN';
    spaces = ['1', '2'];
    const store = await openTools();
    store.clearProjectTool('jira');
    await store.saveProjectTools();
    await flush();
    expect(store.getState().toast).toBe('Apollo no longer reads Jira');
    expect(store.readsWords(store.getState().projectReads!)).toEqual(['2 Confluence spaces']);
  });

  it('says what was set and what stopped, together', async () => {
    jira = 'KAN';
    const store = await openTools();
    store.clearProjectTool('jira');
    store.toggleProjectPick('2', 'confluence');
    await store.saveProjectTools();
    await flush();
    expect(store.getState().toast).toBe('Apollo now reads 1 Confluence space and no longer reads Jira');
  });
});

describe('your connections on Tools', () => {
  it('can be read again after the read failed', async () => {
    const store = await startStore();
    await store.openProject(apollo);
    await flush();
    held.hold('account.tools')(fail('unavailable', { retryable: true }));
    store.openProjectTools(apollo);
    await flush();
    expect(store.getState().projectSettings?.tools).toMatchObject({ items: null, failure: { code: 'unavailable' } });
    store.reloadProjectToolList();
    await flush();
    expect(store.getState().projectSettings?.tools?.items).toHaveLength(2);
    expect(store.getState().projectSettings?.tools?.failure).toBeUndefined();
  });
});

describe('Tools and the project page\'s first reads', () => {
  it('never reads or presents disabled project mappings, even if an old mapping exists', async () => {
    jira = 'OLD';
    override('account.tools', () => ok({ tools: [] }));
    const store = await openTools();
    expect(calls('projects.toolRead')).toEqual([]);
    expect(calls('projects.toolChoices')).toEqual([]);
    expect(text(await settingsView(store))).not.toContain('OLD');
    expect(store.getState().projectReads?.available).toBe(false);
  });

  it('clears old labels when the sheet learns a provider was disabled', async () => {
    jira = 'OLD';
    const store = await startStore();
    await store.openProject(apollo);
    await flush();
    expect(store.readsWords(store.getState().projectReads!)).toEqual(['Jira OLD']);
    override('account.tools', () => ok({ tools: [] }));
    store.openProjectTools(apollo);
    await flush();
    expect(store.readsWords(store.getState().projectReads!)).toEqual([]);
    expect(store.getState().projectReads?.available).toBe(false);
  });

  it('only reads the enabled tool on the project page and in settings', async () => {
    jira = 'OLD';
    spaces = ['1'];
    override('account.tools', () => ok({ tools: [{ tool_id: 'confluence', name: 'Confluence', status: 'linked' }] }));
    const store = await openTools();
    expect(calls('projects.toolRead')).toMatchObject([{ tool_id: 'confluence' }, { tool_id: 'confluence' }]);
    expect(store.getState().projectReads).toMatchObject({ available: true, jira: [], confluence: ['1'], granola: [] });
    expect(text(await settingsView(store))).not.toContain('OLD');
  });

  it('keeps saved settings when the initial project reads finish after Save', async () => {
    jira = 'CURRENT';
    spaces = ['1', '2'];
    const store = await startStore();
    const tools = held.hold('account.tools');
    const jiraReply = held.hold('projects.toolRead:jira');
    const confluence = held.hold('projects.toolRead:confluence');
    await store.openProject(apollo);
    tools(ok({ tools: [{ tool_id: 'jira', status: 'linked' }, { tool_id: 'confluence', status: 'linked' }] }));
    await flush();
    store.openProjectTools(apollo);
    await flush();
    store.setProjectJira('SAVED');
    await store.saveProjectTools();
    expect(store.getState().projectSettings).toBeNull();
    expect(store.getState().projectReads).toMatchObject({ jira: ['SAVED'], confluence: ['1', '2'] });
    jiraReply(ok(reads(['OLD'], true)));
    confluence(ok(reads(['old'])));
    await flush();
    expect(store.getState().projectReads).toMatchObject({ available: true, jira: ['SAVED'], confluence: ['1', '2'] });
  });
});


const calls = (method: string) => rpc.mock.calls.filter(([name]) => name === method).map(([, params]) => params);
const override = (method: string, reply: (params: Record<string, unknown>) => unknown) => {
  const fallback = rpc.getMockImplementation()!;
  rpc.mockImplementation(async (name, params) => name === method ? reply(params) : fallback(name, params));
};
const settingsView = async (store: Awaited<ReturnType<typeof startStore>>) => render((await import('../../src/renderer/screens/project-settings.js')).ProjectSettings({ state: store.getState() }));

describe('the project Tools sheet', () => {
  it('connects in the row, reads the spaces after connecting, and closes on Save', async () => {
    let linked = false, statuses = 0;
    override('account.tools', () => ok({ tools: [{ tool_id: 'confluence', name: 'Confluence', status: linked ? 'linked' : 'unlinked' }] }));
    override('tools.connect', () => ok({ attempt_id: 'att_1', expires_at: new Date(Date.now() + 1800000).toISOString() }));
    override('tools.status', () => { linked = ++statuses > 1; return ok({ status: linked ? 'complete' : 'pending', failure_reason: null }); });
    const store = await openTools();
    const connecting = store.connectProjectTool(store.projectToolEntry(store.getState().projectSettings!, 'confluence')!);
    await flush();
    expect(store.getState().projectSettings?.tools?.connect?.phase).toBe('waiting');
    expect(store.projectToolsSavable(store.getState().projectSettings!)).toBe(false);
    await vi.advanceTimersByTimeAsync(4000); await connecting; await flush();
    expect(store.getState().projectSettings?.tools?.connected).toBe('confluence');
    expect(calls('projects.toolChoices')).toHaveLength(1);
    store.toggleProjectPick('1', 'confluence'); await store.saveProjectTools();
    expect(store.getState().toast).toBe('Apollo now reads 1 Confluence space');
    expect(store.readsWords(store.getState().projectReads!)).toEqual(['1 Confluence space']);
    expect(rpc.mock.calls.map(([method]) => method).filter(method => ['tools.connect', 'tools.status', 'projects.toolChoices'].includes(method)))
      .toEqual(['tools.connect', 'tools.status', 'tools.status', 'projects.toolChoices']);
  });

  it('closing Tools cancels a waiting connection and stops polling', async () => {
    override('account.tools', () => ok({ tools: [{ tool_id: 'jira', name: 'Jira', status: 'unlinked' }] }));
    override('tools.connect', () => ok({ attempt_id: 'att_1', expires_at: new Date(Date.now() + 1800000).toISOString() }));
    override('tools.status', () => ok({ status: 'pending', failure_reason: null }));
    override('tools.cancel', () => ok({ status: 'cancelled', failure_reason: null }));
    const store = await openTools();
    void store.connectProjectTool(store.projectToolEntry(store.getState().projectSettings!, 'jira')!); await flush();
    store.cancelProjectSettingsAction(); await flush();
    expect(store.getState().projectSettings?.tools).toBeUndefined();
    expect(calls('tools.cancel')[0]).toMatchObject({ tool_id: 'jira', attempt_id: 'att_1' });
    const before = calls('tools.status').length;
    await vi.advanceTimersByTimeAsync(6000);
    expect(calls('tools.status')).toHaveLength(before);
  });

  it('members read saved mappings with no picker, Save or spaces read', async () => {
    spaces = ['1']; const member = { ...apollo, name: 'Beacon', role: 'member' as const };
    const store = await startStore(); await store.openProject(member); store.openProjectTools(member); await flush();
    const shown = await settingsView(store);
    for (const id of ['project-tools-save', 'project-jira-input', 'project-confluence-spaces']) expect(byTestId(shown, id)).toHaveLength(0);
    expect(byTestId(shown, 'project-tools-close')).toHaveLength(1);
    expect(text(shown)).toContain('A project lead can change what Beacon reads.');
    expect(text(byTestId(shown, 'project-confluence-current'))).toBe('Reads 1 space');
    expect(text(byTestId(shown, 'project-jira-current'))).toBe('Not set');
    expect(calls('projects.toolChoices')).toHaveLength(0);
    store.setProjectJira('ECHO'); await store.saveProjectTools();
    expect(sets('jira')).toHaveLength(0);
  });

  it('ignores a setting read before Reload', async () => {
    jira = 'NEW';
    const store = await startStore(); await store.openProject(apollo); await flush();
    const earlier = held.hold('projects.toolRead:jira');
    store.openProjectTools(apollo); await flush();
    store.reloadProjectTool('jira'); await flush();
    earlier(ok(reads(['OLD'], true))); await flush();
    expect(store.getState().projectSettings?.jira).toMatchObject({ status: 'ready', selected: ['NEW'] });
  });

  it('a lead cannot save other spaces while the space picker cannot be read', async () => {
    spaces = ['1', '2']; override('projects.toolChoices', () => fail('unavailable', { retryable: true }));
    const store = await openTools(); store.toggleProjectPick('1', 'confluence');
    expect(store.getState().projectSettings?.confluence?.selected).toEqual(['2']);
    expect(store.projectToolsSavable(store.getState().projectSettings!)).toBe(false);
  });

  it('a lead can stop a saved mapping while its space picker cannot be read', async () => {
    spaces = ['1']; override('projects.toolChoices', () => fail('unavailable', { retryable: true }));
    const store = await openTools();
    expect(store.getState().projectSettings?.confluence?.pickerFailure?.code).toBe('unavailable');
    expect(store.projectToolsSavable(store.getState().projectSettings!)).toBe(false);
    expect(text(byTestId(await settingsView(store), 'project-confluence-picker-error'))).toContain('ECHO is unavailable right now. Try again.');
    store.clearProjectTool('confluence');
    const stopping = await settingsView(store);
    expect(text(byTestId(stopping, 'project-confluence-current'))).toBe('Reads 1 space · stops on Save');
    expect(byTestId(stopping, 'project-confluence-remove')).toHaveLength(0);
    await store.saveProjectTools();
    expect(sets('confluence')).toEqual([null]); expect(store.getState().toast).toBe('Apollo no longer reads Confluence');
  });

  it('names a mapped Jira project by its key, and says Connected beside each tool you linked', async () => {
    jira = 'ECHO';
    const shown = await settingsView(await openTools());
    expect(text(byTestId(shown, 'project-jira-current'))).toBe('Reads ECHO');
    expect(['jira', 'confluence'].map(tool => text(byTestId(shown, `project-${tool}-linked`)))).toEqual(['Connected', 'Connected']);
  });

  it('a stale change keeps Tools up and Reload reads it without resending', async () => {
    const store = await openTools(); store.toggleProjectPick('1', 'confluence');
    held.hold('projects.toolSet:confluence')(fail('conflict', { mutation_outcome: 'not_submitted' }));
    await store.saveProjectTools();
    expect(store.getState().projectSettings?.confluence).toMatchObject({ status: 'failed', writeFailed: true });
    expect(store.projectToolFailureWords(store.getState().projectSettings!, 'confluence', 'Confluence')).toBe('This setting changed. Reload it before editing.');
    expect(store.getState().projectSettings?.tools?.saving).toBe(false);
    expect(store.projectToolsSavable(store.getState().projectSettings!)).toBe(false);
    store.reloadProjectTool('confluence'); await flush();
    expect(store.getState().projectSettings?.confluence?.status).toBe('ready');
    expect(sets('confluence')).toHaveLength(1);
  });

  it('a pending save keeps Tools up, ignores Cancel, and closes on success', async () => {
    const store = await openTools(); store.setProjectJira('ECHO');
    const release = held.hold('projects.toolSet:jira'); const saving = store.saveProjectTools(); await flush();
    expect(store.getState().projectSettings?.tools?.saving).toBe(true); expect(store.projectSettingsBlocked()).toBe(true);
    store.cancelProjectSettingsAction();
    const shown = await settingsView(store);
    for (const id of ['project-tools-save', 'project-tools-cancel']) expect(byTestId(shown, id)[0]!.props.disabled).toBe(true);
    const { ProjectSettingsButton } = await import('../../src/renderer/screens/project-settings.js');
    expect(byTestId(render(ProjectSettingsButton({ state: store.getState() })), 'project-settings')[0]!.props.disabled).toBe(true);
    release(ok(reads(['ECHO'], true))); await saving;
    expect(store.getState().projectSettings).toBeNull(); expect(store.getState().toast).toBe('Apollo now reads Jira ECHO');
  });
});
