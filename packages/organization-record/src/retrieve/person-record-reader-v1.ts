import { parseCanonicalJson } from "@echo-brain/federation-protocol";
import type { JsonObject, Sha256Digest } from "@echo-brain/federation-protocol";
import type Database from "better-sqlite3";

/**
 * The intentionally small permission-aware person-record read model.
 *
 * Authority has already authenticated the current Person session before this
 * query is called.  This reader makes the remaining record-side decision from
 * immutable facts only: a restricted record is visible only to the exact
 * reviewer tuple that resolved it, and a project record to a current member of
 * one of its audience projects.
 */
export interface PersonRecordReaderV1Input {
  readonly authority_id: string;
  readonly organization_id: string;
  readonly state_lineage_id: string;
  readonly principal_id: string;
  readonly membership_id: string;
  /** Current active project grants, resolved by Authority in the same read fence. */
  readonly project_ids?: readonly string[];
  /** A project Ask scope requires an immutable association as well as audience access. */
  readonly project_id?: string;
  readonly limit?: number;
  readonly record_sha256?: Sha256Digest;
  /** Only records appended after this log position, so a probe reads the tail and not the whole log. */
  readonly after_position?: number;
}

export interface PersonReadableRecordV1 {
  readonly position: number;
  readonly approval_id: string;
  readonly record_sha256: Sha256Digest;
  readonly envelope: JsonObject;
  /** Of the record's audience and association facts, only the projects in the input's `project_ids`. */
  readonly audience_project_ids: readonly RecordProjectIdV1[];
  readonly association_project_ids: readonly RecordProjectIdV1[];
}

type RecordProjectIdV1 = `prj_${string}`;

const DEFAULT_LIMIT = 20;

function requiredText(value: string, label: string): void {
  if (typeof value !== "string" || value.length === 0 || value.length > 256) {
    throw new Error(`${label} must be a non-empty bounded string`);
  }
}

function asObject(value: unknown, label: string): JsonObject {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be a JSON object`);
  }
  return value as JsonObject;
}

/**
 * Reads only the exact immutable V4 rows admitted by a Person-v2 fact.
 * It intentionally has no write methods, no derived-store dependency, and no
 * fallback to historical record schemas.
 */
export class PersonRecordReaderV1 {
  constructor(private readonly database: Database.Database) {}

  list(
    input: PersonRecordReaderV1Input,
  ): readonly PersonReadableRecordV1[] {
    requiredText(input.authority_id, "Person record authority_id");
    requiredText(input.organization_id, "Person record organization_id");
    requiredText(
      input.state_lineage_id,
      "Person record state_lineage_id",
    );
    requiredText(input.principal_id, "Person record principal_id");
    requiredText(input.membership_id, "Person record membership_id");
    const projectIds = normalizedProjectIds(input.project_ids);
    if (input.project_id !== undefined) {
      requiredText(input.project_id, "Person record project_id");
    }
    const limit = input.limit ?? DEFAULT_LIMIT;
    if (!Number.isSafeInteger(limit) || limit < 1) {
      throw new Error("Person record limit must be a positive integer");
    }
    if (
      input.record_sha256 !== undefined &&
      !/^sha256:[a-f0-9]{64}$/.test(input.record_sha256)
    ) {
      throw new Error("Person record_sha256 must be a SHA-256 digest");
    }
    if (
      input.after_position !== undefined &&
      (!Number.isSafeInteger(input.after_position) || input.after_position < 0)
    ) {
      throw new Error("Person record after_position must be a non-negative integer");
    }

    // Keep the exact lookup as a separate predicate so SQLite can use the
    // unique record digest index instead of evaluating an optional OR filter.
    const exactRecordWhere =
      input.record_sha256 === undefined
        ? ""
        : "\n            AND record.record_sha256 = ?";
    const afterPositionWhere =
      input.after_position === undefined
        ? ""
        : "\n            AND record.position > ?";
    const projectAudienceClause = projectIds.length === 0
      ? ""
      : `
              OR EXISTS (
                SELECT 1
                  FROM organization_record_project_members_readable_person_record_fact AS project_fact
                 WHERE project_fact.record_position = record.position
                   AND project_fact.record_sha256 = record.record_sha256
                   AND project_fact.authority_id = ?
                   AND project_fact.organization_id = ?
                   AND project_fact.state_lineage_id = ?
                   AND project_fact.project_id IN (${projectIds.map(() => "?").join(", ")})
              )`;
    const scopedAssociationWhere = input.project_id === undefined
      ? ""
      : `
            AND EXISTS (
              SELECT 1
                FROM organization_record_project_association_v1 AS association
               WHERE association.record_position = record.position
                 AND association.record_sha256 = record.record_sha256
                 AND association.project_id = ?
            )`;
    const rows = this.database
      .prepare(
        `SELECT record.position, record.approval_id, record.record_sha256,
                record.canonical_envelope,
                (SELECT json_group_array(project_id)
                   FROM organization_record_project_members_readable_person_record_fact
                  WHERE record_position = record.position) AS audience_project_ids,
                (SELECT json_group_array(project_id)
                   FROM organization_record_project_association_v1
                  WHERE record_position = record.position) AS association_project_ids
           FROM organization_record_log AS record
          WHERE record.event_kind = 'approved'
            ${exactRecordWhere}
            ${afterPositionWhere}
            AND (
              EXISTS (
                SELECT 1
                  FROM organization_record_restricted_reviewer_person_fact AS reviewer_fact
                 WHERE reviewer_fact.record_position = record.position
                   AND reviewer_fact.record_sha256 = record.record_sha256
                   AND reviewer_fact.authority_id = ?
                   AND reviewer_fact.organization_id = ?
                   AND reviewer_fact.state_lineage_id = ?
                   AND reviewer_fact.reviewer_principal_id = ?
                   AND reviewer_fact.reviewer_membership_id = ?
              )
              ${projectAudienceClause}
            )
            ${scopedAssociationWhere}
          ORDER BY record.position DESC
          LIMIT ?`,
      )
      .all(
        ...(input.record_sha256 === undefined ? [] : [input.record_sha256]),
        ...(input.after_position === undefined ? [] : [input.after_position]),
        input.authority_id,
        input.organization_id,
        input.state_lineage_id,
        input.principal_id,
        input.membership_id,
        ...(projectIds.length === 0
          ? []
          : [
              input.authority_id,
              input.organization_id,
              input.state_lineage_id,
              ...projectIds,
            ]),
        ...(input.project_id === undefined ? [] : [input.project_id]),
        input.record_sha256 === undefined ? limit : 1,
      ) as Array<{
      readonly position: number;
      readonly approval_id: string;
      readonly record_sha256: Sha256Digest;
      readonly canonical_envelope: string;
      readonly audience_project_ids: string;
      readonly association_project_ids: string;
    }>;

    const granted = new Set<string>(projectIds);
    const grantedOf = (stored: string) =>
      Object.freeze((JSON.parse(stored) as RecordProjectIdV1[]).filter((id) => granted.has(id)).sort());
    return Object.freeze(
      rows.map((row) => {
        if (!Number.isSafeInteger(row.position) || row.position < 1) {
          throw new Error("Person readable record position is invalid");
        }
        requiredText(
          row.approval_id,
          "Person readable record approval_id",
        );
        return Object.freeze({
          position: row.position,
          approval_id: row.approval_id,
          record_sha256: row.record_sha256,
          envelope: asObject(
            parseCanonicalJson(row.canonical_envelope),
            "Person readable V4 envelope",
          ),
          audience_project_ids: grantedOf(row.audience_project_ids),
          association_project_ids: grantedOf(row.association_project_ids),
        });
      }),
    );
  }
}

function normalizedProjectIds(value: readonly string[] | undefined): readonly string[] {
  if (value === undefined) return Object.freeze([]);
  const ids = value.map((id) => {
    requiredText(id, "Person record project ID");
    return id;
  });
  if (new Set(ids).size !== ids.length) {
    throw new Error("Person record project_ids must be unique");
  }
  return Object.freeze(ids);
}
