import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { reviewFolder } from '../../src/main/folder-review.js';
import type { AppStatus, ContextContent, MainMethods, Opened, Result } from '../../src/shared/protocol.js';

const identity = { authority: 'https://authority.example', membership_id: 'mem_22222222-2222-4222-8222-222222222222' };
const other = { ...identity, membership_id: 'mem_33333333-3333-4333-8333-333333333333' };
const contextId = `ctx_${'d'.repeat(64)}`;
const params = { expect: identity, context_id: contextId };
const ref = { kind: 'note', id: contextId };
const account = { ...identity, display_name: 'Ari', role: 'employee' } as const;
const status: AppStatus = { signed_in: true, account, client_version: 'fixture' };
const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const page = (next_cursor: string | null = null, change: Partial<ContextContent> = {}): Result<Opened> => ok({ kind: 'note', next_cursor, content: {
  context_id: contextId, title: 'Fixture note', text: 'Synthetic note text', received_at: '2026-12-23T00:00:00Z',
  audience: 'only-me', project_ids: [], ...change,
} });

let server: Server;
let port: string;
let requests: IncomingMessage[];
let posted: string;
let respond: (res: ServerResponse) => void;
beforeEach(async () => {
  requests = [];
  posted = '';
  respond = res => { res.writeHead(200, { 'ADMS-Native-Review': '1', 'ADMS-Review': '1' }); res.end(JSON.stringify({ kind: 'message', title: 'Review', detail: 'Ready' })); };
  server = createServer(async (req, res) => {
    requests.push(req);
    for await (const chunk of req) posted += String(chunk);
    respond(res);
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  port = String((server.address() as AddressInfo).port);
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
});

function fixture() {
  return {
    enabled: true, port,
    allowed: async () => true,
    account: vi.fn<() => typeof identity | null>().mockReturnValue(identity),
    callHost: vi.fn<(method: 'open.ref' | 'app.status', params: unknown) => Promise<Result<unknown>>>()
      .mockImplementation(async method => method === 'open.ref' ? page() : ok(status)),
    openExternal: vi.fn<(url: string) => Promise<void>>().mockResolvedValue(undefined),
  };
}

it('checks organization policy even for a direct connected-folder request', async () => {
  const options = { ...fixture(), allowed: async () => false };
  expect(await reviewFolder(params, options)).toMatchObject({ ok: false });
  expect(requests).toHaveLength(0);
  expect(options.openExternal).not.toHaveBeenCalled();
});

it('reads every page of the private note, probes only local review, and opens only the ref and account digest', async () => {
  const options = fixture();
  options.callHost.mockResolvedValueOnce(page('cGFnZTI')).mockResolvedValueOnce(page());
  expect(await reviewFolder(params, options)).toEqual(ok({ kind: 'message', title: 'Review', detail: 'Ready' }));
  expect(options.callHost.mock.calls).toEqual([
    ['open.ref', { expect: identity, ref }],
    ['open.ref', { expect: identity, ref, cursor: 'cGFnZTI' }],
    ['app.status', {}],
  ]);
  expect(requests).toHaveLength(2);
  expect(requests[0]).toMatchObject({ method: 'GET', url: '/review', headers: { host: `127.0.0.1:${port}` } });
  expect(requests[0]!.headers.authorization).toBeUndefined();
  expect(requests[0]!.headers.cookie).toBeUndefined();
  const fingerprint = createHash('sha256').update(`${identity.authority}\n${identity.membership_id}`).digest('hex');
  expect(requests[1]).toMatchObject({ method: 'POST', url: '/echo/review', headers: { origin: `http://127.0.0.1:${port}` } });
  expect(JSON.parse(posted)).toEqual({ action: 'open', ref: 'note:' + contextId, account: fingerprint });
  expect(options.openExternal).not.toHaveBeenCalled();
});

it.each([
  { ...params, context_id: '../../path' },
  { ...params, origin: 'https://example.org' },
  { ...params, port: 443 },
  { ...params, text: 'arbitrary note' },
  { ...params, expect: { ...identity, token: 'arbitrary' } },
  { context_id: contextId },
])('rejects malformed or extra caller data before reaching the host or browser', async raw => {
  const options = fixture();
  expect(await reviewFolder(raw as MainMethods['source.reviewFolder']['params'], options)).toMatchObject({ ok: false, failure: { code: 'invalid_request' } });
  expect(options.callHost).not.toHaveBeenCalled();
  expect(options.openExternal).not.toHaveBeenCalled();
  expect(requests).toHaveLength(0);
});

it('only operates when local document review is enabled and the account matches', async () => {
  const options = fixture();
  const refused = { ok: false, failure: { code: 'account_changed' } };
  expect(await reviewFolder(params, { ...options, enabled: false })).toMatchObject({ ok: false, failure: { code: 'unavailable' } });
  expect(await reviewFolder({ ...params, expect: other }, options)).toMatchObject(refused);
  options.account.mockReturnValue(null);
  expect(await reviewFolder(params, options)).toMatchObject(refused);
  expect(options.callHost).not.toHaveBeenCalled();
  expect(options.openExternal).not.toHaveBeenCalled();
  expect(requests).toHaveLength(0);
});

it.each(['', '65536', 'https://localhost', '8847/path', '0'])('rejects an invalid configured port %s', async invalid => {
  const options = fixture();
  expect(await reviewFolder(params, { ...options, port: invalid })).toMatchObject({ ok: false, failure: { code: 'unavailable' } });
  expect(options.callHost).not.toHaveBeenCalled();
  expect(options.openExternal).not.toHaveBeenCalled();
  expect(requests).toHaveLength(0);
});

it.each([
  ['inaccessible note', { ok: false, failure: { code: 'not_found', retryable: false } }],
  ['different context', page(null, { context_id: `ctx_${'e'.repeat(64)}` })],
  ['project note', page(null, { audience: 'project' })],
  ['team note', page(null, { audience: 'team' })],
  ['imported meeting', { ok: true, value: { kind: 'imported_meeting', next_cursor: null, content: { context_id: contextId, audience: 'only-me' } } }],
] as const)('never probes or opens a %s', async (_name, result) => {
  const options = fixture();
  options.callHost.mockResolvedValueOnce(result);
  expect(await reviewFolder(params, options)).toMatchObject({ ok: false });
  expect(requests).toHaveLength(0);
  expect(options.openExternal).not.toHaveBeenCalled();
});

it('refuses a private note when a later page is shared, unavailable or repeated', async () => {
  for (const second of [page(null, { audience: 'team' }), { ok: false, failure: { code: 'not_found', retryable: false } } as const, page('cGFnZTI')]) {
    const options = fixture();
    options.callHost.mockResolvedValueOnce(page('cGFnZTI')).mockResolvedValueOnce(second);
    expect(await reviewFolder(params, options)).toMatchObject({ ok: false });
    expect(options.callHost).toHaveBeenCalledTimes(2);
    expect(options.openExternal).not.toHaveBeenCalled();
  }
  expect(requests).toHaveLength(0);
});

it('bounds page reads even if the host supplies more distinct cursors', async () => {
  const options = fixture();
  let index = 0;
  options.callHost.mockImplementation(async () => page('page' + ++index));
  expect(await reviewFolder(params, options)).toMatchObject({ ok: false });
  expect(options.callHost.mock.calls.length).toBeLessThan(200);
  expect(options.openExternal).not.toHaveBeenCalled();
  expect(requests).toHaveLength(0);
});

it.each([
  ['missing marker', 200, {}],
  ['browser-only release', 200, { 'ADMS-Review': '1' }],
  ['wrong marker', 200, { 'ADMS-Native-Review': '1', 'ADMS-Review': '0' }],
  ['error response', 503, { 'ADMS-Native-Review': '1', 'ADMS-Review': '1' }],
  ['redirect', 302, { 'ADMS-Native-Review': '1', 'ADMS-Review': '1', Location: '/elsewhere' }],
] as const)('refuses a local %s', async (_name, code, headers) => {
  const options = fixture();
  respond = res => { res.writeHead(code, headers); res.end(); };
  expect(await reviewFolder(params, options)).toMatchObject({ ok: false, failure: { code: 'unavailable' } });
  expect(requests.map(req => req.url)).toEqual(['/review']);
  expect(options.openExternal).not.toHaveBeenCalled();
});

it('gives up when a local service never answers', async () => {
  const options = fixture();
  respond = () => undefined;
  expect(await reviewFolder(params, options)).toMatchObject({ ok: false, failure: { code: 'unavailable' } });
  expect(requests).toHaveLength(1);
  expect(options.openExternal).not.toHaveBeenCalled();
});

it('checks the current account after opening the note and again after probing', async () => {
  const options = fixture();
  options.account.mockReturnValueOnce(identity).mockReturnValue(other);
  expect(await reviewFolder(params, options)).toMatchObject({ ok: false, failure: { code: 'account_changed' } });
  expect(requests).toHaveLength(0);
  expect(options.openExternal).not.toHaveBeenCalled();

  options.account.mockReturnValue(identity);
  respond = res => { options.account.mockReturnValue(other); res.writeHead(200, { 'ADMS-Native-Review': '1', 'ADMS-Review': '1' }); res.end(); };
  expect(await reviewFolder(params, options)).toMatchObject({ ok: false, failure: { code: 'account_changed' } });
  expect(requests).toHaveLength(1);
  expect(options.openExternal).not.toHaveBeenCalled();
});

it('also checks the live host status after probing and rejects a malformed preview', async () => {
  const options = fixture();
  options.callHost.mockResolvedValueOnce(page()).mockResolvedValueOnce(ok({ ...status, signed_in: false, account: null }));
  expect(await reviewFolder(params, options)).toMatchObject({ ok: false, failure: { code: 'account_changed' } });
  expect(options.openExternal).not.toHaveBeenCalled();
  respond = res => { res.writeHead(200, { 'ADMS-Native-Review': '1', 'ADMS-Review': '1' }); res.end('{}'); };
  expect(await reviewFolder(params, options)).toMatchObject({ ok: false, failure: { code: 'unavailable' } });
  expect(options.openExternal).not.toHaveBeenCalled();
});

const voice = 'Slip 701CP03R 210 listed for counted 30 damaged';
const part = 'CP03 / R-210';
const revision = 'ae84ef42-1789-4547-9a0f-80508392ca7a';
async function incompleteDelivery(text: string, keys: string[], command = { action: 'open' } as const) {
  const options = fixture();
  options.callHost.mockResolvedValueOnce(page(null, { text }));
  const fields = Object.entries({ slip: '701CP03R', key: '', date: '2027-01-01', listed: '210', counted: '', damaged: '', location: '' })
    .map(([key, value]) => ({ key, value, label: key, ...(key === 'key' ? { options: keys.map(value => ({ value, label: value })) } : {}) }));
  respond = res => {
    res.writeHead(200, { 'ADMS-Native-Review': '1', 'ADMS-Review': '1' });
    res.end(JSON.stringify({ kind: 'form', id: revision, title: 'Receiving', detail: 'Please confirm', fields }));
  };
  const result = await reviewFolder({ ...params, command }, options);
  if (!result.ok) throw new Error('Review refused');
  return result.value;
}

it('offers a catalog-backed split and explicitly asks about merged speech without submitting a correction', async () => {
  const view = await incompleteDelivery(voice, ['CP01 / R-210', part]);
  expect(view.kind).toBe('form');
  expect(view.fields?.map(f => f.value)).toEqual(['701', part, '2027-01-01', '', '', '', '']);
  expect(view.fields?.filter(f => f.suggestion).map(f => f.suggestion)).toEqual(['4', '3', '0']);
  expect(view.detail).toContain('“counted 30 damaged”');
  expect(requests).toHaveLength(2);
  expect(JSON.parse(posted).action).toBe('open');
});

it.each([[], [part, 'CP-03 / R210']].map(keys => ({ keys })))('does not choose a non-unique key or treat a part suffix as quantity ($keys)', async ({ keys }) => {
  const view = await incompleteDelivery(voice, keys);
  expect(view.fields?.map(f => f.value)).toEqual(['', '', '2027-01-01', '', '', '', '']);
  expect(view.fields?.some(f => f.suggestion)).toBe(false);
});

it('never proposes quantities from a conflicting or extended utterance', async () => {
  for (const words of [voice.replace('30', '60'), voice + ' plus another slip', voice.replace('for', 'seven')]) {
    const view = await incompleteDelivery(words, [part]);
    expect(view.fields?.some(f => f.suggestion)).toBe(false);
  }
});
