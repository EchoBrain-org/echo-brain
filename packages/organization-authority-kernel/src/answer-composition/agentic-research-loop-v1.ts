import { parseAgenticDriverFinishV1, type AgenticResearchDriverV1 } from './agentic-research-driver-v1.js';
import { calendarDateV1, EVIDENCE_ANY_DATE_V1, evidenceDateFilterV1, matchedEvidenceDatesV1, validateEvidenceDateFilterV1, type EvidenceDateFilterV1, type EvidenceDateFieldV1, type EvidenceDateSelectionV1 } from "../shared/temporal-query-v1.js";
import { askQuestionCompletionProblemsV1, askResearchCompletionProblemsV1, type AskResearchListV1, type AskResearchObservationV1 } from './agentic-ask-research-state-v1.js';
import { canonicalSha256, sha256Digest, type Sha256Digest } from "@echo-brain/federation-protocol";
import { isPersonAnswerLabelV1, PERSON_ANSWER_RESPONSE_MAX_BYTES_V4, PERSON_EVIDENCE_TEXT_MAX_BYTES_V1, type PersonAnswerEvidenceCitationV8, type PersonAnswerResponseV8 } from "@echo-brain/organization-api";
import {
  evidenceDeskSourceV2,
  type EvidenceDeskItemV2,
  type EvidenceDeskKindV2,
  type EvidenceDeskListInputV2,
  type EvidenceDeskPortV2,
  type EvidenceDeskResultV2,
  type EvidenceDeskSourceV2,
  type EvidenceDeskUncheckedV1,
  type EvidenceSourceCapabilitiesV1,
} from "../shared/evidence-desk-v2.js";
import { followUpOwnerMatchesV1 } from "../shared/follow-up-evidence-v1.js";
import {
  AGENTIC_ASK_LIST_PAGE_ROWS_V1,
  AgenticAskOutputErrorV1,
  cleanId,
  cleanLine,
  createStepSchema,
  normalizeQuery,
  queryRefusal,
  parseStep,
  partQuestion,
  type NeedStatus,
  type Step,
  type StepAction,
  type StepArgs,
  type StepNeed,
  type StepPart,
  type StepSource,
} from "./agentic-ask-v1-model-protocol.js";
import { fillAgenticTaskV1, type AgenticBriefV1 } from "./agentic-brief-v1.js";
import { agenticClarifyResponseV1, OPENABLE_ASK_CITATION_KINDS_V1 } from './agentic-follow-up-resolver-v1.js';
import { agenticEvidenceLabelV1, describeAgenticEvidenceItemV1, type AgenticEvidenceBundleItemV1, type AgenticEvidenceBundleV1 } from "./agentic-evidence-bundle-v1.js";
import {
  agenticListCompleteV1,
  agenticListEndUnverifiedV1,
  agenticListIdV1,
  agenticListMembershipV1,
  type AgenticListEvidenceV1,
  type AgenticListFilterApplicationV1,
  type AgenticListFilterFieldV1,
  type AgenticListFilterV1,
  type AgenticListIdV1,
} from "./agentic-list-evidence-v1.js";
import type { AgenticResearchProgressReporterV1 } from "./agentic-ask-progress-recorder-v1.js";
import {
  AgenticModelStalledErrorV1,
  isAbort,
  object,
  raceAbort,
  type AgenticAskModelRoleV1,
  type AgenticModelCallV1,
  type AgenticModelGateV1,
  type CreateAgenticModelGateV1Options,
} from "./agentic-model-gate-v1.js";
import type {
  AgenticResearchActionV1,
  AgenticResearchGoalV1,
  AgenticResearchNeedKindV1,
  AgenticResearchPartV1,
  AgenticResearchRoundV1,
  AskIntentsV1,
} from "./agentic-research-v1.js";
import { AuthorityOperationError } from "../domain/errors.js";
import { observeCoreModelCorrectionV1, observeCoreRuntimeDiagnosticV1, withCoreRuntimeDiagnosticToolV1 } from '../shared/core-runtime-observation-v1.js';
import { coreRuntimeDiagnosticErrorKindV1 } from '../shared/core-runtime-diagnostics-v1.js';
import { observeAgenticLifecycleV1 } from './agentic-diagnostics-v1.js';

const LIST_PAGE = AGENTIC_ASK_LIST_PAGE_ROWS_V1;
const LIST_FETCH = AGENTIC_ASK_LIST_PAGE_ROWS_V1;
const PREVIEW_CHARS = 240;
const PASSAGE_BYTES = PERSON_EVIDENCE_TEXT_MAX_BYTES_V1;
const OPEN_NEIGHBOURS = 2;
/** Inline tool-result target for the Claude Agent SDK. */
const DRIVEN_RESULT_CHARS = 45_000;
/** Kept low so a brief of many items never trips a provider's rate limit. */
const STARTING_READS_AT_ONCE = 4;
const LIST_UNAVAILABLE = "list is unavailable in this run; use search and open";

const LEFT_OUT_NOTE = "These evidence entries were read but did not fit this step's prompt, which is held to the model's context window. They are not shown above. Open one by its id to read it.";

export interface AgenticResearchSourceV1 {
  readonly source_id: string;
  readonly selector: string;
  readonly kinds: readonly EvidenceDeskKindV2[];
  readonly description: string;
  readonly metadata_only_list?: boolean;
  readonly tool_id?: string;
  readonly capabilities?: EvidenceSourceCapabilitiesV1;
}

/** Model-facing: never add the desk id or kinds. */
export type AgenticResearchCatalogEntryV1 = {
  readonly description: string;
  readonly metadata_only_list?: boolean;
  readonly tool_id?: string;
  readonly capabilities?: EvidenceSourceCapabilitiesV1;
  readonly source: StepSource;
};

export interface AgenticResearchCatalogV1 {
  readonly entries: readonly AgenticResearchCatalogEntryV1[];
  readonly by_id: ReadonlyMap<string, AgenticResearchSourceV1>;
  readonly resolve: (value: string | undefined) => string | undefined;
}

interface CreateAgenticResearchLoopV1Options {
  readonly driver?: AgenticResearchDriverV1;
  readonly clarification_question?: string;
  readonly document_question?: string;
  readonly desk: EvidenceDeskPortV2;
  readonly brief: AgenticBriefV1;
  readonly prompt: string;
  readonly prompt_budget: number;
  readonly step_span: AgenticModelCallV1["span"];
  readonly context: { readonly asked_by?: string; readonly today: string; readonly now?: string; readonly time_zone?: string; readonly time_reference?: string };
  readonly scope: string;
  readonly catalog: AgenticResearchCatalogV1;
  readonly now: () => number;
  readonly silence_ms: number;
  readonly signal: AbortSignal;
  readonly assert_live: () => void;
  readonly observed: () => { readonly checked_at: string | null; readonly model_ms: number; readonly desk_ms: number };
  readonly report?: AgenticResearchProgressReporterV1;
  readonly wall_now?: () => number;
}

export interface AgenticResearchProgressV1 {
  readonly receipts: readonly Sha256Digest[];
  readonly rounds: number;
  readonly fallbacks: number;
  readonly searches: number;
  readonly search_hits: number;
  readonly retrieved_tickets: number;
  readonly refused_reads: number;
  readonly repeated_refusals: number;
  readonly unchecked_items: number;
  readonly sources_looked_at: number;
  readonly most_reads_in_a_step: number;
}

export interface AgenticResearchLoopV1 {
  readonly gate_hooks: Pick<CreateAgenticModelGateV1Options, "before_call">;
  progress(): AgenticResearchProgressV1;
  readonly clarification?: PersonAnswerResponseV8;
  openStarting(starting: AgenticBriefV1['starting']): Promise<readonly (string | null)[]>;
  run(gate: AgenticModelGateV1, resolved?: Pick<AgenticBriefV1, 'goal' | 'starting'>): Promise<Omit<AgenticEvidenceBundleV1, "trigger">>;
}

type Entry = {
  readonly short: string;
  item: EvidenceDeskItemV2;
  full: boolean;
  opened: boolean;
  preloaded?: boolean;
  direct?: boolean;
  touched: number;
  query?: string;
  shown?: boolean;
  matched?: readonly EvidenceDateFieldV1[];
};
type ToolResult = Readonly<Record<string, unknown>>;
type OrderedAdmission = (apply: () => ToolResult) => Promise<ToolResult>;
type NeedState = { readonly id: string; readonly need: string; kind?: AgenticResearchNeedKindV1; status: NeedStatus; evidence: readonly string[]; readonly observations_before: number };
type PartState = { readonly question: string; notes: string; readonly needs: NeedState[] };
type FilterApplication = Partial<Record<AgenticListFilterFieldV1, AgenticListFilterApplicationV1>>;
type ListState = {
  args: StepArgs; readonly source: EvidenceDeskSourceV2; readonly unfiltered: boolean; items: EvidenceDeskItemV2[]; cursor: string | undefined; fetched: boolean;
  paged: number;
  truncated: boolean; available: boolean; note?: string;
  id?: AgenticListIdV1;
  readonly members: Entry[];
  readonly filter: AgenticListFilterV1;
  readonly filter_applied: FilterApplication;
  readonly filter_notes: string[];
  unverified_end: boolean;
  read_at?: string;
  unchecked?: EvidenceDeskUncheckedV1 & { readonly any_of?: readonly ("owner" | "status")[] };
  linked?: Map<string, EvidenceDeskItemV2>;
};
function inventoryMore(state: ListState): boolean { return state.paged < state.items.length || state.cursor !== undefined; }
/** Leaves out the version and text hash, which can differ between two releases of one object. */
function citationIdentity(value: unknown): string {
  const citation = object(value) ?? {};
  const pick = ["kind", "tool_id", "atom_id", "item_id", "ticket_id", "page_id", "document_id", "upload_id"].filter(key => typeof citation[key] === "string");
  return JSON.stringify(pick.map(key => [key, citation[key]]));
}
function toolRefusal(error: unknown): string | null {
  const value = object(error);
  if (value?.name !== "AuthorityOperationError") return null;
  if (value.code === "not_found") return "that item is not available";
  if (value.code === "invalid_request") return typeof value.message === "string" && value.message.length > 0 ? value.message : "that request is not valid";
  return null;
}
function unreadableRefusal(error: unknown): boolean {
  const value = object(error);
  return value?.name === "AuthorityOperationError" && (value.code === "not_found" || value.code === "unauthorized");
}
function temporaryRefusal(error: unknown): boolean {
  const value = object(error);
  return value?.name === "AuthorityOperationError" && (value.code === "unavailable" || value.code === "rate_limited" || value.code === "quota_exceeded");
}
function bytes(value: string | undefined): number { return value === undefined ? 0 : Buffer.byteLength(value, "utf8"); }
function preview(text: string): string { return cleanLine(text, PREVIEW_CHARS); }
const PREVIEW_LEAD_CHARS = 60;
function queryPreview(text: string, query: string | undefined): string {
  const head = preview(text);
  if (query === undefined) return head;
  const line = cleanLine(text, Number.MAX_SAFE_INTEGER);
  // Terms are letters and digits only, so they need no escaping.
  const terms = [...new Set(query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(term => [...term].length >= 3))];
  const hits: { readonly at: number; readonly term: number }[] = [];
  terms.forEach((term, index) => {
    for (const match of line.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])${term}`, "giu"))) hits.push({ at: match.index, term: index });
  });
  const width = PREVIEW_CHARS - 1;
  const matched = (start: number) => new Set(hits.filter(hit => hit.at >= start && hit.at < start + width).map(hit => hit.term)).size;
  let best = { start: 0, first: 0, count: matched(0) };
  for (const hit of [...hits].sort((left, right) => left.at - right.at)) {
    const start = Math.max(0, hit.at - PREVIEW_LEAD_CHARS);
    const count = matched(start);
    if (count > best.count) best = { start, first: hit.at, count };
  }
  if (best.start === 0) return head;
  const space = line.indexOf(" ", best.start);
  const start = line[best.start - 1] === " " ? best.start : space >= 0 && space < best.first ? space + 1 : best.first;
  return cleanLine(`…${line.slice(start)}`, PREVIEW_CHARS);
}
function needKey(value: string): string { return value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim(); }

const MEETING_KINDS: Readonly<Record<string, EvidenceDeskKindV2>> = Object.freeze({
  decision: "decision", decisions: "decision", action: "action", actions: "action", task: "action", tasks: "action", rationale: "rationale", rationales: "rationale", reason: "rationale",
});
function statusGroup(value: string): "open" | "done" | null {
  const normalized = value.trim().toLowerCase().replace(/[\s_-]+/gu, " ");
  if (["done", "complete", "completed", "closed", "finished", "resolved"].includes(normalized)) return "done";
  if (["open", "pending", "todo", "to do", "in progress", "active", "not started", "blocked"].includes(normalized)) return "open";
  return null;
}
function isoDay(value: Date): string { return value.toISOString().slice(0, 10); }
function listDate(value: string, today: string): string | null {
  const text = value.trim().toLowerCase();
  if (/^\d{4}-\d{2}-\d{2}$/u.test(text)) { try { return calendarDateV1(text); } catch { return null; } }
  const relative = /^(\d{1,3})\s*(d|day|days|w|wk|week|weeks|m|mo|month|months)$/u.exec(text);
  if (relative === null) return null;
  const amount = Number(relative[1]);
  const unit = relative[2]!.startsWith("w") ? 7 : relative[2]!.startsWith("m") ? 30 : 1;
  const base = new Date(`${today}T00:00:00Z`);
  base.setUTCDate(base.getUTCDate() - amount * unit);
  return isoDay(base);
}
type ListArgs = EvidenceDateFilterV1 & {
  readonly source: EvidenceDeskSourceV2; readonly kinds?: readonly EvidenceDeskKindV2[]; readonly status?: "open" | "done" | "active" | "archived"; readonly owner?: string;
  readonly role?: "lead" | "member"; readonly since?: string; readonly until?: string; readonly limit?: number;
  readonly notes: readonly string[]; readonly applied: FilterApplication;
};
type ReadRefusal = { readonly refused: { readonly field: AgenticListFilterFieldV1; readonly reason: string; readonly supports: Readonly<Record<string, unknown>> } };
function linksUnion(left: EvidenceDeskItemV2["links"], right: EvidenceDeskItemV2["links"]): EvidenceDeskItemV2["links"] {
  if (left === undefined || right === undefined) return left ?? right;
  const union: Record<string, readonly string[]> = { ...left };
  for (const [name, ids] of Object.entries(right)) union[name] = Object.freeze([...new Set([...(union[name] ?? []), ...ids])]);
  return Object.freeze(union);
}
function supportsOf(capabilities: EvidenceSourceCapabilitiesV1): Readonly<Record<string, unknown>> {
  return Object.freeze({ filters: capabilities.filters, dates: Object.keys(capabilities.dates), any_date: capabilities.any_date });
}
function readRefusal(source: AgenticResearchSourceV1, capabilities: EvidenceSourceCapabilitiesV1, field: AgenticListFilterFieldV1, reason: string): ReadRefusal {
  return { refused: Object.freeze({ field, reason: `${source.selector}: ${reason}`, supports: supportsOf(capabilities) }) };
}
function dateRefusal(source: AgenticResearchSourceV1, capabilities: EvidenceSourceCapabilitiesV1, askedField: string | undefined, args: StepArgs): ReadRefusal | undefined {
  const declared = Object.keys(capabilities.dates);
  const none = "it records no dates to filter by";
  if (askedField !== undefined) return declared.includes(askedField) ? undefined : readRefusal(source, capabilities, "date_field", declared.length === 0 ? none : `date_field must be ${declared.join(", ")}`);
  return (args.since !== undefined || args.until !== undefined) && declared.length === 0 ? readRefusal(source, capabilities, args.since !== undefined ? "since" : "until", none) : undefined;
}
function refusedResult(tool: "search" | "list", args: StepArgs, { refused: { field, reason, supports } }: ReadRefusal): ToolResult {
  return { tool, args, refused: true, filters: { [field]: "refused" }, supports, note: `refused: ${reason}` };
}
function listKey({ notes: _notes, applied: _applied, limit: _limit, status, owner, ...request }: ListArgs): string {
  return JSON.stringify({ ...request, status: status ?? null, owner: owner?.toLowerCase() ?? null });
}
function normalizeListArgs(raw: StepArgs, today: string, sources: ReadonlyMap<string, AgenticResearchSourceV1>, readSource: (value: string | undefined) => string | undefined, ask = false): ListArgs | ReadRefusal | { readonly error: string } {
  const source = readSource(raw.source);
  if (source === undefined) return { error: `source must be ${[...sources.values()].map(value => value.selector).join(", ")}` };
  const descriptor = sources.get(source)!;
  if (ask && descriptor.capabilities !== undefined) return normalizeAskListArgs(raw, today, descriptor, descriptor.capabilities);
  const notes: string[] = [];
  const applied: FilterApplication = {};
  let kinds: EvidenceDeskKindV2[] | undefined;
  if (raw.kind !== undefined) {
    const kind = MEETING_KINDS[raw.kind.trim().toLowerCase()];
    if (source !== "meeting") { notes.push("kind applies to meetings only; ignored"); applied.kind = "ignored"; }
    else if (kind === undefined) return { error: "kind must be \"decision\", \"action\" or \"rationale\"" };
    else { kinds = [kind]; applied.kind = "applied"; }
  }
  let status: "open" | "done" | undefined;
  if (raw.status !== undefined) {
    const group = statusGroup(raw.status);
    if (source !== "meeting") { notes.push("status applies to meeting actions only; ignored"); applied.status = "ignored"; }
    else if (group === null) return { error: "status must be \"open\" or \"done\"" };
    else { status = group; applied.status = "applied"; kinds ??= ["action"]; }
  }
  let owner: string | undefined;
  if (raw.owner !== undefined) {
    const name = raw.owner.trim().replace(/^@/u, "").trim();
    if (source !== "meeting") { notes.push("owner applies to meeting actions only; ignored"); applied.owner = "ignored"; }
    else if (name.length === 0 || name.length > 80) return { error: "owner must be a person's name such as \"Dana\"" };
    else { owner = name; applied.owner = "applied"; kinds ??= ["action"]; }
  }
  if (raw.channel !== undefined) { notes.push("channel is unsupported by this source; ignored"); applied.channel = "ignored"; }
  const since = raw.since === undefined ? undefined : listDate(raw.since, today);
  const until = raw.until === undefined ? undefined : listDate(raw.until, today);
  if ((raw.since !== undefined && since === null) || (raw.until !== undefined && until === null)) return { error: "since and until take a date like 2026-09-21 or an age like 7d or 2w" };
  try { validateEvidenceDateFilterV1({ since: since ?? undefined, until: until ?? undefined, date_field: raw.date_field as EvidenceDateFieldV1 | undefined }); }
  catch (error) { return { error: error instanceof Error ? error.message : 'Invalid date filter' }; }
  if (since !== undefined && since !== null) applied.since = "applied";
  if (until !== undefined && until !== null) applied.until = "applied";
  if (raw.date_field !== undefined) applied.date_field = "applied";
  return {
    source, notes, applied, ...(raw.date_field === undefined ? {} : { date_field: raw.date_field as EvidenceDateFieldV1 }),
    ...(kinds === undefined ? {} : { kinds }), ...(status === undefined ? {} : { status }), ...(owner === undefined ? {} : { owner }),
    ...(since === undefined || since === null ? {} : { since }), ...(until === undefined || until === null ? {} : { until }),
  };
}

function normalizeAskListArgs(raw: StepArgs, today: string, descriptor: AgenticResearchSourceV1, capabilities: EvidenceSourceCapabilitiesV1): ListArgs | ReadRefusal | { readonly error: string } {
  const notes: string[] = [];
  const applied: FilterApplication = {};
  const ignore = (field: AgenticListFilterFieldV1) => { notes.push(`${descriptor.selector} takes no ${field}; ignored`); applied[field] = "ignored"; };
  const listed = (field: "kind" | "status" | "role", value: string | undefined, join: string): string | ReadRefusal | undefined => {
    if (value === undefined) return undefined;
    const allowed = capabilities.filters[field];
    if (allowed === undefined) { ignore(field); return undefined; }
    if (!Array.isArray(allowed) || !allowed.includes(value)) return readRefusal(descriptor, capabilities, field, `${field} must be ${Array.isArray(allowed) ? allowed.join(join) : `a ${field} it lists`}`);
    applied[field] = "applied";
    return value;
  };
  const meeting = descriptor.source_id === "meeting";
  const kind = listed("kind", raw.kind === undefined ? undefined : MEETING_KINDS[raw.kind.trim().toLowerCase()] ?? raw.kind.trim().toLowerCase(), ", ");
  if (typeof kind === "object") return kind;
  let kinds: EvidenceDeskKindV2[] | undefined = kind === undefined ? undefined : [kind as EvidenceDeskKindV2];
  const literal = raw.status?.trim().toLowerCase();
  const statuses = capabilities.filters.status;
  const status = listed("status", literal === undefined || (Array.isArray(statuses) && statuses.includes(literal)) ? literal : statusGroup(literal) ?? literal, " or ");
  if (typeof status === "object") return status;
  if (status !== undefined && meeting) kinds ??= ["action"];
  let owner: string | undefined;
  if (raw.owner !== undefined) {
    const name = raw.owner.trim().replace(/^@/u, "").trim();
    if (capabilities.filters.owner === undefined) ignore("owner");
    else if (name.length === 0 || name.length > 80) return { error: "owner must be a person's name such as \"Dana\"" };
    else { owner = name; applied.owner = "applied"; if (meeting) kinds ??= ["action"]; }
  }
  const role = listed("role", raw.role?.trim().toLowerCase(), " or ");
  if (typeof role === "object") return role;
  if (raw.channel !== undefined) ignore("channel");
  const since = raw.since === undefined ? undefined : listDate(raw.since, today);
  const until = raw.until === undefined ? undefined : listDate(raw.until, today);
  if ((raw.since !== undefined && since === null) || (raw.until !== undefined && until === null)) return { error: "since and until take a date like 2026-09-21" };
  try { validateEvidenceDateFilterV1({ since: since ?? undefined, until: until ?? undefined }); }
  catch (error) { return { error: error instanceof Error ? error.message : 'Invalid date filter' }; }
  const askedField = raw.date_field === EVIDENCE_ANY_DATE_V1 && capabilities.any_date ? undefined : raw.date_field;
  const refusedDate = dateRefusal(descriptor, capabilities, askedField, raw);
  if (refusedDate !== undefined) return refusedDate;
  const dateField: EvidenceDateSelectionV1 | undefined = askedField !== undefined ? askedField as EvidenceDateFieldV1 : (since != null || until != null) && capabilities.any_date ? EVIDENCE_ANY_DATE_V1 : undefined;
  let limit: number | undefined;
  if (raw.limit !== undefined) {
    limit = Number(raw.limit);
    if (!Number.isSafeInteger(limit) || limit < 1) return { error: "limit must be a whole number of 1 or more" };
  }
  if (since != null) applied.since = "applied";
  if (until != null) applied.until = "applied";
  if (askedField !== undefined) applied.date_field = "applied";
  return {
    source: descriptor.source_id, notes, applied, ...(dateField === undefined ? {} : { date_field: dateField }),
    ...(kinds === undefined ? {} : { kinds }), ...(status === undefined ? {} : { status: status as ListArgs["status"] }), ...(owner === undefined ? {} : { owner }),
    ...(role === undefined ? {} : { role: role as ListArgs["role"] }), ...(since === undefined || since === null ? {} : { since }),
    ...(until === undefined || until === null ? {} : { until }), ...(limit === undefined ? {} : { limit }),
  };
}

export function createAgenticResearchLoopV1(options: CreateAgenticResearchLoopV1Options): AgenticResearchLoopV1 {
  const { desk, brief, context, scope, now, assert_live: assertLive, signal: activeSignal, report } = options;
  const { prompt: researchPrompt, prompt_budget: researchBudget } = options;
  const { by_id: sourcesById, resolve: readSource } = options.catalog;
  const listAvailable = brief.options.list !== false;
  const startingOnly = brief.options.starting_only === true;
  const ask = brief.goal.kind === "question";
  const askedCatalog = ask ? options.catalog.entries : options.catalog.entries.map(({ capabilities, ...entry }) => {
    const dates = entry.tool_id === undefined || capabilities === undefined ? [] : Object.keys(capabilities.dates);
    return Object.freeze(dates.length === 0 ? entry : { ...entry, description: `${entry.description} Date filters support date_field ${dates.length === 1 ? dates[0] : `${dates.slice(0, -1).join(', ')} or ${dates.at(-1)}`}.` });
  });
  const sourceCatalog: readonly AgenticResearchCatalogEntryV1[] = startingOnly ? [] : listAvailable ? Object.freeze(askedCatalog)
    : Object.freeze(askedCatalog.map(({ metadata_only_list: _metadata, ...entry }) => Object.freeze(entry)));
  const wallNow = options.wall_now ?? Date.now;
  const stepCall: AgenticModelCallV1 = Object.freeze({ role: "step", span: options.step_span });
  const requestDay = context.today;
  let fallbacks = 0; let steps = 0; let searchHits = 0;
  let refusedReadsCount = 0; let repeatedRefusals = 0; let uncheckedItems = 0; let mostReadsInAStep = 0;
  const sourcesLookedAt = new Set<string>();
  const refusedReads = new Map<string, ToolResult>();
  const receipts: Sha256Digest[] = [];
  const notice = new Set<string>();
  let availabilityFailures = 0;
  const entries = new Map<string, Entry>();
  const retrievedTickets = new Set<string>();
  const byShort = new Map<string, string>();
  const searchesRun: (EvidenceDateFilterV1 & { readonly query: string; readonly source?: EvidenceDeskSourceV2 })[] = [];
  const noticedSearches = new Set<string>();
  const searchedSources = new Set<EvidenceDeskSourceV2 | null>();
  const researchObservations: AskResearchObservationV1[] = [];
  const readCoverage: { tool: 'search' | 'open' | 'list'; source: string; returned_items: number; truncated: boolean; notice: boolean; unavailable: boolean }[] = [];
  const cover = (tool: 'search' | 'open' | 'list', source: string | undefined, result?: EvidenceDeskResultV2) => {
    readCoverage.push({ tool, source: source === undefined ? 'available_sources' : sourcesById.get(source)?.selector ?? source,
      returned_items: result?.items.length ?? 0, truncated: result?.truncated ?? false, notice: result?.notice !== undefined, unavailable: result === undefined });
  };
  const exhaustivelyEmptySources = new Set<EvidenceDeskSourceV2>();
  let retrievalProgress = 0;
  let evidenceNovelty = 0;
  const completedReads = new WeakSet<ToolResult>();
  const completed = (value: ToolResult, finished: boolean): ToolResult => { if (finished) completedReads.add(value); return value; };
  let listNovelty = 0;
  const everListed = new Set<Entry>();
  let listsRead = 0;
  const lists = new Map<string, ListState>();
  const limitedOpens = new Set<string>();
  const anchorsRead = new Set<string>();
  let touch = 0;

  const observe = (result: EvidenceDeskResultV2) => {
    if (result.notice !== undefined) notice.add(result.notice);
    if (result.notice_kind === "availability") availabilityFailures += 1;
    for (const item of result.items) if (item.citation.kind === "ticket") retrievedTickets.add(item.id);
    // The audit must bind every released item, even one that never reaches a prompt.
    for (const item of [...result.items, ...(result.linked ?? [])]) if (!receipts.includes(item.receipt_sha256)) receipts.push(item.receipt_sha256);
    for (const receipt of result.receipt_digests) if (!receipts.includes(receipt)) receipts.push(receipt);
  };
  const register = (item: EvidenceDeskItemV2): Entry => {
    const existing = entries.get(item.id);
    touch += 1;
    if (existing !== undefined) {
      // An item released beside another's row carries no links, so the links of every copy are kept.
      const links = linksUnion(existing.item.links, item.links);
      if (item.text !== undefined && existing.item.text === undefined) { existing.item = item; evidenceNovelty += 1; }
      if (links !== undefined) existing.item = Object.freeze({ ...existing.item, links });
      existing.touched = touch;
      return existing;
    }
    const short = `E${entries.size + 1}`;
    const entry: Entry = { short, item, full: false, opened: false, touched: touch };
    if (item.text !== undefined) evidenceNovelty += 1;
    entries.set(item.id, entry); byShort.set(short, item.id);
    return entry;
  };
  const entryOf = (short: string): Entry | undefined => {
    const id = cleanId(short);
    const deskId = id === null ? undefined : byShort.get(id);
    return deskId === undefined ? undefined : entries.get(deskId);
  };
  const selectorOf = (item: EvidenceDeskItemV2): string => item.source_id === undefined ? evidenceDeskSourceV2(item) : sourcesById.get(item.source_id)?.selector ?? item.source_id;
  const linksOf = (item: EvidenceDeskItemV2): Readonly<Record<string, readonly string[]>> | undefined => {
    if (item.links === undefined) return undefined;
    const view: Record<string, readonly string[]> = {};
    for (const [name, ids] of Object.entries(item.links)) {
      const shorts = [...new Set(ids.map(id => entries.get(id)?.short).filter((short): short is string => short !== undefined))];
      if (shorts.length > 0) view[name] = shorts;
    }
    return Object.keys(view).length === 0 ? undefined : view;
  };
  // Never a URL: a provider's host and coordinates stay out of every prompt.
  const describe = (entry: Entry): Record<string, unknown> => {
    const base = describeAgenticEvidenceItemV1({ short: entry.short, source: selectorOf(entry.item), item: entry.item }, ask ? context.time_zone ?? 'UTC' : undefined);
    if (!ask) return base;
    const links = linksOf(entry.item);
    return { ...base, ...(links === undefined ? {} : { links }), ...(entry.matched === undefined || entry.matched.length === 0 ? {} : { matched: entry.matched }) };
  };
  const registerLinked = (result: EvidenceDeskResultV2): Entry[] => (result.linked ?? []).map(item => {
    if (!receipts.includes(item.receipt_sha256)) receipts.push(item.receipt_sha256);
    return register(item);
  });
  const markMatched = (entry: Entry, filter: EvidenceDateFilterV1) => {
    if (!ask || (filter.since === undefined && filter.until === undefined)) return;
    const matched = matchedEvidenceDatesV1(entry.item.dates, filter);
    if (matched.length > 0) entry.matched = matched; else delete entry.matched;
  };
  const releasedView = (result: EvidenceDeskResultV2): Record<string, unknown> => ({
    released_items: result.items.map(item => {
      const { id: _id, ...metadata } = describeAgenticEvidenceItemV1({ short: '', source: selectorOf(item), item }, ask ? context.time_zone ?? 'UTC' : undefined);
      return { ...metadata, citation: item.citation, ...(item.text === undefined ? {} : { text: item.text }) };
    }),
    truncated: result.truncated, ...(result.notice === undefined ? {} : { notice: result.notice }),
  });

  const sourceOf = (args: StepArgs): string | undefined => {
    const source = readSource(args.source);
    if (source !== undefined && args.source !== sourcesById.get(source)?.selector) observeCoreModelCorrectionV1("step_source_alias");
    return source;
  };
  const search = async (args: StepArgs, admit?: OrderedAdmission, signal: AbortSignal = activeSignal): Promise<ToolResult> => {
    const query = normalizeQuery(args.query);
    if (query === null) return { tool: "search", args, error: queryRefusal(args.query) ?? "query is invalid" };
    const source = sourceOf(args);
    if (args.source !== undefined && source === undefined) return { tool: 'search', args, error: `source must be ${sourceCatalog.map(value => value.source).join(', ')}; omit it to search all available sources` };
    const capabilities = ask && source !== undefined ? sourcesById.get(source)?.capabilities : undefined;
    const askedField = args.date_field === EVIDENCE_ANY_DATE_V1 && ask && (source === undefined || capabilities?.any_date === true) ? undefined : args.date_field;
    if (askedField !== undefined && source === undefined) return { tool: 'search', args, error: 'Choose a source when selecting date_field; sources support different date meanings' };
    const refused = capabilities === undefined ? undefined : dateRefusal(sourcesById.get(source!)!, capabilities, askedField, args);
    if (refused !== undefined) return refusedResult('search', args, refused);
    const windowed = args.since !== undefined || args.until !== undefined;
    const anyDate = windowed && askedField === undefined && (capabilities?.any_date === true || (ask && source === undefined));
    const dates = { ...(args.since === undefined ? {} : { since: listDate(args.since, requestDay) ?? args.since }), ...(args.until === undefined ? {} : { until: listDate(args.until, requestDay) ?? args.until }), ...(askedField === undefined ? (anyDate ? { date_field: EVIDENCE_ANY_DATE_V1 } : {}) : { date_field: askedField as EvidenceDateFieldV1 }), ...(context.time_zone === undefined ? {} : { time_zone: context.time_zone }) };
    try { validateEvidenceDateFilterV1(capabilities === undefined && !anyDate ? dates : { ...dates, date_field: undefined }); } catch (error) { return { tool: 'search', args, error: error instanceof Error ? error.message : 'Invalid date filter' }; }
    const fingerprint = JSON.stringify({ query: query.toLowerCase(), source: source ?? null, ...dates });
    const repeat = searchesRun.some(previous => previous.source === source && previous.query.toLowerCase() === query.toLowerCase() && JSON.stringify(evidenceDateFilterV1(previous)) === JSON.stringify(dates));
    if (repeat && !noticedSearches.has(fingerprint)) {
      observeCoreModelCorrectionV1("research_repeat_search");
      return { tool: "search", query, ...(source === undefined ? {} : { source }), note: "already searched; results are in your scratchpad" };
    }
    if (!repeat) searchesRun.push({ query, ...dates, ...(source === undefined ? {} : { source }) });
    noticedSearches.delete(fingerprint);
    const result = await raceAbort(signal, desk.search({ query, ...dates, ...(source === undefined ? {} : { source, kinds: sourcesById.get(source)!.kinds }), signal }));
    const apply = () => {
      observe(result);
      cover('search', source, result);
      report?.returned('search', source === undefined ? result.searched ?? [] : [source], result.items);
      const complete = !result.truncated && result.notice === undefined && (result.unchecked?.count ?? 0) === 0;
      if (!repeat && result.notice !== undefined) noticedSearches.add(fingerprint);
      researchObservations.push({ operation: 'search', fingerprint, complete, source: source ?? null });
      if (complete) searchedSources.add(source ?? null);
      const known = entries.size;
      const found = result.items.map(item => register(item));
      if (result.notice === undefined || entries.size > known) retrievalProgress += 1;
      for (const entry of found) { entry.query = query; entry.direct = true; markMatched(entry, dates); }
      const linked = registerLinked(result);
      searchHits += found.length;
      sourcesLookedAt.add(source ?? '(all sources)');
      if (ask && result.unchecked !== undefined) uncheckedItems += result.unchecked.count;
      return completed({
        tool: "search", query, ...(source === undefined ? {} : { source }), results: found.map(entry => describe(entry)), ...(found.length === 0 ? { note: "no matches" } : {}), ...(result.truncated ? { truncated: true } : {}), ...(result.notice === undefined ? {} : { notice: result.notice }),
        ...(ask && linked.length > 0 ? { linked: linked.map(entry => describe(entry)) } : {}), ...(ask && result.unchecked !== undefined && result.unchecked.count > 0 ? { unchecked: result.unchecked } : {}),
      }, result.notice === undefined);
    };
    return admit === undefined ? apply() : admit(apply);
  };
  const open = async (args: StepArgs, admit?: OrderedAdmission, signal: AbortSignal = activeSignal): Promise<ToolResult> => {
    const raw = args.id ?? "";
    const entry = entryOf(raw);
    if (entry === undefined) return { tool: "open", args, error: "unknown id; pass an id such as E4 from your scratchpad" };
    if (raw !== entry.short) observeCoreModelCorrectionV1("model_id_respelled");
    // Skipping the desk is safe: the access check before every model call covers text already in the prompt.
    if (anchorsRead.has(entry.item.id) && researchPromptEntries.includes(entry) && !limitedOpens.has(entry.item.id)) {
      observeCoreModelCorrectionV1("research_repeat_open");
      return { tool: "open", id: entry.short, note: "already open; its full text is in your scratchpad" };
    }
    let result: EvidenceDeskResultV2;
    try { result = await raceAbort(signal, desk.open({ item: entry.item.id, neighbours: OPEN_NEIGHBOURS, signal })); }
    catch (error) {
      const refusal = toolRefusal(error);
      if (refusal === null) throw error;
      cover('open', evidenceDeskSourceV2(entry.item));
      return { tool: "open", id: entry.short, error: refusal };
    }
    const apply = () => {
      observe(result);
      cover('open', evidenceDeskSourceV2(entry.item), result);
      const anchor = result.items.find(item => item.id === entry.item.id && item.text !== undefined);
      const others = result.items.filter(item => item.id !== entry.item.id && item.text !== undefined);
      const admitted = (anchor === undefined ? others : [anchor, ...others]).map(item => {
        const opened = register(item);
        if (!opened.full || !opened.opened) { retrievalProgress += 1; evidenceNovelty += 1; }
        opened.opened = true;
        return opened;
      });
      const { truncated } = result;
      const cut = truncated && (!ask || result.anchor_truncated !== false);
      for (const opened of admitted) if (cut || result.notice !== undefined) limitedOpens.add(opened.item.id); else limitedOpens.delete(opened.item.id);
      if (admitted[0] !== undefined) admitted[0].direct = true;
      if (anchor !== undefined) anchorsRead.add(anchor.id);
      const metadata = result.items
        .filter(item => item.text === undefined && item.id !== entry.item.id)
        .map(item => register(item));
      const linked = registerLinked(result);
      return completed({ tool: "open", id: entry.short, opened: admitted.map(value => value.short), ...(metadata.length === 0 ? {} : { results: metadata.map(value => describe(value)) }),
        ...(ask && linked.length > 0 ? { linked: linked.map(value => describe(value)) } : {}), ...(truncated ? { truncated: true } : {}), ...(truncated && !cut ? { anchor_truncated: false } : {}), ...(result.notice === undefined ? {} : { notice: result.notice }), ...(admitted.length === 0 ? { note: "no readable text" } : {}) },
        result.notice === undefined);
    };
    return admit === undefined ? apply() : admit(apply);
  };
  const list = async (args: StepArgs, admit?: OrderedAdmission, signal: AbortSignal = activeSignal): Promise<ToolResult> => {
    if (!listAvailable) return { tool: "list", args, error: LIST_UNAVAILABLE };
    sourceOf(args);
    const normalized = normalizeListArgs(args, requestDay, sourcesById, readSource, ask);
    if ("error" in normalized) return { tool: "list", args, error: normalized.error };
    if ("refused" in normalized) return refusedResult("list", args, normalized);
    const { notes, applied, status, owner, role, limit, ...selection } = normalized;
    const respelledFilters = ([["kind", selection.kinds?.[0]], ["status", status], ["role", role]] as const)
      .filter(([field, value]) => value !== undefined && args[field] !== undefined && applied[field] === "applied" && args[field] !== value).length;
    if (respelledFilters > 0) observeCoreModelCorrectionV1("model_enum_respelled", respelledFilters);
    const deskFilters = ask && selection.source !== "meeting" && sourcesById.get(selection.source)?.capabilities !== undefined;
    const request = {
      ...selection, ...(deskFilters && status !== undefined ? { status } : {}), ...(deskFilters && owner !== undefined ? { owner } : {}), ...(role === undefined ? {} : { role }),
      ...(context.time_zone === undefined ? {} : { time_zone: context.time_zone }),
    };
    sourcesLookedAt.add(selection.source);
    const key = listKey(normalized);
    let state = lists.get(key);
    if (state === undefined) {
      const stateArgs: StepArgs = Object.freeze({
        ...(request.date_field === undefined || request.date_field === EVIDENCE_ANY_DATE_V1 ? {} : { date_field: request.date_field }), source: sourcesById.get(request.source)!.selector, ...(request.kinds?.[0] === undefined ? {} : { kind: request.kinds[0] }),
        ...(status === undefined ? {} : { status }), ...(owner === undefined ? {} : { owner }), ...(role === undefined ? {} : { role }),
        ...(request.since === undefined ? {} : { since: request.since }), ...(request.until === undefined ? {} : { until: request.until }),
      });
      const unfiltered = request.kinds === undefined && status === undefined && owner === undefined && role === undefined &&
        request.since === undefined && request.until === undefined && request.date_field === undefined;
      const filter: AgenticListFilterV1 = Object.freeze({
        ...(request.kinds?.[0] === undefined ? {} : { kind: request.kinds[0] }), ...(status === undefined ? {} : { status }), ...(owner === undefined ? {} : { owner }), ...(role === undefined ? {} : { role }),
        ...(request.since === undefined ? {} : { since: request.since }), ...(request.until === undefined ? {} : { until: request.until }),
        ...(request.date_field === undefined ? {} : { date_field: request.date_field }), ...(request.time_zone === undefined ? {} : { time_zone: request.time_zone }),
      });
      state = {
        args: stateArgs, source: request.source, unfiltered, items: [], cursor: undefined, fetched: false, paged: 0, truncated: false, available: true,
        members: [], filter, filter_applied: {}, filter_notes: [], unverified_end: false,
      };
      lists.set(key, state);
    }
    for (const [field, how] of Object.entries(applied) as [AgenticListFilterFieldV1, AgenticListFilterApplicationV1][]) state.filter_applied[field] ??= how;
    for (const note of notes) if (!state.filter_notes.includes(note)) state.filter_notes.push(note);
    const currentState = state;
    let result: EvidenceDeskResultV2 | undefined;
    const before = { cursor: state.cursor, paged: state.paged, fetched: state.fetched };
    if (state.paged >= state.items.length && (!state.fetched || state.cursor !== undefined)) {
      const deskInput: EvidenceDeskListInputV2 = { ...request, limit: LIST_FETCH, ...(state.cursor === undefined ? {} : { cursor: state.cursor }), signal };
      try { result = await raceAbort(signal, desk.list(deskInput)); }
      catch (error) {
        const refusal = toolRefusal(error);
        if (refusal === null) throw error;
        cover('list', request.source);
        return { tool: "list", args, error: refusal };
      }
    }
    const apply = () => {
      if (result !== undefined) {
        observe(result);
        cover('list', request.source, result);
        currentState.available = currentState.available && result.notice === undefined;
        if (result.unchecked !== undefined) {
          if (ask && currentState.unchecked === undefined) uncheckedItems += result.unchecked.count;
          const anyOf = deskFilters ? [] : [...(owner === undefined ? [] : ["owner" as const]), ...(status === undefined ? [] : ["status" as const])];
          currentState.unchecked = Object.freeze({ ...result.unchecked, ...(anyOf.length === 0 ? {} : { any_of: Object.freeze(anyOf) }) });
        }
        if ((!currentState.fetched || result.next_cursor !== currentState.cursor) && result.notice === undefined) retrievalProgress += 1;
        if (!currentState.fetched) { currentState.id = agenticListIdV1(++listsRead); currentState.read_at = new Date(wallNow()).toISOString(); }
        currentState.fetched = true; currentState.cursor = result.next_cursor; currentState.truncated = result.truncated;
        currentState.unverified_end = agenticListEndUnverifiedV1({ returned: result.items.length, requested: LIST_FETCH, ...(result.next_cursor === undefined ? {} : { next_cursor: result.next_cursor }), ...(result.page_full === undefined ? {} : { page_full: result.page_full }) });
        // Approved actions usually record an owner and a due date but no completion, so an item without a status is kept.
        const statusOf = (item: EvidenceDeskItemV2) => item.attributes?.status === undefined ? null : statusGroup(item.attributes.status);
        const wanted = owner?.toLowerCase().split(/\s+/u).filter(Boolean) ?? [];
        const ownerMatches = (item: EvidenceDeskItemV2) => {
          const recorded = item.attributes?.owner;
          return recorded !== undefined && (ask ? followUpOwnerMatchesV1(recorded, owner!) : wanted.every(part => recorded.toLowerCase().includes(part)));
        };
        const kept = result.items.filter(item => deskFilters || ((status === undefined || statusOf(item) === null || statusOf(item) === status) && (owner === undefined || ownerMatches(item))));
        currentState.items.push(...kept);
        if (!deskFilters && status !== undefined && (ask ? kept.some(item => statusOf(item) === null) : result.items.some(item => item.attributes?.status === undefined))) {
          currentState.note = "some items do not record open or done; they are included";
          currentState.filter_applied.status = "partial";
        }
        if (owner !== undefined && currentState.items.length === 0 && result.items.length > 0) currentState.note = `no listed item records ${owner} as owner; owners shown are exact names from the records`;
      }

      const page = currentState.items.slice(currentState.paged, currentState.paged + Math.min(limit ?? LIST_PAGE, LIST_PAGE)).map(item => register(item));
      if (result !== undefined || page.length > 0) report?.returned('list', [request.source], page.map(entry => entry.item));
      if (result !== undefined && result.linked !== undefined && result.linked.length > 0) {
        currentState.linked ??= new Map();
        for (const item of result.linked) if (!currentState.linked.has(item.id)) currentState.linked.set(item.id, item);
      }
      const wanted = new Set(page.flatMap(entry => Object.values(entry.item.links ?? {}).flat()));
      const shownBeside = [...wanted].flatMap(id => {
        const item = currentState.linked?.get(id);
        if (item === undefined) return [];
        currentState.linked!.delete(id);
        return [item];
      });
      const linked = registerLinked({ items: [], truncated: false, receipt_digests: [], linked: shownBeside });
      for (const entry of page) {
        entry.direct = true;
        markMatched(entry, request);
        if (!currentState.members.includes(entry)) currentState.members.push(entry);
        if (ask && !everListed.has(entry)) { everListed.add(entry); listNovelty += 1; }
      }
      currentState.paged += page.length;
      if (page.length > 0) retrievalProgress += 1;
      const more = inventoryMore(currentState);
      const readToEnd = currentState.available && !more && !currentState.truncated && !(ask && currentState.unverified_end);
      if (currentState.unfiltered && readToEnd && currentState.items.length === 0) exhaustivelyEmptySources.add(request.source);
      if (!before.fetched || before.paged !== currentState.paged || before.cursor !== currentState.cursor) researchObservations.push({ operation: 'list', fingerprint: key, complete: readToEnd && (currentState.unchecked?.count ?? 0) === 0 });
      const unverified = ask && !more && currentState.unverified_end;
      if (result === undefined && page.length === 0 && !more) observeCoreModelCorrectionV1("research_repeat_list");
      const emptyNote = page.length > 0 ? [] : more ? ["this page was empty (for example because of a date filter); more pages remain"]
        : result !== undefined ? [currentState.available ? "nothing more to list" : "this source could not be read completely, so its list is incomplete; use search"]
        : !currentState.available ? ["already listed; this source was unavailable, so its list is incomplete; use search"]
        : currentState.truncated || unverified ? ["already listed; nothing more to list"] : ["already listed in full; nothing more to list"];
      const allNotes = [...notes, ...(currentState.note === undefined ? [] : [currentState.note]), ...emptyNote, ...(!more && currentState.truncated ? ["more items exist than list can show; use search"] : []),
        ...(unverified && !currentState.truncated ? ["its last page was exactly full, so more items may exist than list can show; use search"] : [])];
      const filters = Object.keys(currentState.filter_applied).length === 0 ? undefined : { ...currentState.filter_applied };
      return completed({
        tool: "list", ...(ask && currentState.id !== undefined ? { list: currentState.id } : {}), source: request.source, ...(request.since === undefined ? {} : { since: request.since }),
        items: page.map(entry => describe(entry)), more, ...(allNotes.length === 0 ? {} : { note: allNotes.join("; ") }),
        ...(ask && result?.notice !== undefined ? { notice: result.notice } : {}), ...(ask && filters !== undefined ? { filters } : {}),
        ...(ask && currentState.unchecked !== undefined && currentState.unchecked.count > 0 ? { unchecked: currentState.unchecked } : {}),
        ...(ask && linked.length > 0 ? { linked: linked.map(entry => describe(entry)) } : {}),
      }, (result !== undefined && result.notice === undefined) || page.length > 0);
    };
    return admit === undefined ? apply() : admit(apply);
  };
  const lastResult = (action: StepAction, value: ToolResult): ToolResult => {
    const ids = (key: "results" | "items" | "linked") => (value[key] as readonly Record<string, unknown>[]).map(row => row.id);
    return Object.freeze({
      tool: action.tool, args: action.args, ...(typeof value.list === "string" ? { list: value.list } : {}),
      ...(Array.isArray(value.opened) ? { opened: value.opened } : {}),
      ...(Array.isArray(value.results) ? { results: ids("results") } : {}), ...(Array.isArray(value.items) ? { items: ids("items") } : {}),
      ...(typeof value.more === "boolean" ? { more: value.more } : {}), ...(value.truncated === true ? { truncated: true } : {}),
      ...(value.filters !== undefined ? { filters: value.filters } : {}), ...(value.supports !== undefined ? { supports: value.supports } : {}),
      ...(value.unchecked !== undefined ? { unchecked: value.unchecked } : {}), ...(Array.isArray(value.linked) ? { linked: ids("linked") } : {}),
      ...(typeof value.notice === "string" ? { notice: value.notice } : {}), ...(typeof value.note === "string" ? { note: value.note } : {}),
      ...(typeof value.error === "string" ? { error: value.error } : {}),
    });
  };
  const readKey = (action: StepAction) => `${action.tool}:${JSON.stringify(Object.keys(action.args).sort().map(key => [key, action.args[key as keyof StepArgs]]))}`;
  let toolCalls = 0;
  const run = async (action: StepAction, admit?: OrderedAdmission, signal?: AbortSignal): Promise<ToolResult> => {
    const tool = action.tool === 'search' || action.tool === 'open' ? action.tool : 'list';
    const identity = { tool_call_id: ++toolCalls, round: steps, tool } as const;
    return withCoreRuntimeDiagnosticToolV1(identity, async () => {
    observeCoreRuntimeDiagnosticV1({ kind: 'tool_request', ...identity, args: action.args });
    try {
      const key = readKey(action);
      const refusedBefore = ask ? refusedReads.get(key) : undefined;
      if (refusedBefore !== undefined) {
        repeatedRefusals += 1;
        observeCoreModelCorrectionV1("research_repeat_refusal");
        const again = "refused again: this exact request was already refused in this Ask, so it was not sent; change the source, the filter or the approach";
        const value: ToolResult = Object.freeze({ ...refusedBefore, note: typeof refusedBefore.note === "string" ? `${refusedBefore.note}; ${again}` : again });
        observeCoreRuntimeDiagnosticV1({ kind: 'tool_response', ...identity, result: lastResult(action, value) });
        return value;
      }
      const value = await (tool === 'search' ? search(action.args, admit, signal) : tool === 'open' ? open(action.args, admit, signal) : list(action.args, admit, signal));
      if (ask && (typeof value.error === "string" || value.refused === true)) { refusedReads.set(key, value); refusedReadsCount += 1; }
      observeCoreRuntimeDiagnosticV1({ kind: 'tool_response', ...identity, result: lastResult(action, value) });
      return value;
    } catch (error) {
      observeCoreRuntimeDiagnosticV1({ kind: 'tool_error', ...identity, error_kind: coreRuntimeDiagnosticErrorKindV1(error) });
      throw error;
    }
    });
  };
  /** Results are applied in plan order, so evidence ids, receipts and the next prompt stay deterministic. */
  const runReads = async (actions: readonly StepAction[]): Promise<readonly ToolResult[]> => {
    const batchAbort = new AbortController();
    const signal = AbortSignal.any([activeSignal, batchAbort.signal]);
    let next = 0;
    let stopped = false;
    let failure: unknown;
    const pending = new Map<number, { readonly apply: () => ToolResult; readonly resolve: (value: ToolResult) => void; readonly reject: (reason: unknown) => void }>();
    const skipped = new Set<number>();
    const advance = () => {
      while (!stopped) {
        const entry = pending.get(next);
        if (entry === undefined) {
          if (!skipped.delete(next)) return;
          next += 1;
          continue;
        }
        pending.delete(next); next += 1;
        try { signal.throwIfAborted(); assertLive(); entry.resolve(entry.apply()); } catch (error) { stopped = true; failure = error; batchAbort.abort(error); entry.reject(error); }
      }
      for (const entry of pending.values()) entry.reject(failure);
      pending.clear();
    };
    const admit = (index: number): OrderedAdmission => apply => new Promise<ToolResult>((resolve, reject) => {
      if (stopped) { reject(failure); return; }
      pending.set(index, { apply, resolve, reject });
      advance();
    });
    const skip = (index: number) => {
      if (stopped || index < next) return;
      skipped.add(index); advance();
    };
    const fail = (error: unknown) => {
      if (stopped) return;
      stopped = true; failure = error; batchAbort.abort(error);
      for (const entry of pending.values()) entry.reject(error);
      pending.clear();
    };
    const listTasks = new Map<string, Promise<ToolResult>>();
    // The same read twice in one step waits for the first, so a refusal is remembered before its copy runs.
    const readTasks = new Map<string, Promise<ToolResult>>();
    const tasks = actions.map((action, index) => {
      let key: string | undefined;
      if (action.tool === 'list') {
        const normalized = normalizeListArgs(action.args, requestDay, sourcesById, readSource, ask);
        if (!('error' in normalized) && !('refused' in normalized)) key = listKey(normalized);
      }
      const read = ask ? readKey(action) : undefined;
      const previous = [...new Set([key === undefined ? undefined : listTasks.get(key), read === undefined ? undefined : readTasks.get(read)])]
        .filter((value): value is Promise<ToolResult> => value !== undefined);
      const task = (async () => {
        try {
          if (previous.length > 0) await Promise.all(previous);
          signal.throwIfAborted(); assertLive();
          const value = await run(action, admit(index), signal);
          skip(index);
          return value;
        } catch (error) {
          fail(error);
          throw error;
        }
      })();
      if (key !== undefined) listTasks.set(key, task);
      if (read !== undefined) readTasks.set(read, task);
      return task;
    });
    const settled = await Promise.allSettled(tasks);
    if (stopped) throw failure;
    const rejection = settled.find((result): result is PromiseRejectedResult => result.status === "rejected");
    if (rejection !== undefined) throw rejection.reason;
    return Object.freeze(settled.map(result => (result as PromiseFulfilledResult<ToolResult>).value));
  };

  let plan: PartState[] = [];
  const proposedPlan = (parts: readonly StepPart[]): PartState[] => {
    const next = plan.map(part => ({ ...part, needs: part.needs.map(need => ({ ...need })) }));
    let ids = next.reduce((count, part) => count + part.needs.length, 0);
    const newNeed = (need: string, status: NeedStatus, evidence: readonly string[], kind?: AgenticResearchNeedKindV1): NeedState =>
      ({ id: `N${++ids}`, need, ...(kind === undefined ? {} : { kind }), status, evidence, observations_before: researchObservations.length });
    const newPart = (part: StepPart): PartState => ({
      question: part.question, notes: part.notes,
      needs: startingOnly || part.needs.length > 0 ? part.needs.map(need => newNeed(need.need, need.status, need.evidence, need.kind)) : [newNeed(part.question, "open", [], ask ? "content" : undefined)],
    });
    if (parts.length === 0) return next;
    if (next.length === 0) return parts.map(newPart);
    const updated = new Set<NeedState>();
    const byId = (need: StepNeed) => (need.id === undefined ? undefined : next.flatMap(value => value.needs).find(value => value.id === need.id));
    const settle = (match: NeedState, need: StepNeed) => {
      if (updated.has(match)) return;
      updated.add(match); match.status = need.status; match.evidence = need.evidence;
      if (need.kind !== undefined) match.kind = need.kind;
    };
    for (const [index, part] of parts.entries()) {
      const existing = next[index];
      if (existing === undefined) {
        const fresh = part.needs.filter(need => {
          const match = byId(need);
          if (match !== undefined) settle(match, need);
          return match === undefined;
        });
        if (part.needs.length === 0 || fresh.length > 0) next.push(newPart({ ...part, needs: fresh }));
        continue;
      }
      if (part.notes.length > 0) existing.notes = part.notes;
      for (const need of part.needs) {
        const match = byId(need) ?? existing.needs.find(value => needKey(value.need) === needKey(need.need));
        if (match !== undefined) settle(match, need);
        else existing.needs.push(newNeed(need.need, need.status, need.evidence, need.kind));
      }
    }
    return next;
  };
  const planView = (ids = false) => plan.map((part, index) => ({
    part: index + 1, question: part.question, notes: part.notes,
    needs: part.needs.map(need => ({ ...(ids ? { id: need.id } : {}), need: need.need, ...(need.kind === undefined ? {} : { kind: need.kind }), status: need.status, evidence: need.evidence })),
  }));
  /** Model-facing: never add a cursor or a desk id. */
  const inventoryView = () => [...lists.values()].filter(state => state.fetched).map(state => Object.freeze({
    args: state.args, shown_count: state.paged, more: inventoryMore(state),
    available: state.available, truncated: state.truncated,
  }));
  /** A metadata-only list cannot show that a fact is absent, so a completed search of its source settles its unread pages. */
  const blockingInventories = (): readonly ListState[] => {
    const fetched = [...lists.values()].filter(state => state.fetched);
    const covered = new Set(fetched.filter(state => state.unfiltered && state.available && !state.truncated && !inventoryMore(state) && !(ask && state.unverified_end)).map(state => state.source));
    const searched = (source: EvidenceDeskSourceV2) => searchedSources.has(null) || searchedSources.has(source);
    return fetched.filter(state => inventoryMore(state) && !covered.has(state.source) && !(sourcesById.get(state.source)?.metadata_only_list === true && searched(state.source)));
  };
  const listsInOrder = (): readonly (ListState & { readonly id: AgenticListIdV1 })[] =>
    [...lists.values()].filter((state): state is ListState & { readonly id: AgenticListIdV1 } => state.id !== undefined).sort((left, right) => Number(left.id.slice(1)) - Number(right.id.slice(1)));
  const listEvidence = (state: ListState & { readonly id: AgenticListIdV1 }, extraShown: ReadonlySet<Entry> = new Set()): AgenticListEvidenceV1 => {
    const record = {
      id: state.id, source: state.args.source!, filter: state.filter, filter_applied: { ...state.filter_applied },
      members: state.members.map(entry => entry.short), shown: state.members.filter(entry => entry.shown === true || extraShown.has(entry)).length,
      ended: !inventoryMore(state), unverified_end: state.unverified_end, available: state.available, truncated: state.truncated, read_at: state.read_at!,
      ...(state.unchecked === undefined || state.unchecked.count === 0 ? {} : { unchecked: state.unchecked }),
    };
    return Object.freeze({ ...record, complete: agenticListCompleteV1(record) });
  };
  const listView = (extraShown: ReadonlySet<Entry> = new Set()) => listsInOrder().map(state => {
    const evidence = listEvidence(state, extraShown);
    const notes = [...state.filter_notes, ...(state.note === undefined ? [] : [state.note])];
    return Object.freeze({
      id: state.id, args: state.args, members: evidence.members, shown_count: state.paged, more: inventoryMore(state), complete: evidence.complete,
      available: state.available, truncated: state.truncated, unverified_end: state.unverified_end, ...(notes.length === 0 ? {} : { notes }),
      ...(evidence.unchecked === undefined ? {} : { unchecked: evidence.unchecked }),
    });
  });
  const listsForCheck = (): readonly AskResearchListV1[] => listsInOrder().map(state => Object.freeze({
    id: state.id, ended: !inventoryMore(state), args: state.args as Readonly<Record<string, string>>, members: state.members.map(entry => entry.short),
  }));
  const listMembership = (lists: readonly { readonly id: AgenticListIdV1; readonly members: readonly string[] }[]) => agenticListMembershipV1(lists, [...entries.values()]);
  const questionCompletionProblems = (parts: readonly { readonly needs: readonly NeedState[] }[], observations: readonly AskResearchObservationV1[] = researchObservations) => {
    const checked = listsForCheck();
    return askQuestionCompletionProblemsV1(parts, observations, checked, citable, listMembership(checked).in);
  };

  const citable = (short: string): boolean => entryOf(short)?.full === true;
  const citedShorts = () => new Set(plan.flatMap(part => part.needs.flatMap(need => need.evidence)).filter(citable));
  let researchPromptEntries: readonly Entry[] = [];
  let researchPromptShown: readonly Entry[] = [];
  /** Entries stay in id order between steps, so each prompt repeats the last one's evidence as its cached prefix. */
  const scratchpad = (budget: number, latest: ReadonlySet<string>) => {
    const keptFirst = (list: readonly Entry[]) => [...list.filter(entry => latest.has(entry.short)), ...list.filter(entry => !latest.has(entry.short))];
    const idOrder = (left: Entry, right: Entry) => Number(left.short.slice(1)) - Number(right.short.slice(1));
    const all = [...entries.values()];
    const shown: Entry[] = []; const shownIds = new Set<string>(); let used = 0;
    for (const entry of keptFirst(all.filter(entry => entry.opened && entry.item.text !== undefined))) {
      const cost = bytes(JSON.stringify({ ...describe(entry), text: entry.item.text })) + 1;
      if (used + cost > budget) continue;
      used += cost; shownIds.add(entry.short); shown.push(entry);
    }
    const seen: { readonly entry: Entry; readonly value: Record<string, unknown> }[] = [];
    for (const entry of keptFirst(all.filter(entry => !shownIds.has(entry.short)))) {
      const text = entry.item.text;
      let value: Record<string, unknown> = text !== undefined && bytes(text) <= PASSAGE_BYTES
        ? { ...describe(entry), text, full: true }
        : { ...describe(entry), ...(text === undefined ? {} : { preview: queryPreview(text, entry.query), full: false }) };
      let cost = bytes(JSON.stringify(value)) + 1;
      if (used + cost > budget && text !== undefined) {
        value = { ...describe(entry), preview: queryPreview(text, entry.query), full: false };
        cost = bytes(JSON.stringify(value)) + 1;
      }
      if (used + cost > budget) continue;
      used += cost; seen.push({ entry, value });
    }
    shown.sort(idOrder); seen.sort((left, right) => idOrder(left.entry, right.entry));
    const included = new Set([...shownIds, ...seen.map(({ entry }) => entry.short)]);
    return {
      left_out: all.filter(entry => !included.has(entry.short)).sort(idOrder).map(entry => entry.short),
      opened: shown.map(entry => ({ ...describe(entry), text: entry.item.text })), seen: seen.map(({ value }) => value),
      read: [...shown, ...seen.filter(({ value }) => value.full === true).map(({ entry }) => entry)],
      entries: [...shown, ...seen.map(({ entry }) => entry)],
    };
  };
  let triedClarification = false;
  let clarification: PersonAnswerResponseV8 | undefined;
  type SubjectEvidence = { id: string; title: string; text?: string; citation: PersonAnswerEvidenceCitationV8 };
  const subjectEvidence = (rows: readonly Readonly<Record<string, unknown>>[]): SubjectEvidence[] => {
    if (options.clarification_question === undefined) return [];
    return rows.flatMap(({ id, title, text, preview }) => {
      const entry = typeof id === 'string' ? entryOf(id) : undefined;
      if (!entry?.direct || typeof title !== 'string' || !OPENABLE_ASK_CITATION_KINDS_V1.has(entry.item.citation.kind)) return [];
      const body = text ?? preview;
      // A page or ticket list row has no reopenable body, so only a row shown with text can back a choice.
      const { citation } = entry.item;
      if ((citation.kind === 'page' || citation.kind === 'ticket') && typeof body !== 'string') return [];
      return [{ id: entry.short, citation, title, ...(typeof body === 'string' ? { text: body } : {}) }];
    });
  };
  const containsLabel = (label: string, title: string, text?: string): boolean =>
    [title, text].some(field => field !== undefined && cleanLine(field).includes(label));
  const selectedSubjects: { label: string; citationHash: Sha256Digest }[] = [];
  const clarifyFrom = (args: unknown, observed: readonly SubjectEvidence[], alone = true): PersonAnswerResponseV8 => {
    const input = object(args);
    const question = options.clarification_question;
    const alreadyUnresolved = triedClarification;
    triedClarification = question !== undefined;
    if (!alone) throw new AgenticAskOutputErrorV1('Use clarify as the only action');
    if (question === undefined || !ask || !Array.isArray(input?.subjects) || input.subjects.length < 2 || Object.keys(input).length !== 1) {
      throw new AgenticAskOutputErrorV1('Clarification needs at least two different subjects found by research');
    }
    const choices = input.subjects.map(raw => {
      const subject = object(raw);
      const label = cleanLine(subject?.label);
      const row = observed.find(row => row.id === subject?.id && containsLabel(label, row.title, row.text));
      if (!subject || Object.keys(subject).length !== 2 || !isPersonAnswerLabelV1(label) || !row) {
        throw new AgenticAskOutputErrorV1('Name each subject with a short exact phrase shown for its E id. Open metadata-only tickets and pages first');
      }
      return { label, citation: row.citation };
    });
    if (new Set(choices.map(choice => choice.label.toLowerCase())).size !== choices.length) {
      throw new AgenticAskOutputErrorV1('Choose distinct subject labels');
    }
    const offeredRecords = new Set(choices.map(choice => canonicalSha256(choice.citation)));
    // One record can hold several subjects, so a shared citation alone does not settle the choice.
    if (selectedSubjects.some(subject => (offeredRecords.size > 1 && offeredRecords.has(subject.citationHash)) ||
      choices.some(choice => choice.label.toLowerCase() === subject.label.toLowerCase()))) {
      triedClarification = alreadyUnresolved;
      throw new AgenticAskOutputErrorV1('The person already chose that subject. Continue with it, or clarify a different distinction within it.');
    }
    if (bytes(question) * (choices.length + 1) <= PERSON_ANSWER_RESPONSE_MAX_BYTES_V4) {
      try {
        return agenticClarifyResponseV1(desk.scope, question, choices.map(choice => ({ ...choice, question: `${question} (${choice.label})` })));
      } catch { /* The complete wire response must also fit, including JSON escaping and each label. */ }
    }
    throw new AgenticAskOutputErrorV1('Those clarification choices exceed the answer size limit');
  };
  let researchIncomplete = true;
  let researchStop: 'finished' | 'empty_catalog' | 'no_progress' | 'stalled' | 'unusable_step' = 'unusable_step';
  let intents: AskIntentsV1 = {};
  const actionOnly = (value: AskIntentsV1, candidate: readonly PartState[]) =>
    candidate.length === 0 && (value.unsupported_action || value.follow_up_requested || value.document_update !== undefined);
  const acceptIntents = ({ unsupported_action, follow_up_requested, document_update }: AskIntentsV1) => {
    intents = {
      ...(unsupported_action && { unsupported_action }),
      ...(follow_up_requested && { follow_up_requested }),
      ...(document_update && { document_update }),
    };
  };

  const rounds: AgenticResearchRoundV1[] = [];
  let stepRejections: string[] = [];
  const unreadableStarting: unknown[] = [];
  const roundView = (tool: string, args: StepArgs, value: ToolResult | undefined, raw?: ToolResult): AgenticResearchActionV1 => {
    const listed = (key: string) => Array.isArray(value?.[key]) ? (value![key] as readonly unknown[]).map(String) : [];
    const opened = Array.isArray(value?.opened) ? (value!.opened as readonly string[]) : [];
    return Object.freeze({ tool, args: Object.freeze({ ...args }), result: Object.freeze({
      items: [...listed("results"), ...listed("items")], opened: [...opened], ...(ask && typeof raw?.id === "string" ? { id: raw.id } : {}),
      ...(typeof value?.note === "string" ? { note: value.note } : {}), ...(typeof value?.error === "string" ? { error: value.error } : {}),
      ...(value?.truncated === true ? { truncated: true } : {}), ...(raw?.anchor_truncated === false ? { anchor_truncated: false as const } : {}),
      ...(typeof value?.more === "boolean" ? { more: value.more } : {}), ...(typeof value?.notice === "string" ? { notice: true } : {}),
      ...(ask && value?.filters !== undefined ? { filters: value.filters as Readonly<Record<string, unknown>> } : {}),
      ...(ask && value?.supports !== undefined ? { supports: value.supports as Readonly<Record<string, unknown>> } : {}),
      ...(ask && value?.unchecked !== undefined ? { unchecked: value.unchecked as Readonly<Record<string, unknown>> } : {}),
    }) });
  };
  const recordRound = (startedAt: number, actions: readonly AgenticResearchActionV1[]) => {
    rounds.push(Object.freeze({ round: rounds.length + 1, elapsed_ms: Math.max(0, Math.round(now() - startedAt)), plan: planView() as readonly AgenticResearchPartV1[], actions: Object.freeze([...actions]), rejected: Object.freeze([...stepRejections]) }));
    stepRejections = [];
  };
  let goal: AgenticResearchGoalV1 = brief.goal;
  const goalFields = (): Record<string, unknown> => goal.kind === "question" ? {
    ...(options.document_question !== undefined && goal.question !== options.document_question ? { typed_question: options.document_question } : {}),
    question: goal.question, ...(selectedSubjects.length ? { selected_subjects: selectedSubjects.map(subject => subject.label) } : {}),
  } : { task: goal.task };

  const checkCompletion = (completionPlan: readonly PartState[], finishAvailable: boolean, observations: readonly AskResearchObservationV1[] = researchObservations) => {
    const problems = [...(ask
      ? questionCompletionProblems(completionPlan, observations)
      : askResearchCompletionProblemsV1(completionPlan, observations, citable, listAvailable))];
    if (completionPlan.some(part => part.needs.some(need => need.status === 'not_found'))) {
      const fetched = [...lists.values()].filter(state => state.fetched);
      const listedSources = new Set(fetched.map(state => state.source));
      if (ask && entries.size === 0 && fetched.length > 0 && fetched.every(state => !state.unfiltered) &&
          [...sourcesById.keys()].some(source => !listedSources.has(source)) &&
          !observations.some(value => value.operation === 'search' && value.complete &&
            (value.source === null || (value.source !== undefined && !listedSources.has(value.source))))) {
        problems.unshift('empty filtered lists establish no matching structured entries, not absence of facts in other sources; search across available sources for the requested fact before concluding not_found');
      }
      if (entries.size > 0 && [...entries.values()].every(entry => entry.item.text === undefined)) {
        problems.unshift('discovered items have metadata only; open potentially relevant discovered items before concluding that it is absent');
      }
      const unread = blockingInventories();
      const unsearched = [...new Set(unread.filter(state => sourcesById.get(state.source)?.metadata_only_list === true).map(state => state.args.source))];
      if (unread.length > 0) problems.unshift(`listed inventory still has unread pages; repeat list with ${unread.slice(0, 3).map(state => JSON.stringify(state.args)).join(' or ')}${unsearched.length === 0 ? '' : `, or search ${unsearched.join(' and ')} for the fact`}`);
    }
    if (!finishAvailable) problems.unshift(`no source has been read; use ${listAvailable ? 'search or list' : 'search'} first`);
    if (problems.length > 0) {
      observeCoreModelCorrectionV1('research_finish_refused');
      throw new AgenticAskOutputErrorV1(`finish was not accepted: ${problems.join('; ')}. ${listAvailable ? 'Search, list or open more' : 'Search or open more'}, or correct the need status and evidence.`);
    }
  };

  const absenceUnconfirmed = (parts: readonly PartState[]): boolean =>
    ask && availabilityFailures > 0 && parts.some(part => part.needs.some(need => need.status === 'not_found'));

  const openStarting = async (starting: AgenticBriefV1['starting']): Promise<readonly (string | null)[]> => {
    // Registered in brief order, so ids, receipts and failures do not depend on which read ends first.
    const staleSelection = () => new AuthorityOperationError("stale_access_state", "The selected subject is no longer available");
    type StartingRead = { readonly opened: EvidenceDeskResultV2; readonly readable: readonly EvidenceDeskItemV2[]; readonly anchor: EvidenceDeskItemV2 | undefined } | { readonly unreadable: true } | { readonly skipped: true };
    assertLive();
    const stopReads = starting.map(() => new AbortController());
    let reading = 0;
    const waiting: (() => void)[] = [];
    const released: (EvidenceDeskResultV2 | undefined)[] = [];
    const settled = await Promise.allSettled(starting.map(async ({ citation, selected_label: selectedLabel, if_unreadable: ifUnreadable }, index): Promise<StartingRead> => {
      const signal = AbortSignal.any([activeSignal, stopReads[index]!.signal]);
      if (reading >= STARTING_READS_AT_ONCE) await new Promise<void>(resolve => { waiting.push(resolve); });
      reading += 1;
      try {
        signal.throwIfAborted();
        const opened = await observeAgenticLifecycleV1('starting_read', 'research_starting_read', { index: index + 1, citation, if_unreadable: ifUnreadable }, async () => {
          if (selectedLabel !== undefined && (!desk.openCitation || !isPersonAnswerLabelV1(selectedLabel) ||
            !OPENABLE_ASK_CITATION_KINDS_V1.has(String(object(citation)?.kind)))) throw staleSelection();
          if (desk.openCitation === undefined) throw new AuthorityOperationError("unavailable", "Starting evidence is unavailable");
          return raceAbort(signal, desk.openCitation({ citation, signal }));
        }, releasedView);
        released[index] = opened;
        if (startingOnly) {
          const [item] = opened.items;
          if (opened.truncated || opened.anchor_truncated || opened.notice || opened.next_cursor ||
              opened.items.length !== 1 || item?.text === undefined || canonicalSha256(item.citation) !== canonicalSha256(citation) ||
              (item.citation.kind === "source_revision" && sha256Digest(item.text) !== item.citation.source_sha256)) {
            throw new AuthorityOperationError("not_found", "The exact starting evidence is unavailable");
          }
        }
        const readable = opened.items.filter(item => item.text !== undefined);
        const anchor = selectedLabel === undefined
          ? readable.find(item => citationIdentity(item.citation) === citationIdentity(citation)) ?? readable[0]
          : opened.items.find(item => canonicalSha256(item.citation) === canonicalSha256(citation) &&
              containsLabel(selectedLabel, agenticEvidenceLabelV1(item, context.time_zone ?? 'UTC'), item.text));
        if (selectedLabel !== undefined && !anchor) throw staleSelection();
        // Fail closed unless the brief allows an unreadable item.
        if (anchor === undefined && ifUnreadable === "fail") throw new AuthorityOperationError("not_found", "Starting evidence is not available");
        return { opened, readable, anchor };
      } catch (error) {
        if (selectedLabel !== undefined && unreadableRefusal(error)) error = staleSelection();
        if (ifUnreadable !== "fail" && unreadableRefusal(error)) return { unreadable: true };
        // A cancel or a stall stays what it is, whatever the tool said as it stopped.
        if (ifUnreadable === "skip" && temporaryRefusal(error) && !isAbort(error, signal)) return { skipped: true };
        for (const stop of stopReads.slice(index + 1)) stop.abort();
        throw error;
      } finally {
        reading -= 1;
        waiting.shift()?.();
      }
    }));
    const failed = settled.find((outcome): outcome is PromiseRejectedResult => outcome.status === "rejected");
    if (failed !== undefined) {
      // The audit of a cancelled or timed-out request still binds everything the desk released.
      for (const opened of released) if (opened !== undefined) observe(opened);
      throw failed.reason;
    }
    const startingIds: (string | null)[] = [];
    for (const [index, outcome] of settled.entries()) {
      const read = (outcome as PromiseFulfilledResult<StartingRead>).value;
      const { citation } = starting[index]!;
      if ("skipped" in read) { startingIds.push(null); continue; }
      if ("unreadable" in read) {
        cover('open', undefined);
        unreadableStarting.push(citation); startingIds.push(null);
        continue;
      }
      const { opened, readable, anchor } = read;
      observe(opened);
      cover('open', anchor === undefined ? undefined : evidenceDeskSourceV2(anchor), opened);
      if (anchor === undefined) {
        for (const item of opened.items) register(item);
        unreadableStarting.push(citation); startingIds.push(null);
        continue;
      }
      for (const item of [anchor, ...readable.filter(value => value !== anchor)]) {
        const entry = register(item); entry.opened = true; entry.preloaded = true;
        if (item === anchor) { startingIds.push(entry.short); entry.direct = true; }
      }
      if (anchor.text !== undefined && anchor.citation.kind !== "source_revision") anchorsRead.add(anchor.id);
      const label = starting[index]!.selected_label;
      if (label !== undefined) selectedSubjects.push({ label, citationHash: canonicalSha256(anchor.citation) });
      for (const item of opened.items.filter(value => value.text === undefined)) register(item);
    }
    return startingIds;
  };

  const research = async (gate: AgenticModelGateV1, resolved: Pick<AgenticBriefV1, 'goal' | 'starting'>): Promise<void> => {
    const startingIds = await openStarting(resolved.starting);
    if (startingOnly && new Set(startingIds).size !== startingIds.length) {
      throw new AuthorityOperationError("invalid_request", "Starting evidence must be distinct");
    }
    if (resolved.goal.kind === "task") goal = Object.freeze({ kind: "task", task: fillAgenticTaskV1(resolved.goal.task, startingIds) });
    else goal = selectedSubjects.length ? { kind: "question", question: `${resolved.goal.question} (${selectedSubjects.map(subject => subject.label).join(', ')})` } : resolved.goal;

    if (options.driver !== undefined) {
      await drivenResearch(gate, options.driver);
      return;
    }

    let results: readonly ToolResult[] = [];
    let latest: ReadonlySet<string> = new Set();
    let idleSteps = 0;
    const readsCompleted = new Set<string>();
    for (;;) {
      assertLive();
      const roundStartedAt = now();
      // Key order matters: a stable head, then evidence that only grows, then what changes, so the provider reuses its cached prefix.
      const head = { ...goalFields(), ...context, scope, source_catalog: sourceCatalog };
      // Passing the shown entries can only shrink the list view, so this measure is an upper bound.
      const tailWith = (shownNow?: ReadonlySet<Entry>) => ({
        step: steps + 1, plan: planView(true), ...(ask ? { lists: listView(shownNow) } : { inventories: inventoryView() }), last_results: results, searches_done: [...searchesRun],
      });
      const room = researchBudget - bytes(JSON.stringify({ ...head, opened: [], seen: [], ...tailWith() }));
      let pad = scratchpad(room, latest);
      if (pad.left_out.length > 0) {
        pad = scratchpad(room - bytes(JSON.stringify({ left_out: { ids: [...entries.values()].map(entry => entry.short), note: LEFT_OUT_NOTE } })), latest);
      }
      if (startingOnly && pad.opened.length !== startingIds.length) break;
      researchPromptEntries = pad.read; researchPromptShown = pad.entries;
      const leftOut = pad.left_out.length === 0 ? {} : { left_out: { ids: pad.left_out, note: LEFT_OUT_NOTE } };
      const user = { ...head, opened: pad.opened, seen: pad.seen, ...leftOut, ...tailWith(new Set(pad.entries)) };
      const openIds = [...entries.values()].map(entry => entry.short);
      const finishAvailable = researchObservations.length > 0 || pad.read.length > 0 || [...entries.values()].some(entry => entry.full);
      const subjects = subjectEvidence([...pad.opened, ...pad.seen]);
      const stepSchema = createStepSchema(sourceCatalog.map(source => source.source), openIds, finishAvailable, listAvailable, ask, subjects.map(row => row.id), startingOnly, options.document_question !== undefined);
      let step: Step | { readonly clarification: PersonAnswerResponseV8 };
      report?.before_check(pad.read.filter(entry => entry.direct === true).map(entry => entry.item));
      try {
        step = await gate.withRepair(stepCall, researchPrompt, user, stepSchema, value => {
          const actions = object(value)?.actions;
          if (startingOnly && (!Array.isArray(actions) || actions.length !== 1 || object(actions[0])?.tool !== 'finish' ||
              Object.keys(object(object(actions[0])?.args) ?? { invalid: true }).length !== 0)) {
            throw new AgenticAskOutputErrorV1('Only a single finish action with empty args is allowed');
          }
          const clarification = Array.isArray(actions) && actions.find(action => object(action)?.tool === 'clarify');
          if (clarification) {
            return { clarification: clarifyFrom(object(clarification)?.args, subjects, actions.length === 1) };
          }
          const parsed = parseStep(value, { lists: ask, documentQuestion: options.document_question });
          if (startingOnly && parsed.parts.some(part => part.needs.some(need => need.evidence.some(id => !openIds.includes(id))))) {
            throw new AgenticAskOutputErrorV1('Evidence must cite the supplied starting items');
          }
          if (parsed.actions.length === 0) throw new AgenticAskOutputErrorV1('actions must contain a read action or a valid finish');
          for (const action of parsed.actions) {
            if (action.tool === 'list' && !listAvailable) throw new AgenticAskOutputErrorV1(LIST_UNAVAILABLE);
            if ((action.tool === 'search' || action.tool === 'list') && action.args.source !== undefined) {
              const source = readSource(action.args.source);
              if (!sourceCatalog.some(value => readSource(value.source) === source)) throw new AgenticAskOutputErrorV1(`source is unavailable; choose from ${sourceCatalog.map(value => value.source).join(', ')}`);
            }
            if (action.tool !== 'open') continue;
            if (entryOf(action.args.id ?? '') !== undefined) continue;
            throw new AgenticAskOutputErrorV1(openIds.length === 0
              ? `open is unavailable: no items have been discovered. Use ${listAvailable ? 'search or list' : 'search'} first.`
              : `open requires a discovered id from your scratchpad, such as ${openIds.slice(0, 12).join(', ')}`);
          }
          if (parsed.actions.every(action => action.tool === 'finish')) {
            const completionPlan = proposedPlan(parsed.parts);
            if (!actionOnly(parsed, completionPlan)) checkCompletion(completionPlan, finishAvailable);
          }
          return parsed;
        }, reason => stepRejections.push(cleanLine(reason, 600)));
      }
      catch (error) {
        if (isAbort(error, activeSignal) || !(error instanceof AgenticAskOutputErrorV1)) throw error;
        if (error instanceof AgenticModelStalledErrorV1) {
          researchStop = 'stalled';
          stepRejections.push(cleanLine(error.message, 600)); recordRound(roundStartedAt, []);
          break;
        }
        fallbacks += 1; researchStop = 'unusable_step';
        observeCoreModelCorrectionV1("research_unusable_step_stop");
        stepRejections.push(cleanLine(error.message, 600)); recordRound(roundStartedAt, []);
        break;
      }
      steps += 1;
      if ('clarification' in step) {
        clarification = step.clarification;
        researchStop = 'finished';
        recordRound(roundStartedAt, [roundView('clarify', {}, undefined)]);
        break;
      }
      plan = proposedPlan(step.parts);
      // Batched reads must be observed in another step before completion.
      const reads = step.actions.filter(action => action.tool !== "finish");
      mostReadsInAStep = Math.max(mostReadsInAStep, reads.length);
      if (reads.length === 0) {
        const identity = { tool_call_id: ++toolCalls, round: steps, tool: 'finish' } as const;
        observeCoreRuntimeDiagnosticV1({ kind: 'tool_request', ...identity, args: {} });
        acceptIntents(step);
        researchIncomplete = absenceUnconfirmed(plan);
        researchStop = 'finished';
        recordRound(roundStartedAt, [roundView("finish", {}, undefined)]);
        observeCoreRuntimeDiagnosticV1({ kind: 'tool_response', ...identity, result: { tool: 'finish' } });
        break;
      }
      const hadCitableEvidence = [...entries.values()].some(entry => entry.full);
      const novelty = () => evidenceNovelty + listNovelty;
      const before = hadCitableEvidence ? novelty() : retrievalProgress;
      const keys = reads.map(readKey);
      report?.reads(reads.some(action => action.tool !== "open"));
      const raw = await runReads(reads);
      const newWork = raw.some((value, index) => completedReads.has(value) && !readsCompleted.has(keys[index]!));
      raw.forEach((value, index) => { if (completedReads.has(value)) readsCompleted.add(keys[index]!); });
      results = raw.map((value, index) => lastResult(reads[index]!, value));
      report?.reads_done();
      const actions = reads.map((action, index) => roundView(action.tool, action.args, results[index], raw[index]));
      recordRound(roundStartedAt, actions);
      latest = new Set(actions.flatMap(action => [...action.result.opened, ...action.result.items]));
      const catalogIsExhaustivelyEmpty = entries.size === 0 && sourceCatalog.length > 0 && sourceCatalog.every(source => {
        const normalized = readSource(source.source);
        return normalized !== undefined && exhaustivelyEmptySources.has(normalized);
      });
      if (catalogIsExhaustivelyEmpty) {
        researchIncomplete = false;
        researchStop = 'empty_catalog';
        observeCoreModelCorrectionV1("research_empty_catalog_stop");
        break;
      }
      const progressed = (hadCitableEvidence ? novelty() : retrievalProgress) > before;
      idleSteps = progressed || newWork ? 0 : idleSteps + 1;
      if (idleSteps >= 2) { researchStop = 'no_progress'; observeCoreModelCorrectionV1("research_no_progress_stop"); break; }
    }
    if (plan.length === 0 && !intents.unsupported_action && !intents.document_update) plan = proposedPlan([{ question: partQuestion(goal.kind === "question" ? goal.question : goal.task), needs: [], notes: "" }]);
  };
  const drivenResearch = async (gate: AgenticModelGateV1, driver: AgenticResearchDriverV1): Promise<void> => {
    let serial: Promise<unknown> = Promise.resolve();
    let terminal: unknown;
    let finished = false;
    let admittedSubjects: readonly SubjectEvidence[] = [];
    const packets = new Map<Sha256Digest, { readonly read: readonly Entry[]; readonly shown: readonly Entry[]; readonly subjects: readonly SubjectEvidence[]; readonly observations: readonly AskResearchObservationV1[] }>();
    const seenObservations = new Set<AskResearchObservationV1>();
    let turnActions: AgenticResearchActionV1[] = [], turnStarted = 0;
    const closeTurn = () => { if (turnActions.length > 0) recordRound(turnStarted, turnActions); turnActions = []; };
    const addAction = (started: number, action: AgenticResearchActionV1) => {
      if (turnActions.length === 0) turnStarted = started;
      turnActions.push(action);
      mostReadsInAStep = Math.max(mostReadsInAStep, turnActions.filter(value => value.tool !== 'finish').length);
    };
    // The Claude Agent SDK keeps earlier tool results, so a body already sent is the first cut to a preview.
    const view = (selected: readonly Entry[], extra: ToolResult = {}, observations: readonly AskResearchObservationV1[] = [], lists?: readonly string[]) => {
      let read = selected.filter(entry => entry.item.text !== undefined && (entry.opened || bytes(entry.item.text) <= PASSAGE_BYTES));
      const listed = ask ? listView(new Set([...packets.values()].flatMap(value => value.shown).concat(selected))).filter(list => lists === undefined || lists.includes(list.id)) : [];
      const build = () => ({ ...extra,
        items: selected.map(entry => ({ ...describe(entry), ...(read.includes(entry) ? { text: entry.item.text, full: true } :
          { full: false, ...(entry.item.text === undefined ? {} : { preview: queryPreview(entry.item.text, entry.query) }) }) })),
        ...(ask ? { lists: listed } : { inventories: inventoryView() }),
      });
      let payload = build();
      if ('result' in extra) {
        const sent = new Set([...packets.values()].flatMap(value => value.read));
        read.sort((left, right) => Number(sent.has(left)) - Number(sent.has(right)));
        while (read.length > 0 && JSON.stringify(payload).length > DRIVEN_RESULT_CHARS) { read = read.slice(0, -1); payload = build(); }
      }
      report?.before_check(read.filter(entry => entry.direct === true).map(entry => entry.item));
      packets.set(canonicalSha256(payload), { read, shown: selected, subjects: subjectEvidence(payload.items), observations });
      return payload;
    };
    const initial = view([...entries.values()], { ...goalFields(), ...context, scope, source_catalog: sourceCatalog });
    // A request or tool call in flight has its own silence limit, so this timer runs only between them.
    const harness = new AbortController();
    let inFlight = 0;
    let harnessTimer: ReturnType<typeof setTimeout> | undefined;
    let harnessStalled: AgenticModelStalledErrorV1 | undefined;
    let closed = false;
    let stallHarness: (error: AgenticModelStalledErrorV1) => void = () => undefined;
    const silentHarness = new Promise<never>((_resolve, reject) => { stallHarness = reject; });
    silentHarness.catch(() => undefined);
    const quiet = () => {
      clearTimeout(harnessTimer);
      if (closed || inFlight > 0 || harnessStalled !== undefined) return;
      harnessTimer = setTimeout(() => {
        harnessStalled = new AgenticModelStalledErrorV1(options.silence_ms, 'the research harness');
        harness.abort(harnessStalled); stallHarness(harnessStalled);
      }, options.silence_ms);
    };
    const busy = async <T>(work: () => Promise<T>): Promise<T> => {
      if (harnessStalled !== undefined) throw harnessStalled;
      inFlight += 1; clearTimeout(harnessTimer);
      try { return await work(); } finally { inFlight -= 1; quiet(); }
    };
    const signal = AbortSignal.any([activeSignal, harness.signal]);
    const start = (admitted: AgenticResearchDriverV1): Promise<void> => {
      quiet();
      return admitted.run({ initial, list_available: listAvailable, question: ask,
        ...(options.document_question !== undefined ? { document_review: true as const } : {}),
        ...(options.clarification_question !== undefined && ask ? { research_clarification: true as const } : {}), signal, silence_ms: options.silence_ms,
        model_request: (request, forward) => busy(() => gate.external({ ...request, before_forward: () => {
          closeTurn(); steps += 1;
          const present = (request.payload_digests ?? []).map(digest => packets.get(digest)).filter(value => value !== undefined);
          researchPromptEntries = [...new Set(present.flatMap(value => value.read))];
          researchPromptShown = [...new Set(present.flatMap(value => value.shown))];
          // Only an admitted request that carries a result has seen it, never token counting or an omitted packet.
          for (const observation of present.flatMap(value => value.observations)) seenObservations.add(observation);
          admittedSubjects = present.flatMap(value => value.subjects);
        } }, forward)),
        call: (tool, args) => busy(() => {
          const next = serial.then(async () => {
            if (terminal !== undefined) throw terminal;
            assertLive();
            if (finished) return { accepted: true, finished: true };
            const started = now();
            try {
              if (tool === 'clarify') {
                clarification = clarifyFrom(args, admittedSubjects);
                researchStop = 'finished';
                finished = true;
                addAction(started, roundView('clarify', {}, undefined));
                return { accepted: true, finished: true };
              }
              if (tool === 'finish') {
                const value = parseAgenticDriverFinishV1(args, ask, options.document_question);
                // The SDK declares its needs only at finish, so any read it has seen can support them.
                const candidate = proposedPlan(value.parts).map(part => ({ ...part, needs: part.needs.map(need => ({ ...need, observations_before: 0 })) }));
                for (const part of candidate) for (const need of part.needs) for (const id of need.evidence) {
                  if (entryOf(id) === undefined && !listsInOrder().some(list => list.id === id)) throw new AgenticAskOutputErrorV1('Cite only returned E/L ids');
                }
                // A driver can report completed=false for a plain no-match, so closed needs are still checked.
                const unconfirmed = absenceUnconfirmed(candidate);
                const completed = value.completed || (ask && !unconfirmed && candidate.every(part => part.needs.every(need => need.status !== 'open')));
                if (completed && !actionOnly(value, candidate)) checkCompletion(candidate, seenObservations.size > 0 || [...entries.values()].some(entry => entry.full), [...seenObservations]);
                plan = candidate; finished = true; researchIncomplete = !completed || unconfirmed; researchStop = 'finished';
                acceptIntents(value);
                addAction(started, roundView('finish', {}, undefined));
                return { accepted: true, completed: !researchIncomplete };
              }
              if (tool !== 'search' && tool !== 'open' && tool !== 'list') throw new AgenticAskOutputErrorV1('Unknown research tool');
              if (tool === 'list' && !listAvailable) throw new AgenticAskOutputErrorV1(LIST_UNAVAILABLE);
              const parsed = parseStep({ parts: [], actions: [{ tool, args }] }, { lists: ask });
              const action = parsed.actions[0]!;
              if (tool === 'open' && entryOf(action.args.id ?? '') === undefined) throw new AgenticAskOutputErrorV1('Open only a returned E id');
              report?.reads(tool !== 'open');
              const observationsBefore = researchObservations.length;
              let raw: ToolResult;
              try { raw = await run(action); } finally { report?.reads_done(); }
              assertLive();
              const summarized = lastResult(action, raw);
              const ids = new Set(['results', 'items', 'linked', 'opened'].flatMap(key => Array.isArray(summarized[key]) ? summarized[key] as string[] : []));
              if (tool === 'open' && action.args.id !== undefined) ids.add(action.args.id);
              const payload = view([...entries.values()].filter(entry => ids.has(entry.short)), { result: summarized }, researchObservations.slice(observationsBefore),
                typeof summarized.list === 'string' ? [summarized.list] : []);
              addAction(started, roundView(tool, action.args, summarized, raw));
              return payload;
            } catch (error) {
              // The SDK would keep calling tools after an access or transport failure, so only the model's own mistakes go back to it.
              if (!(error instanceof AgenticAskOutputErrorV1)) { terminal = error; throw error; }
              stepRejections.push(cleanLine(error.message, 600));
              return { error: error.message };
            }
          });
          serial = next.catch(() => undefined);
          return next;
        }),
      });
    };
    try {
      await Promise.race([silentHarness, driver.in_turn === undefined ? start(driver) : driver.in_turn(signal, start)]);
      await serial;
      if (terminal !== undefined) throw terminal;
      assertLive();
      if (!finished) { fallbacks += 1; researchStop = 'unusable_step'; observeCoreModelCorrectionV1('research_unusable_step_stop'); }
    } catch (error) {
      await serial;
      if (terminal !== undefined) throw terminal;
      if (isAbort(error, activeSignal) || !(error instanceof AgenticAskOutputErrorV1)) throw error;
      // An accepted finish stands, whatever a later SDK turn does.
      if (!finished) {
        researchStop = error instanceof AgenticModelStalledErrorV1 ? 'stalled' : 'unusable_step';
        if (researchStop !== 'stalled') { fallbacks += 1; observeCoreModelCorrectionV1('research_unusable_step_stop'); }
      }
    } finally { closed = true; clearTimeout(harnessTimer); closeTurn(); }
    if (plan.length === 0 && !intents.unsupported_action && !intents.document_update) plan = proposedPlan([{ question: partQuestion(goal.kind === 'question' ? goal.question : goal.task), needs: [], notes: '' }]);
  };

  const evidenceBundle = (gate: AgenticModelGateV1, researchStartedAt: number): Omit<AgenticEvidenceBundleV1, "trigger"> => {
    const cited = citedShorts();
    const observed = options.observed();
    const { calls, repairs, generations, invocation_digests } = gate.stats();
    const usage = (field: "input_tokens" | "output_tokens" | "total_tokens"): number | null => {
      const values = generations.filter(entry => entry.role === "step").map(entry => entry.usage?.[field]);
      return values.length === 0 || values.some(value => typeof value !== "number") ? null : values.reduce<number>((total, value) => total + (value as number), 0);
    };
    const items: AgenticEvidenceBundleItemV1[] = [...entries.values()].sort((left, right) => Number(left.short.slice(1)) - Number(right.short.slice(1))).map(entry => Object.freeze({
      short: entry.short, source: selectorOf(entry.item), item: entry.item,
      full: entry.full, opened: entry.opened, preloaded: entry.preloaded === true, touched: entry.touched,
      ...(entry.query === undefined ? {} : { query: entry.query }), cited_by_plan: cited.has(entry.short),
    }));
    const listRecords = ask ? listsInOrder().map(state => listEvidence(state)) : [];
    return Object.freeze({
      schema_version: 1 as const, kind: "echo-agentic-evidence-bundle-v1" as const, goal, budget: brief.budget,
      plan: planView() as readonly AgenticResearchPartV1[], items: Object.freeze(items), ...(ask ? { lists: Object.freeze(listRecords) } : {}),
      unreadable_starting: Object.freeze([...unreadableStarting]), rounds: Object.freeze([...rounds]),
      coverage: Object.freeze({ reads: Object.freeze(readCoverage.map(read => Object.freeze({ ...read }))), inventories: Object.freeze(inventoryView().map(({ args, ...inventory }) => Object.freeze({ source: args.source, ...inventory }))), notices: Object.freeze([...notice]) }),
      stop: Object.freeze({ reason: researchStop, completed: !researchIncomplete, ...intents }),
      cost: Object.freeze({ rounds: steps, model_calls: calls, repairs, fallbacks, input_tokens: usage("input_tokens"), output_tokens: usage("output_tokens"), total_tokens: usage("total_tokens"),
        model_ms: Math.max(0, Math.round(observed.model_ms)), desk_ms: Math.max(0, Math.round(observed.desk_ms)), elapsed_ms: Math.max(0, Math.round(now() - researchStartedAt)) }),
      gathered_for: Object.freeze({ scope: desk.scope, checked_at: observed.checked_at }),
      server: Object.freeze({ receipts: Object.freeze([...receipts]), invocation_digests, generations }),
    });
  };

  return Object.freeze({
    openStarting,
    gate_hooks: Object.freeze({
      // An item counts as read only once an admitted call has carried its full text.
      before_call: (role: AgenticAskModelRoleV1) => {
        if (role !== 'step') return;
        for (const entry of researchPromptEntries) {
          if (!entry.full) evidenceNovelty += 1;
          entry.full = true;
        }
        for (const entry of researchPromptShown) entry.shown = true;
        const direct = (prompted: readonly Entry[]) => prompted.filter(entry => entry.direct === true).map(entry => entry.item);
        report?.given(direct(researchPromptEntries), direct(researchPromptShown));
      },
    }),
    get clarification() { return clarification; },
    progress: () => Object.freeze({
      receipts, rounds: steps, fallbacks, searches: searchesRun.length, search_hits: searchHits, retrieved_tickets: retrievedTickets.size,
      refused_reads: refusedReadsCount, repeated_refusals: repeatedRefusals, unchecked_items: uncheckedItems, sources_looked_at: sourcesLookedAt.size, most_reads_in_a_step: mostReadsInAStep,
    }),
    async run(gate: AgenticModelGateV1, resolved: Pick<AgenticBriefV1, 'goal' | 'starting'> = brief) {
      const researchStartedAt = now();
      await research(gate, resolved);
      // After a failed clarify the writer could answer for the wrong subject, so unfinished research fails.
      if (triedClarification && !clarification && (researchIncomplete || researchStop !== 'finished')) {
        throw new AuthorityOperationError('unavailable', 'Research could not distinguish the subjects');
      }
      return evidenceBundle(gate, researchStartedAt);
    },
  });
}
