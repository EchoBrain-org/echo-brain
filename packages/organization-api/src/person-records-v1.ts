import { validatePersonCitedRecordV1, type PersonCitedRecordV1 } from './person-cited-record-v1.js';
import { PersonQueryInputError, validatePersonQueryText } from './person-query.js';
import { validateProjectIdV1, type ProjectIdV1 } from './project-context-v1.js';
import { asPlainRecord, exactKeys } from './validation.js';

/** The record list (GET) and the record search (POST) share one path. */
export const PERSON_RECORDS_PATH_V1 = "/v1/person/records";

/** The approved records this reader may read, newest first. */
export interface PersonRecordListV2 {
  readonly schema_version: 2;
  readonly kind: "echo-clean-person-record-list-v2";
  readonly records: readonly PersonRecordListItemV2[];
}

/** An allowlist (ADR-0020): a record says nothing else to its reader, and a new field is released only by an ADR that names it. */
export interface PersonRecordListItemV2 {
  readonly approval_id: string;
  readonly record_sha256: `sha256:${string}`;
  /** Of the projects whose members may read it, those this reader is a member of. */
  readonly audience_project_ids: readonly ProjectIdV1[];
  /** Of the projects it is filed in, those this reader is a member of. */
  readonly association_project_ids: readonly ProjectIdV1[];
  readonly cited: PersonCitedRecordV1;
}

export interface PersonRecordSearchV2 {
  readonly schema_version: 2;
  readonly kind: "echo-clean-person-record-search-v2";
  readonly items: readonly PersonRecordSearchItemV1[];
}

export interface PersonRecordSearchItemV1 {
  readonly atom_id: `sha256:${string}`;
  readonly record_sha256: `sha256:${string}`;
  readonly kind: "decision" | "action" | "rationale";
  readonly text: string;
  readonly policy_id:
    | "restricted-reviewer-person-v2"
    | "project-members-readable-person-v1";
}

export function validatePersonRecordListV2(
  value: unknown,
): PersonRecordListV2 {
  const response = asPlainRecord(value, "record list response is invalid");
  exactKeys(
    response,
    ["schema_version", "kind", "records"],
    "record list response is invalid",
  );
  if (
    response.schema_version !== 2 ||
    response.kind !== "echo-clean-person-record-list-v2" ||
    !Array.isArray(response.records)
  ) {
    throw new Error("record list response is invalid");
  }
  const records = response.records.map((value) => {
    const record = asPlainRecord(value, "record list item is invalid");
    exactKeys(
      record,
      ["approval_id", "record_sha256", "audience_project_ids", "association_project_ids", "cited"],
      "record list item is invalid",
    );
    const cited = validatePersonCitedRecordV1(record.cited);
    if (
      typeof record.approval_id !== "string" ||
      record.approval_id.length === 0 ||
      record.approval_id.length > 256 ||
      record.record_sha256 !== cited.record_sha256
    ) {
      throw new Error("record list item is invalid");
    }
    return Object.freeze({
      approval_id: record.approval_id,
      record_sha256: cited.record_sha256,
      audience_project_ids: projectIds(record.audience_project_ids),
      association_project_ids: projectIds(record.association_project_ids),
      cited,
    });
  });
  return Object.freeze({
    schema_version: 2,
    kind: "echo-clean-person-record-list-v2",
    records: Object.freeze(records),
  });
}

function projectIds(value: unknown): readonly ProjectIdV1[] {
  if (!Array.isArray(value)) throw new Error("record list item is invalid");
  return Object.freeze(value.map((id) => validateProjectIdV1(id)));
}

export function validatePersonRecordSearchRequestV2(value: unknown): {
  readonly query: string;
  readonly limit?: number;
} {
  const request = asPlainRecord(value, "record search request is invalid");
  const keys = Object.keys(request).sort();
  const query = validatePersonQueryText(request.query);
  if (
    keys.length < 1 || keys.length > 2 || !keys.includes("query") ||
    keys.some(key => key !== "query" && key !== "limit") ||
    (request.limit !== undefined &&
      (!Number.isSafeInteger(request.limit) ||
        (request.limit as number) < 1))
  ) {
    throw new PersonQueryInputError("invalid_limit", "Search --limit must be a positive integer");
  }
  return Object.freeze({
    query,
    ...(request.limit === undefined
      ? {}
      : { limit: request.limit as number }),
  });
}

export function validatePersonRecordSearchV2(
  value: unknown,
): PersonRecordSearchV2 {
  const response = asPlainRecord(value, "record search response is invalid");
  exactKeys(
    response,
    ["schema_version", "kind", "items"],
    "record search response is invalid",
  );
  if (
    response.schema_version !== 2 ||
    response.kind !== "echo-clean-person-record-search-v2" ||
    !Array.isArray(response.items)
  ) {
    throw new Error("record search response is invalid");
  }
  const items = response.items.map((value) => {
    const item = asPlainRecord(value, "record search item is invalid");
    exactKeys(
      item,
      ["atom_id", "record_sha256", "kind", "text", "policy_id"],
      "record search item is invalid",
    );
    if (
      typeof item.atom_id !== "string" ||
      !/^sha256:[a-f0-9]{64}$/.test(item.atom_id) ||
      typeof item.record_sha256 !== "string" ||
      !/^sha256:[a-f0-9]{64}$/.test(item.record_sha256) ||
      (item.kind !== "decision" &&
        item.kind !== "action" &&
        item.kind !== "rationale") ||
      typeof item.text !== "string" ||
      item.text.length === 0 ||
      item.text !== item.text.normalize("NFC") ||
      (item.policy_id !== "restricted-reviewer-person-v2" &&
        item.policy_id !== "project-members-readable-person-v1")
    ) {
      throw new Error("record search item is invalid");
    }
    return Object.freeze({
      atom_id: item.atom_id as `sha256:${string}`,
      record_sha256: item.record_sha256 as `sha256:${string}`,
      kind: item.kind,
      text: item.text,
      policy_id: item.policy_id,
    });
  });
  return Object.freeze({
    schema_version: 2,
    kind: "echo-clean-person-record-search-v2",
    items: Object.freeze(items),
  });
}
