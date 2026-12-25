import type { EvidenceDeskUncheckedV1 } from "@echo-brain/organization-authority-kernel/shared/evidence-desk-v2";
import type { EvidenceDateFilterV1, EvidenceDatesV1 } from "@echo-brain/organization-authority-kernel/shared/temporal-query-v1";
import type { Sha256Digest } from "@echo-brain/federation-protocol";
import type { PersonImportedMeetingReviewV1, PersonItemRefV1, ProjectIdV1 } from "@echo-brain/organization-api";
import type { ReleasedSourceContextAtomV1 } from "@echo-brain/organization-authority-kernel/shared/released-source-context-v1";

/** `global` is still limited to the actor's ACL. */
export type PersonAskScopeV2 =
  | Readonly<{ readonly kind: "global" }>
  | Readonly<{ readonly kind: "project"; readonly project_id: string }>;

interface OriginalContextAuthorizationV1 {
  readonly principal_id: string;
  readonly membership_id: string;
  readonly session_family_id: string;
  readonly checked_at: string;
}

/** Object identity is the capability: only the adapter that made a release may revalidate it. */
export interface OriginalContextReleaseV1 {
  readonly authorization: OriginalContextAuthorizationV1;
  readonly scope: PersonAskScopeV2;
  readonly grants_sha256: Sha256Digest;
  readonly released_atoms: readonly ReleasedSourceContextAtomV1[];
}

/** Implementations must revalidate every released atom before Layer 4 can return an answer. */
export interface PersonOriginalContextRetrievalPortV1 {
  revalidate(input: {
    readonly access_token: string;
    readonly release: OriginalContextReleaseV1;
  }): { readonly checked_at: string };
  read(input: {
    readonly access_token: string;
    readonly scope: PersonAskScopeV2;
    readonly citation: OriginalContextCitationV1;
  }): {
    readonly scope: PersonAskScopeV2;
    readonly atom: ReleasedSourceContextAtomV1;
    /** Presentation only, never evidence of an approved record. */
    readonly imported_meeting_review?: PersonImportedMeetingReviewV1;
  };
}

type OriginalContextDeskKindV1 = "note" | "document_passage" | "imported_meeting";
type OriginalContextDeskVisibilityV1 = "only_me" | "team" | "project" | "projects";

export interface OriginalContextDeskItemV1 {
  readonly dates?: EvidenceDatesV1;
  readonly citation: OriginalContextCitationV1;
  readonly kind: OriginalContextDeskKindV1;
  readonly text?: string;
  readonly visibility: OriginalContextDeskVisibilityV1;
  readonly label: string;
  readonly received_at: string;
  readonly version: string;
  readonly ref?: PersonItemRefV1;
  /** Only the caller's own projects. Filing grants no access, so no check compares this. */
  readonly projects?: readonly ProjectIdV1[];
}

export interface OriginalContextDeskReleaseV1 {
  readonly release: OriginalContextReleaseV1;
  readonly receipt: Sha256Digest;
  readonly items: readonly OriginalContextDeskItemV1[];
  readonly truncated: boolean;
  /** Items the date filter could not test, because they do not record that date. They are not in `items`. */
  readonly unchecked?: EvidenceDeskUncheckedV1;
}

/** Applied before the limit. */
export interface OriginalContextDeskExclusionV1 {
  readonly source_ids: readonly string[];
  readonly only_me: boolean;
}

export interface PersonOriginalContextEvidenceDeskPortV1 extends PersonOriginalContextRetrievalPortV1 {
  /** Call before the first model call. */
  deskAuthorize(input: {
    readonly access_token: string;
    readonly scope: PersonAskScopeV2;
  }): { readonly checked_at: string };
  deskSearch(input: EvidenceDateFilterV1 & {
    readonly source?: "meeting" | "document";
    readonly access_token: string;
    readonly scope: PersonAskScopeV2;
    readonly query?: string;
    readonly kinds?: readonly OriginalContextDeskKindV1[];
    readonly limit?: number;
    readonly exclude?: OriginalContextDeskExclusionV1;
  }): OriginalContextDeskReleaseV1;
  deskOpen(input: {
    readonly access_token: string;
    readonly scope: PersonAskScopeV2;
    readonly citation: OriginalContextCitationV1;
    readonly neighbours?: number;
  }): OriginalContextDeskReleaseV1;
  revalidateDeskRelease(input: {
    readonly access_token: string;
    readonly release: OriginalContextDeskReleaseV1;
    /** Each item was already checked in this request: recheck the session, identity, scope, grants and document versions. */
    readonly items_checked?: true;
  }): { readonly checked_at: string };
}

export interface OriginalContextCitationV1 {
  readonly kind: "source_revision";
  readonly source_id: string;
  readonly revision_id: string;
  readonly source_sha256: Sha256Digest;
  readonly representation_sha256: Sha256Digest;
  readonly anchor_sha256: Sha256Digest;
  readonly document_id?: string;
}
