import { describe, expect, it, vi } from 'vitest';
import { PersonAuthorityClient } from '../../src/product/person-client/authority-client.js';
import { json, runCli, signedInHome } from './signed-in-home.js';

const NOW = '2026-10-07T10:00:00.000Z';
const run = (argv: readonly string[], fetch: typeof globalThis.fetch) =>
  runCli(['runs', ...argv], { home_directory: signedInHome({ prefix: 'echo-person-runs-cli-', now: NOW }), now: () => NOW, fetch });

describe('person runs client', () => {
  it('validates its request before networking and returns the operation result', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(json({ runs: [] }));
    const client = new PersonAuthorityClient({ authority_origin: 'https://authority.example.test', fetch });
    await expect(client.runs('bearer', { schema_version: 1, operation: 'list' })).resolves.toEqual({ runs: [] });
    expect(new URL(String(fetch.mock.calls[0]![0])).pathname).toBe('/v1/person/runs');
    await expect(client.runs('bearer', { schema_version: 1, operation: 'start', run_id: 'bad' } as never)).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('runs the CLI request parser, prints the operation result, and refuses malformed JSON before networking', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(json({ runs: [] }));
    const listed = await run(['--request', '{"schema_version":1,"operation":"list"}'], fetch);
    expect(listed.code).toBe(0);
    expect(JSON.parse(listed.stdout)).toEqual({ ok: true, result: { runs: [] } });
    expect(new URL(String(fetch.mock.calls[0]![0])).pathname).toBe('/v1/person/runs');
    const noNetwork = vi.fn<typeof globalThis.fetch>();
    const malformed = await run(['--request', '{'], noNetwork);
    expect(malformed.code).toBe(2);
    expect(JSON.parse(malformed.stderr)).toMatchObject({ ok: false });
    expect(noNetwork).not.toHaveBeenCalled();
  });

  it('checks in with next, which names no run, and refuses an answer outside its states', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(json({ state: 'idle' }));
    const idle = await run(['--request', '{"schema_version":1,"operation":"next"}'], fetch);
    expect(idle.code).toBe(0);
    expect(JSON.parse(idle.stdout)).toEqual({ ok: true, result: { state: 'idle' } });
    expect(new URL(String(fetch.mock.calls[0]![0])).pathname).toBe('/v1/person/runs');
    expect(JSON.parse(String(fetch.mock.calls[0]![1]!.body))).toEqual({ schema_version: 1, operation: 'next' });
    // The client checks each answer against its operation: a next answer outside its states is the Authority's mistake.
    const finished = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(json({ state: 'done' }));
    const refused = await run(['--request', '{"schema_version":1,"operation":"next"}'], finished);
    expect(refused.code).not.toBe(0);
    expect(refused.stdout).toBe('');
  });

  it('runs an open-items request and names every operation in its help', async () => {
    const empty = { send: [], items: [], waiting: 0, drafts: [] };
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(json(empty));
    const home = await run(['--request', '{"schema_version":1,"operation":"home"}'], fetch);
    expect(home).toMatchObject({ code: 0, stderr: '' });
    expect(JSON.parse(home.stdout)).toEqual({ ok: true, result: empty });
    expect(JSON.parse(String(fetch.mock.calls[0]![1]!.body))).toEqual({ schema_version: 1, operation: 'home' });
    const { code, stdout, stderr } = await run(['--help'], vi.fn());
    expect(code).toBe(0);
    for (const operation of ['list', 'start', 'next', 'retry', 'view', 'home', 'items', 'item', 'send', 'set_state', 'assign', 'send_item', 'edit']) expect(stdout).toContain(operation);
    // Sweeps are retired (SVC-2): the help names none.
    expect(stdout).not.toContain('sweep');
    expect(stdout).toContain('list                 your own impact runs\n');
    expect(stdout).toContain('false dismisses it, and unlisted items stay unsent');
    expect(stdout).toContain('before send the approver only');
    expect(stdout).toContain('read "rows" reads no item live (every reach not_read)\n');
    expect(stdout).toContain('read "rows" answers the same page with no item read live (every reach not_read), and read "counts" the counts alone');
    expect(stdout).toContain('states (a non-empty list of unsent, open, done and not_relevant) pages over items in those states only');
    expect(stderr).toBe('');
  });

  it('sends one follow-up from a chat on its own and edits it, passing each request and result through as JSON (ADR-0053)', async () => {
    const send = { schema_version: 1, operation: 'send_item', item_id: 'itm_chat-0001', command_id: 'c1', include: true, owner_membership_id: 'mem_00000000-0000-4000-8000-000000000007' };
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(json({ state: 'open' })).mockResolvedValueOnce(json({ expected: 'Call the vendor', due_on: null }));
    const sent = await run(['--request', JSON.stringify(send)], fetch);
    expect(sent.code).toBe(0);
    expect(JSON.parse(sent.stdout)).toEqual({ ok: true, result: { state: 'open' } });
    expect(JSON.parse(String(fetch.mock.calls[0]![1]!.body))).toEqual(send);
    const edit = { schema_version: 1, operation: 'edit', item_id: 'itm_chat-0001', expected: 'Call the vendor', due_on: null };
    const edited = await run(['--request', JSON.stringify(edit)], fetch);
    expect(edited.code).toBe(0);
    expect(JSON.parse(edited.stdout)).toEqual({ ok: true, result: { expected: 'Call the vendor', due_on: null } });
    expect(JSON.parse(String(fetch.mock.calls[1]![1]!.body))).toEqual(edit);
    // An edit that changes nothing is refused before networking.
    const noNetwork = vi.fn<typeof globalThis.fetch>();
    expect((await run(['--request', '{"schema_version":1,"operation":"edit","item_id":"itm_chat-0001"}'], noNetwork)).code).toBe(2);
    expect(noNetwork).not.toHaveBeenCalled();
  });

  it('prints Home\'s drafts, a follow-up from a chat with no run and its due date, as the Authority sent them', async () => {
    const ari = { membership_id: 'mem_00000000-0000-4000-8000-000000000002', name: 'Ari', active: true };
    const draft = {
      item_id: 'itm_chat-0001', run_id: null, kind: 'action', relation: 'needs_updating', expected: 'Update the pricing page', due_on: '2026-11-20',
      approver: ari, owner: { ...ari, match: 'approver' }, waits_on: 'approver', state: 'unsent', created_at: '2026-11-18T10:00:00.000Z', sent_at: null,
      state_set_at: null, state_set_by: null, owner_set_at: null, owner_set_by: null, send_included: null,
      can: { set_state: false, assign: true, edit: true, send: true }, reach: 'not_read',
    };
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(json({ send: [], items: [], waiting: 0, drafts: [draft] }));
    const home = await run(['--request', '{"schema_version":1,"operation":"home","read":"rows"}'], fetch);
    expect(home.code).toBe(0);
    expect(JSON.parse(home.stdout)).toEqual({ ok: true, result: { send: [], items: [], waiting: 0, drafts: [draft] } });
  });

  it('refuses a sweep, as an operation the runs API no longer has, before networking (SVC-2)', async () => {
    const noNetwork = vi.fn<typeof globalThis.fetch>();
    const refused = await run(['--request', '{"schema_version":1,"operation":"sweep","scope":"mine"}'], noNetwork);
    expect(refused.code).toBe(2);
    expect(JSON.parse(refused.stderr)).toMatchObject({ ok: false });
    expect(noNetwork).not.toHaveBeenCalled();
  });
});
