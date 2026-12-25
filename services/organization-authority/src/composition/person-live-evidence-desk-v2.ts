import { EVIDENCE_ANY_DATE_V1, evidenceDateFilterV1 } from "@echo-brain/organization-authority-kernel/shared/temporal-query-v1";
import { validatePersonEvidenceOpenRequestV1, type PersonAnswerCitationV3 } from '@echo-brain/organization-api';
import type { EvidenceDeskKindV1, EvidenceDeskPortV1, EvidenceDeskResultV1 } from '@echo-brain/organization-authority-kernel/shared/evidence-desk-v1';
import type { EvidenceDeskItemV2, EvidenceDeskPortV2, EvidenceDeskResultV2, PersonLiveSourceDescriptorV2 } from '@echo-brain/organization-authority-kernel/shared/evidence-desk-v2';
import { FOLLOW_UP_EVIDENCE_KIND_V1, FOLLOW_UPS_SOURCE_ID_V1 } from '@echo-brain/organization-authority-kernel/shared/follow-up-evidence-v1';
import { LOCAL_SOURCE_KINDS_V1 } from '@echo-brain/organization-authority-kernel/shared/source-capabilities-v1';
import type { PersonLiveEvidenceSourceV1 } from '@echo-brain/organization-authority-kernel/shared/person-live-evidence-v1';
import { AuthorityOperationError } from '@echo-brain/organization-authority-kernel/domain/errors';
import { annotateCoreRuntimeV1 } from '@echo-brain/organization-authority-kernel/shared/core-runtime-observation-v1';
import type { PersonFollowUpsEvidenceSourceV1 } from './person-follow-ups-evidence-v1.js';
import type { PersonWorkspaceEvidenceSourcesV1 } from './person-workspace-evidence-v1.js';
import { WORKSPACE_SOURCE_IDS_V1, type WorkspaceSourceIdV1 } from '@echo-brain/organization-authority-kernel/shared/workspace-evidence-v1';
import { observePersonLiveEvidenceV1 } from './person-live-evidence-observation-v1.js';
import { mergeUncheckedV1 } from '../application/evidence-unchecked-v1.js';

/** What a search across sources can cover: a tool's containers, people and tools are searched only when named. */
const SOURCE_NAMES: Readonly<Record<Exclude<PersonLiveSourceDescriptorV2['kind'], 'tool_container'> | typeof FOLLOW_UP_EVIDENCE_KIND_V1 | 'project' | 'echo', string>> = Object.freeze({
  echo: 'Meetings and documents',
  ticket: 'Live tickets',
  page: 'Live pages',
  follow_up: 'Follow-ups',
  project: 'Your projects',
});
const unavailableNotice = (kind: keyof typeof SOURCE_NAMES) => `${SOURCE_NAMES[kind]} could not be searched just now, so these results leave them out.`;
const refusedNotice = (kind: keyof typeof SOURCE_NAMES, reason: string) => `${SOURCE_NAMES[kind]} could not be searched with these words, so these results leave them out: ${reason}`;
/** Authorization, stale access and cancellation are never transient. */
function transientLiveFailure(error: unknown): boolean {
  return error instanceof AuthorityOperationError && (error.code === 'unavailable' || error.code === 'rate_limited');
}

export type { PersonLiveSourceDescriptorV2 } from '@echo-brain/organization-authority-kernel/shared/evidence-desk-v2';
export interface RegisteredPersonLiveEvidenceSourceV2 {
  readonly descriptor: PersonLiveSourceDescriptorV2;
  readonly source: PersonLiveEvidenceSourceV1;
  /** Provider composition has already applied this exact request's scope. */
  readonly scope: { readonly kind: 'global' } | { readonly kind: 'project'; readonly project_id: string };
}

const WORKSPACE_KIND_SOURCES: Readonly<Record<string, WorkspaceSourceIdV1>> = Object.freeze({ project: 'projects', person: 'people', tool: 'tools' });
const workspaceKind = (kind: string): boolean => Object.hasOwn(WORKSPACE_KIND_SOURCES, kind);
const LIVE_ONLY_KINDS: ReadonlySet<string> = new Set(['ticket', 'page', 'tool_container']);

function linkedOf(results: readonly EvidenceDeskResultV2[]): readonly EvidenceDeskItemV2[] | undefined {
  const linked = new Map<string, EvidenceDeskItemV2>();
  for (const result of results) for (const item of result.linked ?? []) if (!linked.has(item.id)) linked.set(item.id, item);
  return linked.size === 0 ? undefined : Object.freeze([...linked.values()]);
}

/** Dispatch is by source identity; content kind never selects one provider. */
export function createRegisteredPersonLiveEvidenceDeskV2(base: EvidenceDeskPortV1, registrations: readonly RegisteredPersonLiveEvidenceSourceV2[],
  followUps?: (desk: Pick<EvidenceDeskPortV2, 'openCitation'>) => PersonFollowUpsEvidenceSourceV1, workspace?: PersonWorkspaceEvidenceSourcesV1): EvidenceDeskPortV2 {
  const sources = new Map<string, RegisteredPersonLiveEvidenceSourceV2>();
  const routingNames = new Set(['meeting', 'meetings', 'document', 'documents', FOLLOW_UPS_SOURCE_ID_V1, ...WORKSPACE_SOURCE_IDS_V1]);
  for (const registration of registrations) {
    const { descriptor, scope } = registration;
    if (descriptor.tool_id !== undefined && descriptor.tool_id !== registration.source.tool_id) throw new AuthorityOperationError('unauthorized', 'Live source identity does not match its reader');
    if (scope.kind !== base.scope.kind || (scope.kind === 'project' && (base.scope.kind !== 'project' || scope.project_id !== base.scope.project_id))) throw new AuthorityOperationError('unauthorized', 'Live source is unsupported in this scope');
    if (!/^[a-z][a-z0-9_-]{0,63}$/.test(descriptor.source_id) || !/^[a-z][a-z0-9_-]{0,63}$/.test(descriptor.selector) ||
        [descriptor.source_id, descriptor.selector].some(name => routingNames.has(name))) throw new AuthorityOperationError('invalid_request', 'Live source identity is ambiguous');
    routingNames.add(descriptor.source_id); routingNames.add(descriptor.selector);
    sources.set(descriptor.source_id, Object.freeze({ ...registration, descriptor: Object.freeze({ ...descriptor, tool_id: registration.source.tool_id }) }));
  }
  const followUpSource: PersonFollowUpsEvidenceSourceV1 | undefined = followUps?.({ openCitation: (request): Promise<EvidenceDeskResultV2> => desk.openCitation!(request) });
  const workspaceSources = workspace === undefined ? undefined : new Map<string, PersonWorkspaceEvidenceSourcesV1[WorkspaceSourceIdV1]>([['projects', workspace.projects], ['people', workspace.people], ['tools', workspace.tools]]);
  type WorkspaceSource = PersonWorkspaceEvidenceSourcesV1[WorkspaceSourceIdV1];
  type LiveSource = RegisteredPersonLiveEvidenceSourceV2 | PersonFollowUpsEvidenceSourceV1 | WorkspaceSource;
  type Source = EvidenceDeskPortV1 | LiveSource;
  const issued = new Map<string, Source>();
  const lookup = (phase: 'evidence_search' | 'evidence_list' | 'evidence_open', source: RegisteredPersonLiveEvidenceSourceV2, operation: () => Promise<EvidenceDeskResultV2>) =>
    observePersonLiveEvidenceV1(phase, source.descriptor.kind, async () => {
      const result = await operation();
      annotateCoreRuntimeV1({ counts: { included_count: result.items.length }, result: result.items.length === 0 ? 'empty' : 'returned' });
      return result;
    });
  const ownerOf = (item: EvidenceDeskItemV2, source: Source): Source =>
    workspaceKind(item.kind) && workspaceSources !== undefined ? workspaceSources.get(WORKSPACE_KIND_SOURCES[item.kind]!)! : source;
  const withSourceId = (item: EvidenceDeskItemV2, owner: Source) => owner === base ? item : Object.freeze({ ...item, source_id: (owner as LiveSource).descriptor.source_id });
  const remember = (result: EvidenceDeskResultV2, source: Source) => {
    if (source !== base && result.items.some(item => item.kind !== (source as LiveSource).descriptor.kind)) throw new AuthorityOperationError('invalid_output', 'Live source returned an incompatible content kind');
    for (const item of result.items) {
      const previous = issued.get(item.id);
      if (previous !== undefined && previous !== source) throw new AuthorityOperationError('unavailable', 'Evidence item ownership is ambiguous');
      issued.set(item.id, source);
    }
    // An item released beside the result keeps the owner that first released it: the base desk releases a decision a
    // follow-up links to, through openCitation.
    const linked = (result.linked ?? []).map(item => {
      const owner = issued.get(item.id) ?? ownerOf(item, source);
      issued.set(item.id, owner);
      return withSourceId(item, owner);
    });
    const items = source === base ? result.items : result.items.map(item => withSourceId(item, source));
    return Object.freeze({ ...result, items: Object.freeze(items), ...(result.linked === undefined ? {} : { linked: Object.freeze(linked) }) });
  };
  const refused = (): never => { throw new AuthorityOperationError('unauthorized', 'Live source is unavailable in this scope'); };
  const desk: EvidenceDeskPortV2 = Object.freeze<EvidenceDeskPortV2>({
    scope: base.scope,
    ...(base.reach === undefined ? {} : { reach: base.reach }),
    live_sources: Object.freeze([...[...sources.values()].map(value => value.descriptor), ...(followUpSource === undefined ? [] : [followUpSource.descriptor]),
      ...(workspaceSources === undefined ? [] : [...workspaceSources.values()].map(value => value.descriptor))]),
    async search(input) {
      input.signal?.throwIfAborted();
      // With no limit, each source gives what it holds and every item is kept.
      if (input.limit !== undefined && (!Number.isSafeInteger(input.limit) || input.limit < 1)) throw new AuthorityOperationError('invalid_request', 'Evidence search limit must be a positive whole number');
      const maximum = input.limit ?? Number.POSITIVE_INFINITY;
      const asked = input.limit === undefined ? {} : { limit: input.limit };
      const { kinds: requestedKinds, source: selectedId, ...request } = input;
      if (selectedId === FOLLOW_UPS_SOURCE_ID_V1) {
        if (followUpSource === undefined || requestedKinds?.some(kind => kind !== FOLLOW_UP_EVIDENCE_KIND_V1)) refused();
        const result = input.query === undefined
          ? await followUpSource!.list({ ...evidenceDateFilterV1(input), source: FOLLOW_UPS_SOURCE_ID_V1, ...asked, signal: input.signal })
          : await followUpSource!.search({ ...evidenceDateFilterV1(input), query: input.query, ...asked, signal: input.signal });
        input.signal?.throwIfAborted();
        return remember(result, followUpSource!);
      }
      const selectedWorkspace = selectedId === undefined ? undefined : workspaceSources?.get(selectedId);
      if (selectedWorkspace !== undefined) {
        if (requestedKinds?.some(kind => kind !== selectedWorkspace.descriptor.kind)) refused();
        const result = input.query === undefined
          ? await selectedWorkspace.list({ ...evidenceDateFilterV1(input), source: selectedWorkspace.descriptor.source_id, ...asked, signal: input.signal })
          : await selectedWorkspace.search({ ...evidenceDateFilterV1(input), query: input.query, ...asked, signal: input.signal });
        input.signal?.throwIfAborted();
        return remember(result, selectedWorkspace);
      }
      const selectedSource = selectedId === undefined ? undefined : sources.get(selectedId);
      const localSource = selectedId === 'meeting' || selectedId === 'document';
      if (selectedId !== undefined && selectedSource === undefined && !localSource) refused();
      for (const kind of requestedKinds ?? []) if (LIVE_ONLY_KINDS.has(kind) && ![...sources.values()].some(value => value.descriptor.kind === kind)) refused();
      if (requestedKinds?.includes(FOLLOW_UP_EVIDENCE_KIND_V1) === true && followUpSource === undefined) refused();
      if (requestedKinds?.some(workspaceKind) === true && workspaceSources === undefined) refused();
      if (selectedSource !== undefined && requestedKinds?.some(kind => kind !== selectedSource.descriptor.kind)) refused();
      const localKinds = selectedId === 'meeting' ? LOCAL_SOURCE_KINDS_V1.meeting : selectedId === 'document' ? LOCAL_SOURCE_KINDS_V1.document : undefined;
      const kinds = (requestedKinds ?? localKinds)?.filter((kind): kind is EvidenceDeskKindV1 => !LIVE_ONLY_KINDS.has(kind) && kind !== FOLLOW_UP_EVIDENCE_KIND_V1 && !workspaceKind(kind));
      type Page = { readonly source: Source; readonly result: EvidenceDeskResultV2 };
      /** `refused`: its query rule refused the words, which a retry repeats. */
      type Unavailable = { readonly notice: string; readonly result?: undefined; readonly failure: unknown; readonly refused?: true };
      /**
       * Across sources, one source's transient failure, or its refusal of the words, becomes a coverage notice and
       * the others still answer. `transient: false` keeps a transient failure the result.
       */
      const tolerate = (kind: keyof typeof SOURCE_NAMES, lookup: Promise<Page>, transient = true): Promise<Page | Unavailable> => lookup.catch((failure: unknown): Unavailable => {
        if (failure instanceof AuthorityOperationError && failure.code === 'invalid_request' && input.query !== undefined) return { notice: refusedNotice(kind, failure.message), failure, refused: true };
        if (!transient || !transientLiveFailure(failure)) throw failure;
        return { notice: unavailableNotice(kind), failure };
      });
      const page = (source: Source, operation: () => Promise<EvidenceDeskResultV2>): Promise<Page> =>
        Promise.resolve().then(operation).then(result => ({ source, result }));
      const lookups: Promise<Page | Unavailable>[] = [];
      if (selectedSource === undefined && kinds?.length !== 0) {
        const basePage = page(base, () => base.search({ ...request, ...(selectedId === "meeting" || selectedId === "document" ? { source: selectedId } : {}), ...(kinds === undefined ? {} : { kinds }) }));
        lookups.push(localSource ? basePage : tolerate('echo', basePage, false));
      }
      const dated = input.since !== undefined || input.until !== undefined || input.date_field !== undefined;
      const datesFor = (capabilities: PersonLiveSourceDescriptorV2['capabilities']) => {
        const { date_field: field, ...bounds } = evidenceDateFilterV1(input);
        return field === undefined || (field === EVIDENCE_ANY_DATE_V1 && capabilities?.any_date !== true) ? bounds : { ...bounds, date_field: field };
      };
      for (const registration of selectedSource === undefined ? (localSource ? [] : sources.values()) : [selectedSource]) {
        const { source, descriptor } = registration;
        if (requestedKinds !== undefined && !requestedKinds.includes(descriptor.kind)) continue;
        // Across sources, one that records no dates sits out a dated search, and a tool's containers are left out:
        // each search scans all the tool's projects or spaces.
        if (selectedSource === undefined && (descriptor.kind === 'tool_container' ||
            (dated && descriptor.capabilities !== undefined && Object.keys(descriptor.capabilities.dates).length === 0))) continue;
        const dates = selectedSource === undefined ? datesFor(descriptor.capabilities) : evidenceDateFilterV1(input);
        const live = page(registration, () => input.query === undefined
          ? lookup('evidence_list', registration, () => source.list({ ...dates, ...asked, signal: input.signal }))
          : lookup('evidence_search', registration, () => source.search({ ...dates, query: input.query!, ...asked, signal: input.signal })));
        lookups.push(selectedSource !== undefined || descriptor.kind === 'tool_container' ? live : tolerate(descriptor.kind, live));
      }
      // Only some of these hits are kept below, so none is read live.
      if (followUpSource !== undefined && selectedId === undefined && input.query !== undefined &&
          (requestedKinds === undefined || requestedKinds.includes(FOLLOW_UP_EVIDENCE_KIND_V1))) {
        const query = input.query;
        lookups.push(tolerate(FOLLOW_UP_EVIDENCE_KIND_V1, page(followUpSource, () => followUpSource.search({ ...evidenceDateFilterV1(input), query, ...asked, live: false, signal: input.signal }))));
      }
      // People and tools are searched only when named: their names rarely answer a search for content, and the
      // directory is read whole.
      const projects = workspaceSources?.get('projects');
      if (projects !== undefined && selectedId === undefined && input.query !== undefined &&
          (requestedKinds === undefined || requestedKinds.includes(projects.descriptor.kind))) {
        const query = input.query;
        lookups.push(tolerate('project', page(projects, () => projects.search({ ...evidenceDateFilterV1(input), query, ...asked, signal: input.signal }))));
      }
      const settled = await Promise.all(lookups);
      input.signal?.throwIfAborted();
      const pages = settled.filter((value): value is Page => value.result !== undefined);
      const unavailable = settled.filter((value): value is Unavailable => value.result === undefined);
      if (pages.length === 0 && unavailable.length > 0) throw unavailable[0]!.failure;
      const searched = selectedId !== undefined ? {} : { searched: Object.freeze(pages.flatMap(({ source }) =>
        source === base ? Object.keys(LOCAL_SOURCE_KINDS_V1) : [(source as LiveSource).descriptor.source_id])) };
      if (unavailable.length === 0 && pages.length === 1 && pages[0]!.source === base) return remember({ ...pages[0]!.result, ...searched }, base);
      // One item from each nonempty source before a second from any, so one full provider page cannot hide another
      // source's evidence. The asker's projects fill what the content sources leave.
      const selected: EvidenceDeskResultV2['items'][number][] = [];
      const workspacePage = (value: Page) => workspaceSources !== undefined && [...workspaceSources.values()].includes(value.source as WorkspaceSource);
      for (const tier of [pages.filter(value => !workspacePage(value)), pages.filter(workspacePage)]) {
        for (let index = 0; selected.length < maximum; index += 1) {
          let found = false;
          for (const page of tier) {
            const item = page.result.items[index];
            if (item === undefined) continue;
            found = true;
            if (selected.length === maximum) break;
            selected.push(remember({ items: [item], truncated: false, receipt_digests: [] }, page.source).items[0]!);
          }
          if (!found) break;
        }
      }
      const notices = [...pages.flatMap(page => page.result.notice === undefined ? [] : [page.result.notice]),
        ...unavailable.map(value => value.notice)];
      // The same words would be refused again, so a refusal alone is not an availability notice.
      const noticeKind = unavailable.some(value => value.refused !== true) || pages.some(page => page.result.notice_kind === 'availability') ? 'availability' as const : 'informational' as const;
      // Items beside rows left out, and those kept as rows, stay out.
      const rows = new Set(selected.map(item => item.id));
      const kept = new Set(selected.flatMap(item => Object.values(item.links ?? {}).flat()));
      const linked = linkedOf(pages.map(page => remember({ items: [], truncated: false, receipt_digests: [], linked: (page.result.linked ?? []).filter(item => kept.has(item.id) && !rows.has(item.id)) }, page.source)));
      const unchecked = mergeUncheckedV1(pages.map(page => page.result.unchecked));
      return Object.freeze({
        items: Object.freeze(selected),
        truncated: pages.some(page => page.result.truncated) || pages.reduce((count, page) => count + page.result.items.length, 0) > maximum,
        receipt_digests: Object.freeze([...new Set(pages.flatMap(page => page.result.receipt_digests))]),
        ...(notices.length === 0 ? {} : { notice: notices.join(' '), notice_kind: noticeKind }),
        ...(linked === undefined ? {} : { linked }), ...(unchecked === undefined ? {} : { unchecked }), ...searched,
      });
    },
    async open(input) {
      input.signal?.throwIfAborted();
      const source = issued.get(input.item);
      if (source === undefined) throw new AuthorityOperationError('not_found', 'Evidence item is not available in this request');
      const result = source === base ? await base.open(input)
        : source === followUpSource ? await followUpSource.open({ item: input.item, signal: input.signal })
        : workspaceSources !== undefined && [...workspaceSources.values()].includes(source as WorkspaceSource) ? await (source as WorkspaceSource).open({ item: input.item, signal: input.signal })
        : await lookup('evidence_open', source as RegisteredPersonLiveEvidenceSourceV2, () => (source as RegisteredPersonLiveEvidenceSourceV2).source.open({ item: input.item, signal: input.signal }));
      input.signal?.throwIfAborted();
      return remember(result, source);
    },
    async list(input) {
      input.signal?.throwIfAborted();
      const workspaceSource = workspaceSources?.get(input.source);
      if (workspaceSource !== undefined) {
        const result = await workspaceSource.list(input);
        input.signal?.throwIfAborted();
        return remember(result, workspaceSource);
      }
      if (WORKSPACE_SOURCE_IDS_V1.includes(input.source as WorkspaceSourceIdV1)) refused();
      if (input.source === FOLLOW_UPS_SOURCE_ID_V1) {
        if (followUpSource === undefined) refused();
        const result = await followUpSource!.list(input);
        input.signal?.throwIfAborted();
        return remember(result, followUpSource!);
      }
      // A source that cannot apply a filter refuses the read rather than answer wider than asked.
      if (input.owner !== undefined || input.status !== undefined || input.role !== undefined) throw new AuthorityOperationError('invalid_request', 'This source cannot be filtered by owner, status or role');
      const registration = sources.get(input.source);
      if (registration === undefined) {
        if (!['meeting', 'document'].includes(input.source)) refused();
        const { kinds, ...request } = input;
        if (kinds?.some(kind => LIVE_ONLY_KINDS.has(kind) || kind === FOLLOW_UP_EVIDENCE_KIND_V1 || workspaceKind(kind))) refused();
        const result = await base.list({ ...request, source: input.source as 'meeting' | 'document', ...(kinds === undefined ? {} : { kinds: kinds as readonly EvidenceDeskKindV1[] }) });
        input.signal?.throwIfAborted();
        return remember(result, base);
      }
      const { source, descriptor } = registration;
      if (input.kinds?.some(kind => kind !== descriptor.kind)) refused();
      const result = await lookup('evidence_list', registration, () => source.list({ ...evidenceDateFilterV1(input), ...(input.limit === undefined ? {} : { limit: input.limit }), since: input.since, until: input.until, cursor: input.cursor, signal: input.signal }));
      input.signal?.throwIfAborted();
      return remember(result, registration);
    },
    /**
     * A citation released by an earlier request. This request's scope and permissions apply; nothing is opened from
     * the citation alone.
     */
    async openCitation(input) {
      input.signal?.throwIfAborted();
      const value = input.citation;
      if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new AuthorityOperationError('invalid_request', 'Evidence citation is invalid');
      const { kind, tool_id: toolId } = value as { readonly kind?: unknown; readonly tool_id?: unknown };
      if (kind === 'ticket' || kind === 'page') {
        const registration = [...sources.values()].find(entry => entry.descriptor.kind === kind && entry.source.tool_id === toolId);
        if (registration === undefined || registration.source.openCitation === undefined) return refused();
        const result = await lookup('evidence_open', registration, () => registration.source.openCitation!({ citation: value, signal: input.signal }));
        input.signal?.throwIfAborted();
        return remember(result, registration);
      }
      const local = (base as EvidenceDeskPortV1 & { openCitation?(request: { readonly citation: PersonAnswerCitationV3; readonly neighbours?: number; readonly signal?: AbortSignal }): Promise<EvidenceDeskResultV1> }).openCitation;
      if (local === undefined) return refused();
      let citation: PersonAnswerCitationV3;
      try { citation = validatePersonEvidenceOpenRequestV1({ schema_version: 1, citation: value }).citation; }
      catch { throw new AuthorityOperationError('invalid_request', 'Evidence citation is invalid'); }
      const result = await local.call(base, { citation, ...(input.neighbours === undefined ? {} : { neighbours: input.neighbours }), ...(input.signal === undefined ? {} : { signal: input.signal }) });
      input.signal?.throwIfAborted();
      return remember(result, base);
    },
    async revalidate(input) {
      // The second base check below re-reads nothing new on an incremental check: it keeps only its session, grant
      // and snapshot pins.
      input.signal?.throwIfAborted();
      // These read only ECHO's own state, so they run with the final synchronous local checks.
      const local = () => { followUpSource?.revalidate(input); workspace?.projects.revalidate(input); workspace?.people.revalidate(input); };
      if (sources.size === 0) {
        // The tools list is read through each tool's own store, so its check comes first: the base check that follows
        // is the last await before the final synchronous checks.
        if (workspace !== undefined) { await workspace.tools.revalidate(input); input.signal?.throwIfAborted(); }
        const checked = await base.revalidate(input);
        input.signal?.throwIfAborted();
        local();
        return checked;
      }
      await base.revalidate(input);
      input.signal?.throwIfAborted();
      if (workspace !== undefined) { await workspace.tools.revalidate(input); input.signal?.throwIfAborted(); }
      const providers = [...sources.values()];
      await Promise.all(providers.map(({ source, descriptor }) =>
        observePersonLiveEvidenceV1('evidence_revalidate', descriptor.kind, () => source.revalidate(input))));
      input.signal?.throwIfAborted();
      // Local snapshots and original grants may change while a live reader awaits provider I/O.
      const final = await base.revalidate(input);
      input.signal?.throwIfAborted();
      // A prior source's ECHO grant may change while a later provider or the base fence awaits, so all local grants
      // finish in one synchronous turn.
      local();
      for (const { source } of sources.values()) source.assertCurrent();
      input.signal?.throwIfAborted();
      return final;
    },
  });
  return desk;
}
