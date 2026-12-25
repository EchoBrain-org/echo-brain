import type { Sha256Digest } from "@echo-brain/federation-protocol";
import type {
  PersonDocumentExtractionStateV1,
  PersonDocumentMediaTypeV1,
  ProjectIdV1,
  ProjectRoleV1,
  ProjectStatusV2,
} from "@echo-brain/organization-api";
import type { PersonAccessAuthorization } from "@echo-brain/organization-authority-kernel/application/ports/person-access-authorization";

/** `only_me` is every item whose only reader is the caller, filed in a project or not. */
export type PersonListStoreScopeV1 = Readonly<{ readonly kind: "project"; readonly project_id: string }> | Readonly<{ readonly kind: "only_me" }>;
/** Keyset position within one source, ordered added_at DESC, then id ASC (binary). */
export interface PersonItemPositionV1 { readonly added_at: string; readonly id: string }
/** Raw store visibility: only the list route may collapse it. */
export type PersonStoreVisibilityV1 = "only_me" | "team" | "project" | "projects" | "approver_only";
interface PersonStoreRowBaseV1 {
  readonly id: string;
  readonly title: string | null;
  /** Canonical YYYY-MM-DDTHH:MM:SS.mmmZ. */
  readonly added_at: string;
  readonly visibility: PersonStoreVisibilityV1;
  /** Association ∩ the caller's active grants, sorted. */
  readonly association_project_ids: readonly ProjectIdV1[];
}
export interface PersonStoreNoteRowV1 extends PersonStoreRowBaseV1 { readonly kind: "note" | "imported_meeting"; readonly id: `ctx_${string}` | `cap_${string}` }
export interface PersonStoreDocumentRowV1 extends PersonStoreRowBaseV1 {
  readonly kind: "document";
  readonly id: `doc_${string}`;
  readonly media_type: PersonDocumentMediaTypeV1;
  readonly extraction_state: PersonDocumentExtractionStateV1;
  readonly size_bytes: number;
}
export interface PersonStoreMeetingRowV1 extends PersonStoreRowBaseV1 {
  readonly kind: "meeting";
  readonly id: `sha256:${string}`;
  readonly meeting_date?: string;
}
/** Single use; only the store instance that issued it accepts it. */
export interface PersonStoreHandleV1 { readonly __person_store_handle?: never }
/** Server only. `receipt` is absent when no rows were committed. */
export interface PersonStoreReleaseV1 { readonly receipt?: Sha256Digest }

/** `collect` is unaudited; `commit` fences the session, then audits only the emitted prefix. */
export interface PersonOriginalItemsPortV1 {
  /** Fewer rows than `limit` means that source is exhausted. */
  collect(input: {
    readonly access_token: string;
    readonly scope: PersonListStoreScopeV1;
    readonly limit: number;
    readonly notes?: { readonly after: PersonItemPositionV1 | null };
    readonly documents?: { readonly after: PersonItemPositionV1 | null };
  }): { readonly notes: readonly PersonStoreNoteRowV1[]; readonly documents: readonly PersonStoreDocumentRowV1[]; readonly handle: PersonStoreHandleV1 };
  commit(input: { readonly access_token: string; readonly handle: PersonStoreHandleV1; readonly notes: number; readonly documents: number }): PersonStoreReleaseV1;
  /** A missing and an unreadable item both fail with `not_found`. */
  open(input: {
    readonly access_token: string;
    readonly ref: { readonly kind: "note" | "imported_meeting"; readonly id: `ctx_${string}` | `cap_${string}` } | { readonly kind: "document"; readonly id: `doc_${string}` };
    readonly from_ordinal?: number;
  }):
    | { readonly kind: "note" | "imported_meeting"; readonly row: PersonStoreNoteRowV1; readonly text: string; readonly next_offset?: number | null; readonly release: PersonStoreReleaseV1 }
    | {
      readonly kind: "document"; readonly row: PersonStoreDocumentRowV1; readonly filename: string;
      readonly chunks: readonly { readonly anchor_kind: "page" | "paragraph"; readonly anchor_start: number; readonly text: string }[];
      readonly next_ordinal: number | null; readonly release: PersonStoreReleaseV1;
    };
  revalidate(input: { readonly access_token: string; readonly release: PersonStoreReleaseV1 }): void;
}

export type PersonMeetingCollectionV1 =
  /** The index lags a record this reader may read; nothing was collected or audited. */
  | Readonly<{ status: "held" }>
  | Readonly<{ status: "ok"; rows: readonly PersonStoreMeetingRowV1[]; handle: PersonStoreHandleV1 }>;

export interface PersonMeetingItemsPortV1 {
  /** Unaudited. Fewer rows than `limit` means meetings are exhausted. */
  collectMeetings(input: {
    readonly access_token: string;
    readonly scope: PersonListStoreScopeV1;
    readonly after: PersonItemPositionV1 | null;
    readonly limit: number;
  }): PersonMeetingCollectionV1;
  commitMeetings(input: { readonly access_token: string; readonly handle: PersonStoreHandleV1; readonly count: number }): PersonStoreReleaseV1;
  revalidateMeetingRelease(input: { readonly access_token: string; readonly release: PersonStoreReleaseV1 }): void;
}

export interface PersonListJoinedProjectV1 {
  readonly project_id: ProjectIdV1;
  readonly name: string;
  readonly role: ProjectRoleV1;
  readonly status: ProjectStatusV2;
}

export interface PersonListDirectoryPortV1 {
  joinedProjects(actor: PersonAccessAuthorization): {
    readonly projects: readonly PersonListJoinedProjectV1[];
    /** A change means access was lost or gained. */
    readonly grants_sha256: Sha256Digest;
    /** A change is a concurrent rename, not an access change. */
    readonly names_sha256: Sha256Digest;
  };
  /** Content-free; write it only after every fence passed. */
  audit(entry: {
    readonly operation: "person_list" | "person_open";
    readonly scope_kind: "project" | "only_me" | "item";
    readonly actor: PersonAccessAuthorization;
    readonly response_sha256: Sha256Digest;
    readonly released_count: number;
    readonly store_receipts: readonly Sha256Digest[];
  }): Sha256Digest;
}
