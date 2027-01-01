import { expect, it, vi } from 'vitest';
import { json, runCli, signedInHome } from './signed-in-home.js';

it('sends a Field poll for the pinned account and rejects another account’s reply', async () => {
  const now = '2027-01-01T10:00:00.000Z';
  const home_directory = signedInHome({ prefix: 'echo-native-review-', now });
  const membership_id = 'mem_00000000-0000-4000-8000-000000000001';
  const reply = { status: 'idle', organization_id: 'org_00000000-0000-4000-8000-000000000001', membership_id };
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(json(reply))
    .mockResolvedValueOnce(json({ ...reply, membership_id: 'mem_00000000-0000-4000-8000-000000000002' }));
  const poll = { op: 'poll', worker: '0a754095-7975-4131-909e-a29cbdbace75' };
  const run = () => runCli(['native-review', '--expected-membership-id', membership_id, '--expected-authority', 'https://authority.example.test'],
    { home_directory, now: () => now, fetch, read_input: () => JSON.stringify(poll) });
  const result = await run();
  expect(result.code).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({ ok: true, result: reply });
  const [url, request] = fetch.mock.calls[0]!;
  expect(new URL(String(url)).pathname).toBe('/v1/person/native-reviews');
  expect(request?.method).toBe('POST');
  expect(JSON.parse(String(request?.body))).toEqual(poll);
  const changed = await run();
  expect(changed.code).not.toBe(0);
  expect(changed.stdout).toBe('');
});
