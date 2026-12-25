import type { PersonAnswerEvidenceCitationV8, PersonAnswerOpenRefV8 } from '@echo-brain/organization-api';
import type { EvidenceDateFieldV1 } from './temporal-query-v1.js';
import {
  evidenceDeskSourceV1,
  type EvidenceDeskItemV1,
  type EvidenceDeskKindV1,
  type EvidenceDeskListInputV1,
  type EvidenceDeskOpenInputV1,
  type EvidenceDeskPortV1,
  type EvidenceDeskResultV1,
  type EvidenceDeskSearchInputV1,
} from './evidence-desk-v1.js';
import { FOLLOW_UPS_SOURCE_ID_V1, type FollowUpListStatusV1, type FollowUpsSourceDescriptorV1 } from './follow-up-evidence-v1.js';
import type { WorkspaceSourceDescriptorV1 } from './workspace-evidence-v1.js';

export type EvidenceDeskKindV2 = EvidenceDeskKindV1 | 'ticket' | 'page' | 'follow_up' | EvidenceDeskWorkspaceKindV1;
export type EvidenceDeskWorkspaceKindV1 = 'project' | 'person' | 'tool' | 'tool_container';

export type EvidenceFilterNameV1 = 'kind' | 'status' | 'owner' | 'role';

export interface EvidenceSourceCapabilitiesV1 {
  readonly filters: Readonly<Partial<Record<EvidenceFilterNameV1, readonly string[] | 'name' | 'text'>>>;
  /** Each meaning is shown to research, so it must say when not every item records the date. */
  readonly dates: Readonly<Partial<Record<EvidenceDateFieldV1, string>>>;
  readonly any_date: boolean;
  readonly links: readonly string[];
  /** Counts only items the asker can see. */
  readonly count?: number;
}

export type ProjectListStatusV1 = 'active' | 'archived';
export type ProjectListRoleV1 = 'lead' | 'member';

/** Items a date filter could not test. They are left out of the result. */
export interface EvidenceDeskUncheckedV1 {
  readonly count: number;
  readonly dates: readonly EvidenceDateFieldV1[];
}
export type EvidenceDeskSourceV2 = string;

/** `source_id`, not `kind`, identifies a source: two providers may both supply pages. */
export interface PersonLiveSourceDescriptorV2 {
  readonly source_id: string;
  readonly kind: 'ticket' | 'page' | 'tool_container';
  readonly selector: string;
  readonly description: string;
  readonly metadata_only_list: boolean;
  readonly tool_id?: string;
  readonly capabilities?: EvidenceSourceCapabilitiesV1;
}
export type EvidenceDeskLiveSourceV2 = PersonLiveSourceDescriptorV2 | FollowUpsSourceDescriptorV1 | WorkspaceSourceDescriptorV1;

export function evidenceDeskSourceV2(item: { readonly kind: EvidenceDeskKindV2; readonly source_id?: string; readonly ref?: string }): EvidenceDeskSourceV2 {
  if (item.source_id !== undefined) return item.source_id;
  if (item.kind === 'ticket') return 'ticket';
  if (item.kind === 'page') return 'page';
  if (item.kind === 'follow_up') return FOLLOW_UPS_SOURCE_ID_V1;
  if (item.kind === 'project') return 'projects';
  if (item.kind === 'person') return 'people';
  if (item.kind === 'tool') return 'tools';
  // A tool container's source is its connector's, which the dispatcher always attaches.
  if (item.kind === 'tool_container') return 'tool_container';
  return evidenceDeskSourceV1(item as { kind: EvidenceDeskKindV1 });
}

export interface EvidenceDeskItemV2 extends Omit<EvidenceDeskItemV1, 'citation' | 'kind' | 'ref'> {
  readonly citation: PersonAnswerEvidenceCitationV8;
  readonly kind: EvidenceDeskKindV2;
  /** Never shown to a model. */
  readonly ref?: PersonAnswerOpenRefV8;
  /** Request-local; never part of a citation. */
  readonly source_id?: string;
  /**
   * Every id is an item this request's desk has released. A link to something the asker cannot read is left out, never
   * shown as hidden.
   */
  readonly links?: Readonly<Record<string, readonly string[]>>;
}

export interface EvidenceDeskResultV2 extends Omit<EvidenceDeskResultV1, 'items'> {
  readonly items: readonly EvidenceDeskItemV2[];
  /** Released beside the result; never rows of the read itself. */
  readonly linked?: readonly EvidenceDeskItemV2[];
  readonly unchecked?: EvidenceDeskUncheckedV1;
  /** Which sources a search that named none read, by id. */
  readonly searched?: readonly string[];
}

export interface EvidenceDeskListInputV2 extends Omit<EvidenceDeskListInputV1, 'source' | 'kinds'> {
  readonly source: EvidenceDeskSourceV2;
  readonly kinds?: readonly EvidenceDeskKindV2[];
  /** Applied before anything is released or read live. */
  readonly owner?: string;
  readonly status?: FollowUpListStatusV1 | ProjectListStatusV1;
  readonly role?: ProjectListRoleV1;
}

export interface EvidenceDeskPortV2 extends Omit<EvidenceDeskPortV1, 'search' | 'open' | 'list'> {
  readonly live_sources?: readonly EvidenceDeskLiveSourceV2[];
  search(input: Omit<EvidenceDeskSearchInputV1, 'kinds' | 'source'> & { readonly source?: string; readonly kinds?: readonly EvidenceDeskKindV2[] }): Promise<EvidenceDeskResultV2>;
  open(input: EvidenceDeskOpenInputV1): Promise<EvidenceDeskResultV2>;
  list(input: EvidenceDeskListInputV2): Promise<EvidenceDeskResultV2>;
  /** Applies the same scope and access checks as any read. A desk without it cannot run background triggers. */
  openCitation?(input: EvidenceDeskOpenCitationInputV2): Promise<EvidenceDeskResultV2>;
}

export interface EvidenceDeskOpenCitationInputV2 {
  /** Released by an earlier request, so the source that owns it must validate it. */
  readonly citation: unknown;
  readonly neighbours?: number;
  readonly signal?: AbortSignal;
}
