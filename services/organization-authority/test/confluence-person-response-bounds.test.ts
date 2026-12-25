import { expect, it, vi } from 'vitest';
import { validatePersonToolChoicesPageV1 } from '@echo-brain/organization-api';
import { createPersonToolHttpApplicationV1 } from '@echo-brain/provider-runtime/person-tool-http-application-v1';
import { serveAuthority } from './fixtures/authority-http-server.js';

it('serves a maximum valid spaces page through authenticated provider HTTP ingress', async () => {
  // 20 spaces whose key and name are 256 lone surrogates (six JSON bytes each) and the longest cursor: over 64 KiB.
  const body = validatePersonToolChoicesPageV1({ schema_version: 1, next_cursor: 'c'.repeat(4096),
    items: Array.from({ length: 20 }, (_, index) => ({ id: String(10n ** 19n + BigInt(index)), key: '\ud800'.repeat(256), name: '\ud800'.repeat(256) })) });
  expect(Buffer.byteLength(JSON.stringify(body))).toBeGreaterThan(64 * 1024);
  const projectChoices = vi.fn(async ({ access_token }: { access_token: string }) => { expect(access_token).toBe('fixture'); return body; });
  const application = createPersonToolHttpApplicationV1({
    connect: vi.fn(), status: vi.fn(), cancel: vi.fn(), disconnect: vi.fn(), projectRead: vi.fn(), projectSet: vi.fn(), projectChoices,
  }, { id: 'confluence', display_name: 'Confluence' });
  const url = `${await serveAuthority({ person_tool_connections: [application] })}/v1/person/tools/confluence/project/choices`;
  const request = { method: 'POST', body: JSON.stringify({ schema_version: 1 }) };
  expect((await fetch(url, { ...request, headers: { 'content-type': 'application/json' } })).status).toBe(401);
  expect(projectChoices).not.toHaveBeenCalled();
  const response = await fetch(url, { ...request, headers: { 'content-type': 'application/json', authorization: 'Bearer fixture' } });
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await response.json()).toEqual(body);
});
