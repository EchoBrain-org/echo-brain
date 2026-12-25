import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { canonicalJson, canonicalSha256, type Sha256Digest } from '@echo-brain/federation-protocol';
import type { PersonToolContainerCitationV1 } from '@echo-brain/organization-api';
import { AuthorityOperationError } from '@echo-brain/organization-authority-kernel/domain/errors';
import { createAuditedPersonLiveEvidenceSourceV1 } from '@echo-brain/organization-authority-kernel/shared/audited-person-live-evidence-v1';
import type {
  PersonConnectorReadBindingV1, PersonLiveEvidenceAuditV1, PersonLiveEvidenceCitationV1, PersonLiveEvidenceReaderV1, PersonLiveEvidenceSourceV1,
} from '@echo-brain/organization-authority-kernel/shared/person-live-evidence-v1';
import type { createPersonConnectionLifecycleV1 } from './person-connection-lifecycle-v1.js';
import type { PersonProviderAuthenticatedFetchV1 } from './person-provider-json-transport-v1.js';
import type { PersonConnectionStoreV1 } from './person-connection-store-v1.js';
import { personProviderStorageNamespaceV1, type PersonProviderV1 } from './person-provider-v1.js';

interface ProjectMapping { readonly schema_version: 1; readonly project_id: string; readonly revision: string | null; readonly mapping: unknown }
/** `storage_namespace` names existing tables, so a changed one loses their settings. */
export class PersonProjectMappingStoreV1<T extends ProjectMapping> {
  readonly provider: string;
  private readonly namespace: Readonly<{ table: string; label: string }>;
  constructor(private readonly db: Database.Database, descriptor: Pick<PersonProviderV1, 'id' | 'display_name' | 'storage_namespace'>, private readonly validate: (value: unknown) => T) {
    const { id, display_name, storage_namespace } = descriptor;
    this.provider = id;
    const namespace = personProviderStorageNamespaceV1(storage_namespace);
    this.namespace = Object.freeze({ table: `${namespace}_project_mapping_v1`, label: display_name });
    db.exec(`CREATE TABLE IF NOT EXISTS ${this.namespace.table} (
      organization_id TEXT NOT NULL, project_id TEXT NOT NULL, body_json TEXT NOT NULL,
      command_sha256 TEXT NOT NULL, PRIMARY KEY(organization_id, project_id));`);
  }
  read(organization: string, project: string): T {
    const row = this.db.prepare(`SELECT body_json FROM ${this.namespace.table} WHERE organization_id=? AND project_id=?`).get(organization, project) as { body_json: string } | undefined;
    const result = this.validate(row === undefined ? { schema_version: 1, project_id: project, revision: null, mapping: null } : JSON.parse(row.body_json));
    if (result.project_id !== project) throw new AuthorityOperationError('invalid_output', `${this.namespace.label} project setting is invalid`);
    return result;
  }
  /** Callers must filter project visibility before returning this to a person. */
  list(organization: string): readonly T[] {
    const rows = this.db.prepare(`SELECT body_json FROM ${this.namespace.table} WHERE organization_id=? ORDER BY project_id ASC`).all(organization) as readonly { body_json: string }[];
    return Object.freeze(rows.map(row => this.validate(JSON.parse(row.body_json))));
  }
  replay(organization: string, project: string, command: string): T | undefined {
    const row = this.db.prepare(`SELECT command_sha256 FROM ${this.namespace.table} WHERE organization_id=? AND project_id=?`).get(organization, project) as { command_sha256: string } | undefined;
    return row?.command_sha256 === command ? this.read(organization, project) : undefined;
  }
  /** Checked before a provider lookup, and again inside the atomic write. */
  prepare(organization: string, project: string, expected: string | null, command: string): T | undefined {
    const replay = this.replay(organization, project, command);
    if (replay !== undefined) return replay;
    if (this.read(organization, project).revision !== expected) throw new AuthorityOperationError('conflict', `${this.namespace.label} project setting changed; reload it`);
    return undefined;
  }
  set(organization: string, project: string, expected: string | null, command: string, mapping: T['mapping']): T {
    return this.db.transaction(() => {
      const replay = this.prepare(organization, project, expected, command);
      if (replay !== undefined) return replay;
      const result = this.validate({ schema_version: 1, project_id: project, revision: randomUUID(), mapping });
      this.db.prepare(`INSERT INTO ${this.namespace.table} VALUES(?,?,?,?) ON CONFLICT(organization_id, project_id) DO UPDATE SET body_json=excluded.body_json, command_sha256=excluded.command_sha256`).run(organization, project, canonicalJson(result), command);
      return result;
    }).immediate();
  }
}

export type PersonProjectAuthorizationV1 = (access_token: string, project_id: string) => Readonly<{ role: 'lead' | 'member'; authorization_sha256: Sha256Digest }>;
/** Must leave out every project the asker cannot see. */
export type PersonProjectNamesV1 = (access_token: string, project_ids: readonly string[]) => ReadonlyMap<string, string>;

interface ScopedProjectMapping extends ProjectMapping { readonly mapping: Readonly<{ cloud_id: string }> | null }

export function createPersonProjectMappingAccessV1<T extends ScopedProjectMapping>(provider: Pick<PersonProviderV1, 'id' | 'failure'>, options: {
  readonly project_mappings?: PersonProjectMappingStoreV1<T>;
  readonly authorize_project?: PersonProjectAuthorizationV1;
  readonly project_names?: PersonProjectNamesV1;
}) {
  const failure: PersonProviderV1['failure'] = provider.failure;
  function projectAccess(token: string, projectId: string, lead = false) {
    const store = options.project_mappings, authorize = options.authorize_project;
    if (store === undefined || authorize === undefined) failure('unavailable');
    if (store.provider !== provider.id) failure('invalid_request');
    const grant = authorize(token, projectId);
    if (lead && grant.role !== 'lead') failure('unauthorized');
    const before = canonicalSha256(grant);
    return { store, current: () => {
      if (canonicalSha256(authorize(token, projectId)) !== before) failure('stale_access_state');
    } };
  }
  function mappingInput<R>(validate: () => R): R {
    try { return validate(); } catch { return failure('invalid_request'); }
  }
  /** Undefined is the global scope; null is a project with no mapping here, for which the caller reads nothing. */
  function projectScope(token: string, organizationId: string, projectId: string | undefined, scopeId: string, validate: (request: unknown) => { readonly project_id: string },
    otherSite: PersonLiveSourceToolV1['other_site'] = 'refuse') {
    if (projectId === undefined) return undefined;
    const project = mappingInput(() => validate({ schema_version: 1, project_id: projectId })).project_id;
    const access = projectAccess(token, project);
    const mapped = access.store.read(organizationId, project);
    const mapping = mapped.mapping;
    if (mapping === null) return null;
    if (mapping.cloud_id !== scopeId) return otherSite === 'none' ? null : failure('unauthorized');
    return { mapping: mapping as NonNullable<T['mapping']>, current: () => {
      access.current();
      if (access.store.read(organizationId, project).revision !== mapped.revision) failure('stale_access_state');
    } };
  }
  // Never name or count a project the asker cannot see. `current` runs at every fence, several times per provider request,
  // so it asks for every name at once and never for a grant per project.
  function containerProjects(token: string, organizationId: string, containers: (mapping: NonNullable<T['mapping']>) => readonly string[]) {
    const store = options.project_mappings, authorize = options.authorize_project, projectNames = options.project_names;
    if (store === undefined || authorize === undefined || projectNames === undefined) {
      return Object.freeze({ names: new Map() as ReadonlyMap<string, readonly string[]>, current: () => {} });
    }
    if (store.provider !== provider.id) failure('invalid_request');
    const mapped = () => store.list(organizationId).flatMap(value => {
      const ids = value.mapping === null ? [] : containers(value.mapping as NonNullable<T['mapping']>);
      return ids.length === 0 ? [] : [[value.project_id, ids] as const];
    });
    const byContainer = (projects: readonly (readonly [string, readonly string[]])[]): ReadonlyMap<string, readonly string[]> => {
      const named = projects.length === 0 ? new Map<string, string>() : projectNames(token, projects.map(([project]) => project));
      const result = new Map<string, string[]>();
      for (const [project, ids] of projects) {
        const name = named.get(project);
        if (name === undefined) continue;
        for (const id of ids) result.set(id, [...result.get(id) ?? [], name]);
      }
      return new Map([...result].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0).map(([id, list]) => [id, Object.freeze([...new Set(list)].sort())]));
    };
    const names = byContainer(mapped().filter(([project]) => {
      try { authorize(token, project); return true; }
      catch (error) {
        if (error instanceof AuthorityOperationError && (error.code === 'unauthorized' || error.code === 'not_found')) return false;
        throw error;
      }
    }));
    const pinned = canonicalSha256([...names]);
    return Object.freeze({ names, current: () => { if (canonicalSha256([...byContainer(mapped())]) !== pinned) failure('stale_access_state'); } });
  }
  function read(tool: { readonly lifecycle: Pick<Lifecycle, 'actor'>; readonly validate: (request: unknown) => { readonly project_id: string } },
    input: { readonly access_token: string; readonly request: unknown }): T {
    const { person, requirePerson } = tool.lifecycle.actor(input.access_token);
    const request = mappingInput(() => tool.validate(input.request));
    const access = projectAccess(input.access_token, request.project_id);
    const result = access.store.read(person.organization_id, request.project_id);
    requirePerson(); access.current();
    return result;
  }
  async function set<R extends { readonly project_id: string; readonly expected_revision: string | null }, S>(tool: {
    readonly lifecycle: Pick<Lifecycle, 'actor' | 'open'>; readonly validate: (request: unknown) => R;
    readonly selection: (request: R) => S | null;
    readonly resolve: (selection: S, connection: ReturnType<Lifecycle['open']>, signal: AbortSignal | undefined) => Promise<NonNullable<T['mapping']>>;
  }, input: { readonly access_token: string; readonly request: unknown; readonly signal?: AbortSignal }): Promise<T> {
    const { person, requirePerson } = tool.lifecycle.actor(input.access_token);
    const request = mappingInput(() => tool.validate(input.request));
    const access = projectAccess(input.access_token, request.project_id, true);
    const current = () => { requirePerson(); access.current(); input.signal?.throwIfAborted(); };
    current();
    const command = canonicalSha256({ person, request });
    const replay = access.store.prepare(person.organization_id, request.project_id, request.expected_revision, command);
    if (replay !== undefined) return replay;
    let mapping: NonNullable<T['mapping']> | null = null;
    const selection = tool.selection(request);
    if (selection !== null) {
      const connection = tool.lifecycle.open(person, current);
      mapping = await tool.resolve(selection, connection, input.signal);
      connection.current();
    }
    current();
    // No asynchronous work between the final grant check and the atomic CAS.
    return access.store.set(person.organization_id, request.project_id, request.expected_revision, command, mapping as T['mapping']);
  }
  async function liveSource<C extends PersonLiveEvidenceCitationV1>(tool: PersonLiveSourceToolV1 & {
    readonly reader: (input: PersonLiveReadV1 & { readonly echo_projects: () => ReadonlyMap<string, readonly string[]> },
      mapping: NonNullable<T['mapping']> | undefined) => Promise<PersonLiveEvidenceReaderV1<C>>;
  }, input: PersonLiveSourceInputV1<C>, containers?: (mapping: NonNullable<T['mapping']>) => readonly string[]): Promise<PersonLiveEvidenceSourceV1<C> | undefined> {
    const { actor, tags, authenticated } = tool.lifecycle;
    const { person, requirePerson } = actor(input.access_token);
    const scope = projectScope(input.access_token, person.organization_id, input.project_id, tool.scope_id, tool.validate, tool.other_site);
    if (scope === null) return undefined;
    const stored = tool.store.current(person);
    if (stored === undefined || !stored.active) return undefined;
    const named = containers === undefined ? undefined
      : containerProjects(input.access_token, person.organization_id, mapping => mapping.cloud_id === tool.scope_id ? containers(mapping) : []);
    const current = () => { requirePerson(); tool.store.requireCurrent(stored.binding); scope?.current(); named?.current(); };
    current();
    const reader = await tool.reader({ binding: stored.binding, fetch: authenticated(stored.binding, stored.reference, tags(person, stored.attempt), current),
      expected_origin: stored.site, signal: input.signal, echo_projects: () => named?.names ?? new Map() }, scope?.mapping);
    current();
    return createAuditedPersonLiveEvidenceSourceV1({ actor: person, read_grant_sha256: stored.binding.read_grant_sha256, reader, audit: input.audit, authorization: { assertCurrent: current },
      access: { tool_id: provider.id, external_scope_id: tool.scope_id, external_subject_id: stored.binding.external_subject_id, identity_status: 'linked', read_status: 'connected', read_capabilities: ['live_evidence'] } });
  }
  function source<C extends PersonLiveEvidenceCitationV1>(tool: PersonLiveSourceToolV1 & {
    /** Given a `mapping`, the reader must read only what it names. */
    readonly reader: (input: PersonLiveReadV1, mapping: NonNullable<T['mapping']> | undefined) => Promise<PersonLiveEvidenceReaderV1<C>>;
  }, input: PersonLiveSourceInputV1<C>): Promise<PersonLiveEvidenceSourceV1<C> | undefined> {
    return liveSource(tool, input);
  }
  function containerSource(tool: PersonLiveSourceToolV1 & {
    readonly containers: (mapping: NonNullable<T['mapping']>) => readonly string[];
    /** Given a `mapping`, the reader must read only what it names. */
    readonly reader: (input: PersonLiveReadV1 & { readonly echo_projects: () => ReadonlyMap<string, readonly string[]> },
      mapping: NonNullable<T['mapping']> | undefined) => Promise<PersonLiveEvidenceReaderV1<PersonToolContainerCitationV1>>;
  }, input: PersonLiveSourceInputV1<PersonToolContainerCitationV1>): Promise<PersonLiveEvidenceSourceV1<PersonToolContainerCitationV1> | undefined> {
    return liveSource(tool, input, tool.containers);
  }
  return { projectAccess, mappingInput, projectScope, containerProjects, read, set, source, containerSource };
}

type Lifecycle = ReturnType<typeof createPersonConnectionLifecycleV1>;
export interface PersonLiveSourceToolV1 {
  readonly scope_id: string; readonly validate: (request: unknown) => { readonly project_id: string };
  /** 'refuse' where the Authority has one configured site; 'none' where each person has their own. */
  readonly other_site?: 'refuse' | 'none';
  readonly lifecycle: Pick<Lifecycle, 'actor' | 'tags' | 'authenticated'>;
  readonly store: Pick<PersonConnectionStoreV1, 'current' | 'requireCurrent'>;
}
export interface PersonLiveReadV1 {
  readonly binding: PersonConnectorReadBindingV1; readonly fetch: PersonProviderAuthenticatedFetchV1; readonly expected_origin: string;
  readonly signal: AbortSignal | undefined;
}
export interface PersonLiveSourceInputV1<C extends PersonLiveEvidenceCitationV1> {
  readonly project_id?: string; readonly access_token: string; readonly audit: PersonLiveEvidenceAuditV1<C>; readonly signal?: AbortSignal;
}
