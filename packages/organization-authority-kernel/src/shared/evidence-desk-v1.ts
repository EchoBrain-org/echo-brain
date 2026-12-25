import { AuthorityOperationError } from "../domain/errors.js";
import type { EvidenceDateFilterV1, EvidenceDatesV1 } from "./temporal-query-v1.js";
import type { PersonAnswerCitationV3, PersonAnswerScopeV3, PersonItemRefV1, ProjectIdV1 } from '@echo-brain/organization-api';

/** Not transient: rechecking the same snapshot cannot recover it. */
export class EvidenceDeskSnapshotChangedV1 extends AuthorityOperationError {
  constructor() { super("unavailable", "meeting records changed during the search; please try again"); this.name = "EvidenceDeskSnapshotChangedV1"; }
}

export type EvidenceDeskKindV1 = 'imported_meeting' | 'decision' | 'action' | 'rationale' | 'note' | 'document_passage';
export type EvidenceDeskVisibilityV1 = 'only_me' | 'team' | 'project' | 'projects' | 'approver_only';
export type EvidenceDeskCitationV1 = PersonAnswerCitationV3;
export type EvidenceDeskSourceV1 = 'meeting' | 'document';
/** The provider's own meaning; never inferred from where the item is stored. */
export type EvidenceDeskDateKindV1 = 'created' | 'version_created' | 'occurred' | 'updated' | 'due' | 'received';

export function evidenceDeskSourceV1(item: { readonly kind: EvidenceDeskKindV1 }): EvidenceDeskSourceV1 {
  return item.kind === 'note' || item.kind === 'document_passage' ? 'document' : 'meeting';
}
export type EvidenceDeskScopeV1 = PersonAnswerScopeV3;

export interface EvidenceDeskAttributesV1 {
  readonly owner?: string;
  readonly due_at?: string;
  readonly status?: string;
  readonly participants?: string;
  readonly approved_by?: string;
  readonly role?: string;
  readonly leads?: string;
  readonly key?: string;
  readonly tool?: string;
}

export interface EvidenceDeskItemV1 {
  /** Server-issued: a model must never author or change it. */
  readonly id: string;
  readonly citation: EvidenceDeskCitationV1;
  readonly kind: EvidenceDeskKindV1;
  /** Absent for an inventory item. */
  readonly text?: string;
  readonly label: string;
  /** Names the item in a list, where `label` is its container's. */
  readonly list_label?: string;
  readonly visibility: EvidenceDeskVisibilityV1;
  /** Only projects the asker belongs to; never shown to a model. */
  readonly projects?: readonly ProjectIdV1[];
  readonly attributes?: EvidenceDeskAttributesV1;
  /** YYYY-MM-DD. */
  readonly occurred_at?: string;
  readonly date_kind?: EvidenceDeskDateKindV1;
  readonly dates?: EvidenceDatesV1;
  readonly receipt_sha256: `sha256:${string}`;
  /** Never shown to a model. */
  readonly ref?: PersonItemRefV1;
}

/**
 * For research only: never released, audited or shown to a model. `availability` means a source could not be read, so
 * absence there is unproven. A notice without a kind is informational.
 */
export type EvidenceDeskNoticeKindV1 = 'availability' | 'informational';

export interface EvidenceDeskResultV1 {
  readonly items: readonly EvidenceDeskItemV1[];
  readonly truncated: boolean;
  /** Includes empty and metadata-only releases. */
  readonly receipt_digests: readonly `sha256:${string}`[];
  readonly notice?: string;
  readonly notice_kind?: EvidenceDeskNoticeKindV1;
  readonly next_cursor?: string;
  /** `list` only. True with no `next_cursor` means the list's end is unverified. */
  readonly page_full?: boolean;
  /** `open` only: the opened item's own text was cut. Absent, `truncated` covers the item. */
  readonly anchor_truncated?: boolean;
}

export interface EvidenceDeskSearchInputV1 extends EvidenceDateFilterV1 {
  readonly source?: EvidenceDeskSourceV1;
  readonly query?: string;
  readonly kinds?: readonly EvidenceDeskKindV1[];
  readonly limit?: number;
  readonly signal?: AbortSignal;
}

export interface EvidenceDeskListInputV1 extends EvidenceDateFilterV1 {
  readonly source: EvidenceDeskSourceV1;
  readonly kinds?: readonly EvidenceDeskKindV1[];
  /** Inclusive YYYY-MM-DD bounds. */
  readonly since?: string;
  readonly until?: string;
  readonly limit?: number;
  readonly cursor?: string;
  readonly signal?: AbortSignal;
}

export interface EvidenceDeskOpenInputV1 {
  readonly item: string;
  readonly neighbours?: number;
  readonly signal?: AbortSignal;
}

/**
 * `incremental` re-checks only items released since this desk's last successful check. The session, membership, grants,
 * connections and snapshot pins are checked either way.
 */
export type EvidenceDeskRevalidationModeV1 = 'full' | 'incremental';

export interface EvidenceDeskRevalidateInputV1 {
  readonly signal?: AbortSignal;
  /** Omitted means `full`. The check before a final response must be `full`. */
  readonly mode?: EvidenceDeskRevalidationModeV1;
}

/** Bound to one actor, scope, pinned snapshot and request; never share an instance across requests. */
export interface EvidenceDeskPortV1 {
  readonly scope: EvidenceDeskScopeV1;
  /** With `everything` a project desk reads all the asker may read; absent, only that project. */
  readonly reach?: "everything";
  search(input: EvidenceDeskSearchInputV1): Promise<EvidenceDeskResultV1>;
  open(input: EvidenceDeskOpenInputV1): Promise<EvidenceDeskResultV1>;
  list(input: EvidenceDeskListInputV1): Promise<EvidenceDeskResultV1>;
  revalidate(input: EvidenceDeskRevalidateInputV1): Promise<{ readonly checked_at: string }>;
}
