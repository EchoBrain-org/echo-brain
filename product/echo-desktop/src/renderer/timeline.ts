import { isPersonAnswerLabelV1, personAnswerLabelFitsV1, personAnswerLabelWordsV1 } from '@echo-brain/organization-api/person-answer-previous-v1';
import type {
  Answer, AnswerSource, AnswerStatement, AskCheckItem, AskCheckResult, AskCheckState, AskPrevious, AskResearchSubject, AskScope, AskThread, CheckCitation, RecalledMessageRef, TimelineEntry, TimelineTurn,
} from '../shared/protocol.js';
import { checkCitation, checkOf, subjectCitation, MAX_REQUEST_BYTES, THREAD_ACTIVE_MS } from '../shared/protocol.js';
import { askText } from '../shared/query.js';
import { answerGaps, answerSentences, sourceGroups, type Sentence, type Shows, type SourceGroup } from './answer.js';

export const CHECK_FRESH_MS = 5 * 60_000;

/** By place among the answer's sources, then its subject citations. */
export type TurnChecks = Readonly<Record<number, AskCheckState>>;

/** `at`: when the check went, not when it came back. */
export interface TurnCheck {
  readonly at: number;
  readonly states: TurnChecks;
}

export function freshStates(check: TurnCheck | undefined, now: number): TurnChecks | undefined {
  return check !== undefined && now - check.at < CHECK_FRESH_MS ? check.states : undefined;
}

/** A source found unreadable stays so until a check finds it readable: a check going stale never shows what it hid. */
export function knownStates(fresh: TurnChecks | undefined, unreadable: readonly number[] | undefined): TurnChecks | undefined {
  if (unreadable === undefined || unreadable.length === 0) return fresh;
  const known: Record<number, AskCheckState> = { ...fresh };
  for (const at of unreadable) if (known[at] !== 'same') known[at] = 'unreadable';
  return known;
}

export function unreadableAfter(kept: readonly number[] | undefined, states: TurnChecks): number[] {
  const next = new Set(kept ?? []);
  for (const [at, said] of Object.entries(states)) {
    if (said === 'unreadable') next.add(Number(at));
    else if (said === 'same') next.delete(Number(at));
  }
  return [...next].sort((left, right) => left - right);
}

/** A check that did not finish speaks for no turn, so nothing it found readable counts. */
export function foundUnreadable(states: TurnChecks): TurnChecks {
  return Object.fromEntries(Object.entries(states).filter(([, said]) => said === 'unreadable'));
}

/** An earlier check that found a source readable never shows what an unfinished one (`hidden`) found unreadable. */
export function checksHiding(checks: Readonly<Record<string, TurnCheck>>, hidden: Readonly<Record<string, TurnChecks>>): Record<string, TurnCheck> {
  return Object.fromEntries(Object.entries(checks).map(([id, check]) => [id, hidden[id] === undefined ? check : { ...check, states: { ...check.states, ...hidden[id] } }]));
}

export function freshChecks(checks: Readonly<Record<string, TurnCheck>>, now: number): Record<string, TurnCheck> {
  return Object.fromEntries(Object.entries(checks).filter(([, check]) => freshStates(check, now) !== undefined));
}

/** `places[i]` says which sources `items[i]` stands for. `turns` also names a turn that cites nothing a check asks about. */
export interface CheckPlan {
  readonly requests: readonly {
    readonly items: readonly AskCheckItem[];
    readonly places: readonly { readonly turn: string; readonly sources: readonly number[] }[];
  }[];
  readonly turns: readonly string[];
}

function checkable(turn: TimelineTurn): { at: number; citation: CheckCitation }[] {
  return [...turn.answer.sources.map(checkOf), ...(turn.subject_citations ?? []).map(checkCitation)].flatMap((citation, at) => {
    return citation === undefined ? [] : [{ at, citation }];
  });
}

/** Every source is asked about, so a check never speaks for part of a turn. */
export function checkPlan(turns: readonly TimelineTurn[]): CheckPlan {
  const requests: { items: AskCheckItem[]; places: { turn: string; sources: number[] }[] }[] = [];
  // The last request's bytes: 96 for its envelope, and a comma with each item.
  let bytes = 0;
  for (const turn of turns) {
    const seen = new Map<string, number[]>();
    for (const { at, citation } of checkable(turn)) {
      const key = JSON.stringify(citation);
      const same = seen.get(key);
      if (same !== undefined) { same.push(at); continue; }
      const item: AskCheckItem = { asked_at: turn.asked_at, citation };
      const size = new TextEncoder().encode(JSON.stringify(item)).length + 1;
      const last = requests.at(-1);
      if (last === undefined || bytes + size > MAX_REQUEST_BYTES - 1024) {
        requests.push({ items: [], places: [] });
        bytes = 96;
      }
      bytes += size;
      const sources = [at];
      seen.set(key, sources);
      requests.at(-1)!.items.push(item);
      requests.at(-1)!.places.push({ turn: turn.id, sources });
    }
  }
  return { requests, turns: turns.map(turn => turn.id) };
}

export function checkedOf(plan: CheckPlan, results: readonly (readonly AskCheckResult[])[]): Record<string, TurnChecks> {
  const turns: Record<string, Record<number, AskCheckState>> = Object.fromEntries(plan.turns.map(id => [id, {}]));
  plan.requests.forEach((request, asked) => request.places.forEach(({ turn, sources }, index) => {
    const result = results[asked]?.[index];
    if (!result) return;
    const states = turns[turn] ??= {};
    for (const at of sources) states[at] = result.state;
  }));
  return turns;
}

export function showsOf(checks: TurnChecks | undefined): Shows {
  return citations => !citations.some(at => checks?.[at] === 'unreadable');
}

export function turnGroups(answer: Pick<Answer, 'sources'>, checks: TurnChecks | undefined): SourceGroup[] {
  const groups = sourceGroups(answer.sources);
  return checks === undefined ? groups : groups.filter(group => !group.indexes.every(at => checks[at] === 'unreadable'));
}

function askedAgain(turns: readonly TimelineTurn[]): ReadonlySet<string> {
  return new Set(turns.flatMap(turn => (turn.again_of === undefined ? [] : [turn.again_of])));
}

function sentences(turn: TimelineTurn): Sentence[] {
  return [...answerSentences(turn.answer).map(([, statement]) => statement), ...(turn.since ?? [])];
}

export const UNREADABLE_ANSWER = 'You can no longer read what this answer cited.';

export function allOmitted(turn: TimelineTurn, checks: TurnChecks | undefined): boolean {
  if (checks === undefined) return false;
  const all = sentences(turn);
  const shows = showsOf(checks);
  return all.length > 0 && all.every(statement => !shows(statement.citation_indexes)) && answerGaps(turn.answer, shows).length === 0;
}

export function shownInFull(turn: TimelineTurn, turns: readonly TimelineTurn[], full: readonly string[]): boolean {
  return turns.at(-1)?.id === turn.id || full.includes(turn.id);
}

export function followedTurn(turns: readonly TimelineTurn[], opened: string | null): TimelineTurn | null {
  const open = opened === null ? undefined : turns.find(turn => turn.id === opened);
  return open ?? turns.at(-1) ?? null;
}

const jsonBytes = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).length;

/** Mirrors the body the client sends (`PersonAnswerRequestV3`), for its bytes. */
function bodyBytes(question: string, scope: AskScope, previous: AskPrevious | null, subjects?: readonly AskResearchSubject[]): number {
  return jsonBytes({ schema_version: 3, question, ...(scope.kind === 'project' ? { project_id: scope.project_id } : {}), ...(previous === null ? {} : { previous }),
    ...(subjects === undefined ? {} : { research_subjects: subjects }), ...(previous?.purpose === 'ask_again' ? {} : { labels: true, research_clarification: true }), places: true });
}

/** Short of the bound by what the client may add to the same body, such as the meeting page it names. */
const BODY_ROOM = MAX_REQUEST_BYTES - 256;

function sourceReadable(turn: TimelineTurn, known: TurnChecks | null | undefined, at: number): boolean {
  const source = turn.answer.sources[at];
  return source !== undefined && checkOf(source) !== undefined && known?.[at] === 'same';
}

export function subjectAccess(turn: TimelineTurn, known: TurnChecks | null | undefined): AskCheckState {
  const states = (turn.subject_citations ?? []).map((_, i) => known?.[turn.answer.sources.length + i]);
  return states.includes('unreadable') ? 'unreadable' : states.every(state => state === 'same') ? 'same' : 'unknown';
}

export function turnReadable(turn: TimelineTurn, known: TurnChecks | undefined): boolean {
  return subjectAccess(turn, known) === 'same' && turn.answer.sources.length > 0 && turn.answer.sources.every((_, at) => sourceReadable(turn, known, at));
}

/**
 * The Authority's model reads `previous`, so a source this person may no longer read must not reach it: a sentence goes only
 * when `known` has every source it cites readable, and with nothing known only the question goes. A turn saved without
 * `citations_complete` carries its question only: a sentence of it may rest on a row it no longer cites.
 */
export function previousOf(turn: TimelineTurn, purpose: AskPrevious['purpose'], known: TurnChecks | null, question: string, scope: AskScope,
  earlier: string = askText(turn.question), label?: string, candidate?: true, subjects?: readonly AskResearchSubject[]): AskPrevious {
  const chosen = readableStatements(turn, known);
  const labelled = purpose === 'follow_up' ? { ...(label === undefined ? {} : { label }), ...(candidate ? { candidate } : {}) } : {};
  let previous: AskPrevious = { purpose, ...carried(turn, earlier, chosen), ...labelled };
  while (chosen.length > 0 && bodyBytes(question, scope, previous, subjects) > BODY_ROOM) {
    chosen.pop();
    previous = { purpose, ...carried(turn, earlier, chosen), ...labelled };
  }
  return previous;
}

function readableStatements(turn: TimelineTurn, known: TurnChecks | null): AnswerStatement[] {
  if (known === null || turn.citations_complete !== true || subjectAccess(turn, known) !== 'same') return [];
  // The Authority checks a carried sentence’s original citations again. Carry it only if those
  // citations can also vouch for every selected subject at that final access check.
  const dependencies = turn.subject_citations?.map(citation => JSON.stringify(citation));
  const keys = dependencies && turn.answer.sources.map(source => source.cited && JSON.stringify(subjectCitation(source.cited.citation)));
  return [turn.answer.direct, ...turn.answer.parts.flatMap(part => [...part.statements, ...(part.records ?? [])])]
    .filter((statement): statement is AnswerStatement => statement !== undefined && statement.text.trim() !== ''
      && statement.citation_indexes.every(at => sourceReadable(turn, known, at))
      && (!dependencies || dependencies.every(key => statement.citation_indexes.some(at => keys?.[at] === key))));
}

function carried(turn: TimelineTurn, question: string, chosen: readonly AnswerStatement[]): AskEarlierTurn {
  const sources = turn.answer.sources;
  // The request refuses a citation given twice, and a sentence that cites one twice.
  const keys: string[] = [];
  const citations: NonNullable<AnswerSource['cited']>[] = [];
  const statements = chosen.map(statement => {
    const places: number[] = [];
    for (const at of statement.citation_indexes) {
      const cited = sources[at]?.cited;
      if (cited === undefined) continue;
      const key = JSON.stringify(cited);
      if (!keys.includes(key)) { keys.push(key); citations.push(cited); }
      const place = keys.indexOf(key);
      if (!places.includes(place)) places.push(place);
    }
    // The request takes a sentence only trimmed and in NFC.
    return { text: statement.text.trim().normalize('NFC'), citation_indexes: places };
  });
  return { question, asked_at: turn.asked_at, statements, citations };
}

export interface Suggestion {
  readonly question: string;
  readonly turn?: string;
}

export function sameScope(a: AskScope, b: AskScope): boolean {
  return a.kind === b.kind && (a.kind !== 'project' || (b.kind === 'project' && a.project_id === b.project_id));
}

export function askedIn(turns: readonly TimelineTurn[], scope: AskScope): readonly TimelineTurn[] {
  return scope.kind === 'project' ? turns.filter(turn => sameScope(turn.scope, scope)) : turns;
}

function questionKey(turn: TimelineTurn): string {
  const where = turn.scope.kind === 'project' ? `project:${turn.scope.project_id}` : 'home';
  return `${where}\n${turn.question.trim().replace(/\s+/gu, ' ').toLowerCase()}`;
}

export function visibleTurns(turns: readonly TimelineTurn[]): TimelineTurn[] {
  const again = askedAgain(turns);
  const later = new Set<string>();
  const shown: TimelineTurn[] = [];
  for (const turn of [...turns].reverse()) {
    const key = questionKey(turn);
    if (again.has(turn.id) || later.has(key)) continue;
    later.add(key);
    shown.push(turn);
  }
  return shown.reverse();
}

export function askedSuggestions(turns: readonly TimelineTurn[], scope: AskScope): Suggestion[] {
  return visibleTurns(askedIn(turns, scope)).reverse().map(turn => ({ question: turn.recalled === undefined ? turn.question : originalQuestion(turn), turn: turn.id }));
}

export type AskEarlierTurn = NonNullable<AskPrevious['earlier']>[number];

/** Never a question a model wrote: a turn saved before `typed` and `follows` has none, as its `text` may be a choice's question. */
export function ownWords(turn: TimelineTurn): string | undefined {
  if (turn.typed !== undefined) return turn.typed;
  return turn.follows === null && turn.again_of === undefined ? turn.text : undefined;
}

function sentWords(turn: TimelineTurn): string | undefined {
  const words = askText(ownWords(turn) ?? '');
  return words === '' ? undefined : words;
}

/** A turn saved before threads names none: its thread is that of the turn it followed or asked again. */
export function threadIds(turns: readonly TimelineTurn[]): ReadonlyMap<string, string> {
  const byId = new Map(turns.map(turn => [turn.id, turn]));
  const ids = new Map<string, string>();
  const idOf = (turn: TimelineTurn, walked: ReadonlySet<string>): string => {
    const known = ids.get(turn.id);
    if (known !== undefined) return known;
    const earlier = turn.thread === undefined ? byId.get(turn.follows ?? turn.again_of ?? '') : undefined;
    // A saved chain can come back to itself.
    const id = turn.thread ?? (earlier !== undefined && !walked.has(earlier.id) && sameScope(earlier.scope, turn.scope)
      ? idOf(earlier, new Set([...walked, turn.id])) : turn.id);
    ids.set(turn.id, id);
    return id;
  };
  for (const turn of turns) idOf(turn, new Set());
  return ids;
}

export interface Thread {
  readonly id: string;
  readonly turns: readonly TimelineTurn[];
  readonly home: AskScope;
  /** The person's own words; undefined when nothing asked there kept them. */
  readonly own?: string;
  /** For the door only, never sent: it may be a heading a model wrote. */
  readonly name: string;
  readonly asked_at: string;
}

export function threadsOf(turns: readonly TimelineTurn[]): Thread[] {
  const ids = threadIds(turns);
  const grouped = new Map<string, TimelineTurn[]>();
  for (const turn of turns) {
    const id = ids.get(turn.id)!;
    const own = grouped.get(id);
    if (own) own.push(turn); else grouped.set(id, [turn]);
  }
  return [...grouped].map(([id, own]) => {
    const first = own.find(turn => turn.id === id) ?? own[0]!;
    const home = first.scope;
    // An older file can keep a turn asked elsewhere in this thread: it never names it.
    const worded = [first, ...own].find(turn => sameScope(turn.scope, home) && ownWords(turn)?.trim());
    const typed = worded && ownWords(worded)!.trim();
    return { id, turns: own, home, ...(typed === undefined ? {} : { own: typed }), name: typed ?? first.text.trim(), asked_at: own.at(-1)!.asked_at };
  });
}

/** Nothing asked outside a request's scope rides on it. */
export function homeTurns(thread: Pick<Thread, 'home' | 'turns'> | undefined, scope: AskScope): readonly TimelineTurn[] {
  return thread !== undefined && sameScope(thread.home, scope) ? thread.turns.filter(turn => sameScope(turn.scope, scope)) : [];
}

function newestFirst<T extends { readonly asked_at: string }>(all: readonly T[]): T[] {
  return all.map((each, at) => ({ each, at })).sort((left, right) => Date.parse(right.each.asked_at) - Date.parse(left.each.asked_at) || right.at - left.at)
    .map(({ each }) => each);
}

export function threadActive(thread: Pick<Thread, 'asked_at'>, now: number): boolean {
  return now - Date.parse(thread.asked_at) < THREAD_ACTIVE_MS;
}

export interface Chain {
  /** It names this conversation only while that thread is its newest. */
  readonly id: string;
  readonly threads: readonly Thread[];
  readonly newest: Thread;
  readonly turns: readonly TimelineTurn[];
  readonly home: AskScope;
  /** All an Ask ever sends of it, beside its label: the person's typed questions. */
  readonly questions: readonly string[];
  /** Its label, when it may be sent. */
  readonly sent?: string;
  readonly own?: string;
  /** For the door only: it may be a heading a model wrote. */
  readonly label: string;
  readonly asked_at: string;
}

/** A label with a word the person never typed is passed over, never repaired. */
export function labelOf(turns: readonly Pick<TimelineTurn, 'label'>[], questions: readonly string[]): string | undefined {
  return turns.findLast(turn => isPersonAnswerLabelV1(turn.label) && personAnswerLabelFitsV1(turn.label, questions))?.label;
}

export function chainsOf(turns: readonly TimelineTurn[], threads: readonly Thread[] = threadsOf(turns)): Chain[] {
  const byId = new Map(threads.map(thread => [thread.id, thread]));
  const group = new Map(threads.map(thread => [thread.id, [thread]]));
  for (const thread of threads) {
    for (const id of homeTurns(thread, thread.home).flatMap(turn => turn.continues ?? [])) {
      const other = byId.get(id);
      if (other === undefined || !sameScope(other.home, thread.home)) continue;
      const [mine, theirs] = [group.get(thread.id)!, group.get(other.id)!];
      if (mine === theirs) continue;
      const [into, from] = threads.indexOf(mine[0]!) < threads.indexOf(theirs[0]!) ? [mine, theirs] : [theirs, mine];
      into.push(...from);
      for (const moved of from) group.set(moved.id, into);
    }
  }
  const place = new Map(turns.map((turn, at) => [turn.id, at]));
  return [...new Set(group.values())].map((members) => {
    const own = [...members].sort((left, right) => threads.indexOf(left) - threads.indexOf(right));
    const newest = newestFirst(own)[0]!;
    const all = own.flatMap(thread => thread.turns).sort((left, right) => place.get(left.id)! - place.get(right.id)!);
    const home = newest.home;
    // Only what was asked in its home is ever sent of it, or labels it.
    const here = all.filter(turn => sameScope(turn.scope, home));
    const questions = visibleTurns(here).flatMap(turn => sentWords(turn) ?? []);
    const sent = labelOf(here, questions);
    const named = sent ?? newestFirst(own).find(thread => thread.own !== undefined)?.own;
    return {
      id: newest.id, threads: own, newest, turns: all, home, questions, ...(sent === undefined ? {} : { sent }), ...(named === undefined ? {} : { own: named }),
      label: named ?? newest.name, asked_at: newest.asked_at,
    };
  });
}

export function otherChains(chains: readonly Chain[], scope: AskScope, continued: string | null): Chain[] {
  return newestFirst(chains.filter(chain => !chain.threads.some(thread => thread.id === continued) && chain.questions.length > 0
    && sameScope(chain.home, scope)));
}

export function doorChains(chains: readonly Chain[], find: string): Chain[] {
  const wanted = find.trim().toLowerCase();
  return newestFirst(chains).filter(chain => wanted === '' || [chain.label, ...chain.questions].some(text => text.toLowerCase().includes(wanted)));
}

/** Folded only up to `before`, so a repeat asked later never hides it. */
export function earlierTurns(turns: readonly TimelineTurn[], before: TimelineTurn): TimelineTurn[] {
  const at = turns.findIndex(turn => turn.id === before.id);
  return visibleTurns(turns.slice(0, at + 1)).filter(turn => turn.id !== before.id && sentWords(turn) !== undefined);
}

export function earlierOf(turns: readonly TimelineTurn[], before: TimelineTurn, found: Readonly<Record<string, TurnChecks>> | null): AskEarlierTurn[] {
  return earlierTurns(turns, before).map(turn => carried(turn, sentWords(turn)!, readableStatements(turn, found?.[turn.id] ?? null)));
}

type LocalMessage = RecalledMessageRef & { readonly text: string };

/** Older joined text does not say which newlines separated messages, so it gives none. */
export function clarificationParts(turn: Pick<TimelineTurn, 'clarification' | 'clarification_breaks'>): string[] {
  const { clarification, clarification_breaks: cuts } = turn;
  if (!clarification) return [];
  if (!cuts) return clarification.includes('\n') ? [] : [clarification];
  return [...cuts, clarification.length].map((end, i) => clarification.slice(i === 0 ? 0 : cuts[i - 1]! + 1, end));
}

/** A legacy choice could save its generated question in `text` and the person’s words in `typed`. */
export function originalQuestion(turn: TimelineTurn): string {
  if (turn.clarification || turn.again_of || turn.authored === false) return turn.text;
  return turn.typed ?? turn.text;
}

/** Ask again and cross-scope replays inherit another turn’s wording. */
function authoredMessages(turn: TimelineTurn, byId: ReadonlyMap<string, TimelineEntry>): LocalMessage[] {
  const words = ownWords(turn);
  if (!words || turn.again_of !== undefined) return [];
  const detail = turn.clarification;
  if (detail && words !== turn.text + '\n' + detail) return [];
  const original = originalQuestion(turn);
  const parent = turn.follows && byId.get(turn.follows);
  // Earlier writers treated the bar’s meeting and week suggestions as typing, and a widened Ask copied its earlier turn.
  const starter = /^(?:What did we decide (?:this week|in .+)|What changed in .+ this week)\?$/u.test(original);
  const authored = turn.authored ?? (!starter && (!turn.follows || (!!parent && sameScope(parent.scope, turn.scope))));
  const messages: LocalMessage[] = authored ? [{ turn: turn.id, text: original }] : [];
  if (detail) clarificationParts(turn).forEach((text, i, parts) => messages.push({ turn: turn.id, clarification: parts.length === 1 ? true : i + 1, text }));
  return messages;
}

/** A resumed question keeps its original position, even if it later switches topics. */
function entriesBefore(entries: readonly TimelineEntry[], id?: string): Map<string, TimelineEntry> {
  const end = id === undefined ? entries.length : entries.findIndex(entry => entry.id === id);
  return new Map(entries.slice(0, Math.max(0, end)).map(entry => [entry.id, entry]));
}

export function messagesThrough(turns: readonly TimelineTurn[], anchor: TimelineTurn, entries: readonly TimelineEntry[], submitted?: string): LocalMessage[] {
  const before = entriesBefore(entries, submitted);
  return turns.slice(0, turns.findIndex(turn => turn.id === anchor.id) + 1)
    .flatMap(turn => before.has(turn.id) && sameScope(turn.scope, anchor.scope) ? authoredMessages(turn, before) : []);
}

export function recalledMessages(turn: TimelineTurn, entries: readonly TimelineEntry[]): LocalMessage[] {
  if (!turn.recalled?.length) return [];
  const prior = entriesBefore(entries, turn.id);
  return turn.recalled.flatMap(ref => {
    const source = prior.get(ref.turn);
    if (!source || !('answer' in source) || !sameScope(source.scope, turn.scope)) return [];
    return authoredMessages(source, prior).filter(message => message.clarification === ref.clarification);
  });
}

export function recallOnly(turn: TimelineTurn): boolean {
  return turn.recalled !== undefined && turn.answer.parts.length === 0 && turn.answer.direct === undefined;
}

const MAX_RECALL_MESSAGES = 16;
const RECALL_ROOM = 8 * 1024;

function sameMessage(left: RecalledMessageRef, right: RecalledMessageRef): boolean {
  return left.turn === right.turn && left.clarification === right.clarification;
}

function selectMessages(question: string, messages: readonly LocalMessage[], room: number, preceding: readonly RecalledMessageRef[]): LocalMessage[] {
  const terms = new Set(personAnswerLabelWordsV1(question));
  const counts = new Map<string, number>();
  const budget = Math.min(32 * 1024, room);
  const candidates = messages.flatMap((message, at) => {
    const text = askText(message.text);
    const bytes = jsonBytes(text) + 1;
    if (!text || bytes > budget) return [];
    const hits = [...new Set(personAnswerLabelWordsV1(text))].filter(term => terms.has(term));
    for (const hit of hits) counts.set(hit, (counts.get(hit) ?? 0) + 1);
    return [{ message, text, bytes, hits, at }];
  });
  const newest = candidates.reverse();
  const score = (hits: readonly string[]) => hits.reduce((sum, hit) => sum + 1 / counts.get(hit)!, 0);
  const topical = newest.filter(item => item.hits.length).map(item => ({ item, score: score(item.hits) }))
    .sort((a, b) => b.score - a.score).slice(0, 12).map(match => match.item);
  const selected: typeof candidates = [];
  const quoted = newest.filter(item => preceding.some(ref => sameMessage(ref, item.message)));
  const best = topical[0];
  // A term only one message holds can bring that message along whole, past the 8 KiB an ordinary follow-up spends.
  const long = best && best.bytes > RECALL_ROOM && best.hits.some(term => term.length >= 4 && counts.get(term) === 1);
  const quotedBytes = quoted.reduce((sum, item) => sum + item.bytes, 0);
  let remaining = Math.min(budget, RECALL_ROOM + Math.max(quotedBytes, long ? best.bytes : 0));
  for (const item of new Set([...quoted, ...topical, ...newest])) {
    if (item.bytes > remaining) continue;
    selected.push(item);
    remaining -= item.bytes;
    if (selected.length === MAX_RECALL_MESSAGES) break;
  }
  return selected.sort((left, right) => left.at - right.at).map(({ message, text }) => ({ ...message, text }));
}

export interface AskCarries {
  readonly previous?: AskPrevious;
  /** In the order of the messages sent: the answer names one by its place. */
  readonly messages?: readonly RecalledMessageRef[];
  /** Empty, not absent, when the question is to be placed and there is no other conversation. */
  readonly threads?: AskThread[];
  /** In the order sent: an answer names one by its place here. */
  readonly sent: readonly string[];
}

/** `others` null: the question is not to be placed, and no list goes. An empty list goes, so the answer can start a thread. */
export function askCarries(question: string, scope: AskScope, previous: AskPrevious | null, earlier: readonly AskEarlierTurn[], others: readonly Chain[] | null, subjects?: readonly AskResearchSubject[], authored?: readonly LocalMessage[], preceding: readonly RecalledMessageRef[] = []): AskCarries {
  let refs: readonly RecalledMessageRef[] | undefined;
  if (authored && previous?.purpose === 'follow_up') {
    const indexes = preceding.length ? { recalled: preceding.map(() => MAX_RECALL_MESSAGES - 1) } : {};
    const room = BODY_ROOM - bodyBytes(question, scope, { ...previous, messages: [], ...indexes }, subjects);
    if (room >= 0) {
      const selected = selectMessages(question, authored, room, preceding);
      const recalled = preceding.map(ref => selected.findIndex(message => sameMessage(ref, message))).filter(index => index >= 0);
      previous = { ...previous, messages: selected.map(message => message.text), ...(recalled.length ? { recalled } : {}) };
      refs = selected.map(({ text: _text, ...ref }) => ref);
    }
  }
  const threads = (others ?? []).map(({ questions, asked_at, sent }): AskThread => ({ questions, asked_at, ...(sent === undefined ? {} : { label: sent }) }));
  // 16 is for a list's key and brackets; each entry counts its comma.
  const sizes = (entries: readonly unknown[]) => entries.map(entry => jsonBytes(entry) + 1);
  const total = (bytes: readonly number[]) => bytes.reduce((sum, size) => sum + size, 0);
  const [turnBytes, threadBytes] = [sizes(previous === null ? [] : earlier), sizes(threads)];
  const room = BODY_ROOM - bodyBytes(question, scope, previous, subjects);
  let [turns, listed, from, kept] = [total(turnBytes), total(threadBytes), 0, threads.length];
  const fits = () => (from < turnBytes.length ? 16 + turns : 0) + (kept > 0 ? 16 + listed : 0) <= room;
  while (kept > 0 && !fits()) listed -= threadBytes[--kept]!;
  while (from < turnBytes.length && !fits()) turns -= turnBytes[from++]!;
  const older = previous === null ? [] : earlier.slice(from);
  return {
    ...(previous === null ? {} : { previous: older.length > 0 ? { ...previous, earlier: older } : previous }),
    ...(others === null ? {} : { threads: threads.slice(0, kept) }), ...(refs === undefined ? {} : { messages: refs }),
    sent: (others ?? []).slice(0, kept).map(chain => chain.id),
  };
}
