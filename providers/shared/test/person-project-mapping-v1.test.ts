import Database from 'better-sqlite3';
import { canonicalSha256 } from '@echo-brain/federation-protocol';
import { AuthorityOperationError } from '@echo-brain/organization-authority-kernel/domain/errors';
import { describe, expect, it, vi } from 'vitest';
import { createPersonProjectMappingAccessV1, PersonProjectMappingStoreV1 } from '../src/person-project-mapping-v1.js';
import { CONFLUENCE_PERSON_PROVIDER_V1 } from '../../confluence/src/confluence-validation-v1.js';
import { JIRA_PERSON_PROVIDER_V1 } from '../../jira/src/jira-validation-v1.js';

const organization = 'org-fixture';
const project = 'prj_00000000-0000-4000-8000-000000000010';
const cloud = '00000000-0000-4000-8000-000000000007';

describe('shared project mapping storage', () => {
  it('keeps a saved setting until a write that expects its revision', () => {
    const db = new Database(':memory:');
    try {
      const store = new PersonProjectMappingStoreV1(db, JIRA_PERSON_PROVIDER_V1);
      const mapping = { scope_id: cloud, containers: [{ id: '10001', key: 'ECHO' }] };
      const saved = store.set(organization, project, null, mapping);
      expect(saved).toEqual({ schema_version: 1, project_id: project, revision: expect.any(String), mapping });
      expect(new PersonProjectMappingStoreV1(db, JIRA_PERSON_PROVIDER_V1).read(organization, project)).toEqual(saved);
      expect(store.read('different-org', project)).toEqual({ schema_version: 1, project_id: project, revision: null, mapping: null });

      // Provider resolution runs between the two checks, so the write must find a competing update by itself.
      store.requireRevision(organization, project, saved.revision);
      const cleared = store.set(organization, project, saved.revision, null);
      expect(cleared.revision).not.toBe(saved.revision);
      for (const stale of [null, saved.revision]) {
        expect(() => store.requireRevision(organization, project, stale)).toThrow(expect.objectContaining({ code: 'conflict' }));
        expect(() => store.set(organization, project, stale, mapping)).toThrow(expect.objectContaining({ code: 'conflict' }));
      }
      expect(store.read(organization, project)).toEqual(cleared);
    } finally { db.close(); }
  });

  it('keeps provider namespaces independent for the same organization and project', () => {
    const db = new Database(':memory:');
    try {
      const jira = new PersonProjectMappingStoreV1(db, JIRA_PERSON_PROVIDER_V1), confluence = new PersonProjectMappingStoreV1(db, CONFLUENCE_PERSON_PROVIDER_V1);
      const saved = jira.set(organization, project, null, null);
      expect(confluence.read(organization, project).revision).toBeNull();
      confluence.set(organization, project, null, null);
      expect(jira.read(organization, project)).toEqual(saved);
    } finally { db.close(); }
  });
});

it('requires project leadership for changes and fences authorization drift independently of provider grants', () => {
  const db = new Database(':memory:');
  try {
    const project_mappings = new PersonProjectMappingStoreV1(db, JIRA_PERSON_PROVIDER_V1);
    const grant: { role: 'lead' | 'member'; authorization_sha256: ReturnType<typeof canonicalSha256> } = { role: 'member', authorization_sha256: canonicalSha256('first') };
    const authorize_project = vi.fn(() => grant);
    const access = createPersonProjectMappingAccessV1(JIRA_PERSON_PROVIDER_V1, { project_mappings, authorize_project });
    expect(() => access.projectAccess('session', project, true)).toThrow(expect.objectContaining({ code: 'unauthorized' }));
    grant.role = 'lead';
    const selected = access.projectAccess('session', project, true);
    expect(selected.store).toBe(project_mappings);
    selected.current();
    grant.authorization_sha256 = canonicalSha256('changed');
    expect(() => selected.current()).toThrow(expect.objectContaining({ code: 'stale_access_state' }));
    expect(authorize_project).toHaveBeenCalledWith('session', project);
    expect(() => access.mappingInput(() => { throw new Error('untrusted validator detail'); })).toThrow(expect.objectContaining({ code: 'invalid_request' }));
    expect(() => createPersonProjectMappingAccessV1(JIRA_PERSON_PROVIDER_V1, {}).projectAccess('session', project)).toThrow(expect.objectContaining({ code: 'unavailable' }));
    expect(() => createPersonProjectMappingAccessV1(JIRA_PERSON_PROVIDER_V1, { project_mappings: new PersonProjectMappingStoreV1(db, CONFLUENCE_PERSON_PROVIDER_V1), authorize_project }).projectAccess('session', project)).toThrow(expect.objectContaining({ code: 'invalid_request' }));
  } finally { db.close(); }
});

it('refuses a stored setting that names another project, and a read whose grant changed under it', () => {
  const db = new Database(':memory:');
  try {
    const project_mappings = new PersonProjectMappingStoreV1(db, JIRA_PERSON_PROVIDER_V1);
    project_mappings.set(organization, project, null, null);
    let grants = 0;
    const access = createPersonProjectMappingAccessV1(JIRA_PERSON_PROVIDER_V1, { project_mappings,
      authorize_project: () => ({ role: 'member', authorization_sha256: canonicalSha256(String(grants += 1)) }) });
    const actor = () => ({ person: { organization_id: organization, principal_id: 'person-fixture', membership_id: 'member-fixture' }, requirePerson: () => {} });
    expect(() => access.read({ actor }, { access_token: 'session', request: { schema_version: 1, project_id: project } }))
      .toThrow(expect.objectContaining({ code: 'stale_access_state' }));
    const other = project.replace('10', '11');
    db.prepare('UPDATE jira_project_mapping_v1 SET project_id=?').run(other);
    expect(() => project_mappings.read(organization, other)).toThrow(expect.objectContaining({ code: 'invalid_output' }));
  } finally { db.close(); }
});

it.each(['connection', 'grant', 'person'])('does not save after the %s changed while the provider was asked', async change => {
  const db = new Database(':memory:');
  try {
    let changed = '';
    const refuse = (what: string) => { if (changed === what) throw new AuthorityOperationError('stale_access_state', `Fixture ${what} changed`); };
    const project_mappings = new PersonProjectMappingStoreV1(db, JIRA_PERSON_PROVIDER_V1);
    const access = createPersonProjectMappingAccessV1(JIRA_PERSON_PROVIDER_V1, { project_mappings,
      authorize_project: () => ({ role: 'lead', authorization_sha256: canonicalSha256(changed === 'grant' ? 'after' : 'before') }) });
    const lifecycle = { actor: () => ({ person: { organization_id: organization, principal_id: 'person-fixture', membership_id: 'member-fixture' }, requirePerson: () => refuse('person') }),
      open: () => ({ current: () => refuse('connection') }) } as unknown as Parameters<typeof access.set>[0]['lifecycle'];
    const save = (during: string) => access.set({ lifecycle, accepts: () => true, resolve: async ([id]) => { changed = during; return { scope_id: cloud, containers: [{ id: id!, key: null }] }; } },
      { access_token: 'session', request: { schema_version: 1, project_id: project, expected_revision: null, containers: ['10001'] } });
    await expect(save(change)).rejects.toMatchObject({ code: 'stale_access_state' });
    expect(project_mappings.read(organization, project).revision).toBeNull();
    changed = '';
    expect((await save('')).mapping?.containers).toEqual([{ id: '10001', key: null }]);
  } finally { db.close(); }
});

describe('the ECHO project names a tool container carries (research tool contract v1)', () => {
  const projects = [10, 11, 12, 13].map(index => `prj_00000000-0000-4000-8000-0000000000${index}`);
  /** Four mapped ECHO projects, the first two on one Jira project; the asker belongs to the first three. */
  function fixture() {
    const db = new Database(':memory:');
    const project_mappings = new PersonProjectMappingStoreV1(db, JIRA_PERSON_PROVIDER_V1);
    const map = (id: string, jira: string) => project_mappings.set(organization, id, project_mappings.read(organization, id).revision, { scope_id: cloud, containers: [{ id: jira, key: `K${jira}` }] });
    for (const [index, jira] of ['10001', '10001', '10002', '10003'].entries()) map(projects[index]!, jira);
    const visible = new Set(projects.slice(0, 3));
    const names = new Map(projects.map((id, index) => [id, ['Atlas', 'Beacon', 'Comet', 'Hidden'][index]!]));
    const authorize_project = vi.fn((_token: string, id: string) => {
      if (!visible.has(id)) throw new AuthorityOperationError('unauthorized', 'Fixture project access is unavailable');
      return { role: 'member' as const, authorization_sha256: canonicalSha256(id) };
    });
    const project_names = vi.fn((_token: string, ids: readonly string[]) => new Map(ids.filter(id => visible.has(id)).map(id => [id, names.get(id)!])));
    const access = createPersonProjectMappingAccessV1(JIRA_PERSON_PROVIDER_V1, { project_mappings, authorize_project, project_names });
    const named = access.containerProjects('session', organization, cloud);
    return { db, access, project_mappings, map, visible, names, authorize_project, project_names, named };
  }

  it('pins with each mapped project\'s grant, then fences with one mapping read and one names read, never a grant per project', () => {
    const f = fixture();
    try {
      expect([...f.named.names]).toEqual([['10001', ['Atlas', 'Beacon']], ['10002', ['Comet']]]);
      expect([...f.access.containerProjects('session', organization, '00000000-0000-4000-8000-000000000009').names]).toEqual([]);
      f.authorize_project.mockClear(); f.project_names.mockClear();
      const list = vi.spyOn(f.project_mappings, 'list');
      for (let check = 0; check < 3; check += 1) f.named.current();
      expect(f.authorize_project).not.toHaveBeenCalled();
      expect(list).toHaveBeenCalledTimes(3);
      expect(f.project_names).toHaveBeenCalledTimes(3);
      expect(f.project_names).toHaveBeenLastCalledWith('session', projects);
    } finally { f.db.close(); }
  });

  it.each([
    ['losing access to a mapped project', (f: ReturnType<typeof fixture>) => { f.visible.delete(projects[2]!); }],
    ['gaining access to a mapped project', (f: ReturnType<typeof fixture>) => { f.visible.add(projects[3]!); }],
    ['a mapping change', (f: ReturnType<typeof fixture>) => { f.map(projects[2]!, '10004'); }],
    ['a rename', (f: ReturnType<typeof fixture>) => { f.names.set(projects[0]!, 'Atlas Two'); }],
  ])('refuses %s at the next fence', (_change, change) => {
    const f = fixture();
    try {
      f.named.current();
      f.authorize_project.mockClear();
      change(f);
      expect(() => f.named.current()).toThrow(expect.objectContaining({ code: 'stale_access_state' }));
      expect(f.authorize_project).not.toHaveBeenCalled();
    } finally { f.db.close(); }
  });

  it('passes a change to a project the asker cannot see', () => {
    const f = fixture();
    try {
      f.map(projects[3]!, '10005'); f.names.set(projects[3]!, 'Hidden Two');
      expect(() => f.named.current()).not.toThrow();
    } finally { f.db.close(); }
  });
});
