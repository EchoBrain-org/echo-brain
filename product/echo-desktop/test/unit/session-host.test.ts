import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CliRun } from '../../src/host/cli.js';
import { lost, pinRefusal, refreshStops, sessionEnded } from '../../src/host/session.js';
import type { AppStatus, Expect, HostMethodName, HostReply, Result } from '../../src/shared/protocol.js';

/** A failed `session-refresh`, its last stderr line as the person client prints it. */
const failed = (printed: Record<string, unknown>): CliRun =>
  ({ exit: 1, stdout: '', stderr: `${JSON.stringify({ ok: false, action: 'session-refresh', ...printed })}\n`, overflow: false });

const AT_LIMIT = failed({ error: 'Person session requires authentication again', code: 'reauthentication_required' });
const REFUSED = failed({ error: 'Person session refresh was refused; sign in again', code: 'sign_in_required' });
/** Never left the machine: the client put the session back. */
const OFFLINE = failed({ error: 'Person Authority request failed', code: 'transport_failed', status: 0 });
/** May have reached the Authority: the client signed out, with no reason a sign-in would fix. */
const AMBIGUOUS = failed({ error: 'Person Authority request failed', code: 'unavailable', status: 503 });
/** The terminal CLI holds the refresh claim: its refresh decides. */
const ELSEWHERE = failed({ error: 'Person session refresh is already claimed; sign in again if it was interrupted' });

describe('a refresh the host ran before a call', () => {
  it('names a session at its limit and a refused refresh, and nothing else', () => {
    expect(sessionEnded(AT_LIMIT)).toBe('reauthentication_required');
    expect(sessionEnded(REFUSED)).toBe('sign_in_required');
    for (const run of [OFFLINE, AMBIGUOUS, ELSEWHERE]) expect(sessionEnded(run)).toBeNull();
    expect(sessionEnded({ exit: 0, stdout: '{"ok":true}\n', stderr: '', overflow: false })).toBeNull();
    expect(sessionEnded({ ...AT_LIMIT, overflow: true })).toBeNull();
  });

  it('stops the call when it ended the session, though the client now reads as signed out and no longer due', () => {
    expect(refreshStops(AT_LIMIT, false)).toBe(true);
    expect(refreshStops(REFUSED, false)).toBe(true);
  });

  it('stops the call when the session was put back still due, and lets it run otherwise', () => {
    expect(refreshStops(OFFLINE, true)).toBe(true);
    expect(refreshStops(AMBIGUOUS, false)).toBe(false);
    expect(refreshStops(ELSEWHERE, false)).toBe(false);
    expect(refreshStops({ exit: 0, stdout: '{"ok":true}\n', stderr: '', overflow: false }, false)).toBe(false);
  });
});

describe('a call that cannot run as the account the page shows', () => {
  const account = { authority: 'https://authority.example', membership_id: 'mem_2', display_name: 'Kim', role: 'employee' } as const;

  it('says why no one is signed in, and account changed only when someone else is', () => {
    const signedOut: AppStatus = { signed_in: false, account: null, client_version: '1' };
    expect(lost(signedOut)).toBe('signed_out');
    // Every call says so, not just the one that asked for the refresh.
    expect(lost({ ...signedOut, session_ended: { reason: 'reauthentication_required', authority: 'https://authority.example' } })).toBe('reauthentication_required');
    expect(lost({ ...signedOut, session_ended: { reason: 'sign_in_required', authority: 'https://authority.example' } })).toBe('sign_in_required');
    expect(lost({ signed_in: true, account, client_version: '1' })).toBe('account_changed');
    expect(lost(null)).toBe('account_changed');
  });
});

describe('a call the client refused for the account it was pinned to', () => {
  /** A pinned run's refusal, as the person client prints it last on stderr. */
  const refusal = (code: string, sent: boolean): CliRun => ({ exit: 1, stdout: '', overflow: false,
    stderr: `${JSON.stringify({ ok: false, action: 'list', code, sent, error: 'Not signed in as the expected account; nothing was sent.' })}\n` });

  it('says why, and whether its request had gone out', () => {
    expect(pinRefusal(refusal('account_changed', false))).toEqual({ code: 'account_changed', sent: false });
    expect(pinRefusal(refusal('signed_out', false))).toEqual({ code: 'signed_out', sent: false });
    expect(pinRefusal(refusal('reauthentication_required', false))).toEqual({ code: 'reauthentication_required', sent: false });
    expect(pinRefusal(refusal('sign_in_required', true))).toEqual({ code: 'sign_in_required', sent: true });
    expect(pinRefusal(refusal('account_changed', true))).toEqual({ code: 'account_changed', sent: true });
  });

  it('is nothing else the client prints: its own failures, a run that succeeded, or a code it never refuses with', () => {
    expect(pinRefusal(REFUSED)).toBeNull();
    expect(pinRefusal(failed({ error: 'Signed out', code: 'sign_in_required' }))).toBeNull();
    expect(pinRefusal(refusal('unavailable', false))).toBeNull();
    expect(pinRefusal({ ...refusal('account_changed', false), exit: 0 })).toBeNull();
    expect(pinRefusal({ exit: 1, stdout: '', stderr: 'not json\n', overflow: false })).toBeNull();
  });
});

describe('a refresh that waits for a running Ask', () => {
  let home = '';
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    delete (process as { parentPort?: unknown }).parentPort;
    rmSync(home, { recursive: true, force: true });
  });

  it('holds up only the calls that need it: a page still opens, and two uploads share one refresh once the Ask ends', async () => {
    home = realpathSync(mkdtempSync(join(tmpdir(), 'echo-gate-')));
    const replies = new Map<number, (result: Result<unknown>) => void>();
    let deliver!: (event: { data: unknown }) => void;
    let streaming!: () => void;
    const asking = new Promise<void>(resolve => { streaming = resolve; });
    Object.assign(process, { parentPort: {
      on: (_event: 'message', listener: typeof deliver) => { deliver = listener; },
      postMessage: (message: HostReply | { notice: string }) => {
        if ('notice' in message) { if (message.notice === 'ask.progress') streaming(); } else replies.get(message.id)!(message.result);
      },
    } });
    vi.stubGlobal('__ECHO_TEST_HOOK__', true);
    vi.stubEnv('ECHO_PERSON_CLIENT_ENTRY', fileURLToPath(new URL('../../../../src/product/person-client/dist/composition.js', import.meta.url)));
    vi.stubEnv('ECHO_HOME', home);
    vi.stubEnv('ECHO_DESKTOP_TEST_FIXTURES', fileURLToPath(new URL('../fixtures', import.meta.url)));
    vi.stubEnv('ECHO_DESKTOP_TEST_MODE', 'ask-progress');
    await import('../../src/host/host.js');
    const call = (method: HostMethodName, params: unknown) => new Promise<Result<unknown>>(resolve => {
      const id = replies.size + 1;
      replies.set(id, resolve);
      deliver({ data: { id, method, params } });
    });
    const soon = (reply: Promise<Result<unknown>>) => Promise.race([reply, sleep(2_000, 'still waiting')]);

    const status = await call('app.status', {}) as Result<AppStatus>;
    if (!status.ok) throw new Error(status.failure.code);
    const { authority, membership_id } = status.value.account!;
    const account: Expect = { authority, membership_id };
    const ask = call('ask.run', { expect: account, question: 'What did we agree?', scope: { kind: 'global' }, cancel_id: randomUUID() });
    await asking;
    // The fixture's sign-in has ten minutes left: enough for a page, not for an upload, which may take twelve.
    const file = join(home, 'Brief.md');
    writeFileSync(file, 'Annual pricing.');
    const upload = () => call('documents.upload', { expect: account, request_id: randomUUID(), file, title: 'Brief', audience: { kind: 'only-me' }, project_ids: [] });
    const uploads = Promise.all([upload(), upload()]);

    expect(await soon(call('projects.list', { expect: account }))).toMatchObject({ ok: true });
    expect(await soon(call('app.status', {}))).toMatchObject({ ok: true, value: { signed_in: true } });
    for (const [method, params] of [['projects.list', { status: 'deleted' }], ['projects.members', { project_id: 'not-a-project' }], ['people.directory', { query: 7 }]] as const) {
      expect(await soon(call(method, { expect: account, ...params })), method).toMatchObject({ ok: false, failure: { code: 'invalid_request' } });
    }

    const paths = () => readFileSync(join(home, 'calls.jsonl'), 'utf8').trim().split('\n').map(line => (JSON.parse(line) as { path: string }).path);
    expect(paths()).not.toContain('/v2/session/refresh');
    writeFileSync(join(home, 'release-ask'), '');
    expect(await ask).toMatchObject({ ok: true });
    expect(await uploads).toMatchObject([{ ok: true }, { ok: true }]);
    expect(paths().filter(path => path === '/v2/session/refresh')).toHaveLength(1);
    expect(paths().indexOf('/v2/session/refresh')).toBeLessThan(paths().findIndex(path => path.startsWith('/v2/person/documents/')));
  });
});
