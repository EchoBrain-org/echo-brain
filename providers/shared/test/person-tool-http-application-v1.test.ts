import { expect, it, vi } from 'vitest';
import { OrganizationApiValidationError } from '@echo-brain/organization-api';
import type { ProviderHttpRequestV1 } from '@echo-brain/organization-authority-kernel/application/ports/provider-http-application-v1';
import { createPersonToolHttpApplicationV1 } from '../src/person-tool-http-application-v1.js';

const attempt = '00000000-0000-4000-8000-000000000001';
const project = 'prj_00000000-0000-4000-8000-000000000010', other = 'prj_00000000-0000-4000-8000-000000000011';
const revision = '00000000-0000-4000-8000-000000000011';
const set = { schema_version: 1, project_id: project, expected_revision: revision, containers: ['123'] };
function request(verb: string, value: unknown, input: Partial<ProviderHttpRequestV1> = {}): ProviderHttpRequestV1 {
  return { route_id: `notebook-${verb}`, method: 'POST', path: '', raw_body: new TextEncoder().encode(JSON.stringify(value)), content_type: 'application/json', headers: { authorization: 'Bearer synthetic-person' }, ...input };
}
function fixture() {
  const mapping = { schema_version: 1 as const, project_id: project, revision, mapping: { scope_id: 'scope-1', containers: [{ id: '123', key: null }] } };
  const connection = {
    connect: vi.fn(async () => ({ schema_version: 1 as const, attempt, connect_link: 'https://connect.nango.dev/fixture', expires_at: '2026-10-01T00:30:00.000Z' })),
    status: vi.fn(async () => ({ schema_version: 1 as const, attempt, expires_at: '2026-10-01T00:30:00.000Z', status: 'pending' as const, failure_reason: null })),
    cancel: vi.fn(async () => ({ schema_version: 1 as const, attempt, expires_at: '2026-10-01T00:30:00.000Z', status: 'cancelled' as const, failure_reason: null })),
    disconnect: vi.fn(async () => ({ schema_version: 1 as const, connected: false as const })),
    projectRead: vi.fn(() => mapping), projectSet: vi.fn(async () => mapping),
    projectChoices: vi.fn(async () => ({ schema_version: 1 as const, items: [{ id: '123', key: '~person', name: 'Personal space' }], next_cursor: null })),
  };
  return { connection, application: createPersonToolHttpApplicationV1(connection, { id: 'notebook', display_name: 'Notebook' }) };
}

it('serves one tool\'s connection verbs, project setting and choices, and forwards only the authenticated command', async () => {
  const f = fixture(), { signal } = new AbortController();
  expect(f.application.routes.map(route => route.path)).toEqual(['connect', 'status', 'cancel', 'disconnect', 'project/read', 'project/set', 'project/choices'].map(path => `/v1/person/tools/notebook/${path}`));
  expect(f.application.routes.map(route => route.route_id)).toEqual(['connect', 'status', 'cancel', 'disconnect', 'project-read', 'project-set', 'project-choices'].map(verb => `notebook-${verb}`));
  await expect(f.application.accept(request('connect', { schema_version: 1 }))).resolves.toMatchObject({ status: 201, body: { attempt } });
  await expect(f.application.accept(request('status', { schema_version: 1, attempt }, { signal }))).resolves.toMatchObject({ status: 200, body: { status: 'pending' } });
  await expect(f.application.accept(request('cancel', { schema_version: 1, attempt }))).resolves.toMatchObject({ status: 200, body: { status: 'cancelled' } });
  await expect(f.application.accept(request('disconnect', { schema_version: 1 }))).resolves.toMatchObject({ status: 200, body: { connected: false } });
  await expect(f.application.accept(request('project-read', { schema_version: 1, project_id: project }))).resolves.toMatchObject({ body: { mapping: { containers: [{ id: '123' }] } } });
  await expect(f.application.accept(request('project-set', set, { signal }))).resolves.toMatchObject({ body: { revision } });
  await expect(f.application.accept(request('project-choices', { schema_version: 1, cursor: 'next' }, { signal }))).resolves.toMatchObject({ body: { items: [{ id: '123', key: '~person' }] } });
  const access_token = 'synthetic-person';
  expect(f.connection.connect).toHaveBeenCalledWith({ access_token });
  expect(f.connection.status).toHaveBeenCalledWith({ access_token, attempt, signal });
  expect(f.connection.cancel).toHaveBeenCalledWith({ access_token, attempt });
  expect(f.connection.projectRead).toHaveBeenCalledWith({ access_token, request: { schema_version: 1, project_id: project } });
  expect(f.connection.projectSet).toHaveBeenCalledWith({ access_token, request: set, signal });
  expect(f.connection.projectChoices).toHaveBeenCalledWith({ access_token, cursor: 'next', signal });
});

it('refuses malformed requests, caller-selected identity and a missing session before the connection runs', async () => {
  const f = fixture();
  for (const [verb, value] of [
    ['connect', { schema_version: 1, organization_id: 'other' }], ['status', { schema_version: 1, attempt: 'not-an-attempt' }],
    ['project-read', { schema_version: 1, project_id: project, organization_id: 'other' }], ['project-set', { ...set, scope_id: 'scope-2' }], ['project-set', { ...set, containers: [] }],
    ['project-choices', { schema_version: 1, cursor: 'provider-url-not-allowed?' }], ['project-choices', { schema_version: 1, organization_id: 'other' }],
  ] as const) await expect(f.application.accept(request(verb, value))).rejects.toMatchObject({ code: 'invalid_request' });
  for (const verb of ['connect', 'project-read', 'project-set', 'project-choices']) {
    await expect(f.application.accept(request(verb, verb === 'project-set' ? set : { schema_version: 1, ...(verb === 'project-read' ? { project_id: project } : {}) }, { headers: {} }))).rejects.toMatchObject({ code: 'unauthorized' });
    await expect(f.application.accept(request(verb, { schema_version: 1 }, { content_type: 'text/plain' }))).rejects.toMatchObject({ code: 'invalid_request' });
  }
  for (const call of Object.values(f.connection)) expect(call).not.toHaveBeenCalled();
});

it('refuses a reply for another project', async () => {
  const f = fixture();
  await expect(f.application.accept(request('project-read', { schema_version: 1, project_id: other }))).rejects.toMatchObject({ code: 'invalid_output' });
  await expect(f.application.accept(request('project-set', { ...set, project_id: other }))).rejects.toMatchObject({ code: 'invalid_output' });
});

it('refuses a mapping or a choices page with a field the contract does not have', async () => {
  const f = fixture(), extra = { tool_site: 'site-1' };
  const mapping = { ...f.connection.projectRead(), ...extra }, page = { ...await f.connection.projectChoices(), ...extra };
  f.connection.projectRead.mockReturnValue(mapping); f.connection.projectSet.mockResolvedValue(mapping); f.connection.projectChoices.mockResolvedValue(page);
  for (const [verb, value] of [['project-read', { schema_version: 1, project_id: project }], ['project-set', set], ['project-choices', { schema_version: 1 }]] as const) {
    await expect(f.application.accept(request(verb, value))).rejects.toBeInstanceOf(OrganizationApiValidationError);
  }
});

it('has no choices route for a tool whose containers are named by key', async () => {
  const { projectChoices: _none, ...connection } = fixture().connection;
  const application = createPersonToolHttpApplicationV1(connection, { id: 'notebook', display_name: 'Notebook' });
  expect(application.routes.map(route => route.route_id)).not.toContain('notebook-project-choices');
  await expect(application.accept(request('project-choices', { schema_version: 1 }))).rejects.toMatchObject({ code: 'not_found' });
});
