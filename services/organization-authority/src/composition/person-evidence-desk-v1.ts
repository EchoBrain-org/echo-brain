import { evidenceDateFilterV1, validateEvidenceDateFilterV1, type EvidenceDateFilterV1 } from "@echo-brain/organization-authority-kernel/shared/temporal-query-v1";
import type { EvidenceDeskResultV2, EvidenceDeskUncheckedV1 } from "@echo-brain/organization-authority-kernel/shared/evidence-desk-v2";
import { canonicalSha256, type Sha256Digest } from "@echo-brain/federation-protocol";
import { AuthorityOperationError } from "@echo-brain/organization-authority-kernel/domain/errors";
import { annotateCoreRuntimeV1, observeCoreRuntimeV1, type CoreRuntimeCountsV1, type CoreRuntimePhaseV1 } from "@echo-brain/organization-authority-kernel/shared/core-runtime-observation-v1";
import {
  evidenceDeskSourceV1,
  type EvidenceDeskCitationV1,
  type EvidenceDeskItemV1,
  type EvidenceDeskKindV1,
  type EvidenceDeskPortV1,
  type EvidenceDeskResultV1,
  type EvidenceDeskSearchInputV1,
  type EvidenceDeskListInputV1,
  type EvidenceDeskOpenInputV1,
  type EvidenceDeskScopeV1,
  type EvidenceDeskRevalidateInputV1,
} from "@echo-brain/organization-authority-kernel/shared/evidence-desk-v1";
import type { PersonAnswerCitationV3, PersonItemRefV1 } from "@echo-brain/organization-api";
import type {
  OriginalContextDeskReleaseV1,
  PersonAskScopeV2,
  PersonOriginalContextEvidenceDeskPortV1,
} from "../application/ports/person-original-context-retrieval-v1.js";
import { LOCAL_SOURCE_KINDS_V1 } from "@echo-brain/organization-authority-kernel/shared/source-capabilities-v1";
import { PERSON_DOCUMENT_DATE_FIELDS_V1, PERSON_MEETING_DATE_FIELDS_V1 } from "../adapters/persistence/sqlite/person-original-context-retrieval-v1.js";
import { personUnknownScopeV1 } from "../adapters/persistence/sqlite/person-original-access-v1.js";
import { mergeUncheckedV1 } from "../application/evidence-unchecked-v1.js";
import {
  PersonRecordSearchIndexLagV1,
  type PersonEvidenceDeskRecordsV1,
  type PersonRecordSearchBatchReleaseV1,
  type PersonRecordSearchReleasePointerV1,
} from "./person-record-search-route.js";

/**
 * What one desk never offers, whatever its scope can read: an approved record's impact run fences off its meeting's other
 * records and the meeting's own source, so nothing routed elsewhere, or kept for the reviewer alone, reaches the record's
 * audience through the card. Every read drops them before an item is kept, shown or opened, and a citation of one is
 * refused before it is read.
 */
export interface PersonEvidenceDeskExclusionsV1 {
  /** Approved records: their items. */
  readonly records: readonly Sha256Digest[];
  /** Original sources by source_id: the notes of every revision. */
  readonly sources: readonly string[];
  /**
   * Every item only this reader may see: Only-me records, and private notes, documents and imported meeting notes.
   * For research whose words reach a wider audience than the reader (an impact run of a shared record).
   */
  readonly private?: boolean;
}

/** The V3 route creates one desk per request; actor, bearer and scope never
 * enter the model-facing methods. */
interface CreatePersonEvidenceDeskV1Options {
  readonly access_token: string;
  readonly scope: PersonAskScopeV2;
  readonly originals: PersonOriginalContextEvidenceDeskPortV1;
  readonly records: PersonEvidenceDeskRecordsV1;
  readonly exclude?: PersonEvidenceDeskExclusionsV1;
  /**
   * `everything`: an Ask asked on a project page (ADR-0058). The desk reads all the asker may read, as a global desk
   * does, while its scope still names the project the question was asked on. Without it a project desk reads only that
   * project, as trigger research needs.
   */
  readonly reach?: "everything";
  /**
   * The client reads where cited sources are filed (ADR-0058): only then do items carry their `projects`, so an older
   * client is never sent a citation key its validator refuses.
   */
  readonly places?: true;
}

/**
 * A result of this desk. A dated search or list also says what its date filter could not test, summed over meeting
 * records and originals (research tool contract v1): those items are not in the result.
 */
type PersonEvidenceDeskResultV1 = EvidenceDeskResultV1 & Pick<EvidenceDeskResultV2, "unchecked">;

/** The concrete desk: the V1 port, `openCitation`, and results that carry `unchecked`. */
export interface PersonEvidenceDeskV1 extends EvidenceDeskPortV1 {
  search(input: EvidenceDeskSearchInputV1): Promise<PersonEvidenceDeskResultV1>;
  open(input: EvidenceDeskOpenInputV1): Promise<PersonEvidenceDeskResultV1>;
  list(input: EvidenceDeskListInputV1): Promise<PersonEvidenceDeskResultV1>;
  openCitation(input: { readonly citation: PersonAnswerCitationV3; readonly neighbours?: number; readonly signal?: AbortSignal }): Promise<PersonEvidenceDeskResultV1>;
}

/**
 * Observability only: what one desk call returned, by source. Never text, ids
 * or labels.
 */
function deskCounts(items: readonly EvidenceDeskItemV1[]): CoreRuntimeCountsV1 {
  let meeting = 0; let document = 0;
  for (const item of items) {
    if (evidenceDeskSourceV1(item) === "meeting") meeting += 1; else document += 1;
  }
  return { included_count: items.length, meeting_items: meeting, document_items: document };
}

/** Each desk call is one span under the current request, Ask step or evidence door. */
function observedDeskCall<T extends EvidenceDeskResultV1>(phase: CoreRuntimePhaseV1, operation: () => Promise<T>): Promise<T> {
  return observeCoreRuntimeV1(phase, async () => {
    const result = await operation();
    annotateCoreRuntimeV1({ counts: deskCounts(result.items) });
    return result;
  });
}

type Stored = Readonly<{
  item: EvidenceDeskItemV1;
  original?: OriginalContextDeskReleaseV1;
  record?: PersonRecordSearchBatchReleaseV1;
  record_anchor?: { readonly atom_id: Sha256Digest; readonly record_sha256: Sha256Digest; readonly record_position: number; readonly envelope_sha256: Sha256Digest; readonly atom_order: number; readonly audience_project_count: number; readonly item_kind: "decision" | "action" | "rationale"; readonly text: string; readonly policy_id: "restricted-reviewer-person-v2" | "project-members-readable-person-v1" };
}>;

function publicScope(scope: PersonAskScopeV2): EvidenceDeskScopeV1 {
  switch (scope.kind) {
    case "global": return Object.freeze({ kind: "global" });
    case "project": return Object.freeze({ kind: "project", project_id: scope.project_id }) as EvidenceDeskScopeV1;
    default: return personUnknownScopeV1(scope);
  }
}

/** The records half of a scope. Every records call spreads this, so no scope can fall through to global. */
function recordScope(scope: PersonAskScopeV2): Readonly<{ project_id?: never }> | Readonly<{ project_id: string }> {
  switch (scope.kind) {
    case "global": return {};
    case "project": return { project_id: scope.project_id };
    default: return personUnknownScopeV1(scope);
  }
}

function sourceCitation(item: OriginalContextDeskReleaseV1["items"][number]): EvidenceDeskCitationV1 {
  return Object.freeze({ ...item.citation, ...(item.label === undefined ? {} : { label: item.label }) }) as EvidenceDeskCitationV1;
}

function recordCitation(item: { readonly atom_id: Sha256Digest; readonly record_sha256: Sha256Digest; readonly policy_id: string }): EvidenceDeskCitationV1 {
  if (item.policy_id !== "restricted-reviewer-person-v2" && item.policy_id !== "project-members-readable-person-v1") throw new AuthorityOperationError("unavailable", "record evidence is unavailable");
  return Object.freeze({ kind: "approved_record", atom_id: item.atom_id, record_sha256: item.record_sha256, policy_id: item.policy_id });
}

/** The requested kinds the records route serves; undefined when the request names none. */
function recordKindsOf(kinds: readonly EvidenceDeskKindV1[] | undefined) {
  return kinds?.filter((kind): kind is "decision" | "action" | "rationale" => kind === "decision" || kind === "action" || kind === "rationale");
}

/** The requested kinds the originals port serves; undefined when the request names none. */
function sourceKindsOf(kinds: readonly EvidenceDeskKindV1[] | undefined) {
  return kinds?.filter((kind): kind is "note" | "document_passage" | "imported_meeting" => kind === "note" || kind === "document_passage" || kind === "imported_meeting");
}

function itemId(citation: EvidenceDeskCitationV1): string {
  return `desk_${canonicalSha256(citation).slice(7)}`;
}

function unavailableAtStart(error: unknown): boolean {
  return error instanceof PersonRecordSearchIndexLagV1;
}

function balanced<T>(left: readonly T[], right: readonly T[]): readonly T[] {
  const result: T[] = [];
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    if (left[index] !== undefined) result.push(left[index]!);
    if (right[index] !== undefined) result.push(right[index]!);
  }
  return result;
}

/**
 * Creates the concrete Layer-3 desk used by the agentic loop.  `open` accepts
 * only a server-issued item id; HTTP/CLI routes that receive a citation should
 * use `openCitation` below to make a fresh scoped desk release.
 */
export function createPersonEvidenceDeskV1(options: CreatePersonEvidenceDeskV1Options): PersonEvidenceDeskV1 {
  // What every records and originals call reads; the desk's scope stays the page the question was asked on.
  const reads: PersonAskScopeV2 = options.reach === "everything" ? Object.freeze({ kind: "global" }) : options.scope;
  const excludedRecords = new Set<string>(options.exclude?.records ?? []);
  const excludedSources = new Set<string>(options.exclude?.sources ?? []);
  const excludedPrivate = options.exclude?.private === true;
  // Each store leaves these out before its limit, so an excluded item never takes a permitted item's place; the filters below
  // stay as a backstop over what comes back.
  const recordExclusion = excludedRecords.size === 0 && !excludedPrivate ? {} : { exclude: Object.freeze({ record_sha256s: Object.freeze([...excludedRecords] as Sha256Digest[]), approver_only: excludedPrivate }) };
  const originalExclusion = excludedSources.size === 0 && !excludedPrivate ? {} : { exclude: Object.freeze({ source_ids: Object.freeze([...excludedSources]), only_me: excludedPrivate }) };
  const offeredOriginal = (item: { readonly citation: { readonly source_id: string }; readonly visibility: string }) =>
    !excludedSources.has(item.citation.source_id) && !(excludedPrivate && item.visibility === "only_me");
  const stored = new Map<string, Stored>();
  const originalReleases: OriginalContextDeskReleaseV1[] = [];
  /** How many of `originalReleases` a successful check of this desk has covered. */
  let checkedOriginalReleases = 0;
  const recordReleases: PersonRecordSearchBatchReleaseV1[] = [];
  let pointer: PersonRecordSearchReleasePointerV1 | undefined;
  let recordsUnavailableAtStart = false;
  let initialized = false;
  let initializationFailure: unknown;
  let initializationReceipts: Sha256Digest[] = [];
  let latestRecordTruncated = false;
  const readNotices = new Set<string>();
  /** What this call's dated reads could not test, over both halves; reset with the notices by each result. */
  let readUnchecked: EvidenceDeskUncheckedV1 | undefined;

  const save = (item: EvidenceDeskItemV1, release: Omit<Stored, "item">): EvidenceDeskItemV1 => {
    const existing = stored.get(item.id);
    // An inventory item has no text.  Opening that same immutable coordinate
    // must upgrade the item while retaining both releases for revalidation.
    if (existing !== undefined && (existing.item.text !== undefined || item.text === undefined)) return existing.item;
    stored.set(item.id, Object.freeze({ item, ...release }));
    return item;
  };
  const originals = (release: OriginalContextDeskReleaseV1): readonly EvidenceDeskItemV1[] => {
    originalReleases.push(release);
    readUnchecked = mergeUncheckedV1([readUnchecked, release.unchecked]);
    return release.items.filter(offeredOriginal).map((value) => save(Object.freeze({
      id: itemId(sourceCitation(value)), citation: sourceCitation(value), kind: value.kind,
      ...(value.text === undefined ? {} : { text: value.text }), label: value.label,
      visibility: value.visibility, receipt_sha256: release.receipt,
      ...(value.projects === undefined || options.places !== true ? {} : { projects: value.projects }),
      ...(value.ref === undefined ? {} : { ref: value.ref }),
      ...(value.dates === undefined ? {} : { dates: value.dates }),
    }), { original: release }));
  };
  const records = (result: ReturnType<PersonEvidenceDeskRecordsV1["searchBatch"]>, includeText = true): readonly EvidenceDeskItemV1[] => {
    latestRecordTruncated ||= result.truncated === true;
    readUnchecked = mergeUncheckedV1([readUnchecked, result.unchecked]);
    pointer ??= result.release.active_pointer;
    if (pointer.generation_id !== result.release.active_pointer.generation_id || pointer.manifest_sha256 !== result.release.active_pointer.manifest_sha256 || pointer.record_head.position !== result.release.active_pointer.record_head.position || pointer.record_head.record_sha256 !== result.release.active_pointer.record_head.record_sha256) throw new AuthorityOperationError("unavailable", "record evidence snapshot changed");
    recordReleases.push(result.release);
    if (result.desk_items === undefined) throw new AuthorityOperationError("unavailable", "record evidence metadata is unavailable");
    return result.desk_items.filter((value) => !excludedRecords.has(value.record_sha256) && !(excludedPrivate && value.visibility === "approver_only")).map((value) => {
      const citation = recordCitation(value);
      return save(Object.freeze({ id: itemId(citation), citation, kind: value.item_kind as EvidenceDeskKindV1, ...(includeText ? { text: value.text } : {}), label: value.label, list_label: value.list_label, visibility: value.visibility, ...(value.projects === undefined || options.places !== true ? {} : { projects: value.projects }), ...(value.occurred_at === undefined ? {} : { occurred_at: value.occurred_at, date_kind: "occurred" as const }), ...(value.dates === undefined ? {} : { dates: value.dates }), ...(value.attributes === undefined ? {} : { attributes: value.attributes }), receipt_sha256: result.release.record_read_audit_row_sha256, ref: `meeting:${value.record_sha256}` as PersonItemRefV1 }), { record: result.release, record_anchor: { atom_id: value.atom_id, record_sha256: value.record_sha256, record_position: value.record_position, envelope_sha256: value.envelope_sha256, atom_order: value.atom_order, audience_project_count: value.audience_project_count, item_kind: value.item_kind, text: value.text, policy_id: value.policy_id } });
    });
  };
  const searchRecords = (query: string, limit: number | undefined, kinds?: readonly EvidenceDeskKindV1[], dates: EvidenceDateFilterV1 = {}): readonly EvidenceDeskItemV1[] => {
    if (recordsUnavailableAtStart) return [];
    try {
      const recordKinds = recordKindsOf(kinds);
      if (recordKinds !== undefined && recordKinds.length === 0) return [];
      return records(options.records.searchBatch({ ...dates, access_token: options.access_token, query, ...(limit === undefined ? {} : { limit }), desk: true, ...(recordKinds === undefined ? {} : { kinds: recordKinds }), ...recordScope(reads), ...(pointer === undefined ? {} : { expected_pointer: pointer }), ...recordExclusion }));
    } catch (error) {
      if (pointer === undefined && unavailableAtStart(error)) { recordsUnavailableAtStart = true; return []; }
      // Words the records' query rule refuses leave the originals' results standing; research is told why records were not searched.
      if (error instanceof AuthorityOperationError && error.code === "invalid_request") {
        readNotices.add(`Meeting records could not be searched with these words: ${error.message}`);
        return [];
      }
      throw error;
    }
  };
  const initialize = (): string => {
    if (initializationFailure !== undefined) throw initializationFailure;
    // Authorized for the page's own scope on every call: asked on a project page, the asker must still belong to it.
    const original = options.originals.deskAuthorize({ access_token: options.access_token, scope: options.scope });
    if (initialized) return original.checked_at;
    // The empty model-facing desk still needs a fixed record-mode decision.
    // This server-owned probe never enters the pad or a provider prompt.
    try {
      const probe = options.records.initializeDesk({ access_token: options.access_token, ...recordScope(reads) });
      pointer = probe.release.active_pointer;
      recordReleases.push(probe.release);
      initializationReceipts = [probe.release.record_read_audit_row_sha256];
    } catch (error) {
      if (unavailableAtStart(error)) recordsUnavailableAtStart = true;
      else { initializationFailure = error; throw error; }
    }
    initialized = true;
    return original.checked_at;
  };
  const result = (items: readonly EvidenceDeskItemV1[], truncated: boolean, receipts: readonly Sha256Digest[]): PersonEvidenceDeskResultV1 => {
    const all = [...new Set([...initializationReceipts, ...receipts])];
    initializationReceipts = [];
    if (recordsUnavailableAtStart) readNotices.add("Meeting records were unavailable when this request began.");
    const notices = [...readNotices];
    readNotices.clear();
    const unchecked = readUnchecked;
    readUnchecked = undefined;
    // With the record index behind its log, meeting records could not be searched in this request: absence over them is
    // unproven until a retry after the index catches up, so the notice is an availability one.
    return Object.freeze({ items: Object.freeze(items), truncated, receipt_digests: Object.freeze(all), ...(notices.length > 0 ? { notice: notices.join(" "), notice_kind: recordsUnavailableAtStart ? "availability" as const : "informational" as const } : {}), ...(unchecked === undefined ? {} : { unchecked }) });
  };
  /** A record open's result, with whether the anchor's own text was cut (ADR-0041). */
  const opened = (value: PersonEvidenceDeskResultV1, expanded: { readonly anchor_truncated?: boolean }): PersonEvidenceDeskResultV1 =>
    expanded.anchor_truncated === undefined ? value : Object.freeze({ ...value, anchor_truncated: expanded.anchor_truncated });
  const search = async (input: EvidenceDeskSearchInputV1): Promise<PersonEvidenceDeskResultV1> => {
    input.signal?.throwIfAborted();
    initialize();
    // A named limit is research's page, any size; with none, every match from each half.
    const limit = input.limit;
    if (input.query === undefined) {
      latestRecordTruncated = false;
      const sourceKinds = sourceKindsOf(input.kinds);
      const released = options.originals.deskSearch({ ...evidenceDateFilterV1(input), ...(input.source === "meeting" || input.source === "document" ? { source: input.source } : {}),
        access_token: options.access_token,
        scope: reads,
        ...(limit === undefined ? {} : { limit }),
        ...(sourceKinds === undefined ? {} : { kinds: sourceKinds }),
        ...originalExclusion,
      });
      const beforeRecords = recordReleases.length;
      const recordKinds = recordKindsOf(input.kinds);
      const recordInventory = recordsUnavailableAtStart || input.source === "document" ? [] : records(options.records.listDeskBatch({ ...evidenceDateFilterV1(input), access_token: options.access_token, ...(limit === undefined ? {} : { limit }), ...(recordKinds === undefined ? {} : { kinds: recordKinds }), ...recordScope(reads), ...(pointer === undefined ? {} : { expected_pointer: pointer }), ...recordExclusion }), false);
      const items = balanced(originals(released), recordInventory).filter((item) => input.kinds === undefined || input.kinds.includes(item.kind));
      return result(items.slice(0, limit), released.truncated || latestRecordTruncated || (limit !== undefined && items.length > limit), [released.receipt, ...recordReleases.slice(beforeRecords).map((entry) => entry.record_read_audit_row_sha256)]);
    }
    latestRecordTruncated = false;
    const sourceKinds = sourceKindsOf(input.kinds);
    const released = options.originals.deskSearch({ ...evidenceDateFilterV1(input), ...(input.source === "meeting" || input.source === "document" ? { source: input.source } : {}), access_token: options.access_token, scope: reads, query: input.query, ...(limit === undefined ? {} : { limit }), ...(sourceKinds === undefined ? {} : { kinds: sourceKinds }), ...originalExclusion });
    const beforeRecords = recordReleases.length;
    const echoItems = [originals(released), input.source === "document" ? [] : searchRecords(input.query, limit, input.kinds, evidenceDateFilterV1(input))].map((list) => list.filter((item) => input.kinds === undefined || input.kinds.includes(item.kind)));
    const items = balanced(echoItems[0]!, echoItems[1]!);
    return result(items.slice(0, limit), released.truncated || latestRecordTruncated || (limit !== undefined && items.length > limit), [released.receipt, ...recordReleases.slice(beforeRecords).map((entry) => entry.record_read_audit_row_sha256)]);
  };
  const list = async (input: EvidenceDeskListInputV1): Promise<PersonEvidenceDeskResultV1> => {
    // Each source takes the dates its capabilities declare (research tool contract v1).
    validateEvidenceDateFilterV1(input, input.source === "meeting" ? PERSON_MEETING_DATE_FIELDS_V1 : input.source === "document" ? PERSON_DOCUMENT_DATE_FIELDS_V1 : undefined);
    input.signal?.throwIfAborted();
    initialize();
    const { limit } = input;
    const kinds = input.kinds ?? (input.source === 'meeting' ? LOCAL_SOURCE_KINDS_V1.meeting : LOCAL_SOURCE_KINDS_V1.document);
    const page = await search({ ...evidenceDateFilterV1(input), source: input.source, kinds, ...(limit === undefined ? {} : { limit }), ...(input.signal === undefined ? {} : { signal: input.signal }) });
    // The inventory reads one row past its limit and says truncated when more exist, so its end is confirmed (ADR-0041).
    return Object.freeze({ ...page, page_full: false });
  };
  const open = async (input: EvidenceDeskOpenInputV1): Promise<PersonEvidenceDeskResultV1> => {
    input.signal?.throwIfAborted();
    initialize();
    const value = stored.get(input.item);
    if (value === undefined) throw new AuthorityOperationError("not_found", "evidence item is not available");
    if (value.item.citation.kind === "source_revision") {
      const release = options.originals.deskOpen({ access_token: options.access_token, scope: reads, citation: value.item.citation, ...(input.neighbours === undefined ? {} : { neighbours: input.neighbours }) });
      return result(originals(release), release.truncated, [release.receipt]);
    }
    if (value.record === undefined || value.record_anchor === undefined) throw new AuthorityOperationError("unavailable", "record evidence open is unavailable");
    const expanded = options.records.openDeskBatch({ access_token: options.access_token, release: value.record, anchor: value.record_anchor });
    latestRecordTruncated = false;
    return opened(result(records(expanded), expanded.truncated === true, [expanded.release.record_read_audit_row_sha256]), expanded);
  };
  const openCitation = async (input: { readonly citation: PersonAnswerCitationV3; readonly neighbours?: number; readonly signal?: AbortSignal }): Promise<PersonEvidenceDeskResultV1> => {
    input.signal?.throwIfAborted();
    initialize();
    // An excluded record or source is not read at all, as if it did not exist.
    if (input.citation.kind === "approved_record" ? excludedRecords.has(input.citation.record_sha256) : excludedSources.has(input.citation.source_id)) {
      throw new AuthorityOperationError("not_found", "evidence item is not available");
    }
    if (input.citation.kind === "approved_record") {
      const expanded = options.records.openDeskCitation({ access_token: options.access_token, atom_id: input.citation.atom_id, record_sha256: input.citation.record_sha256, policy_id: input.citation.policy_id, ...recordScope(reads) });
      latestRecordTruncated = false;
      return opened(result(records(expanded), expanded.truncated === true, [expanded.release.record_read_audit_row_sha256]), expanded);
    }
    const release = options.originals.deskOpen({ access_token: options.access_token, scope: reads, citation: input.citation, ...(input.neighbours === undefined ? {} : { neighbours: input.neighbours }) });
    return result(originals(release), release.truncated, [release.receipt]);
  };
  const revalidate = async (input: EvidenceDeskRevalidateInputV1) => {
    input.signal?.throwIfAborted();
    let checkedAt: string | undefined = initialize();
    // An incremental check (ADR-0038) re-reads the items of original releases
    // made since this desk's last successful check; earlier ones keep only
    // their session, scope and grant pins. Record releases re-read no
    // items either way, so each one's session, grant and snapshot pin runs on
    // every check. The check is synchronous: no release can land during it.
    const incremental = input.mode === "incremental";
    originalReleases.forEach((release, index) => {
      checkedAt = options.originals.revalidateDeskRelease({ access_token: options.access_token, release, ...(incremental && index < checkedOriginalReleases ? { items_checked: true as const } : {}) }).checked_at;
    });
    for (const release of recordReleases) checkedAt = options.records.revalidateBatchRelease({ access_token: options.access_token, release }).checked_at;
    checkedOriginalReleases = originalReleases.length;
    return Object.freeze({ checked_at: checkedAt });
  };
  return Object.freeze({
    scope: publicScope(options.scope),
    ...(options.reach === undefined ? {} : { reach: options.reach }),
    search: (input: EvidenceDeskSearchInputV1) => observedDeskCall("evidence_search", () => search(input)),
    open: (input: EvidenceDeskOpenInputV1) => observedDeskCall("evidence_open", () => open(input)),
    list: (input: EvidenceDeskListInputV1) => observedDeskCall("evidence_list", () => list(input)),
    openCitation: (input: Parameters<typeof openCitation>[0]) => observedDeskCall("evidence_open", () => openCitation(input)),
    revalidate: (input: EvidenceDeskRevalidateInputV1) => observeCoreRuntimeV1("evidence_revalidate", () => revalidate(input)),
  });
}
