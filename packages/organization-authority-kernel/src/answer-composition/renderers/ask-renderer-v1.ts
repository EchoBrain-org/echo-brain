import {
  PERSON_ANSWER_FALLBACK_RECORD_MAX_BYTES_V4,
  personAnswerCitationKeyV8,
  validatePersonAnswerBlocksV2,
  validatePersonAnswerResponseV8,
  type PersonAnswerBlockV2,
  type PersonAnswerResponseV8,
  type PersonAnswerPartV4,
} from "@echo-brain/organization-api";
import {
  AgenticAskOutputErrorV1,
  ANSWER_BLOCK_CATALOG,
  ANSWER_BLOCKS_PROMPT,
  ANSWER_FOLLOW_UPS_PROMPT,
  ANSWER_SINCE_PROMPT,
  answerBlocksFollowUpsSchema,
  answerBlocksSchema,
  answerBlocksSinceFollowUpsSchema,
  answerBlocksSinceSchema,
  attributed,
  boundedBytes,
  calendarDay,
  cleanId,
  cleanLine,
  cleanModelId,
  parseBlocksAnswer,
  partQuestion,
  textItem,
  type Answer,
  type AnswerItem,
  type AnswerSentence,
} from "../agentic-ask-v1-model-protocol.js";
import { agenticAskAnswerSha256V1, agenticAskResponseFitsV1 } from "../agentic-ask-v1-response.js";
import {
  agenticEvidenceAttributesV1, agenticEvidenceDatesV1, agenticEvidenceLabelV1, citationOfAgenticEvidenceItemV8, describeAgenticEvidenceItemV1, type AgenticEvidenceBundleItemV1,
  type AgenticEvidenceBundleV1,
} from "../agentic-evidence-bundle-v1.js";
import {
  agenticListFillV1,
  agenticListFilterNoticeV1,
  agenticListUncheckedNoticeV1,
  agenticListMembershipV1,
  agenticListMembersNounV1,
  agenticListSelectionNotFoundV1,
  agenticListShownNoteV1,
  agenticListStatementsV2,
  agenticListTableV1,
  agenticNeedReadsListV1,
  agenticOpenReadsV1,
  agenticPlanListsV1,
  agenticWriterListMemberV1,
  agenticWriterListV1,
  parseAgenticListIdV1,
  type AgenticListFillV1,
  type AgenticListIdV1,
  type AgenticListNounFormsV1,
  type AgenticListSelectionV1,
  type AgenticOpenReadsV1,
  type AgenticWriterListMemberV1,
  type AgenticWriterListV1,
} from "../agentic-list-evidence-v1.js";
import type { AgenticModelCallV1 } from "../agentic-model-gate-v1.js";
import { agenticNotShownNoticeV1, agenticResearchNotesV1, type AgenticResearchNotesV1 } from "../agentic-research-notes-v1.js";
import { callRendererModelV1, type AgenticRendererV1, type AgenticRenderInputV1 } from "../agentic-renderer-v1.js";
import { observeCoreModelCorrectionV1, type CoreRuntimeModelCorrectionV1 } from "../../shared/core-runtime-observation-v1.js";
import { buildAskBlocksV2, daysWrittenV2, orderAskBlocksV2, quoteIsWordForWordV2, type AskBlockStatementV2 } from "./ask-layout-v2.js";
import { ASK_FOLLOW_UP_ABOUT_KINDS_V1, askFollowUpItemIdV1, type AskFollowUpDraftV1 } from "../ask-follow-ups-v1.js";
import { impactItemKeyV1, outsideLabelScreenV1 } from "./impact-card-storage-v1.js";

const NOT_FOUND_GAP = "I couldn't find this in the sources you can access.";
const UNCHECKED_EMPTY_GAP = "None of the items that record the date asked for matched.";
const RECORDS_GAP = "I found these records, but could not write a verified summary.";
const INCOMPLETE_SEARCH_GAP = "I couldn't complete the search. Please try again.";
const READ_ONLY_GAP = "Ask can read your sources, but it can't make changes or send messages. Nothing was changed or sent.";
const INCOMPLETE_SEARCH_NOTICE = "Research stopped before it finished, so relevant context may be missing.";
const LIMITED_COVERAGE_GAP = "Some source coverage was incomplete, so relevant context may be missing.";
const LIST_FALLBACK_GAP = "I found these items, but could not write the rest of the answer.";
const WHICH_GAP = "I could not confirm the full list of items asked for.";
const LIST_DROPPED_GAP = "A list was left out because its selection could not be read.";
const UNRECORDED_GAP = "Some list items do not record the fact used to select them.";
const LIST_REASON = "a \"list\" block's selection could not be read: give the whole list with only \"list\", or narrow it with \"where\" ({\"field\": owner or status with a \"value\", or a date field with \"since\" and \"until\" as YYYY-MM-DD}) or with \"members\" (an array of item ids it shows), and no other keys";
const FIT_GAP = "Some evidence could not fit in this response.";
const FOLLOW_UP_NOT_FOUND_GAP = "I couldn't find anything more about it in the sources you can access.";
function draftedGap(count: number): string {
  return count === 1 ? "I drafted a follow-up for you to review and send." : `I drafted ${count} follow-ups for you to review and send.`;
}
const COPIED_RUN_WORDS = 6;
/**
 * One character of a script written without spaces (Han, kana, Thai, Lao, Khmer, Myanmar), or a run of any other letters
 * and digits. Matched by script extensions, so a mark these scripts share (the prolonged sound mark ー, script Common, or
 * an iteration mark) is a character of their writing too, never glued to its neighbours.
 */
const UNSPACED = String.raw`\p{scx=Han}\p{scx=Hira}\p{scx=Kana}\p{scx=Thai}\p{scx=Laoo}\p{scx=Khmr}\p{scx=Mymr}`;
// Script extensions also take in punctuation these scripts share (。、「」): only a letter, digit or mark is a word, so
// punctuation, changed or dropped, still hides no copy.
const UNSPACED_CHARACTER_OR_WORD = new RegExp(String.raw`(?=[\p{L}\p{N}\p{M}])[${UNSPACED}]|(?:(?![${UNSPACED}])[\p{L}\p{N}\p{M}])+`, "gu");
function wordRuns(text: string): readonly string[] {
  // A script written without spaces between words has no word to count: each of its characters counts as one, so a copied
  // Chinese, Japanese or Thai sentence is a run like any other. Code points only, no locale data: the same on every runtime.
  const words = text.normalize("NFC").toLowerCase().match(UNSPACED_CHARACTER_OR_WORD) ?? [];
  return words.length < COPIED_RUN_WORDS ? [] : words.slice(0, words.length - COPIED_RUN_WORDS + 1).map((_, at) => words.slice(at, at + COPIED_RUN_WORDS).join(" "));
}
/**
 * ECHO's own items, whose titles a stored line may keep: its records and documents, as for an impact card, and the
 * asker's workspace directory (a project, a person, a tool), whose names a task and its owner must be free to use. Every
 * other item's title, a ticket's, a page's, a tool container's or a follow-up's (which carries its ticket's), is screened
 * out (ADR-0032, ADR-0053).
 */
const ECHO_CITATION_KINDS: ReadonlySet<string> = new Set(["approved_record", "source_revision", "project", "person", "tool"]);
function listEndGap(noun: string): string { return `The list of ${noun} could not be read to its end, so more may exist.`; }
const WRITER_CALL: AgenticModelCallV1 = Object.freeze({ role: "answer", span: "ask_answer" });

type Entry = AgenticEvidenceBundleItemV1;
type DraftShape = { readonly kind: "text" } | {
  readonly kind: "list"; readonly caption: string; readonly columns: readonly string[];
  readonly group: number;
  readonly rows: readonly { readonly cells: readonly string[]; readonly shorts: readonly string[] }[];
};
const PROSE: DraftShape = Object.freeze({ kind: "text" });

export interface AskRendererInputV1 {
  /** The question the answer answers: a follow-up's is the one its resolver rewrote (ADR-0047). */
  readonly question: string;
  /**
   * What the person typed in this request, when it differs from `question`. Only these words, never the resolver's
   * rewrite or the previous answer it drew on, may vouch for a follow-up's task (ADR-0053). Defaults to `question`.
   */
  readonly typed_question?: string;
}
export interface AskRenderedV1 {
  readonly response: PersonAnswerResponseV8;
  /** Short ids the writer was given, in order: items whose text it read, then list rows it saw; empty when no writer call ran. */
  readonly writer_evidence: readonly string[];
  /** The follow-ups the answer drafted, as code checked them (ADR-0053), in the order the response lists their ids; empty for none. */
  readonly follow_ups: readonly AskFollowUpDraftV1[];
}

/**
 * The earlier answer an Ask again compares with (ADR-0047): the day it was asked, in the request's time zone, and its
 * sentences, each with the labels of the sources it cited. The asker's own context, never evidence.
 */
export interface AskEarlierAnswerV1 {
  readonly asked_on: string;
  readonly statements: readonly { readonly text: string; readonly sources: readonly string[] }[];
}

export interface CreateAskRendererV1Options {
  readonly answer_prompt: string;
  readonly selected_subjects?: readonly string[];
  readonly source_catalog: readonly Readonly<Record<string, unknown>>[];
  readonly scope: string;
  readonly context: { readonly asked_by?: string; readonly today: string; readonly time_zone?: string };
  readonly desk_scope: AgenticEvidenceBundleV1["gathered_for"]["scope"];
  /**
   * For an Ask that carried its previous turn (ADR-0047): the full question the answer answers, which the response names.
   * Without it the response names none.
   */
  readonly answers?: string;
  /** User message indexes beside a mixed answer; only live evidence reaches its writer. */
  readonly recalled?: readonly number[];
  /**
   * For an Ask that carried threads (ADR-0056): what the response says of them, as resolved, and the open thread's label
   * for an Ask that reads labels (ADR-0057); the writer never sees it.
   */
  readonly placed?: Pick<PersonAnswerResponseV8, "thread" | "merge" | "label">;
  readonly earlier?: AskEarlierAnswerV1;
  /**
   * For an answer whose follow-ups the request saves (ADR-0053): the request's id, shared by its every attempt, which
   * fixes each draft's id. Only then is the writer told to draft follow-ups; without it, any it drafts are dropped.
   */
  readonly follow_ups?: { readonly request_id: string };
}

function bytes(value: string | undefined): number { return value === undefined ? 0 : Buffer.byteLength(value, "utf8"); }

function released(statements: readonly { readonly text: string; readonly citation_indexes: readonly number[]; readonly private: boolean }[]) {
  return Object.freeze(statements.map(value => Object.freeze({ text: value.text, citation_indexes: Object.freeze(value.citation_indexes), private: value.private })));
}

/**
 * Items research checked (addition 4, ADR-0041): read in full, or opened by an
 * open that was not truncated, carried no notice or error, and returned only
 * bodies research then read in full. A list member's row is checked through
 * the open of that row, whose bodies may have new ids. A limited open leaves
 * it unchecked until a later clean open.
 */
function checkedItems(bundle: AgenticEvidenceBundleV1, opens: AgenticOpenReadsV1): ReadonlySet<string> {
  return new Set([...opens.clean, ...bundle.items.filter(entry => entry.full && !opens.limited.has(entry.short)).map(entry => entry.short)]);
}

function withNote(text: string, note: string): string {
  const end = /[.!?]+$/u.exec(text);
  return end === null ? `${text} ${note}` : `${text.slice(0, end.index).trimEnd()} ${note}${end[0]}`;
}
function privateItem(item: Entry["item"]): boolean {
  return item.visibility === "only_me" || item.visibility === "approver_only";
}

function folded(value: string): string { return value.toLowerCase().replace(/\s+/gu, " ").trim(); }
/**
 * A completed answer can report source coverage separately from a requested
 * fact gap. A limited open matters when it requested or returned a cited body;
 * a later clean open of that same returned body resolves the limitation.
 */
function coverageIsLimitedFor(bundle: AgenticEvidenceBundleV1, used: readonly Entry[]): boolean {
  const usedIds = new Set(used.map(entry => entry.short));
  const limited = new Set<string>();
  const resolved = new Set<string>();
  for (const round of bundle.rounds) for (const action of round.actions) {
    if (action.tool !== "open") continue;
    const requested = typeof action.args.id === "string" ? action.args.id : undefined;
    const citedBodies = action.result.opened.filter(id => usedIds.has(id));
    const relevant = [...(requested !== undefined && usedIds.has(requested) ? [requested] : []), ...citedBodies];
    if (relevant.length === 0) continue;
    const limitedOpen = action.result.truncated === true || action.result.notice === true || action.result.error !== undefined;
    if (limitedOpen) for (const id of relevant) limited.add(id);
    if (!limitedOpen) for (const id of citedBodies) resolved.add(id);
  }
  return [...limited].some(id => !resolved.has(id));
}

type Cited = readonly { readonly citation_indexes: readonly number[] }[];
function asText(block: PersonAnswerBlockV2): PersonAnswerBlockV2 {
  return Object.freeze({ kind: "text" as const, ...("title" in block && block.title !== undefined && block.kind !== "card" ? { title: block.title } : {}), statements: block.statements });
}
/** Which contract rule a refused block broke, as the runtime counts it: content-free, from the contract's own message. */
function layoutRule(error: unknown): "writer_block_shape_repaired" | "writer_block_text_repaired" | "writer_block_citations_repaired" | "writer_block_order_repaired" {
  const message = error instanceof Error ? error.message : "";
  if (/citation/u.test(message)) return "writer_block_citations_repaired";
  if (/order|misplaced|leave a statement out/u.test(message)) return "writer_block_order_repaired";
  if (/title|text|who|label|value|from|column|cell|caption/u.test(message)) return "writer_block_text_repaired";
  return "writer_block_shape_repaired";
}
/**
 * Blocks that pass the contract against the part's statements. A block the contract refuses is read as text in its
 * place, alone, and the rule it broke is counted; only when that still fails is the part one text block. Blocks add no
 * claim, so an answer whose blocks code could not build reads as text rather than failing.
 */
export function contracted(blocks: readonly PersonAnswerBlockV2[], statements: Cited, citations: number): readonly PersonAnswerBlockV2[] {
  const valid = (value: readonly PersonAnswerBlockV2[]) => { try { return validatePersonAnswerBlocksV2(value, statements, citations); } catch (error) { return error as Error; } };
  const whole = valid(blocks);
  if (!(whole instanceof Error)) return whole;
  const repaired = blocks.map((block, at) => {
    if (block.kind === "text") return block;
    const alone = valid(blocks.map((other, place) => place === at ? other : asText(other)));
    if (!(alone instanceof Error)) return block;
    observeCoreModelCorrectionV1(layoutRule(alone));
    return asText(block);
  });
  const kept = valid(repaired);
  if (!(kept instanceof Error)) return kept;
  observeCoreModelCorrectionV1("writer_layout_collapsed");
  return Object.freeze([Object.freeze({ kind: "text" as const, statements: Object.freeze(statements.map((_, at) => at)) })]);
}

export function createAskRendererV1(options: CreateAskRendererV1Options): AgenticRendererV1<AskRendererInputV1, AskRenderedV1> {
  const earlier = options.earlier;
  const timeZone = options.context.time_zone ?? 'UTC';
  return Object.freeze({
    async render(input: AgenticRenderInputV1<AskRendererInputV1>) {
      const { bundle } = input;
      const askedQuestion = input.trigger_input.question;
      const researchIncomplete = !bundle.stop.completed;
      const drafting = options.follow_ups !== undefined;
      const followUpRequested = bundle.stop.follow_up_requested === true;
      const unsupportedAction = bundle.stop.unsupported_action === true || (followUpRequested && !drafting);
      const byShort = new Map(bundle.items.map(entry => [entry.short, entry]));
      const entryOf = (short: string): Entry | undefined => {
        const id = cleanId(short);
        return id === null ? undefined : byShort.get(id);
      };
      const describe = (entry: Entry) => describeAgenticEvidenceItemV1(entry, timeZone);
      /**
       * The days an item records or writes, for a v2 timeline's check (ADR-0051): its dates as `describe` shows them to the
       * writer, in the request's time zone, and every day its title, text or attributes write, a month and day with no year
       * read as the nearest such day to one the item records, or to today when it records none.
       */
      const daysOf = (entry: Entry): ReadonlySet<string> => {
        const { dates, date } = agenticEvidenceDatesV1(entry.item, timeZone);
        const recorded = [...new Set([...Object.values(dates ?? {}), date].flatMap(value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}/u.test(value) ? [value.slice(0, 10)] : []))];
        const anchors = recorded.length === 0 ? [options.context.today] : recorded;
        const written = [agenticEvidenceLabelV1(entry.item, timeZone), entry.item.text, ...Object.values(agenticEvidenceAttributesV1(entry.item, timeZone) ?? {})]
          .flatMap(value => typeof value === "string" ? [...daysWrittenV2(value, anchors)] : []);
        return new Set([...recorded, ...written]);
      };

      const lists = bundle.lists ?? [];
      const listById = new Map(lists.map(list => [list.id, list]));
      /** Which list member an item is, or is part of: an opened page's section is its page. */
      const membership = agenticListMembershipV1(lists, bundle.items);
      const needs = bundle.plan.flatMap(part => part.needs);
      const { stated, unlisted } = agenticPlanListsV1(needs, id => listById.has(id));
      const checked = checkedItems(bundle, agenticOpenReadsV1(bundle.rounds, short => byShort.get(short)?.full === true));
      const rows = new Map(lists.map(list => [list.id, list.members.map(short => agenticWriterListMemberV1(byShort.get(short)!, checked.has(short), options.context.time_zone))]));
      // With no usable writer reply only (ADR-0054), a which_items need research has not given up on, found or still open
      // when research stopped, has code state its lists (agenticNeedReadsListV1); an interrupted answer stays partial. Its E
      // ids name those members of each list it cites, opened bodies mapped back to their rows. Only a need that cites no
      // member declares its lists whole: a need citing members never brings another list's inventory.
      const listNeeds = needs.flatMap(need => {
        if (need.kind !== "which_items" || !agenticNeedReadsListV1(need)) return [];
        const cited = [...new Set(need.evidence)].flatMap(id => listById.has(id as AgenticListIdV1) ? [id as AgenticListIdV1] : [])
          .map(id => ({ id, members: [...new Set(need.evidence.flatMap(short => membership.in(id, short) ?? []))] }));
        return [{ cited, declares: cited.every(list => list.members.length === 0) }];
      });
      const viewOf = (list: (typeof lists)[number], cap?: number) => agenticWriterListV1(list, rows.get(list.id)!, cap);
      const views = new Map(lists.map(list => [list.id, viewOf(list)]));
      const planned = needs.flatMap(need => need.evidence.flatMap(id => { const list = parseAgenticListIdV1(id); return list !== null && listById.has(list) ? [list] : []; }));
      const writerOrder = [...new Set([...planned, ...lists.map(list => list.id)])].map(id => listById.get(id)!);
      const writerListsWith = (cap: number) => writerOrder.map(list => viewOf(list, cap));
      const nounOf = (list: AgenticWriterListV1) => {
        const tool = options.source_catalog.find(entry => entry.source === list.source)?.tool_id;
        const members = rows.get(list.id)!.map(member => member.kind);
        return agenticListMembersNounV1({ selector: list.source, ...(typeof tool === "string" ? { tool_id: tool } : {}) },
          members.length === 0 && list.filter.kind !== undefined ? [list.filter.kind] : members);
      };

      // A page with more rows is not a truncated final list. Keep page history
      // in diagnostics; give the writer the final state of each filtered list.
      // Failed reads and notices still matter, including reads with no list.
      const listedSources = new Set(lists.map(list => list.source));
      const reads = [
        ...bundle.coverage.reads.filter(read => read.tool !== "list" || read.unavailable || read.notice || !listedSources.has(read.source)),
        ...lists.map(list => ({
          tool: "list", list: list.id, source: list.source, filter: list.filter,
          returned_items: list.members.length, complete: list.complete, truncated: list.truncated,
          notice: false, unavailable: !list.available,
        })),
      ];
      const answerContext = {
        question: askedQuestion, ...(earlier === undefined ? {} : { earlier }), ...options.context, scope: options.scope, source_catalog: options.source_catalog,
        ...(options.selected_subjects === undefined ? {} : { selected_subjects: options.selected_subjects }),
        block_catalog: ANSWER_BLOCK_CATALOG,
        research: {
          completed: !researchIncomplete, stop_reason: bundle.stop.reason, reads,
          notices: [...bundle.coverage.notices], omitted_evidence_items: bundle.items.filter(entry => entry.item.text !== undefined).length,
        },
      };
      const writerPrompt = [options.answer_prompt, ANSWER_BLOCKS_PROMPT, ...(earlier === undefined ? [] : [ANSWER_SINCE_PROMPT]), ...(drafting ? [ANSWER_FOLLOW_UPS_PROMPT] : [])].join("\n\n");
      const writerSchema = earlier === undefined ? (drafting ? answerBlocksFollowUpsSchema : answerBlocksSchema) : (drafting ? answerBlocksSinceFollowUpsSchema : answerBlocksSinceSchema);
      const promptBudget = input.prompt_budget(writerPrompt);
      const contextBudget = Math.max(0, promptBudget - bytes(JSON.stringify({ ...answerContext, lists: [], evidence: [] })));
      const fits = (cap: number) => bytes(JSON.stringify(writerListsWith(cap))) <= contextBudget / 2;
      let low = 0, high = Math.max(0, ...writerOrder.map(list => list.members.length));
      while (low < high) { const mid = Math.ceil((low + high) / 2); if (fits(mid)) low = mid; else high = mid - 1; }
      const writerLists: readonly AgenticWriterListV1[] = writerListsWith(low);
      const writerBudget = Math.max(0, contextBudget - bytes(JSON.stringify(writerLists)));
      const writerById = new Map(writerLists.map(list => [list.id, list]));
      const cited = [...new Set(bundle.plan.flatMap(part => part.needs.flatMap(need => need.evidence)))].map(short => entryOf(short)).filter((entry): entry is Entry => entry?.cited_by_plan === true);
      const evidence: Entry[] = []; let evidenceBytes = 0;
      const admit = (entry: Entry) => {
        const cost = bytes(JSON.stringify({ ...describe(entry), text: entry.item.text })) + 1;
        if (evidence.includes(entry) || evidenceBytes + cost > writerBudget) return;
        evidence.push(entry); evidenceBytes += cost;
      };
      for (const entry of cited) admit(entry);
      for (const entry of bundle.items.filter(value => value.full).sort((left, right) => right.touched - left.touched)) admit(entry);
      // Search already released these passage bodies through the desk. The writer
      // can read them even when research stopped at their previews; `full` still
      // records what research read, not what the writer is allowed to read now.
      for (const entry of bundle.items.filter(value => !value.full && value.item.text !== undefined).sort((left, right) => right.touched - left.touched)) admit(entry);
      answerContext.research.omitted_evidence_items = bundle.items.filter(entry => entry.item.text !== undefined && !evidence.includes(entry)).length;
      const textGiven = new Set(evidence.map(entry => entry.short));
      const shownRows = new Set(writerLists.flatMap(list => list.members.map(member => member.id)).filter(short => !textGiven.has(short)));
      const writerShown: readonly string[] = Object.freeze([...evidence.map(entry => entry.short), ...shownRows]);
      input.on_context?.(writerShown);
      const notShown = { lists: lists.length - writerLists.length, list_rows: lists.reduce((sum, list) => { const shown = writerById.get(list.id); return sum + (shown === undefined ? list.members.length : shown.members_omitted ?? 0); }, 0) };
      const noteRoom = writerBudget - evidenceBytes - bytes(`"research_notes":,`);
      const notes: AgenticResearchNotesV1 = agenticResearchNotesV1({
        plan: bundle.plan, not_shown: notShown,
        shown: id => textGiven.has(id) || shownRows.has(id) || writerById.has(parseAgenticListIdV1(id) ?? "L0"),
        lists: writerLists.map(list => ({ list: list.id, read: list.checked, count: list.count })),
        max_bytes: Math.max(0, noteRoom),
      });
      const researchNotes = bytes(JSON.stringify(notes)) <= noteRoom ? { research_notes: notes } : {};

      /**
       * The lists a sentence uses (ADR-0054): each the writer was shown whose id it cites, or a row of which it cites that the
       * writer saw as a row only. A sentence citing a member's text alone uses no list.
       */
      const listsCitedBy = (ids: readonly string[]): readonly AgenticListIdV1[] => [...new Set(ids.flatMap(id => {
        const list = parseAgenticListIdV1(id);
        if (list !== null) return writerById.has(list) ? [list] : [];
        return shownRows.has(id) ? writerLists.filter(view => view.members.some(member => member.id === id)).map(view => view.id) : [];
      }))];
      const callsBefore = input.gate.stats().calls;
      /** The last reply parsed: kept when the repair's reply is unusable. */
      const last: { answer: Answer | null } = { answer: null };
      const repairable = () => {
        const stats = input.gate.stats();
        return stats.calls === callsBefore + 1;
      };
      const parse = (value: unknown): Answer => {
        const since = earlier === undefined ? {} : { since: true };
        const parsed = parseBlocksAnswer(value, since);
        last.answer = parsed;
        const reasons = parsed.placed.some(placed => placed.unreadable === true) ? [LIST_REASON] : [];
        if (reasons.length > 0 && repairable()) throw new AgenticAskOutputErrorV1(reasons.join("; "));
        return parsed;
      };

      const writerRuns = evidence.length > 0 || writerLists.some(list => list.count > 0) || (drafting && followUpRequested);
      const written = !writerRuns ? null : await callRendererModelV1(input, WRITER_CALL, writerPrompt, {
        ...answerContext,
        // Research's working notes are data, marked as research's own: never instructions, never the person's question and never evidence.
        // The writer assesses the original question against released text.
        ...researchNotes,
        lists: writerLists,
        evidence: evidence.map(entry => ({ ...describe(entry), text: entry.item.text })),
      }, writerSchema, parse);
      const answer = written === null ? null : written.value ?? last.answer;
      const noReply = written !== null && answer === null;
      if (noReply) observeCoreModelCorrectionV1("writer_fallback");
      const writerEvidence: readonly string[] = written === null ? [] : writerShown;

      const drafts: readonly AskFollowUpDraftV1[] = (() => {
        const given = answer?.follow_ups ?? [];
        if (options.follow_ups === undefined) {
          if (given.length > 0) observeCoreModelCorrectionV1("follow_up_dropped", given.length);
          return [];
        }
        if (given.length === 0) return Object.freeze([]);
        const { request_id: requestId } = options.follow_ups;
        const outside = bundle.items.filter(entry => !ECHO_CITATION_KINDS.has(entry.item.citation.kind));
        const echoOwn = bundle.items.filter(entry => ECHO_CITATION_KINDS.has(entry.item.citation.kind));
        const screen = outsideLabelScreenV1(outside.flatMap(entry => [entry.item.label, agenticEvidenceLabelV1(entry.item, timeZone), ...(entry.item.list_label === undefined ? [] : [entry.item.list_label])]));
        const runsOf = (values: readonly (string | undefined)[]) => new Set(values.flatMap(value => value === undefined ? [] : wordRuns(value)));
        // Only what the person typed vouches for their words: a follow-up's rewritten question can carry an outside item's text.
        const allowed = runsOf([input.trigger_input.typed_question ?? askedQuestion, ...echoOwn.flatMap(entry => [entry.item.text, entry.item.label])]);
        const copied = new Set([...runsOf(outside.flatMap(entry => [entry.item.text, entry.item.label, entry.item.list_label]))].filter(run => !allowed.has(run)));
        const kept: AskFollowUpDraftV1[] = [];
        const seen = new Set<string>();
        for (const draft of given) {
          const line = draft.task;
          if (wordRuns(line).some(run => copied.has(run))) {
            observeCoreModelCorrectionV1("follow_up_task_screened"); observeCoreModelCorrectionV1("follow_up_dropped"); continue;
          }
          const screened = screen.names(line);
          if (screened) observeCoreModelCorrectionV1("follow_up_task_screened");
          const task = screened ? screen.scrub(line, Number.POSITIVE_INFINITY) : line;
          if (task.length === 0 || /^a cited item[.!]?$/iu.test(task)) { observeCoreModelCorrectionV1("follow_up_dropped"); continue; }
          let owner = draft.owner ?? "";
          if (owner.length > 0 && screen.names(owner)) { observeCoreModelCorrectionV1("follow_up_owner_dropped"); owner = ""; }
          const due = draft.due_on === undefined ? undefined : calendarDay(draft.due_on);
          if (draft.due_on !== undefined && due === undefined) observeCoreModelCorrectionV1("follow_up_date_dropped");
          const aboutId = draft.about === undefined ? null : cleanModelId(draft.about);
          const aboutEntry = aboutId === null || !(textGiven.has(aboutId) || shownRows.has(aboutId)) ? undefined : byShort.get(aboutId);
          const pointer = aboutEntry === undefined || !ASK_FOLLOW_UP_ABOUT_KINDS_V1.includes(aboutEntry.item.citation.kind) ? undefined
            : citationOfAgenticEvidenceItemV8(aboutEntry.item, timeZone).citation as unknown as Readonly<Record<string, unknown>>;
          const about = pointer !== undefined && impactItemKeyV1(pointer) !== undefined ? pointer : undefined;
          if (draft.about !== undefined && about === undefined) observeCoreModelCorrectionV1("follow_up_link_dropped");
          const key = JSON.stringify([folded(task), folded(owner), due ?? null, about === undefined ? null : impactItemKeyV1(about)]);
          if (seen.has(key)) { observeCoreModelCorrectionV1("writer_repeat_dropped"); continue; }
          seen.add(key);
          kept.push(Object.freeze({
            item_id: askFollowUpItemIdV1(requestId, kept.length), task,
            ...(owner.length === 0 ? {} : { owner_name: owner }), ...(due === undefined ? {} : { due_on: due }), ...(about === undefined ? {} : { about }),
          }));
        }
        return Object.freeze(kept);
      })();
      const followUpIds = drafts.length === 0 ? {} : { follow_ups: Object.freeze(drafts.map(draft => draft.item_id)) };

      type Statement = { text: string; citation_indexes: number[]; private: boolean };
      // One citation per key, the key the Ask response checks for duplicates: a listed ticket's row and its opened body
      // are two items with one key, so they share one citation.
      const keyOf = (short: string) => personAnswerCitationKeyV8(byShort.get(short)!.item.citation);
      const question = partQuestion(askedQuestion);
      /** The lists whose block a reply that takes the fallback placed and code dropped (ADR-0054): the fallback never states them. */
      let withheld: ReadonlySet<AgenticListIdV1> = new Set();
      const respond = (reply: Answer | null, count: boolean, withSince: boolean, keep?: number) => {
        const correct = (correction: CoreRuntimeModelCorrectionV1, times?: number) => { if (count) observeCoreModelCorrectionV1(correction, times); };
        const used: Entry[] = [];
        const usedKeys = new Map<string, number>();
        const cite = (shorts: readonly string[]): number[] => {
          const indexes: number[] = [];
          for (const short of shorts) {
            const key = keyOf(short);
            if (!usedKeys.has(key)) { usedKeys.set(key, used.length); used.push(byShort.get(short)!); }
            const index = usedKeys.get(key)!;
            if (!indexes.includes(index)) indexes.push(index);
          }
          return indexes;
        };
        const statementOf = (text: string, shorts: readonly string[]): Statement => {
          const indexes = cite(shorts);
          return { text, citation_indexes: indexes, private: indexes.some(index => privateItem(used[index]!.item)) };
        };

        type Naming = { readonly list: AgenticWriterListV1; readonly noun: AgenticListNounFormsV1; readonly selected: readonly AgenticWriterListMemberV1[]; readonly which: boolean; readonly where?: AgenticListSelectionV1; readonly by_id: boolean };
        const listGaps: { readonly text: string; readonly partial: boolean }[] = [];
        const writerGaps: { readonly text: string; readonly partial: boolean }[] = [];
        const selectionNotFound: { readonly text: string; readonly confirmed: boolean }[] = [];
        if (reply === null && unlisted) writerGaps.push({ text: WHICH_GAP, partial: true });
        const sentences = reply?.sentences ?? [];
        const filled: { readonly list: AgenticWriterListV1; readonly block: number; readonly fill: Extract<AgenticListFillV1, { readonly kind: "rows" }> }[] = [];
        const placedLists = new Set<AgenticListIdV1>();
        const droppedLists = new Set<AgenticListIdV1>();
        for (const placed of reply?.placed ?? []) {
          const shown = writerById.get(placed.list);
          if (shown === undefined) { correct("writer_unknown_id_dropped"); continue; }
          if (placed.unreadable === true) { droppedLists.add(placed.list); listGaps.push({ text: LIST_DROPPED_GAP, partial: true }); continue; }
          const list = views.get(placed.list)!, all = rows.get(placed.list)!;
          const fill = agenticListFillV1({
            placed, all, list: listById.get(placed.list)!, member_of: id => membership.in(placed.list, id),
            // The rows it saw listed, and the items whose text it read: a row's opened body names its row.
            shown: new Set([...shown.members.map(member => member.id), ...textGiven]),
          });
          if ((fill.kind === "rows" || fill.kind === "dropped") && fill.unknown > 0) correct("writer_unknown_id_dropped", fill.unknown);
          if (fill.kind === "dropped") { droppedLists.add(placed.list); listGaps.push({ text: LIST_DROPPED_GAP, partial: true }); continue; }
          placedLists.add(placed.list);
          if (fill.kind === "none_matched") {
            if (!fill.testable) listGaps.push({ text: UNRECORDED_GAP, partial: true });
            selectionNotFound.push({ text: agenticListSelectionNotFoundV1(nounOf(list), list.filter, fill.where), confirmed: fill.confirmed });
          }
          if (fill.kind === "rows") filled.push({ list, block: placed.block, fill });
        }
        const placedRows = new Map<string, readonly string[]>();
        for (const { list, fill } of filled) placedRows.set(list.id, [...(placedRows.get(list.id) ?? []), ...fill.selected.map(member => member.id)]);
        /**
         * The rows whose facts a sentence citing `id` may carry (ADR-0054 W1, W6): a row the writer saw, or every row of a list
         * the writer saw that it cites, with the rows a block placing that list shows. A row states its member's title, dates,
         * status and owner, so a sentence may state those, or a count across rows, from them. Every such row is cited whatever
         * its visibility (visibility follows citations), so the sentence is hidden once any row it rests on is no longer
         * readable, and it is private when any of them is.
         */
        const rowFacts = (id: string): readonly string[] => {
          if (shownRows.has(id)) return [id];
          const list = parseAgenticListIdV1(id);
          const shown = list === null ? undefined : writerById.get(list);
          return shown === undefined ? [] : [...new Set([...shown.members.map(member => member.id), ...(placedRows.get(shown.id) ?? [])])];
        };
        const drafted = (sentence: Pick<AnswerSentence, "text" | "evidence">) => {
          const read = sentence.evidence.filter(short => textGiven.has(short));
          const onRows = [...new Set(sentence.evidence.flatMap(rowFacts))];
          if (read.length === 0 && onRows.length === 0) { correct("writer_uncited_sentence_dropped"); return undefined; }
          const unknown = sentence.evidence.filter(id => !textGiven.has(id) && !shownRows.has(id) && !writerById.has(parseAgenticListIdV1(id) ?? "L0")).length;
          if (unknown > 0) correct("writer_unknown_id_dropped", unknown);
          return { text: sentence.text, shorts: [...read, ...onRows], read, uses: listsCitedBy(sentence.evidence) };
        };
        const verified = (sentence: AnswerSentence): AnswerSentence => {
          const item = sentence.item;
          const text = sentence.evidence.flatMap(short => textGiven.has(short) ? [byShort.get(short)!] : []);
          const read = text.length > 0 ? text : sentence.evidence.flatMap(rowFacts).map(short => byShort.get(short)!);
          if (read.length === 0) return sentence;
          if (item.kind === "quote" && (text.length === 0 || !quoteIsWordForWordV2(item.text, read.flatMap(entry => [agenticEvidenceLabelV1(entry.item, timeZone), entry.item.text ?? ""])))) {
            correct("writer_quote_unquoted");
            return { ...sentence, text: attributed(item.from, item.text), item: textItem(item) };
          }
          if (item.kind === "event" && !read.some(entry => daysOf(entry).has(item.date))) {
            correct("writer_event_undated");
            return { ...sentence, text: attributed(item.who, item.text), item: textItem(item) };
          }
          return sentence;
        };
        type Laid = {
          text: string; shorts: readonly string[]; read?: readonly string[]; shape: DraftShape; item?: AnswerItem; block?: number;
          uses?: readonly AgenticListIdV1[];
          /** A placed list's statements share one `group`; `listed` counts the selected members this one names, and all of them. */
          group?: number; listed?: { readonly members: number; readonly selected: number };
        };
        const writerSentences: (Laid & { item: AnswerItem })[] = sentences.flatMap(given => {
          const sentence = verified(given);
          const kept = drafted(sentence);
          return kept === undefined ? [] : [{ text: kept.text, shorts: kept.shorts, read: kept.read, uses: kept.uses, shape: PROSE, item: sentence.item }];
        });

        const statementKeyOf = (sentence: Laid) => JSON.stringify([sentence.text, [...new Set(sentence.shorts.map(keyOf))].sort(), sentence.shorts.some(short => privateItem(byShort.get(short)!.item))]);
        const fallbackLists: { readonly id: AgenticListIdV1; readonly members?: readonly string[] }[] = [];
        if (reply === null && withheld.size > 0) listGaps.push({ text: LIST_DROPPED_GAP, partial: true });
        if (reply === null) {
          const added = new Map<string, readonly string[]>();
          const whole = new Set<string>();
          for (const need of listNeeds) {
            const done = new Set<string>();
            for (const { id, members } of need.cited) {
              const wanted = need.declares ? rows.get(id)!.map(member => member.id) : members;
              const fresh = wanted.filter(member => !done.has(member));
              for (const member of fresh) done.add(member);
              if (need.declares && fresh.length === wanted.length) whole.add(id);
              else added.set(id, [...new Set([...(added.get(id) ?? []), ...fresh])]);
            }
          }
          for (const id of stated.filter(id => !withheld.has(id))) {
            const missing = added.get(id) ?? [];
            if (whole.has(id) || (missing.length > 0 && missing.length === views.get(id)!.count)) fallbackLists.push({ id });
            else if (missing.length > 0) fallbackLists.push({ id, members: missing });
          }
        }
        const naming: Naming[] = fallbackLists.flatMap(({ id, members }): Naming[] => {
          const list = views.get(id)!, all = rows.get(id)!, noun = nounOf(list);
          if (members === undefined) return all.length === 0 ? [] : [{ list, noun, selected: all, which: true, by_id: false }];
          const picked = all.filter(member => members.includes(member.id));
          return picked.length === 0 ? [] : [{ list, noun, selected: picked, which: picked.length === all.length, by_id: true }];
        });
        const statementsOf = (value: Naming, group: number, block?: number): Laid[] => {
          const where = value.where === undefined || !("value" in value.where) ? value.where : { field: value.where.field, value: value.selected[0]![value.where.field]! };
          const description = {
            noun: value.noun, filter: value.list.filter, count: value.list.count, complete: value.list.complete, selected: value.selected,
            ...(where === undefined ? {} : { where }), ...(value.by_id ? { by_id: true, which: value.which } : {}),
          };
          const statements = agenticListStatementsV2(description);
          const table = agenticListTableV1({ selected: value.selected, names: statements.flatMap(statement => statement.names), by_id: value.by_id, ...(value.list.filter.time_zone === undefined ? {} : { time_zone: value.list.filter.time_zone }) });
          let firstRow = 0;
          return statements.map(statement => {
            const shape: DraftShape = table === undefined ? PROSE : {
              kind: "list", caption: statement.caption, columns: table.columns, group,
              rows: table.rows.slice(firstRow, firstRow + statement.names.length).map(row => ({ cells: row.cells, shorts: row.members.map(at => value.selected[at]!.id) })),
            };
            firstRow += statement.names.length;
            return { text: statement.text, shorts: statement.cited.map(at => value.selected[at]!.id), shape, uses: [value.list.id],
              ...(block === undefined ? {} : { block, group, listed: { members: statement.cited.length, selected: value.selected.length } }) };
          });
        };
        const listStatements: Laid[] = naming.flatMap((value, index) => statementsOf(value, index));
        const placedStatements: Laid[] = filled.flatMap(({ list, block, fill }, index) => statementsOf({
          list, noun: nounOf(list), selected: fill.selected, by_id: fill.by_id, ...(fill.where === undefined ? {} : { where: fill.where }),
          which: fill.by_id && fill.selected.length === rows.get(list.id)!.length,
        }, naming.length + index, block));

        const statementKeys = new Set<string>();
        const keptReads: Entry[] = [];
        const fitted: Laid[] = [];
        let dropped = false;
        for (const sentence of [...listStatements, ...placedStatements, ...writerSentences] as readonly Laid[]) {
          const statementKey = statementKeyOf(sentence);
          if (statementKeys.has(statementKey)) {
            correct("writer_repeat_dropped");
            keptReads.push(...(sentence.read ?? []).map(short => byShort.get(short)!));
            continue;
          }
          statementKeys.add(statementKey);
          fitted.push(sentence);
          keptReads.push(...(sentence.read ?? []).map(short => byShort.get(short)!));
        }
        const kept = new Set(fitted);
        const sinceDrafts = (given: NonNullable<Answer["since"]>) => {
          const keys = new Set<string>();
          const drafts = given.flatMap(sentence => {
            const kept = drafted(sentence);
            if (kept === undefined) return [];
            const key = JSON.stringify([sentence.text, [...new Set(kept.shorts.map(keyOf))].sort()]);
            if (keys.has(key)) { correct("writer_repeat_dropped"); return []; }
            keys.add(key);
            return [kept];
          });
          if (given.length > 0 && drafts.length === 0) return undefined;
          return drafts;
        };
        const notFound = [...(reply?.not_found ?? []), ...selectionNotFound.map(gap => gap.text)];
        const fallbackRecords = notFound.length > 0 || reply !== null ? [] : evidence.filter(entry => entry.full).slice(0, 3);
        const evidenced = fitted.length > 0 || fallbackRecords.length > 0;
        const sinceKept = !withSince || reply?.since === undefined || !evidenced ? undefined : sinceDrafts(reply.since);
        const keptLists = [...listStatements, ...placedStatements].filter(entry => kept.has(entry));
        const reading = orderAskBlocksV2(keptLists, writerSentences.filter(entry => kept.has(entry)), sentences.some(sentence => sentence.item.kind === "answer"));
        const cut: readonly Laid[] = keep === undefined ? reading : reading.slice(0, keep);
        if (cut.length < reading.length) dropped = true;
        /**
         * The lists the answer uses (ADR-0054), read from what is left after fitting: those a kept statement states, those a
         * kept sentence or kept since sentence cites (listsCitedBy), and those the writer placed or code states with no
         * usable writer reply that state nothing (a selection matching none, an empty list). Their limits follow them: a list
         * not read to its end, a filter that did not apply, and items its date filter could not test. No other list's limits
         * are said, and a list whose every statement fitting left out says none.
         */
        const statedLists = new Set([...listStatements, ...placedStatements].flatMap(sentence => sentence.uses ?? []));
        const usedLists = [...new Set([...[...fallbackLists.map(use => use.id), ...placedLists].filter(id => !statedLists.has(id)),
          ...cut.flatMap(sentence => sentence.uses ?? []), ...(sinceKept ?? []).flatMap(value => value.uses)])].map(id => views.get(id)!);
        for (const list of usedLists) if (!list.complete) listGaps.push({ text: listEndGap(nounOf(list).plural), partial: true });
        // A list whose date filter could not test some items (research tool contract v1) supports neither "none" nor "all" of
        // them: the part says how many were not checked, and is partial, even when the list is empty.
        let uncheckedEmpty = false;
        for (const list of usedLists) {
          const text = agenticListUncheckedNoticeV1(list, nounOf(list));
          if (text === undefined) continue;
          listGaps.push({ text, partial: true });
          if (list.count === 0) uncheckedEmpty = true;
        }
        listGaps.push(...writerGaps);
        const shownOf = new Map<number, number>();
        for (const sentence of cut) if (sentence.listed !== undefined) shownOf.set(sentence.group!, (shownOf.get(sentence.group!) ?? 0) + sentence.listed.members);
        const order: readonly Laid[] = cut.map(sentence => {
          const note = sentence.listed === undefined ? undefined : agenticListShownNoteV1(shownOf.get(sentence.group!)!, sentence.listed.selected);
          if (note === undefined) return sentence;
          const shape: DraftShape = sentence.shape.kind !== "list" ? sentence.shape
            : { ...sentence.shape, caption: `${sentence.shape.caption} ${note}` };
          return { ...sentence, text: withNote(sentence.text, note), shape };
        });
        const statements: Statement[] = order.map(sentence => statementOf(sentence.text, sentence.shorts));
        // A list statement cites rows for which items exist; only the text the kept sentences stand on can be limited coverage.
        const coverageLimited = coverageIsLimitedFor(bundle, keptReads.filter(entry => usedKeys.has(keyOf(entry.short))));
        const incomplete = (reply === null && writerRuns) || (researchIncomplete && (statements.length === 0 || notFound.length > 0));
        const gapText = incomplete
          ? cleanLine(`${INCOMPLETE_SEARCH_GAP}${notFound.length === 0 ? "" : ` Missing context: ${notFound.join("; ")}.`}`)
          : notFound.length === 0 ? undefined : cleanLine(`Not found: ${notFound.join("; ")}.`);
        const extraGaps = [...new Set([...listGaps.map(gap => gap.text), ...(dropped ? [FIT_GAP] : [])])];
        const withGaps = (base: string | undefined) => {
          const gaps = [...(unsupportedAction ? [READ_ONLY_GAP] : []),
            ...(unsupportedAction && researchIncomplete && !base?.startsWith(INCOMPLETE_SEARCH_GAP) ? [INCOMPLETE_SEARCH_NOTICE] : []),
            ...(base === undefined ? [] : [base]), ...extraGaps];
          return gaps.length === 0 ? undefined : cleanLine(gaps.join(" "));
        };
        type Draft = { status: PersonAnswerPartV4["status"]; statements: Statement[]; gap?: string; records?: Statement[] };
        let draft: Draft;
        if (statements.length > 0) {
          const gap = withGaps(reply === null ? LIST_FALLBACK_GAP : gapText);
          draft = gap === undefined ? { status: "answered", statements } : { status: "partial", statements, gap };
        } else {
          const records = fallbackRecords.map(entry => statementOf(boundedBytes(entry.item.text!, PERSON_ANSWER_FALLBACK_RECORD_MAX_BYTES_V4), [entry.short]));
          draft = records.length > 0
            ? { status: "records_only", statements: [], records, gap: withGaps(RECORDS_GAP)! }
            : { status: "not_found", statements: [], gap: withGaps(drafts.length > 0
              ? `${draftedGap(drafts.length)} ${gapText ?? (uncheckedEmpty ? UNCHECKED_EMPTY_GAP : FOLLOW_UP_NOT_FOUND_GAP)}`
              : gapText ?? (unsupportedAction && needs.length === 0 ? undefined : uncheckedEmpty ? UNCHECKED_EMPTY_GAP : NOT_FOUND_GAP))! };
        }
        const anyEvidence = draft.statements.length > 0 || (draft.records?.length ?? 0) > 0;
        // A writer's missing text has no per-list provenance, so a list the answer uses that was not read to its end, or whose
        // filter could not test every item, leaves it unproven, as it does a where selection over such a list (ADR-0054): the
        // answer's outcome follows the writer and the run, never a need's kind or status. With no usable writer reply the
        // plan's needs still decide, as before: for a which_items need not found (not_found or open), a list it cites, or
        // every list when it cites none, whose coverage is incomplete.
        const coverageIncomplete = (list: Pick<AgenticWriterListV1, "complete" | "unchecked">) => !list.complete || (list.unchecked?.count ?? 0) > 0;
        const absenceUnconfirmed = usedLists.some(coverageIncomplete) || (reply === null && (needs.some(need => {
            if (need.kind !== "which_items" || need.status === "found") return false;
            const cited = need.evidence.flatMap(id => listById.get(parseAgenticListIdV1(id) ?? "L0") ?? []);
            return (cited.length === 0 ? lists : cited).some(coverageIncomplete);
          })));
        const filterNotices = usedLists.flatMap(list => agenticListFilterNoticeV1(list, nounOf(list).plural) ?? []);
        const notShownNotice = written === null ? undefined : agenticNotShownNoticeV1(notShown);
        const responseNotices = [
          ...new Set([...bundle.coverage.notices, ...filterNotices, ...(notShownNotice === undefined ? [] : [notShownNotice])]),
          ...(coverageLimited ? [LIMITED_COVERAGE_GAP] : []),
          ...(researchIncomplete && anyEvidence && draft.gap === undefined ? [INCOMPLETE_SEARCH_NOTICE] : []),
        ];
        const outcome = researchIncomplete ? "partial" as const : !anyEvidence ? (incomplete || unsupportedAction || absenceUnconfirmed || listGaps.some(gap => gap.partial) ? "partial" as const : "not_found" as const) : draft.status === "answered" ? "answered" as const : "partial" as const;
        // Preserve reason provenance before diagnostic gap strings are combined. Desktop actions never classify prose.
        const confirmedMissing = [...(researchIncomplete || absenceUnconfirmed || selectionNotFound.some(gap => !gap.confirmed) ? [] : reply?.not_found ?? []),
          ...selectionNotFound.filter(gap => gap.confirmed).map(gap => gap.text)];
        const missing = confirmedMissing.length > 0 ? cleanLine(`Not found: ${confirmedMissing.join("; ")}.`)
          : outcome === "not_found" || (unsupportedAction && !anyEvidence && !incomplete && !absenceUnconfirmed && !listGaps.some(gap => gap.partial)
            && needs.length > 0 && needs.every(need => need.status === "not_found")) ? NOT_FOUND_GAP : undefined;
        const gapDetails = { ...(unsupportedAction ? { unsupported_action: true as const } : {}),
          ...(researchIncomplete ? { interrupted: true as const } : {}), ...(missing === undefined ? {} : { not_found: missing }) };
        const indexesOf = (shorts: readonly string[]) => [...new Set(shorts.map(short => usedKeys.get(keyOf(short))!))];
        const tableOf = (shape: Extract<DraftShape, { kind: "list" }>) => ({ ...shape, rows: shape.rows.map(row => ({ cells: row.cells, citation_indexes: indexesOf(row.shorts) })) });
        const blocks = draft.statements.length === 0 ? undefined
          : contracted(buildAskBlocksV2(order.map(({ shape, item }, at): AskBlockStatementV2 => ({ citation_indexes: statements[at]!.citation_indexes,
            shape: item ?? (shape.kind === "list" ? tableOf(shape) : { kind: "text" }) }))), draft.statements, used.length);
        const since = sinceKept?.map(value => statementOf(value.text, value.shorts));
        const result = Object.freeze({
          schema_version: 8, kind: "echo-clean-person-answer-v8", scope: options.desk_scope, outcome,
          parts: Object.freeze([Object.freeze({
            question, status: draft.status === "answered" && Object.keys(gapDetails).length > 0 ? "partial" : draft.status,
            statements: released(draft.statements),
            ...(draft.gap === undefined ? {} : { gap: boundedBytes(draft.gap, 2 * 1024) }),
            ...(Object.keys(gapDetails).length === 0 ? {} : { gap_details: Object.freeze(gapDetails) }),
            ...(draft.records === undefined ? {} : { records: released(draft.records) }),
            ...(blocks === undefined ? {} : { blocks }),
          })]),
          citations: Object.freeze(anyEvidence ? used.map(entry => citationOfAgenticEvidenceItemV8(entry.item, timeZone)) : []),
          ...(responseNotices.length === 0 ? {} : { notice: responseNotices.join(" ") }),
          ...(options.answers === undefined ? {} : { question: options.answers }),
          ...(since === undefined ? {} : { since: Object.freeze({ statements: released(since) }) }),
          ...followUpIds,
          ...options.placed,
          ...(options.recalled === undefined ? {} : { recalled: options.recalled }),
        });
        const survived = reading.length > 0 || placedLists.size > 0 || notFound.length > 0 || drafts.length > 0;
        return { result, used, statements: reading.length, survived, dropped_lists: droppedLists };
      };
      const first = respond(answer, true, true);
      const usable = answer === null || first.survived;
      if (!usable) withheld = first.dropped_lists;
      if (!usable) observeCoreModelCorrectionV1("writer_fallback");
      const reply = usable ? answer : null;
      const inBytes = (responded: ReturnType<typeof respond>) => agenticAskResponseFitsV1(responded.result);
      const whole = usable ? first : respond(null, false, true);
      const unsaid = !inBytes(whole) && "since" in whole.result ? respond(reply, false, false) : whole;
      let fitted = unsaid;
      if (!inBytes(unsaid)) {
        let low = 1, high = respond(reply, false, false, Number.POSITIVE_INFINITY).statements;
        while (low < high) { const mid = Math.ceil((low + high) / 2); if (inBytes(respond(reply, false, false, mid))) low = mid; else high = mid - 1; }
        fitted = respond(reply, false, false, low);
      }
      const { result, used } = fitted;
      // One sentence that alone is past the byte bound leaves nothing to show: partial, never proof that nothing was found.
      const validated = validatePersonAnswerResponseV8(inBytes(fitted) ? result : { ...result, outcome: "partial", citations: [],
        parts: result.parts.map(({ question, gap_details }) => ({ question, status: "not_found", statements: [], gap: FIT_GAP, ...(gap_details === undefined ? {} : { gap_details }) })) });
      return Object.freeze({
        result: Object.freeze({ response: validated, writer_evidence: writerEvidence, follow_ups: drafts }),
        cited: Object.freeze(used.slice(0, validated.citations.length).map(entry => entry.short)),
        outcome: validated.outcome as Exclude<PersonAnswerResponseV8["outcome"], "clarify">,
        fallbacks: noReply || !usable ? 1 : 0,
        answer_sha256: agenticAskAnswerSha256V1(validated, drafts),
      });
    },
  });
}
