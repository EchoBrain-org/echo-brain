import type { Sha256Digest } from '@echo-brain/federation-protocol';
import type {
  PersonUpdateReceiptV3,
  PersonUpdateStatusResultV3,
  PersonUpdateSubmitV3,
  OrganizationDirectorySearchV1,
  OrganizationDirectoryV1,
  ProjectContextAssociateV1,
  ProjectContextBrowseV1,
  ProjectContextDissociateV1,
  ProjectCreateReceiptV1,
  ProjectCreateV1,
  ProjectArchiveV1,
  ProjectLeaveV1,
  ProjectRenameV1,
  ProjectSettingsReceiptV1,
  ProjectMemberAddV1,
  ProjectDirectorySearchV1,
  ProjectDirectoryV1,
  ProjectIdV1,
  ProjectMembersV1,
  ProjectMemberRemoveV1,
  ProjectMemberSetV1,
  ProjectMutationReceiptV1,
  ProjectPageRequestV2,
  ProjectRoleV1,
  ProjectSummaryV2,
  ProjectListV2,
} from '@echo-brain/organization-api';
import type { AuthorityPersonMembershipBinding } from '@echo-brain/organization-authority-kernel/application/ports/authority-repository';
import type { PersonAccessAuthorization } from '@echo-brain/organization-authority-kernel/application/ports/person-access-authorization';

export interface ProjectContextApplicationV1 {
  createProject(accessToken: string, request: ProjectCreateV1): ProjectCreateReceiptV1;
  listProjectsV2(accessToken: string, request: ProjectPageRequestV2): ProjectListV2;
  readProjectV2(accessToken: string, projectId: ProjectIdV1): ProjectSummaryV2;
  listMembers(accessToken: string, request: ProjectContextBrowseV1): ProjectMembersV1;
  searchDirectory(accessToken: string, request: ProjectDirectorySearchV1): ProjectDirectoryV1;
  /** Open to any active member, so people can be picked before a project exists. */
  searchOrganizationDirectory(accessToken: string, request: OrganizationDirectorySearchV1): OrganizationDirectoryV1;
  addMember(accessToken: string, request: ProjectMemberAddV1): ProjectMutationReceiptV1;
  setMember(accessToken: string, request: ProjectMemberSetV1): ProjectMutationReceiptV1;
  removeMember(accessToken: string, request: ProjectMemberRemoveV1): ProjectMutationReceiptV1;
  associateContext(accessToken: string, request: ProjectContextAssociateV1): ProjectMutationReceiptV1;
  dissociateContext(accessToken: string, request: ProjectContextDissociateV1): ProjectMutationReceiptV1;
  renameProject(accessToken: string, request: ProjectRenameV1): ProjectSettingsReceiptV1;
  archiveProject(accessToken: string, request: ProjectArchiveV1): ProjectSettingsReceiptV1;
  leaveProject(accessToken: string, request: ProjectLeaveV1): ProjectSettingsReceiptV1;
  submitUploadV3(accessToken: string, request: PersonUpdateSubmitV3): PersonUpdateReceiptV3;
  uploadStatusV3(accessToken: string, requestId: string): PersonUpdateStatusResultV3;
}

/** `project_list` only captures grants; no route may release it. */
export type ProjectReadOperationV1 =
  | 'project_list' | 'project_list_v2' | 'project_read_v2' | 'members' | 'directory' | 'organization_directory'
  | 'upload_status_v3';

export type ProjectMutationV1 =
  | { readonly operation: 'create'; readonly request: ProjectCreateV1 }
  | { readonly operation: 'member_set'; readonly request: ProjectMemberAddV1 | ProjectMemberSetV1 }
  | { readonly operation: 'member_remove'; readonly request: ProjectMemberRemoveV1 }
  | { readonly operation: 'associate'; readonly request: ProjectContextAssociateV1 }
  | { readonly operation: 'dissociate'; readonly request: ProjectContextDissociateV1 }
  | { readonly operation: 'rename'; readonly request: ProjectRenameV1 }
  | { readonly operation: 'archive'; readonly request: ProjectArchiveV1 }
  | { readonly operation: 'leave'; readonly request: ProjectLeaveV1 }
  | { readonly operation: 'upload_submit_v3'; readonly request: PersonUpdateSubmitV3 };

/** Trusted application input. Never decoded from a Person's JSON or session. */
export type ProjectAuthorizationScopeV1 =
  | { readonly operation: 'project_list' | 'project_list_v2' }
  | { readonly operation: 'project_read_v2' | 'members'; readonly project_id: ProjectIdV1 }
  | { readonly operation: 'directory'; readonly project_id: ProjectIdV1 }
  | { readonly operation: 'organization_directory' }
  | { readonly operation: 'upload_status_v3'; readonly request_id: string }
  | ProjectMutationV1;

export interface ProjectMembershipGrantV1 {
  readonly project_id: ProjectIdV1;
  /** A fresh id on every project rejoin, even within the same organization tenure. */
  readonly project_membership_id: string;
  readonly organization_id: string;
  readonly principal_id: string;
  readonly membership_id: string;
  readonly role: ProjectRoleV1;
}

/** Private witness: `project_state_sha256` moves with hidden activity, so it must never reach a response. */
export interface ProjectAuthorizationSnapshotV1 {
  readonly person: Readonly<PersonAccessAuthorization>;
  readonly scope: ProjectAuthorizationScopeV1;
  readonly project_state_sha256: Sha256Digest;
  readonly grants: readonly ProjectMembershipGrantV1[];
}

export type ProjectReadResponseV1 =
  | ProjectListV2 | ProjectSummaryV2 | ProjectMembersV1 | ProjectDirectoryV1 | OrganizationDirectoryV1
  | PersonUpdateStatusResultV3;

/** Select permitted candidates before matching or paging. Missing and inaccessible ids give the same not_found. */
export interface ProjectContextReadTransactionV1 {
  captureAuthorization(actor: PersonAccessAuthorization, scope: ProjectAuthorizationScopeV1): ProjectAuthorizationSnapshotV1;
  listProjectsV2(snapshot: ProjectAuthorizationSnapshotV1, request: ProjectPageRequestV2): ProjectListV2;
  readProjectV2(snapshot: ProjectAuthorizationSnapshotV1, projectId: ProjectIdV1): ProjectSummaryV2;
  listMembers(snapshot: ProjectAuthorizationSnapshotV1, request: ProjectContextBrowseV1): ProjectMembersV1;
  searchDirectory(snapshot: ProjectAuthorizationSnapshotV1, request: ProjectDirectorySearchV1): ProjectDirectoryV1;
  searchOrganizationDirectory(snapshot: ProjectAuthorizationSnapshotV1, request: OrganizationDirectorySearchV1): OrganizationDirectoryV1;
  uploadStatusV3(snapshot: ProjectAuthorizationSnapshotV1, requestId: string): PersonUpdateStatusResultV3;
  /**
   * Commits the audit, derived from this exact response, before it returns the copy to release. No await or provider
   * call may intervene, and the caller resolves `currentActor` here, not before selection.
   */
  revalidateAndAuditRelease<Response extends ProjectReadResponseV1>(snapshot: ProjectAuthorizationSnapshotV1, currentActor: PersonAccessAuthorization, response: Response): Response;
}

export interface ProjectContextWriteTransactionV1 extends ProjectContextReadTransactionV1 {
  /** Never look up a target by email or name. */
  activeMembership(membershipId: string): AuthorityPersonMembershipBinding | undefined;
  /**
   * Replay is keyed by organization, membership and request_id: an identical retry returns the stored receipt and a
   * changed command conflicts. A replay never restores membership or associations.
   */
  createProject(snapshot: ProjectAuthorizationSnapshotV1, request: ProjectCreateV1): ProjectCreateReceiptV1;
  addMember(snapshot: ProjectAuthorizationSnapshotV1, request: ProjectMemberAddV1): ProjectMutationReceiptV1;
  setMember(snapshot: ProjectAuthorizationSnapshotV1, request: ProjectMemberSetV1): ProjectMutationReceiptV1;
  removeMember(snapshot: ProjectAuthorizationSnapshotV1, request: ProjectMemberRemoveV1): ProjectMutationReceiptV1;
  associateContext(snapshot: ProjectAuthorizationSnapshotV1, request: ProjectContextAssociateV1): ProjectMutationReceiptV1;
  dissociateContext(snapshot: ProjectAuthorizationSnapshotV1, request: ProjectContextDissociateV1): ProjectMutationReceiptV1;
  renameProject(snapshot: ProjectAuthorizationSnapshotV1, request: ProjectRenameV1): ProjectSettingsReceiptV1;
  archiveProject(snapshot: ProjectAuthorizationSnapshotV1, request: ProjectArchiveV1): ProjectSettingsReceiptV1;
  leaveProject(snapshot: ProjectAuthorizationSnapshotV1, request: ProjectLeaveV1): ProjectSettingsReceiptV1;
  submitUploadV3(snapshot: ProjectAuthorizationSnapshotV1, request: PersonUpdateSubmitV3): PersonUpdateReceiptV3;
}

export interface ProjectContextRepositoryV1 {
  /** The callback must be synchronous, do no network I/O and never escape its transaction. */
  withReadTransaction<T>(operation: (transaction: ProjectContextReadTransactionV1) => T): T;
  withWriteTransaction<T>(operation: (transaction: ProjectContextWriteTransactionV1) => T): T;
}
