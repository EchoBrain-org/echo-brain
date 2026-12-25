import { describe, expect, it } from 'vitest';
import {
  personToolProjectPathsV1, validatePersonToolChoicesPageV1, validatePersonToolChoicesRequestV1, validatePersonToolProjectMappingV1,
  validatePersonToolProjectReadV1, validatePersonToolProjectSetV1,
} from '../src/person-tool-projects-v1.js';
import { createPersonToolProjectVerbV1 } from '../src/person-tool-project-verb-v1.js';
import type { PersonToolSessionV1 } from '../src/person-tool-client.js';

const project_id = 'prj_11111111-1111-4111-8111-111111111111';
const revision = '11111111-1111-4111-8111-111111111112';
const command = { schema_version: 1, project_id, expected_revision: null, containers: ['folder-1'] };

describe('what an ECHO project reads from a tool', () => {
  it('takes stable container ids and refuses route injection, extra options and a repeated or empty choice', () => {
    expect(personToolProjectPathsV1('granola')).toEqual({ read: '/v1/person/tools/granola/project/read', set: '/v1/person/tools/granola/project/set', choices: '/v1/person/tools/granola/project/choices' });
    for (const tool of ['../meetings', 'https://example.test', 'granola?import=1']) expect(() => personToolProjectPathsV1(tool)).toThrow();
    expect(validatePersonToolProjectSetV1(command)).toEqual(command);
    for (const change of [{ retain: true }, { watch: 'folder' }, { request_id: revision }, { schema_version: 2 }, { project_id: 'prj_1' }, { containers: [] }, { containers: ['folder-1', 'folder-1'] },
      { containers: ['../folder'] }, { containers: ['folder-1,folder-2'] }, { containers: 'folder-1' }, { expected_revision: 'stale' }]) {
      expect(() => validatePersonToolProjectSetV1({ ...command, ...change })).toThrow();
    }
    expect(() => validatePersonToolProjectReadV1({ schema_version: 1, project_id, organization_id: 'other' })).toThrow();
  });
  it('reads a mapping only with a revision, a scope and containers named once', () => {
    const mapping = { schema_version: 1, project_id, revision, mapping: { scope_id: 'scope-1', containers: [{ id: '10000', key: 'ECHO' }, { id: '10001', key: null }] } };
    expect(validatePersonToolProjectMappingV1(mapping)).toEqual(mapping);
    for (const empty of [null, revision]) expect(validatePersonToolProjectMappingV1({ ...mapping, revision: empty, mapping: null }).mapping).toBeNull();
    for (const wrong of [{ revision: null }, { revision: 'stale' }, { tool_site: 'site-1' }, { mapping: { ...mapping.mapping, site: 'site-1' } },
      { mapping: { ...mapping.mapping, containers: [{ id: '10000', key: 'ECHO', name: 'Echo Platform' }] } }, { mapping: { ...mapping.mapping, containers: [{ id: '../10000', key: 'ECHO' }] } },
      { mapping: { ...mapping.mapping, scope_id: '../scope' } }, { mapping: { ...mapping.mapping, containers: [] } },
      { mapping: { ...mapping.mapping, containers: [{ id: '10000', key: 'ECHO' }, { id: '10000', key: null }] } }, { mapping: { ...mapping.mapping, containers: [{ id: '10000' }] } },
      { mapping: { ...mapping.mapping, containers: [{ id: '10000', key: 'EC\nHO' }] } }]) {
      expect(() => validatePersonToolProjectMappingV1({ ...mapping, ...wrong })).toThrow();
    }
  });
  it('maps and lists any number of containers, each name whole', () => {
    const many = Array.from({ length: 30 }, (_, index) => `folder-${String(index).padStart(2, '0')}`);
    expect(validatePersonToolProjectSetV1({ ...command, containers: many }).containers).toEqual(many);
    const items = many.map(id => ({ id, key: id, name: 'N'.repeat(400) }));
    expect(validatePersonToolChoicesPageV1({ schema_version: 1, items, next_cursor: null }).items).toHaveLength(30);
  });
  it('refuses a repeated choice, a control character in its name, a malformed cursor and an unknown field', () => {
    const item = { id: 'folder-1', key: 'folder-1', name: 'Interviews' };
    for (const page of [{ items: [item, item] }, { items: [{ ...item, name: 'Inter\u2028views' }] }, { next_cursor: 'https://example.test/' },
      { items: [{ ...item, owner: 'someone' }] }, { items: [{ ...item, id: '../folder' }] }, { items: [{ ...item, key: 'folder\n1' }] }, { total: 1 }, { schema_version: 2 }]) {
      expect(() => validatePersonToolChoicesPageV1({ schema_version: 1, items: [item], next_cursor: null, ...page })).toThrow();
    }
    for (const wrong of [{ cursor: 'https://example.test/' }, { organization_id: 'other' }, { schema_version: 2 }]) expect(() => validatePersonToolChoicesRequestV1({ schema_version: 1, ...wrong })).toThrow();
  });
});

describe('person tools project', () => {
  /** Runs the command against an Authority that answers about `answered`. */
  function tool(picks: boolean, answered = project_id) {
    const sent: { readonly path: string; readonly body: unknown }[] = [], printed: unknown[] = [];
    const session: PersonToolSessionV1 = { identity: { organization_id: 'org', membership_id: 'member' }, request_id: () => 'request', random_bytes: n => new Uint8Array(n),
      transport: { getJson: async () => { throw new Error('Unexpected GET'); }, json: async input => {
        sent.push({ path: input.path, body: input.body });
        return input.validate_response(input.path.endsWith('/choices') ? { schema_version: 1, items: [], next_cursor: null } : { schema_version: 1, project_id: answered, revision: null, mapping: null });
      } } };
    const verb = createPersonToolProjectVerbV1('granola', 'Granola', picks);
    return { verb, sent, printed, run: (values: Readonly<Record<string, string | boolean>>) => verb.run({
      host: { withToolSession: operation => operation(session) }, values, print: value => { printed.push(value); },
      open_browser: () => false, read_interactive_line: async () => '', read_secret_line: async () => '', sleep: async () => undefined,
    }) };
  }
  const target = { 'echo-project': project_id }, saved = { 'mapping-revision': 'none' };

  it('refuses a mapping reply for another project before printing it', async () => {
    const other = tool(true, 'prj_22222222-2222-4222-8222-222222222222');
    await expect(other.run(target)).rejects.toThrow('did not match');
    await expect(other.run({ ...target, ...saved, clear: true })).rejects.toThrow('did not match');
    expect(other.printed).toEqual([]);
  });
  it('sends a change only with its revision, one way to change, and no change beside a listing', async () => {
    const { run, sent, printed } = tool(true);
    const refusals: readonly Record<string, string | boolean>[] = [{}, { ...target, containers: 'folder-1' }, { ...target, ...saved }, { ...target, ...saved, containers: 'folder-1', clear: true },
      { ...target, ...saved, containers: ' , ' }, { ...target, choices: true }, { ...saved, choices: true }, { choices: true, clear: true }, { choices: true, containers: 'folder-1' }];
    for (const refused of refusals) await expect(run(refused)).rejects.toThrow();
    await expect(run({ ...target, clear: true })).rejects.toThrow('--mapping-revision is required');
    expect(sent).toEqual([]);
    await run(target);
    await run({ ...target, ...saved, containers: 'folder-1, folder-2' });
    await run({ ...target, ...saved, 'mapping-revision': revision, clear: true });
    await run({ choices: true, 'choices-cursor': 'next' });
    expect(sent).toEqual([
      { path: '/v1/person/tools/granola/project/read', body: { schema_version: 1, project_id } },
      { path: '/v1/person/tools/granola/project/set', body: { ...command, containers: ['folder-1', 'folder-2'] } },
      { path: '/v1/person/tools/granola/project/set', body: { ...command, expected_revision: revision, containers: null } },
      { path: '/v1/person/tools/granola/project/choices', body: { schema_version: 1, cursor: 'next' } },
    ]);
    expect(printed).toHaveLength(4);
  });
  it('offers a listing only where the tool has one', () => {
    expect(Object.keys(tool(true).verb.options)).toEqual(expect.arrayContaining(['choices', 'choices-cursor']));
    const byKey = tool(false).verb;
    expect(Object.keys(byKey.options).filter(option => option.startsWith('choices'))).toEqual([]);
    expect(byKey.description).not.toContain('--choices');
  });
});
