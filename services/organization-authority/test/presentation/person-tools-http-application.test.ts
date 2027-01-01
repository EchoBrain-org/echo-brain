import { describe, expect, it, vi } from 'vitest';
import { canonicalSha256 } from '@echo-brain/federation-protocol';
import type { OrganizationPersonToolV4, OrganizationToolSetupStatusV4 } from '@echo-brain/organization-api';
import type { PersonAccessAuthorization } from '@echo-brain/organization-authority-kernel/application/ports/person-access-authorization';
import { nativeReviews } from '../../src/presentation/native-reviews.js';
import { createPersonToolsHttpApplicationV4 } from '../../src/presentation/person-tools-http-application.js';

const authorization: PersonAccessAuthorization = {
  organization_id: 'org_00000000-0000-4000-8000-000000000001', membership_id: 'mem_00000000-0000-4000-8000-000000000001',
  principal_id: 'prn_00000000-0000-4000-8000-000000000001', membership_type: 'employee', identity_binding_id: 'identity', session_family_id: 'session',
  access_credential_sha256: canonicalSha256({ access: 1 }), person_state_sha256: canonicalSha256({ person: 1 }), session_state_sha256: canonicalSha256({ session: 1 }),
  access_expires_at: '2026-09-12T12:00:00Z', hard_reauthentication_at: '2026-09-13T12:00:00Z', checked_at: '2026-09-12T11:00:00Z',
};
const request = { route_id: 'person-tools-v4', method: 'GET' as const, path: '/v4/person/tools', raw_body: new Uint8Array(), content_type: undefined, headers: { authorization: 'Bearer test-session' } };
const tool = (tool_id: string, organization_setup: OrganizationToolSetupStatusV4 | null = null): OrganizationPersonToolV4 => ({
  tool_id, display_name: tool_id, availability: 'enabled', personal_status: 'linked', external_scope_id: 'tenant@example', external_subject_id: 'subject@example', organization_setup,
});

describe('Person tools status authorization', () => {
  it('refuses unauthenticated reads before calling tools and account/session drift after awaiting them', async () => {
    const tools = vi.fn(async () => [tool('calendar')]);
    const api = createPersonToolsHttpApplicationV4({ authenticate: () => authorization, tools });
    await expect(api.accept({ ...request, headers: {} })).rejects.toMatchObject({ code: 'unauthorized' });
    expect(tools).not.toHaveBeenCalled();
    for (const change of [{ membership_id: 'different' }, { principal_id: 'different' }, { session_state_sha256: canonicalSha256({ changed: 1 }) }]) {
      let calls = 0;
      const route = createPersonToolsHttpApplicationV4({ authenticate: () => ++calls === 1 ? authorization : { ...authorization, ...change }, tools });
      await expect(route.accept(request)).rejects.toMatchObject({ code: 'unauthorized' });
    }
    const duplicate = createPersonToolsHttpApplicationV4({ authenticate: () => authorization, tools: async () => [tool('calendar'), tool('calendar')] });
    await expect(duplicate.accept(request)).rejects.toThrow();
  });
  it('reads organization integrations without contacting personal tools', async () => {
    const tools = vi.fn(async () => [tool('slack', 'connected')]);
    const api = createPersonToolsHttpApplicationV4({ authenticate: () => authorization, tools, enabled_integrations: ['slack', 'adms'] });
    const integrations = { route_id: 'person-integrations-v1', method: 'GET' as const, path: '/v1/person/integrations' };
    expect(api.routes).toEqual([{ route_id: 'native-reviews-v1', method: 'POST', path: '/v1/person/native-reviews' }, { route_id: 'person-tools-v4', method: 'GET', path: '/v4/person/tools' }, integrations]);
    await expect(api.accept({ ...request, ...integrations, headers: {} })).rejects.toMatchObject({ code: 'unauthorized' });
    expect(await api.accept({ ...request, ...integrations })).toEqual({
      status: 200, body: {
        schema_version: 1, kind: 'echo-person-integrations', organization_id: authorization.organization_id,
        membership_id: authorization.membership_id, enabled: ['slack', 'adms'],
      },
    });
    expect(tools).not.toHaveBeenCalled();
  });
  it('carries the organization setup status through untouched', async () => {
    const api = createPersonToolsHttpApplicationV4({ authenticate: () => authorization, tools: async () => [tool('slack', 'connected')] });
    expect(await api.accept(request)).toMatchObject({
      status: 200, body: { schema_version: 4, tools: [tool('slack', 'connected')] },
    });
  });
});

it('relays once across sessions for the same person and rejects cross-account, replay and disabled access', async () => {
  let actor = authorization;
  const api = (enabled: boolean) => createPersonToolsHttpApplicationV4({
    authenticate: () => actor, tools: async () => [], enabled_integrations: enabled ? ['adms'] : [],
  });
  const enabled = api(true);
  const call = (input: object, service = enabled) => service.accept({ ...request, route_id: 'native-reviews-v1',
    method: 'POST', path: '/v1/person/native-reviews', content_type: 'application/json', raw_body: Buffer.from(JSON.stringify(input)) });
  const request_id = '32687b23-579e-4315-8abc-6715e2fa0d51';
  const worker = '3d910814-06c8-46ed-8b6a-d3ac61ba3765';
  const job = { request_id, context_id: 'ctx_' + 'a'.repeat(64), command: { action: 'open' } };
  const submit = { op: 'submit', ...job };
  const poll = { op: 'poll', worker };
  const check = { op: 'check', request_id };
  await expect(call(submit, api(false))).rejects.toMatchObject({ code: 'not_found' });
  await expect(call({ ...submit, command: { action: 'approve' } })).rejects.toMatchObject({ code: 'invalid_request' });
  expect(await call(submit)).toMatchObject({ body: { status: 'waiting' } });
  await expect(call({ ...submit, context_id: 'ctx_' + 'b'.repeat(64) })).rejects.toMatchObject({ code: 'conflict' });
  actor = { ...authorization, principal_id: 'prn_00000000-0000-4000-8000-000000000002' };
  expect(await call(poll)).toMatchObject({ body: { status: 'idle' } });
  expect(await call(check)).toMatchObject({ body: { status: 'expired' } });
  actor = { ...authorization, session_family_id: 'desktop' };
  expect(await call(poll)).toMatchObject({ body: { status: 'work', job } });
  expect(await call(poll)).toMatchObject({ body: { status: 'idle' } });
  const view = { kind: 'saved', title: 'Delivery', detail: 'Verified', lines: ['Usable · 3'] };
  const complete = { op: 'complete', worker, request_id, view };
  await expect(call({ ...complete, worker: request_id })).rejects.toMatchObject({ code: 'not_found' });
  await call(complete);
  actor = authorization;
  expect(await call(check)).toMatchObject({ body: { status: 'done', view } });
  expect(await call(submit)).toMatchObject({ body: { status: 'done', view } });
});

it('expires a claimed approval without retrying a write or accepting the late reply', () => {
  let time = 0;
  const exchange = nativeReviews(() => time);
  const desktop = { ...authorization, session_family_id: 'mac' };
  const call = (person: PersonAccessAuthorization, input: object) => exchange(person, Buffer.from(JSON.stringify(input)));
  const request_id = '32687b23-579e-4315-8abc-6715e2fa0d51';
  const worker = '3d910814-06c8-46ed-8b6a-d3ac61ba3765';
  const submit = { op: 'submit', request_id, context_id: 'ctx_' + 'a'.repeat(64), command: { action: 'approve', id: worker } };
  const poll = { op: 'poll', worker };
  const check = { op: 'check', request_id };
  expect(call(authorization, submit).status).toBe('waiting');
  expect(call(desktop, poll).status).toBe('work');
  expect(call(authorization, submit).status).toBe('waiting');
  expect(call(desktop, poll).status).toBe('idle');
  expect(() => call(desktop, check)).toThrow();
  time += 5 * 60_000;
  expect(call(authorization, check).status).toBe('expired');
  expect(call(desktop, poll).status).toBe('idle');
  const view = { kind: 'saved', title: 'Delivery', detail: 'Verified', lines: ['Usable · 3'] };
  expect(() => call(desktop, { op: 'complete', worker, request_id, view })).toThrow();
});
