import { describe, expect, it } from 'vitest';
import { personMeetingProjectPathsV1, validatePersonMeetingProjectSetV1, validatePersonMeetingFoldersPageV1 } from '../src/person-meeting-projects-v1.js';
import { createPersonMeetingProjectVerbV1, PersonMeetingProjectClientV1 } from '../src/person-meeting-project-client-v1.js';
import type { PersonToolSessionV1 } from '../src/person-tool-client.js';

const project_id = 'prj_11111111-1111-4111-8111-111111111111';
const command = { schema_version: 1, project_id, request_id: '11111111-1111-4111-8111-111111111112', expected_revision: null, folder_ids: ['folder-1'] };
describe('personal meeting search mappings', () => {
  it('accepts stable provider folder IDs while rejecting route injection and accidental extraction options', () => {
    expect(personMeetingProjectPathsV1('granola').set).toBe('/v1/person/tools/granola/project/set');
    for (const tool of ['../meetings', 'https://example.test', 'granola?import=1']) expect(() => personMeetingProjectPathsV1(tool)).toThrow();
    expect(validatePersonMeetingProjectSetV1(command)).toEqual(command);
    for (const value of [{ ...command, retain: true }, { ...command, watch: 'folder' }, { ...command, folder_ids: [] },
      { ...command, folder_ids: ['folder-1', 'folder-1'] }, { ...command, folder_ids: ['../folder'] }, { ...command, expected_revision: 'stale' }]) {
      expect(() => validatePersonMeetingProjectSetV1(value)).toThrow();
    }
  });
  it('refuses a mapping response for another project before returning it to the client', async () => {
    const session: PersonToolSessionV1 = { identity: { organization_id: 'org', membership_id: 'member' }, request_id: () => 'request', random_bytes: n => new Uint8Array(n),
      transport: { getJson: async () => { throw new Error('Unexpected GET'); }, json: async input => {
        input.validate_request(input.body);
        return input.validate_response({ schema_version: 1, project_id: 'prj_22222222-2222-4222-8222-222222222222', revision: null, mapping: null });
      } } };
    const client = new PersonMeetingProjectClientV1({ withToolSession: operation => operation(session) }, 'granola', 'Granola');
    await expect(client.projectRead(project_id)).rejects.toThrow('did not match');
  });
  it('maps and lists any number of folders, each name whole', () => {
    const many = Array.from({ length: 30 }, (_, index) => `folder-${String(index).padStart(2, '0')}`);
    expect(validatePersonMeetingProjectSetV1({ ...command, folder_ids: many }).folder_ids).toEqual(many);
    const items = many.map(id => ({ id, key: id, name: 'N'.repeat(400) }));
    expect(validatePersonMeetingFoldersPageV1({ schema_version: 1, items, next_cursor: null }).items).toHaveLength(30);
  });
  it('refuses duplicate folder identities and malformed continuations from the provider picker', () => {
    const item = { id: 'folder-1', key: 'folder-1', name: 'Interviews' };
    expect(() => validatePersonMeetingFoldersPageV1({ schema_version: 1, items: [item, item], next_cursor: null })).toThrow();
    expect(() => validatePersonMeetingFoldersPageV1({ schema_version: 1, items: [item], next_cursor: 'https://example.test/' })).toThrow();
  });
  it('sends a change only with its revision, one way to change, and no change beside a listing', async () => {
    const sent: { readonly path: string; readonly body: unknown }[] = [], printed: unknown[] = [];
    const session: PersonToolSessionV1 = { identity: { organization_id: 'org', membership_id: 'member' }, request_id: () => 'request', random_bytes: n => new Uint8Array(n),
      transport: { getJson: async () => { throw new Error('Unexpected GET'); }, json: async input => {
        sent.push({ path: input.path, body: input.body });
        return input.validate_response(input.path.endsWith('/folders/list') ? { schema_version: 1, items: [], next_cursor: null } : { schema_version: 1, project_id, revision: null, mapping: null });
      } } };
    const run = (values: Record<string, string | boolean>) => createPersonMeetingProjectVerbV1('granola', 'Granola').run({
      host: { withToolSession: operation => operation(session) }, values, print: value => { printed.push(value); },
      open_browser: () => false, read_interactive_line: async () => '', read_secret_line: async () => '', sleep: async () => undefined,
    });
    const target = { 'echo-project': project_id }, saved = { 'mapping-revision': 'none', 'mapping-request': command.request_id };
    const refusals: readonly Record<string, string | boolean>[] = [{}, { ...target, 'folder-ids': 'folder-1' }, { ...target, ...saved }, { ...target, ...saved, 'folder-ids': 'folder-1', clear: true },
      { ...target, folders: true }, { ...saved, folders: true }, { folders: true, clear: true }, { folders: true, 'folder-ids': 'folder-1' }];
    for (const refused of refusals) await expect(run(refused)).rejects.toThrow();
    expect(sent).toEqual([]);
    await run(target);
    await run({ ...target, ...saved, 'folder-ids': 'folder-1, folder-2' });
    await run({ ...target, ...saved, 'mapping-revision': command.request_id, clear: true });
    await run({ folders: true, 'folder-cursor': 'next' });
    expect(sent).toEqual([
      { path: '/v1/person/tools/granola/project/read', body: { schema_version: 1, project_id } },
      { path: '/v1/person/tools/granola/project/set', body: { ...command, folder_ids: ['folder-1', 'folder-2'] } },
      { path: '/v1/person/tools/granola/project/set', body: { ...command, expected_revision: command.request_id, folder_ids: null } },
      { path: '/v1/person/tools/granola/folders/list', body: { schema_version: 1, cursor: 'next' } },
    ]);
    expect(printed).toHaveLength(4);
  });
});
