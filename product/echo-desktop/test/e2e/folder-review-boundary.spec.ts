import { expect, test } from '@playwright/test';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { captureOpenExternal } from './native.js';
import type { Result } from '../../src/shared/protocol.js';
import { launch, type Launched } from './launch.js';

const identity = { authority: 'https://authority.example', membership_id: 'mem_22222222-2222-4222-8222-222222222222' };
const privateId = `ctx_${'d'.repeat(64)}`;
const sharedId = `ctx_${'b'.repeat(64)}`;
const otherPersonsId = `ctx_${'6'.repeat(64)}`;
let run: Launched;
let server: Server;
let port: string;
let probePaths: string[];
let marker: string;

test.beforeEach(async () => {
  probePaths = [];
  marker = '1';
  server = createServer((req, res) => {
    probePaths.push(req.url!);
    res.writeHead(200, { 'ADMS-Native-Review': '1', 'ADMS-Review': marker });
    res.end(JSON.stringify({ kind: 'message', title: 'Review', detail: 'Ready' }));
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  port = String((server.address() as AddressInfo).port);
});
test.afterEach(async () => {
  try { await run?.close(); }
  finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

async function rpc(params: unknown): Promise<Result<unknown>> {
  return run.page.evaluate(value => (window as unknown as { echo: { rpc(method: string, params: unknown): Promise<Result<unknown>> } }).echo.rpc('source.reviewFolder', value), params);
}
const opens = () => run.calls().filter(call => call.path === '/v1/person/open');

test('main reopens only a private, authorized note and hands its ID and account digest to the verified loopback service', async () => {
  run = await launch('only-me', {}, { ECHO_DOCUMENT_REVIEWS: '1', DRIFT_PORT: port });
  const opened = await captureOpenExternal(run.app);
  await expect(run.page.getByTestId('sidebar-project')).toHaveCount(2);
  const params = { expect: identity, context_id: privateId };

  expect(await rpc({ ...params, context_id: 'ctx_bad' })).toMatchObject({ ok: false, failure: { code: 'invalid_request' } });
  expect(await rpc({ ...params, port: 1234 })).toMatchObject({ ok: false, failure: { code: 'invalid_request' } });
  expect(await rpc({ ...params, expect: { ...identity, authority: 'https://other.example' } })).toMatchObject({ ok: false, failure: { code: 'account_changed' } });
  expect(opens()).toHaveLength(0);

  expect(await rpc({ ...params, context_id: otherPersonsId })).toMatchObject({ ok: false, failure: { code: 'not_found' } });
  expect(await rpc({ ...params, context_id: sharedId })).toMatchObject({ ok: false, failure: { code: 'forbidden' } });
  expect(probePaths).toEqual([]);
  expect(await opened()).toEqual([]);

  marker = '0';
  expect(await rpc(params)).toMatchObject({ ok: false, failure: { code: 'unavailable' } });
  expect(await opened()).toEqual([]);
  expect(probePaths).toEqual(['/review']);

  marker = '1';
  expect(await rpc(params)).toMatchObject({ ok: true, value: { detail: 'Ready' } });
  expect(probePaths).toEqual(['/review', '/review', '/echo/review']);
  expect(opens().map(call => call.body)).toEqual([otherPersonsId, sharedId, privateId, privateId].map(id => ({ schema_version: 1, ref: `note:${id}` })));
  const fingerprint = createHash('sha256').update(`${identity.authority}\n${identity.membership_id}`).digest('hex');
  expect(await opened()).toEqual([]);
  const log = readFileSync(join(run.userData, 'logs', 'desktop.log'), 'utf8');
  expect(log).toContain('source.reviewFolder ok');
  expect(log).not.toContain(privateId);
  expect(log).not.toContain(fingerprint);
  expect(run.calls().filter(call => call.method === 'POST' && call.path.includes('document-review'))).toHaveLength(0);
});

test('the direct main method is disabled when document review is off', async () => {
  run = await launch('only-me', {}, { ECHO_DOCUMENT_REVIEWS: '0', DRIFT_PORT: port });
  const opened = await captureOpenExternal(run.app);
  await expect(run.page.getByTestId('sidebar-project')).toHaveCount(2);
  expect(await rpc({ expect: identity, context_id: privateId })).toMatchObject({ ok: false, failure: { code: 'unavailable' } });
  expect(opens()).toHaveLength(0);
  expect(await opened()).toEqual([]);
  expect(probePaths).toEqual([]);
});
