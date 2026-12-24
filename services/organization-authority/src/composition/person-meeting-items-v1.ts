import type { JsonObject, Sha256Digest } from "@echo-brain/federation-protocol";
import {
  PERSON_CITED_RECORD_KIND_V1, PERSON_CITED_RECORD_TIMEZONE_V1, personCitedRecordTextV1, personRecordAtomIdV1,
  type PersonCitedRecordQuoteV1, type PersonCitedRecordSectionV1, type PersonCitedRecordV1,
} from "@echo-brain/organization-api";
import { isCalendarDay } from "@echo-brain/organization-api/validation";
import { localDateV1 } from "@echo-brain/organization-processing/core";
import {
  validateApprovalDecisionRecordInputV2,
  type OrganizationRecordDecisionBriefV1, type OrganizationRecordMeetingTimeV1, type OrganizationRecordSignalV1,
} from "@echo-brain/organization-protocol";
import type { RecordApproverProjectorV1 } from "@echo-brain/organization-record/organization-record-api-v1";
import { READABLE_SEARCH_ADMISSION_BUDGET_V1 } from "@echo-brain/organization-retrieval/readable-search-engine-v1";
import { AuthorityOperationError } from "@echo-brain/organization-authority-kernel/domain/errors";
import { boundedTextV1 } from "../application/person-item-text-v1.js";

/**
 * Pure meeting presentation for the person list, the desk (ADR-0024), the
 * record list (ADR-0020) and a review's items. Every value here is projected
 * from an approved record the caller was already admitted to, or from the
 * proposal its reviewer opened; nothing here reads a database or decides
 * access.
 */

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function metadataUnavailable(): never {
  throw new AuthorityOperationError("unavailable", "record evidence metadata is unavailable");
}

function day(value: string): string | undefined {
  return DAY.test(value) && new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) === value ? value : undefined;
}

function zonedDay(milliseconds: number, timezone: string | undefined): string | undefined {
  if (timezone === undefined) return undefined;
  try {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(milliseconds));
    const part = (type: "year" | "month" | "day") => parts.find((entry) => entry.type === type)?.value;
    return `${part("year")}-${part("month")}-${part("day")}`;
  } catch {
    return undefined;
  }
}

/**
 * The meeting's own calendar day: in its brief timezone when Intl accepts
 * the zone, as stored for an all-day meeting, and otherwise in UTC. The time
 * precedence is the desk label's.
 */
export function meetingDateV1(time: OrganizationRecordMeetingTimeV1 | undefined): string | undefined {
  const value = time?.actual_start_at ?? time?.scheduled_start_at ?? time?.actual_end_at ?? time?.scheduled_end_at;
  if (value === undefined) return undefined;
  const milliseconds = Date.parse(value);
  if (!Number.isFinite(milliseconds)) return undefined;
  const local = time?.all_day === true ? value.slice(0, 10) : zonedDay(milliseconds, time?.timezone) ?? new Date(milliseconds).toISOString().slice(0, 10);
  return day(local);
}

/**
 * A meeting action's deadline as the one calendar day every reader is shown (ADR-0053): the day of `due_at` in the
 * meeting's own time zone, the zone extraction normalised it in (UTC when the meeting names none, or one that is not a
 * time zone). The proposal, the approved decision, the action's follow-up and what Ask reads of the meeting all say this
 * day. Null with no deadline, and for a deadline whose day is not a calendar day in the contract's form (a year the
 * local form writes with fewer than four digits): a day must never fail what carries it.
 *
 * A zone that is no time zone is read here as none, before localDateV1 sees it. Given one, localDateV1 answers with the
 * timestamp's own first ten characters, not with UTC's local form, so a year below 1000 would have a day under an unknown
 * zone and none under UTC. Asked in UTC, the two always agree.
 */
export function meetingActionDueOnV1(dueAt: string | null, timeZone: string | undefined): string | null {
  const day = dueAt === null ? null : localDateV1(dueAt, knownTimeZone(timeZone));
  return isCalendarDay(day) ? day : null;
}

function knownTimeZone(timeZone: string | undefined): string | undefined {
  if (timeZone === undefined) return undefined;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return timeZone;
  } catch {
    return undefined;
  }
}

/**
 * Owners the approver confirmed (ADR-0021), carried by the approval decision
 * reference by signal ID; the approved brief never carries them. Read by
 * field, never by kind. The search text of an owned action ends with
 * " Owner: <name>." and must match exactly. A repeated signal ID is refused.
 */
export function confirmedOwners(reference: unknown): ReadonlyMap<string, string> {
  const owners = new Map<string, string>();
  const entries = (reference as { readonly action_owners?: unknown }).action_owners;
  if (entries === undefined) return owners;
  if (!Array.isArray(entries)) metadataUnavailable();
  for (const entry of entries as readonly { readonly signal_id?: unknown; readonly owner?: unknown }[]) {
    if (typeof entry?.signal_id !== "string" || typeof entry.owner !== "string") metadataUnavailable();
    if (owners.has(entry.signal_id)) metadataUnavailable();
    owners.set(entry.signal_id, entry.owner);
  }
  return owners;
}

/**
 * A meeting's participants as one row fact (research tool contract v1): display names only, each once, every one,
 * joined with ", ". Never participant ids, identities, roles,
 * organizations, metadata, the meeting or brief id, provenance, subjects or confidence.
 */
export function meetingParticipantsV1(brief: OrganizationRecordDecisionBriefV1): string | undefined {
  const participants: string[] = [];
  for (const participant of brief.meeting.participants) {
    const name = boundedTextV1(participant.display_name, Number.POSITIVE_INFINITY);
    if (name === undefined || participants.includes(name)) continue;
    participants.push(name);
  }
  return participants.length === 0 ? undefined : participants.join(", ");
}

interface RecordCoordinatesV1 {
  readonly authority_id: string;
  readonly organization_id: string;
  readonly state_lineage_id: string;
}

interface RecordApproverTupleV1 {
  readonly principal_id: string;
  readonly membership_id: string;
}

/** Resolves only the approver named by a record already released to this reader. */
export interface ApproverMembershipsV1 {
  membership(id: string): {
    readonly organization_id: string;
    readonly principal_id: string;
    readonly membership_id: string;
    readonly display_name: string;
  } | undefined;
}

/**
 * The final approver of an already-admitted record, from the composed
 * projectors. Server-only: it is compared or named, never released as ids.
 */
export function approverTupleV1(
  envelope: JsonObject,
  approval_id: string,
  coordinates: RecordCoordinatesV1,
  projector: RecordApproverProjectorV1 | undefined,
): RecordApproverTupleV1 | undefined {
  const actor = projector?.(envelope);
  if (
    actor === undefined ||
    actor.authority_id !== coordinates.authority_id ||
    actor.organization_id !== coordinates.organization_id ||
    actor.state_lineage_id !== coordinates.state_lineage_id ||
    actor.approval_id !== approval_id ||
    typeof actor.principal_id !== "string" ||
    typeof actor.membership_id !== "string"
  ) return undefined;
  return Object.freeze({ principal_id: actor.principal_id, membership_id: actor.membership_id });
}

export function approverDisplayNameV1(
  envelope: JsonObject,
  approval_id: string,
  coordinates: RecordCoordinatesV1,
  projector: RecordApproverProjectorV1 | undefined,
  memberships: ApproverMembershipsV1 | undefined,
): string | undefined {
  const approver = approverTupleV1(envelope, approval_id, coordinates, projector);
  if (approver === undefined) return undefined;
  const membership = memberships?.membership(approver.membership_id);
  if (
    membership === undefined ||
    membership.organization_id !== coordinates.organization_id ||
    membership.principal_id !== approver.principal_id ||
    membership.membership_id !== approver.membership_id
  ) return undefined;
  // A revoked membership can still identify a historical approver. It never
  // authorizes this read. Names are current directory labels, not job titles.
  const name = membership.display_name.trim();
  if (name.length === 0 || name.length > 200 || /[\p{Cc}\p{Cf}]/u.test(name)) return undefined;
  return name;
}

/**
 * An admitted record as Ask cites it, from its stored envelope: all the record list says of what was approved (ADR-0020).
 * The record codec reads only an approval under one of the two record policies and throws for anything else, so nothing
 * else is ever projected.
 */
export function citedRecordV1(
  { envelope, record_sha256 }: { readonly envelope: JsonObject; readonly record_sha256: Sha256Digest },
  approved_by: string | undefined,
): PersonCitedRecordV1 {
  const body = envelope.body as JsonObject;
  const { approval_decision_ref_v2: reference, event } = validateApprovalDecisionRecordInputV2({
    approval_decision_ref_v2: body.human_act_resolution_ref, event: body.event,
  });
  const { meeting, decisions, actions, rationales } = event.approved_snapshot.approved_payload.brief;
  const owners = confirmedOwners(reference);
  const section = (signals: readonly OrganizationRecordSignalV1[]): PersonCitedRecordSectionV1 => Object.freeze({
    items: Object.freeze(signals.flatMap((signal) => {
      const text = personCitedRecordTextV1(signal.text);
      if (text === undefined) return [];
      const quotes = new Map<string, PersonCitedRecordQuoteV1>();
      for (const { quote: stored = "", started_at } of signal.evidence) {
        const quote = personCitedRecordTextV1(stored);
        if (quote !== undefined && !quotes.has(quote)) quotes.set(quote, Object.freeze({ quote, ...(started_at === undefined ? {} : { started_at }) }));
      }
      const owner = owners.get(signal.id);
      return Object.freeze({
        atom_id: personRecordAtomIdV1(record_sha256, signal.id), text,
        ...(signal.kind === "decision" ? { status: signal.status } : owner === undefined ? {} : { owner }),
        quotes: Object.freeze([...quotes.values()]),
      });
    })),
  });
  const title = personCitedRecordTextV1(meeting.title ?? "");
  const started_at = meeting.time?.actual_start_at ?? meeting.time?.scheduled_start_at;
  const timezone = meeting.time?.timezone;
  return Object.freeze({
    schema_version: 1, kind: PERSON_CITED_RECORD_KIND_V1, record_sha256, policy_id: event.policy_id,
    ...(title === undefined ? {} : { title }),
    approved_at: reference.approved_at,
    ...(started_at === undefined ? {} : { started_at }),
    ...(timezone === undefined || !PERSON_CITED_RECORD_TIMEZONE_V1.test(timezone) ? {} : { timezone }),
    all_day: meeting.time?.all_day === true,
    ...(approved_by === undefined ? {} : { approved_by }),
    participants: Object.freeze([...new Set(meeting.participants.flatMap(({ display_name = "" }) => personCitedRecordTextV1(display_name) ?? []))]),
    participants_more: false,
    decisions: section(decisions), actions: section(actions), rationales: section(rationales),
  });
}

/** Immutable per-record facts read at query time (ADR-0024, D11). */
export interface RecordMetadataV1 {
  readonly envelope_sha256: Sha256Digest;
  /** The signed receipt's issue time, canonical. */
  readonly added_at?: string;
  /** null: no approver projects, so the record names no approver. */
  readonly approver?: RecordApproverTupleV1 | null;
  readonly presentation?: Readonly<{ title: string | null; meeting_date?: string }>;
}

/** A generation admits at most one record per atom, so every record a list can reach stays cached. */
const RECORD_METADATA_CACHE_ENTRIES = READABLE_SEARCH_ADMISSION_BUDGET_V1.maximum_atoms;

/**
 * A bounded cache keyed by the immutable record digest. It decorates or
 * filters records a reader was already admitted to; it never admits one.
 */
export class RecordMetadataCacheV1 {
  private readonly entries = new Map<Sha256Digest, RecordMetadataV1>();

  get(record_sha256: Sha256Digest, envelope_sha256: Sha256Digest): RecordMetadataV1 | undefined {
    const entry = this.entries.get(record_sha256);
    if (entry !== undefined && entry.envelope_sha256 !== envelope_sha256) metadataUnavailable();
    return entry;
  }

  merge(record_sha256: Sha256Digest, envelope_sha256: Sha256Digest, fields: Omit<RecordMetadataV1, "envelope_sha256">): RecordMetadataV1 {
    const current = this.get(record_sha256, envelope_sha256);
    if (current === undefined && this.entries.size >= RECORD_METADATA_CACHE_ENTRIES) this.entries.clear();
    const next: RecordMetadataV1 = Object.freeze({ ...current, ...fields, envelope_sha256 });
    this.entries.set(record_sha256, next);
    return next;
  }
}
