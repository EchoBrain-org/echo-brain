import type {
  Answer, AnswerPart, AnswerSource, AnswerStatement, AnswerTableRow, ArrangedBlock, ConnectedTool, ExternalAnswerSource, TimelineAnswer,
} from '../shared/protocol.js';
import { sourceKey } from './openers.js';

export interface SourceGroup {
  readonly indexes: readonly number[];
}

export function groupKey(source: AnswerSource): string {
  if (source.kind === 'record') return `record:${source.record.record_sha256}`;
  if (source.kind === 'original') return `original:${source.ref.source_id}`;
  return sourceKey(source);
}

export type PrivateScope = 'Only me' | 'Approver only' | 'Private';

export function privateScope(source: AnswerSource): PrivateScope | undefined {
  if ('permalink' in source) return undefined;
  if (source.kind === 'record' && source.record.policy_id === 'restricted-reviewer-person-v2') return 'Approver only';
  if (source.cited !== undefined) {
    return source.cited.visibility === 'approver_only' ? 'Approver only'
      : source.cited.visibility === 'only_me' ? 'Only me' : undefined;
  }
  return source.private ? source.kind === 'original' ? 'Only me' : 'Private' : undefined;
}

export function privateScopes(sources: readonly AnswerSource[], citations: readonly number[]): PrivateScope[] {
  return [...new Set(citations.flatMap(index => {
    const source = sources[index];
    const scope = source && privateScope(source);
    return scope === undefined ? [] : [scope];
  }))];
}

export type AnswerTable = Extract<ArrangedBlock, { kind: 'table' }>;

export function rowId(part: number, block: number, row: number): string {
  return `${part}.t${block}.${row}`;
}

export type Sentence = Omit<AnswerStatement, 'private'>;

export function rowStatement(row: AnswerTableRow): Sentence {
  return { text: row.cells.filter(cell => cell !== '').join(' · '), citation_indexes: row.citation_indexes };
}

export function answerSentences(answer: TimelineAnswer): [string, Sentence][] {
  return [
    ...(answer.direct ? [['direct', answer.direct] as [string, AnswerStatement]] : []),
    ...answer.parts.flatMap((part, p) => [
      ...part.statements.map((statement, i) => [`${p}.${i}`, statement] as [string, AnswerStatement]),
      ...(part.records ?? []).map((statement, i) => [`${p}.r${i}`, statement] as [string, AnswerStatement]),
      ...(part.blocks ?? []).flatMap((block, b) => block.kind !== 'table' ? []
        : block.rows.map((row, r) => [rowId(p, b, r), rowStatement(row)] as [string, Sentence])),
    ]),
  ];
}

export function sourceGroups(sources: readonly AnswerSource[]): SourceGroup[] {
  const groups = new Map<string, { indexes: number[] }>();
  sources.forEach((source, index) => {
    const key = groupKey(source);
    const group = groups.get(key);
    if (group) group.indexes.push(index);
    else groups.set(key, { indexes: [index] });
  });
  return [...groups.values()];
}

export function statementGroups(citations: readonly number[], groups: readonly SourceGroup[]): number[] {
  const cited = new Set(citations);
  return groups.flatMap((group, position) => group.indexes.some(index => cited.has(index)) ? [position] : []);
}

const EXTENSION = /\.(md|markdown|txt|text|pdf|docx?|rtf|html?)$/iu;
const VERSION = /^(.*\S)[\s_-]+(v\d+(?:\.\d+)*)$/iu;

export function documentName(label: string): { name: string; version?: string } {
  const stem = label.replace(EXTENSION, '');
  if (stem.trim() === '') return { name: label };
  if (/\s/u.test(stem)) return { name: stem };
  const name = stem.replace(/[-_]+/gu, ' ').trim();
  const versioned = VERSION.exec(name);
  return versioned ? { name: versioned[1]!, version: versioned[2]! } : { name };
}

export interface Inline {
  readonly text: string;
  readonly bold?: true;
  readonly code?: true;
}

type Block =
  | { readonly kind: 'heading'; readonly text: readonly Inline[] }
  | { readonly kind: 'list'; readonly ordered: boolean; readonly items: readonly (readonly Inline[])[] }
  | { readonly kind: 'paragraph'; readonly text: readonly Inline[] };

const HEADING = /^\s{0,3}#{1,6}\s+(.*?)(?:\s+#+)?\s*$/u;
const ITEM = /^\s*(?:[-*+]|(\d{1,9})[.)])\s+(.*)$/u;
const RULE = /^\s{0,3}(?:[-*_]\s*){3,}$/u;
const INLINE = /\*\*(.+?)\*\*|__(.+?)__|`([^`]+)`/gu;

function inline(text: string): Inline[] {
  const runs: Inline[] = [];
  let from = 0;
  for (const found of text.matchAll(INLINE)) {
    if (found.index > from) runs.push({ text: text.slice(from, found.index) });
    runs.push(found[3] !== undefined ? { text: found[3], code: true } : { text: (found[1] ?? found[2])!, bold: true });
    from = found.index + found[0].length;
  }
  if (from < text.length) runs.push({ text: text.slice(from) });
  return runs;
}

/** Evidence can start with the name of the file it came from, which the pane already shows. */
export function passageBlocks(text: string, label: string): Block[] {
  let body = text;
  if (label !== '' && body.startsWith(label) && (body.length === label.length || /\s/u.test(body[label.length]!))) {
    body = body.slice(label.length).trimStart();
  }
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  let list: { ordered: boolean; items: Inline[][] } | null = null;
  const flush = () => {
    if (paragraph.length > 0) blocks.push({ kind: 'paragraph', text: inline(paragraph.join('\n')) });
    if (list) blocks.push({ kind: 'list', ordered: list.ordered, items: list.items });
    paragraph = [];
    list = null;
  };
  for (const line of body.split(/\r?\n/u)) {
    if (line.trim() === '' || RULE.test(line)) { flush(); continue; }
    const heading = HEADING.exec(line);
    if (heading) { flush(); blocks.push({ kind: 'heading', text: inline(heading[1]!) }); continue; }
    const item = ITEM.exec(line);
    if (item) {
      const ordered = item[1] !== undefined;
      if (paragraph.length > 0 || (list && list.ordered !== ordered)) flush();
      list ??= { ordered, items: [] };
      list.items.push(inline(item[2]!));
      continue;
    }
    if (list) flush();
    paragraph.push(line);
  }
  flush();
  return blocks;
}

/** A citation's kind does not say which provider its tool is. */
export function externalSourceProvider(source: Pick<ExternalAnswerSource, 'tool_id'>, tools?: readonly ConnectedTool[] | null): string {
  return tools?.find(tool => tool.tool_id === source.tool_id)?.name ??
    source.tool_id.split('-').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
}

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/u;

function day(cell: string): Date | null {
  const found = DAY.exec(cell);
  if (!found) return null;
  const [year, month, date] = [Number(found[1]), Number(found[2]) - 1, Number(found[3])];
  const value = new Date(year, month, date);
  return value.getFullYear() === year && value.getMonth() === month && value.getDate() === date ? value : null;
}

export function tableDay(cell: string, now = Date.now()): string | null {
  const value = day(cell);
  if (!value) return null;
  const year = value.getFullYear() === new Date(now).getFullYear() ? {} : { year: 'numeric' as const };
  return value.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...year });
}

/** In CommonMark a newline starts a new block, and a leading "1." or "-" a list or a rule. */
function markdownText(text: string): string {
  return text.split(/\r?\n/u).map(line => line.trim()).filter(Boolean).join(' ')
    .replace(/[\\`*_[\]<>#|]/gu, '\\$&')
    .replace(/^(\d+)([.)])(?=\s|$)/u, '$1\\$2')
    .replace(/^([-+])(?=[\s-]|$)/u, '\\$1');
}

/** False for what an access check found this person can no longer read. */
export type Shows = (citations: readonly number[]) => boolean;

function blockShows(part: AnswerPart, block: ArrangedBlock, shows: Shows): boolean {
  return block.kind === 'table' ? block.rows.some(row => shows(row.citation_indexes)) : block.statements.some(place => shows(part.statements[place]!.citation_indexes));
}

export function shownArranged(part: AnswerPart, blocks: readonly ArrangedBlock[], shows: Shows): boolean[] {
  return blocks.map(block => blockShows(part, block, shows));
}

export function shownItems(part: AnswerPart, places: readonly number[], shows: Shows): { place: number; at: number }[] {
  return places.map((place, at) => ({ place, at })).filter(({ place }) => shows(part.statements[place]!.citation_indexes));
}

function blockTitle(block: ArrangedBlock): string | undefined {
  return block.kind === 'text' || block.kind === 'points' || block.kind === 'table' || block.kind === 'timeline' ? block.title : undefined;
}

export function shownTitles(blocks: readonly ArrangedBlock[], showing: readonly boolean[]): (string | undefined)[] {
  const first = showing.indexOf(true);
  const after = blocks[first]?.kind === 'answer' ? showing.indexOf(true, first + 1) : -1;
  return blocks.map((block, place) => place === after && block.kind === 'text' ? undefined : blockTitle(block));
}

export const CARD_WORDS: Readonly<Record<string, string>> = { person: 'Person', project: 'Project', ticket: 'Ticket', decision: 'Decision' };

export function cardWord(entity: string): string {
  if (Object.hasOwn(CARD_WORDS, entity)) return CARD_WORDS[entity]!;
  const words = entity.replace(/[_-]+/gu, ' ').trim();
  return words === '' ? 'Card' : `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

const DRAWN: ReadonlySet<string> = new Set<ArrangedBlock['kind']>(['answer', 'text', 'points', 'table', 'timeline', 'card', 'quote']);

/** A newer Authority can write a kind of block this page does not know. */
export function drawnBlocks(blocks: readonly ArrangedBlock[]): ArrangedBlock[] {
  return blocks.map(block => {
    if (DRAWN.has(block.kind)) return block;
    const { statements, title } = block as { readonly statements: readonly number[]; readonly title?: unknown };
    return { kind: 'text', statements, ...(typeof title === 'string' ? { title } : {}) };
  });
}

type CitedText = (text: string, citations: readonly number[]) => string;

function scopedText(text: string, sources: readonly AnswerSource[], citations: readonly number[]): string {
  const scopes = privateScopes(sources, citations);
  return scopes.length === 0 ? text : `${text} (${scopes.join(', ')})`;
}

function tableMarkdown(block: AnswerTable, shows: Shows, cited: CitedText): string[] {
  const line = (cells: readonly string[]) => `| ${cells.join(' | ')} |`;
  return [...(block.caption ? [markdownText(block.caption)] : []), [
    line(block.columns.map(markdownText)), line(block.columns.map(() => '---')),
    ...block.rows.filter(row => shows(row.citation_indexes)).map(row => line(row.cells.map((cell, at) => at === 0 ? cited(cell, row.citation_indexes) : markdownText(cell)))),
  ].join('\n')];
}

function arrangedMarkdown(part: AnswerPart, arranged: readonly ArrangedBlock[], shows: Shows, cited: CitedText): string[] {
  const blocks = drawnBlocks(arranged);
  const showing = shownArranged(part, blocks, shows);
  const titles = shownTitles(blocks, showing);
  return blocks.flatMap((block, place) => {
    if (!showing[place]) return [];
    const title = titles[place];
    const heading = title === undefined ? [] : [`### ${markdownText(title)}`];
    const shown = shownItems(part, block.statements, shows).map(({ place: sentence, at }) => ({ statement: part.statements[sentence]!, at }));
    const claims = shown.map(({ statement }) => cited(statement.text, statement.citation_indexes));
    switch (block.kind) {
      case 'answer': case 'text': return [...heading, claims.join(' ')];
      case 'points': return [...heading, claims.map((claim, at) => `${block.ordered ? `${at + 1}.` : '-'} ${claim}`).join('\n')];
      case 'table': return [...heading, ...tableMarkdown(block, shows, cited)];
      case 'timeline': return [...heading, shown.map(({ statement, at }) => {
        const event = block.events[at]!;
        const when = [tableDay(event.date) ?? event.date, ...(event.who === undefined ? [] : [event.who])].join(', ');
        return `- ${cited(`${when}: ${event.text}`, statement.citation_indexes)}`;
      }).join('\n')];
      case 'card': return [`**${markdownText(`${cardWord(block.entity)}: ${block.title}`)}**`, shown.map(({ statement, at }) => {
        const fact = block.facts[at]!;
        return `- ${markdownText(fact.label)}: ${cited(fact.value, statement.citation_indexes)}`;
      }).join('\n')];
      case 'quote': return [[`> ${cited(block.text, shown[0]!.statement.citation_indexes)}`, ...(block.from === undefined ? [] : ['>', `> ${markdownText(block.from)}`])].join('\n')];
    }
  });
}

export function partShows(part: AnswerPart, shows: Shows): boolean {
  return [...part.statements, ...(part.records ?? [])].some(statement => shows(statement.citation_indexes));
}

/** An untyped `gap` can be an internal diagnostic, so it shows only where an older answer found nothing. */
export function answerGaps(answer: TimelineAnswer, shows: Shows): string[] {
  // Only free-text missing facts can contain source content; fixed capability/retry messages remain safe.
  const readable = shows(answer.sources.map((_, index) => index));
  return [...new Set(answer.parts.flatMap(part => part.gap_details === undefined
    ? readable && answer.outcome === 'not_found' && part.gap ? [part.gap] : []
    : [
      ...(part.gap_details.unsupported_action ? ["Ask can read your sources, but it can't make changes or send messages. Nothing was changed or sent."] : []),
      ...(part.gap_details.interrupted ? ["I couldn't complete the search. Please try again."] : []),
      ...(!readable || part.gap_details.not_found === undefined ? [] : [part.gap_details.not_found]),
    ]))];
}

export function nothingMatched(answer: Pick<Answer, 'outcome'>): string {
  return answer.outcome === 'partial' ? 'Nothing matched in what I could read.' : 'Nothing you can see matched.';
}

export function answerSays(answer: TimelineAnswer, shows: Shows): boolean {
  return (answer.direct !== undefined && shows(answer.direct.citation_indexes)) || answer.parts.some(part => partShows(part, shows));
}

export interface AnswerLead {
  readonly id: string;
  readonly statement: AnswerStatement;
  readonly more: boolean;
}

export function answerLead(answer: TimelineAnswer, shows: Shows): AnswerLead | null {
  const lead = openingStatement(answer, shows);
  if (lead === null) return null;
  const more = answerSentences(answer).some(([id, sentence]) => id !== lead.id && shows(sentence.citation_indexes)) || answerGaps(answer, shows).length > 0;
  return { ...lead, more };
}

function openingStatement(answer: TimelineAnswer, shows: Shows): Omit<AnswerLead, 'more'> | null {
  if (answer.direct !== undefined) return shows(answer.direct.citation_indexes) ? { id: 'direct', statement: answer.direct } : null;
  const [part] = answer.parts;
  if (answer.parts.length !== 1 || part?.blocks === undefined) return null;
  const blocks = drawnBlocks(part.blocks);
  const block = blocks[shownArranged(part, blocks, shows).indexOf(true)];
  if (block === undefined || !(block.kind === 'answer' || (block.kind === 'text' && block.title === undefined))) return null;
  const place = block.statements.find(each => shows(part.statements[each]!.citation_indexes));
  return place === undefined ? null : { id: `0.${place}`, statement: part.statements[place]! };
}

function answerEnd(answer: TimelineAnswer, shows: Shows, nothing: string): string[] {
  const gaps = answerGaps(answer, shows);
  return gaps.length === 0 && !answerSays(answer, shows) ? [nothing] : gaps;
}

interface CopiedSince {
  readonly statements: readonly AnswerStatement[];
  readonly when: string;
}

export function answerMarkdown(answer: TimelineAnswer, names: readonly string[], groups: readonly SourceGroup[], shows: Shows, since?: CopiedSince,
  nothing = nothingMatched(answer), followUps: readonly string[] = []): string {
  const cited = (text: string, citations: readonly number[]) => scopedText(markdownText(text), answer.sources, citations);
  const claim = (statement: AnswerStatement) => cited(statement.text, statement.citation_indexes);
  const shown = (statements: readonly AnswerStatement[]) => statements.filter(statement => shows(statement.citation_indexes));
  const blocks: string[] = [];
  const listed = since === undefined ? [] : shown(since.statements);
  if (since?.statements.length === 0) blocks.push(`Nothing changed since ${markdownText(since.when)}`);
  else if (since !== undefined && listed.length > 0) blocks.push(`**Since ${markdownText(since.when)}**`, listed.map(statement => `- ${claim(statement)}`).join('\n'));
  if (answer.direct && shows(answer.direct.citation_indexes)) blocks.push(claim(answer.direct));
  for (const part of answer.parts) {
    if (!partShows(part, shows)) continue;
    if (answer.parts.length > 1) blocks.push(`## ${markdownText(part.question)}`);
    if (part.blocks) blocks.push(...arrangedMarkdown(part, part.blocks, shows, cited));
    blocks.push(...shown(part.records ?? []).map(claim));
  }
  blocks.push(...answerEnd(answer, shows, nothing).map(markdownText));
  if (followUps.length > 0) blocks.push('**Follow-ups**', followUps.map(line => `- ${markdownText(line)}`).join('\n'));
  if (groups.length > 0) blocks.push('Sources', groups.map((_, index) => `${index + 1}. ${markdownText(names[index] ?? '')}`.trimEnd()).join('\n'));
  return blocks.join('\n\n');
}

export function answerText(answer: TimelineAnswer, shows: Shows, since?: CopiedSince, nothing = nothingMatched(answer), followUps: readonly string[] = []): string {
  const said = (statements: readonly AnswerStatement[]) => statements.filter(statement => shows(statement.citation_indexes)).map(statement => scopedText(statement.text, answer.sources, statement.citation_indexes));
  const listed = since === undefined ? [] : said(since.statements);
  const changes = since === undefined ? [] : since.statements.length === 0 ? [`Nothing changed since ${since.when}`] : listed.length > 0 ? [`Since ${since.when}`, ...listed] : [];
  return [...changes, ...said(answer.direct ? [answer.direct] : []), ...answer.parts.filter(part => partShows(part, shows))
    .flatMap(part => [answer.parts.length > 1 ? part.question : '', ...said(part.statements), ...said(part.records ?? [])]), ...answerEnd(answer, shows, nothing),
    ...(followUps.length > 0 ? ['Follow-ups', ...followUps] : [])]
    .filter(line => line !== '').join('\n');
}
export function missingEarlierMessage(requested: number | undefined, available: number): string | undefined {
  if (requested === 0) return 'I couldn’t find that wording in the earlier messages I checked.';
  if (requested !== undefined && available < requested) return 'An earlier message is no longer available in this chat.';
  return undefined;
}
