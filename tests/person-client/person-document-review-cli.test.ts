import { rmSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runPersonClientCli } from '../../src/product/person-client/composition.js';
import { PersonSessionStore } from '../../src/product/person-client/session-store.js';
import { signedInHome } from './signed-in-home.js';

const NOW = '2026-10-31T10:00:00.000Z';
const AUTHORITY = 'https://authority.example.test';
const MEMBER = 'mem_00000000-0000-4000-8000-000000000001';
const OTHER = 'mem_00000000-0000-4000-8000-000000000002';
const CONTEXT = 'ctx_' + 'a'.repeat(64);
const TOKEN = '00000000-0000-4000-8000-000000000001';
const CORRECT = { op: 'correct', context_id: CONTEXT, token: TOKEN, replacements: [['  Review on Friday', '  Room 4']] };
const DRAFT = {
  kind: 'draft', token: '00000000-0000-4000-8000-000000000002',
  document: { document_id: 'doc_' + 'b'.repeat(64), filename: 'schedule.md', title: 'Schedule', version: 1 },
  original: '# Schedule\r\n  Review on Wednesday\r\n', changes: [{ line: 2, before: ['  Review on Wednesday'], after: CORRECT.replacements[0] }],
};

let home: string;
beforeEach(() => { home = signedInHome({ prefix: 'echo-document-review-cli-', now: NOW }); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

async function run(stdin: string, fetch: typeof globalThis.fetch, membership = MEMBER) {
  let stdout = '';
  let stderr = '';
  const code = await runPersonClientCli(['document-review', `--expected-authority=${AUTHORITY}`, `--expected-membership-id=${membership}`], {
    home_directory: home, now: () => NOW, fetch, read_input: () => stdin,
    stdout: { write: value => { stdout += value; } }, stderr: { write: value => { stderr += value; } },
  });
  return { code, stdout, stderr };
}
const json = (value: unknown) => Response.json(value);

it('sends the exact correction from stdin and validates the rotated draft', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async (url, init) => {
    expect(String(url)).toBe(AUTHORITY + '/v1/person/document-reviews');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual(CORRECT);
    return json(DRAFT);
  });
  const result = await run(JSON.stringify(CORRECT, null, 2), fetch);
  expect(result).toMatchObject({ code: 0, stderr: '' });
  expect(JSON.parse(result.stdout)).toEqual({ ok: true, result: DRAFT });
});

it('rejects invalid input without input text or network activity', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>();
  const bad = await run(JSON.stringify({ ...CORRECT, replacements: [['Private fixture line\nSecond line']] }), fetch);
  expect(bad).toMatchObject({ code: 2, stdout: '' });
  expect(JSON.parse(bad.stderr)).toMatchObject({ code: 'invalid_request' });
  expect(bad.stderr).not.toContain('Private fixture line');
  const refused = await run(JSON.stringify(CORRECT), fetch, OTHER);
  expect(refused).toMatchObject({ code: 1, stdout: '' });
  expect(JSON.parse(refused.stderr)).toMatchObject({ code: 'account_changed', sent: false });
  expect(fetch).not.toHaveBeenCalled();
});

it('withholds an unchanged token and suppresses replies after switching accounts', async () => {
  const invalid = await run(JSON.stringify(CORRECT), async () => json({ ...DRAFT, token: TOKEN }));
  expect(invalid).toMatchObject({ code: 1, stdout: '' });
  expect(JSON.parse(invalid.stderr)).toMatchObject({ code: 'invalid_response' });
  const switched = await run(JSON.stringify(CORRECT), async () => {
    const store = new PersonSessionStore(home);
    const stored = store.read();
    store.install(stored.authority_origin, stored.authority_id, { ...stored.session, membership_id: OTHER });
    return json(DRAFT);
  });
  expect(switched).toMatchObject({ code: 1, stdout: '' });
  expect(JSON.parse(switched.stderr)).toMatchObject({ code: 'account_changed', sent: true });
});

it('reads a prepared draft and a late refusal from a kept-alive reply, and refuses a broken one', async () => {
  const PREPARE = { op: 'prepare', context_id: CONTEXT, document_id: DRAFT.document.document_id };
  const stream = (text: string) => new Response(text, { headers: { 'content-type': 'text/event-stream; charset=utf-8' } });
  const frame = (status: number, body: unknown) => `data: ${JSON.stringify({ status, body })}\n\n`;
  const prepared = await run(JSON.stringify(PREPARE), async () => stream(': keep-alive\n\n: keep-alive\n\n' + frame(200, DRAFT)));
  expect(prepared).toMatchObject({ code: 0, stderr: '' });
  expect(JSON.parse(prepared.stdout)).toEqual({ ok: true, result: DRAFT });
  const refused = await run(JSON.stringify(PREPARE), async () => stream(frame(409, { error: { code: 'conflict', message: 'request failed' } })));
  expect(refused).toMatchObject({ code: 1, stdout: '' });
  expect(JSON.parse(refused.stderr)).toMatchObject({ code: 'conflict' });
  for (const broken of [': keep-alive\n\n', frame(200, DRAFT) + frame(200, DRAFT), 'data: {}\n\n']) {
    const result = await run(JSON.stringify(PREPARE), async () => stream(broken));
    expect(result).toMatchObject({ code: 1, stdout: '' });
    expect(JSON.parse(result.stderr)).toMatchObject({ code: 'invalid_response' });
  }
});

it('sends a correction longer than 64 KiB, up to the request bound', async () => {
  const long = { ...CORRECT, replacements: [['x'.repeat(200_000)]] };
  const reply = { ...DRAFT, changes: [{ ...DRAFT.changes[0], after: long.replacements[0] }] };
  const sent = await run(JSON.stringify(long), async (_url, init) => {
    expect(JSON.parse(String(init?.body))).toEqual(long);
    return json(reply);
  });
  expect(sent).toMatchObject({ code: 0, stderr: '' });
  const refused = await run(JSON.stringify({ ...CORRECT, replacements: [['x'.repeat(1_100_000)]] }), async () => json(reply));
  expect(refused).toMatchObject({ code: 2, stdout: '' });
});
