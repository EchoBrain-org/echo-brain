import {
  canonicalJson,
  canonicalSha256,
} from "@echo-brain/federation-protocol";
import type { JsonObject, Sha256Digest } from "@echo-brain/federation-protocol";
import type {
  PersonReadableRecordV1,
  PersonRecordReaderV1Input,
  RecordApproverProjectorV1,
} from "@echo-brain/organization-record/organization-record-api-v1";
import { AuthorityOperationError } from "@echo-brain/organization-authority-kernel/domain/errors";
import type { PersonAccessAuthorization } from "@echo-brain/organization-authority-kernel/application/ports/person-access-authorization";
import { samePersonReleaseAuthorizationV1 } from "../application/person-release-authorization-v1.js";
import { SqlitePersonRecordReadAuditV1 } from "../adapters/persistence/sqlite/person-record-read-audit-v1.js";
import { captureRecordProjectsV1, type CaptureRecordProjectsV1 } from "./person-record-project-scope-v1.js";
import { approverDisplayNameV1, citedRecordV1, type ApproverMembershipsV1 } from "./person-meeting-items-v1.js";
import type { PersonRecordListV2 } from "@echo-brain/organization-api";
import type { PersonRecordReadHttpApplicationV1 } from "../presentation/person-record-read-http-application.js";

interface CurrentPersonSessions {
  authenticateAccess(input: {
    readonly access_token: string;
  }): PersonAccessAuthorization;
}

interface PersonRecordReader {
  list(
    input: PersonRecordReaderV1Input,
  ): readonly PersonReadableRecordV1[];
}

export interface CreatePersonRecordReadRouteV1Options {
  readonly authority_id: string;
  readonly organization_id: string;
  readonly state_lineage_id: string;
  readonly sessions: CurrentPersonSessions;
  readonly records: PersonRecordReader;
  readonly audit: SqlitePersonRecordReadAuditV1;
  readonly capture_projects?: CaptureRecordProjectsV1;
  readonly record_approver?: RecordApproverProjectorV1;
  /** Resolves only the actor named by a record already released to this reader. */
  readonly memberships?: ApproverMembershipsV1;
}

function assertExpectedOrganization(
  authorization: PersonAccessAuthorization,
  organizationId: string,
): void {
  if (authorization.organization_id !== organizationId) {
    throw new Error("Person session belongs to another organization");
  }
}

/** The allowlist of ADR-0020: the record's log position and signed envelope stay behind. */
function asResponse(
  records: readonly PersonReadableRecordV1[],
  options: CreatePersonRecordReadRouteV1Options,
): PersonRecordListV2 {
  return Object.freeze({
    schema_version: 2,
    kind: "echo-clean-person-record-list-v2",
    records: Object.freeze(
      records.map((record) =>
        Object.freeze({
          approval_id: record.approval_id,
          record_sha256: record.record_sha256,
          audience_project_ids: record.audience_project_ids,
          association_project_ids: record.association_project_ids,
          cited: citedRecordV1(record, approverDisplayNameV1(record.envelope, record.approval_id, options, options.record_approver, options.memberships)),
        }),
      ),
    ),
  });
}

/**
 * Returns the route seam mounted by the Person HTTP server. The only
 * caller-owned value is the bearer: principal and membership are resolved
 * afresh from it immediately before the immutable V4 response is released.
 */
export function createPersonRecordReadRouteV1(
  options: CreatePersonRecordReadRouteV1Options,
): PersonRecordReadHttpApplicationV1 {
  return Object.freeze({
    list(input: {
      readonly access_token: string;
      readonly limit?: number;
      readonly record_sha256?: Sha256Digest;
    }): PersonRecordListV2 {
      const admitted = options.sessions.authenticateAccess({
        access_token: input.access_token,
      });
      assertExpectedOrganization(admitted, options.organization_id);
      const projects = captureRecordProjectsV1(options.capture_projects, admitted);

      const initialRows = options.records.list({
        authority_id: options.authority_id,
        organization_id: admitted.organization_id,
        state_lineage_id: options.state_lineage_id,
        principal_id: admitted.principal_id,
        membership_id: admitted.membership_id,
        ...(options.capture_projects === undefined ? {} : { project_ids: projects.project_ids }),
        ...(input.limit === undefined ? {} : { limit: input.limit }),
        ...(input.record_sha256 === undefined
          ? {}
          : { record_sha256: input.record_sha256 }),
      });

      const response = asResponse(initialRows, options);
      const released = options.sessions.authenticateAccess({
        access_token: input.access_token,
      });
      if (
        !samePersonReleaseAuthorizationV1(admitted, released) ||
        captureRecordProjectsV1(options.capture_projects, released).grants_sha256 !== projects.grants_sha256 ||
        released.organization_id !== options.organization_id
      ) {
        throw new AuthorityOperationError(
          "unauthorized",
          "person authentication failed",
        );
      }

      // V4 rows are immutable. The initial query may therefore be reused once
      // the exact bearer-derived membership is re-proved at release.
      const response_sha256: Sha256Digest = canonicalSha256(
        JSON.parse(canonicalJson(response)) as JsonObject,
      );
      options.audit.append({
        read_mode: "layer1",
        authority_id: options.authority_id,
        organization_id: released.organization_id,
        state_lineage_id: options.state_lineage_id,
        principal_id: released.principal_id,
        membership_id: released.membership_id,
        session_family_id: released.session_family_id,
        result_count: response.records.length,
        response_sha256,
        checked_at: released.checked_at,
      });
      return response;
    },
  });
}
