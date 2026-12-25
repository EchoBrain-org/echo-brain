import type { EvidenceDateFilterV1, EvidenceDatesV1 } from "./temporal-query-v1.js";
import type { Sha256Digest } from '@echo-brain/federation-protocol';
import type { EvidenceDeskAttributesV1, EvidenceDeskDateKindV1, EvidenceDeskRevalidationModeV1 } from './evidence-desk-v1.js';
import type { PersonConnectorAccessV1, PersonPageCitationV1, PersonTicketCitationV1, PersonToolContainerCitationV1 } from '@echo-brain/organization-api';

/** A tool container's citation commits to no text: what it says is read again wherever it is shown. */
export type PersonLiveEvidenceCitationV1 = PersonTicketCitationV1 | PersonPageCitationV1 | PersonToolContainerCitationV1;
export type PersonLiveEvidenceAttributesV1 = Pick<EvidenceDeskAttributesV1, 'owner' | 'due_at' | 'status' | 'key' | 'tool'>;

/** Trusted construction input: neither an OAuth claim nor a model argument may supply it. */
export interface PersonConnectorReadBindingV1 {
  readonly organization_id: string;
  readonly principal_id: string;
  readonly membership_id: string;
  readonly tool_id: string;
  readonly external_scope_id: string | null;
  readonly external_subject_id: string;
  /** Reconnecting or replacing the grant changes it, which invalidates an open request. */
  readonly read_grant_sha256: Sha256Digest;
}

export interface PersonConnectorReadAuthorizationV1 {
  /**
   * Checks current membership, identity link, grant commitment and live_evidence permission. Must be synchronous, with no
   * provider I/O.
   */
  assertCurrent(binding: PersonConnectorReadBindingV1): void;
}

/** Kept only in request memory. */
export interface PersonLiveEvidenceValueV1<C extends PersonLiveEvidenceCitationV1 = PersonLiveEvidenceCitationV1> {
  readonly citation: C;
  /** Never sent to a model or included in an audit. */
  readonly handle: string;
  readonly label: string;
  readonly text?: string;
  readonly visibility: 'only_me' | 'team';
  readonly attributes?: PersonLiveEvidenceAttributesV1;
  readonly occurred_at?: string;
  readonly date_kind?: EvidenceDeskDateKindV1;
  readonly dates?: EvidenceDatesV1;
}

export interface PersonLiveEvidencePageV1<C extends PersonLiveEvidenceCitationV1 = PersonLiveEvidenceCitationV1> {
  readonly items: readonly PersonLiveEvidenceValueV1<C>[];
  readonly truncated: boolean;
  readonly next_cursor?: string;
  /** Adapter-authored, never a raw provider error. An outage, a rate limit or a quota must fail instead. */
  readonly notice?: string;
  /** List only: the raw vendor page, before the adapter's own filtering, held its full page size. */
  readonly page_full?: boolean;
  /** Open only: the opened item's own text was cut. Absent means unknown. */
  readonly anchor_truncated?: boolean;
}

export interface PersonLiveEvidenceListInputV1 extends EvidenceDateFilterV1 {
  /** A provider-scoped selector, never a connection id or fetch URL. */
  readonly container?: string;
  readonly since?: string;
  readonly until?: string;
  readonly limit: number;
  readonly cursor?: string;
  readonly signal?: AbortSignal;
}

export interface PersonLiveEvidenceCoordinatesV1 { readonly object_id: string; readonly container_id?: string }

/** Search and list must apply the requested date bounds or refuse the field, never silently ignore them. */
export interface PersonLiveEvidenceReaderV1<C extends PersonLiveEvidenceCitationV1 = PersonLiveEvidenceCitationV1> {
  readonly binding: PersonConnectorReadBindingV1;
  validateCitation(value: unknown): { readonly citation: C; readonly tool_id: string; readonly external_scope_id: string | null; readonly coordinates: PersonLiveEvidenceCoordinatesV1 };
  search(input: EvidenceDateFilterV1 & { readonly query: string; readonly limit: number; readonly signal?: AbortSignal }): Promise<PersonLiveEvidencePageV1<C>>;
  open(input: { readonly handle: string; readonly limit: number; readonly signal?: AbortSignal }): Promise<PersonLiveEvidencePageV1<C>>;
  /**
   * The citation was issued by another request, so the adapter must validate its shape and apply the same tool, tenant,
   * pin and permission checks as an exact read.
   */
  openCitation?(input: { readonly citation: unknown; readonly limit: number; readonly signal?: AbortSignal }): Promise<PersonLiveEvidencePageV1<C>>;
  list(input: PersonLiveEvidenceListInputV1): Promise<PersonLiveEvidencePageV1<C>>;
  /**
   * Must check the connection and the current visibility of every given item; a valid token alone is not enough.
   * `incremental` may carry no citations, and the connection is still checked, after the item reads.
   */
  revalidate(input: { readonly citations: readonly C[]; readonly signal?: AbortSignal; readonly mode?: EvidenceDeskRevalidationModeV1 }): Promise<void>;
}

/** Audit coordinates and digests only. Empty and metadata-only reads also commit a receipt. */
export interface PersonLiveEvidenceReleaseV1<C extends PersonLiveEvidenceCitationV1 = PersonLiveEvidenceCitationV1> {
  readonly schema_version: 1;
  readonly binding: PersonConnectorReadBindingV1;
  readonly operation: 'search' | 'open' | 'list';
  readonly coordinates: readonly PersonLiveEvidenceCoordinatesV1[];
  readonly value_digests: readonly Sha256Digest[];
  readonly citations: readonly C[];
}

export interface PersonLiveEvidenceAuditV1<C extends PersonLiveEvidenceCitationV1 = PersonLiveEvidenceCitationV1> {
  record(release: PersonLiveEvidenceReleaseV1<C>): Promise<Sha256Digest>;
}

/** Model-visible: it must hold no provider handle, connection reference or credential. */
export interface PersonLiveEvidenceItemV1<C extends PersonLiveEvidenceCitationV1 = PersonLiveEvidenceCitationV1> {
  readonly id: string;
  readonly kind: C['kind'];
  readonly citation: C;
  readonly label: string;
  readonly text?: string;
  readonly visibility: 'only_me' | 'team';
  readonly attributes?: PersonLiveEvidenceAttributesV1;
  readonly occurred_at?: string;
  readonly date_kind?: EvidenceDeskDateKindV1;
  readonly dates?: EvidenceDatesV1;
  readonly receipt_sha256: Sha256Digest;
}

export interface PersonLiveEvidenceResultV1<C extends PersonLiveEvidenceCitationV1 = PersonLiveEvidenceCitationV1> {
  readonly items: readonly PersonLiveEvidenceItemV1<C>[];
  readonly truncated: boolean;
  readonly receipt_digests: readonly Sha256Digest[];
  /** Request-owned: a provider cursor must never leave the adapter. */
  readonly next_cursor?: string;
  readonly notice?: string;
  readonly page_full?: boolean;
  readonly anchor_truncated?: boolean;
}

export interface PersonLiveEvidenceSourceV1<C extends PersonLiveEvidenceCitationV1 = PersonLiveEvidenceCitationV1> {
  readonly tool_id: string;
  search(input: EvidenceDateFilterV1 & { readonly query: string; readonly limit?: number; readonly signal?: AbortSignal }): Promise<PersonLiveEvidenceResultV1<C>>;
  open(input: { readonly item: string; readonly limit?: number; readonly signal?: AbortSignal }): Promise<PersonLiveEvidenceResultV1<C>>;
  openCitation?(input: { readonly citation: unknown; readonly limit?: number; readonly signal?: AbortSignal }): Promise<PersonLiveEvidenceResultV1<C>>;
  list(input: Omit<PersonLiveEvidenceListInputV1, 'limit'> & { readonly limit?: number }): Promise<PersonLiveEvidenceResultV1<C>>;
  /** Required before every later model call and before a final response that holds released evidence. */
  revalidate(input: { readonly signal?: AbortSignal; readonly mode?: EvidenceDeskRevalidationModeV1 }): Promise<void>;
  /** Rechecks the local grant synchronously, after all sources have finished provider I/O. */
  assertCurrent(): void;
}

export interface CreatePersonLiveEvidenceSourceV1Options<C extends PersonLiveEvidenceCitationV1 = PersonLiveEvidenceCitationV1> {
  readonly actor: Pick<PersonConnectorReadBindingV1, 'organization_id' | 'principal_id' | 'membership_id'>;
  readonly access: PersonConnectorAccessV1;
  readonly read_grant_sha256: Sha256Digest;
  readonly authorization: PersonConnectorReadAuthorizationV1;
  readonly reader: PersonLiveEvidenceReaderV1<C>;
  readonly audit: PersonLiveEvidenceAuditV1<C>;
}
