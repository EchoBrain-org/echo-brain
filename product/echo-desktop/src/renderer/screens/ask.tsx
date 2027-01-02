import { ConnectedReview, type ConnectedTarget } from './connected-review.js';
import { Fragment, type ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type {
  TimelineAnswer, AnswerEvent, AnswerFact, AnswerPart, AnswerSource, ArrangedBlock, CardEntity, ExternalAnswerSource, AnswerStatement,
  ApprovedRecord, OpenItemView, RecordItem, TimelineTurn, ToolContainerKind,
} from '../../shared/protocol.js';
import {
  answerGaps, answerLead, answerSays, answerSentences, cardWord, documentName, externalSourceProvider, partShows, passageBlocks, privateScope, privateScopes, rowId,
  missingEarlierMessage, nothingMatched, shownArranged, shownItems, shownTitles, tableDay, type AnswerLead, type AnswerTable, type Inline, type Shows, type SourceGroup,
} from '../answer.js';
import { askedStamp, askedWhen, meetingTime, stamped } from '../format.js';
import { message } from '../messages.js';
import { ownerAndStatus } from '../needs.js';
import { announceAfter, announcement, duration, headline, lookedThrough, PROGRESS_AFTER_MS, type AskProgress } from '../progress.js';
import {
  startAskDocumentReview, takeFreshReview, askAgain, askAgainOffered, askBusy, askNewQuestion, askOnScreen, askThread, barPreviewsDelivery, barSuggestions, cancelAsk, checkingAnswerSources, checksOf, chooseClarified, chooseSource,
  chooseThread, clarifyThreads, closeDoor, closeSources, copyAnswer, doorRows, entriesInScope, fullTurns,
  fullPageOffered, litAtoms, meetingTitle, newQuestion, openCompose, openDoor, openFullPage, openExternalSource, openThread, pageCovered, paneTarget, pickSuggestion, projectPageName,
  retryAnswerSources, retryAsk, retryPending, retryEvidence, retryRecord, setBarText, sheetUp, showAsk, sourceName, submitBar, suggestionsShown, toggleSourceList, toggleSourceSection, sidebarShown,
  toggleTurn, turnOf,
  UNTITLED,
  type AskClarify, type AskTook, type PaneTarget, type Read, type State,
} from '../store.js';
import {
  allOmitted, recalledMessages, recallOnly, sameScope, shownInFull, showsOf, subjectAccess, turnGroups, UNREADABLE_ANSWER, type Suggestion, type TurnChecks,
} from '../timeline.js';
import { AskFollowUps } from './ask-follow-ups.js';
import { Chevron, Close, Copy, Doc, Folder, KindMark, Lock, Meeting, OnePerson, Plug, Plus, Refresh, Ticket, Ticks, Up } from './icons.js';

function Suggestions({ suggestions, active, onPick }: { suggestions: readonly Suggestion[]; active: number; onPick: (suggestion: Suggestion) => void }) {
  return (
    <div class="matches suggestions" data-testid="suggestions" id="ask-suggestions" role="listbox" aria-label="Try asking">
      <div class="matches-head" aria-hidden="true">Try asking</div>
      {suggestions.map((suggestion, index) => (
        <div key={suggestion.question} id={`ask-suggestion-${index}`} role="option" aria-selected={index === active} data-testid="suggestion"
          data-asked={suggestion.turn === undefined ? undefined : 'true'} class={`match-row suggestion${index === active ? ' active' : ''}`}
          onMouseDown={event => event.preventDefault()} onClick={() => onPick(suggestion)}>
          <Up /><span class="label">{suggestion.question}</span>
        </div>
      ))}
    </div>
  );
}

const CLOSED = { open: false, active: -1 };

export function Bar({ state }: { state: State }) {
  const page = projectPageName(state);
  const preview = barPreviewsDelivery(state);
  const covered = pageCovered(state);
  const loading = state.timeline.loading;
  const text = covered || loading ? '' : state.barText;
  const meeting = meetingTitle(state);
  const name = loading ? 'Loading Ask history…' : meeting !== null ? `Ask about ${meeting}` : page === null ? 'Ask ECHO' : `Ask about ${page}`;
  const [suggesting, setSuggesting] = useState(CLOSED);
  const shown = suggesting.open && suggestionsShown(state) ? barSuggestions(state) : [];
  const active = shown.length === 0 ? -1 : Math.min(suggesting.active, shown.length - 1);
  const where = `${state.route.page === 'project' ? state.route.project.project_id : state.route.page} ${state.barScope.kind}`;
  useEffect(() => { setSuggesting(CLOSED); }, [where, loading]);
  const pick = (suggestion: Suggestion) => { setSuggesting(CLOSED); pickSuggestion(suggestion); };
  const onKeyDown = (event: KeyboardEvent) => {
    if (askOnScreen(state) && text === '' && event.key === 'ArrowUp' && !covered && !sheetUp(state)) { event.preventDefault(); openDoor(); return; }
    if (text !== '' || !suggestionsShown(state)) return;
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      const last = (shown.length > 0 ? shown.length : barSuggestions(state).length) - 1;
      if (shown.length === 0) setSuggesting({ open: true, active: event.key === 'ArrowUp' ? last : 0 });
      else if (event.key === 'ArrowUp') setSuggesting({ open: true, active: active === -1 ? last : Math.max(0, active - 1) });
      else setSuggesting({ open: true, active: active >= last ? -1 : active + 1 });
      return;
    }
    if (shown.length === 0) return;
    if (event.key === 'Enter' && active >= 0) { event.preventDefault(); pick(shown[active]!); return; }
    // Escape closes the suggestions only: the window's Escape would go back a level.
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setSuggesting(CLOSED); }
  };
  return (
    <div class={`bar-wrap${askOnScreen(state) && !covered ? ' with-ask' : ''}${state.ask?.onPage !== undefined && !covered ? ' with-page-ask' : ''}`}>
      {shown.length > 0 && <Suggestions suggestions={shown} active={active} onPick={pick} />}
      {!covered && <PageAsk state={state} />}
      <form class="bar" onSubmit={event => { event.preventDefault(); submitBar(); }}>
        <button type="button" class="circle" aria-label="Capture" data-testid="write-button" onClick={() => openCompose()}><Plus /></button>
        <label for="ask-field" class="sr-only">{name}</label>
        <input
          id="ask-field" data-testid="ask-field" type="text" autocomplete="off" spellcheck placeholder={name}
          role="combobox" aria-autocomplete="list" aria-expanded={shown.length > 0} aria-controls={shown.length > 0 ? 'ask-suggestions' : undefined}
          aria-activedescendant={active >= 0 ? `ask-suggestion-${active}` : undefined}
          value={text} readOnly={covered || loading} aria-disabled={loading || undefined} aria-busy={loading || undefined}
          onMouseDown={() => { if (!loading && text === '') setSuggesting({ open: true, active: -1 }); }} onKeyDown={onKeyDown}
          onBlur={() => setSuggesting(CLOSED)}
          onInput={event => { setSuggesting(CLOSED); setBarText((event.target as HTMLInputElement).value); }}
        />
        {preview && <span class="bar-preview" role="status">Preview · Only me</span>}
        <button type="submit" class="circle primary" aria-label={preview ? 'Preview private delivery' : 'Ask'} data-testid="ask-send"
          disabled={text.trim() === '' || askBusy(state)}><Up /></button>
      </form>
    </div>
  );
}

interface TurnView {
  readonly id: string;
  readonly answer: TimelineAnswer;
  readonly groups: readonly SourceGroup[];
  readonly checks: TurnChecks | undefined;
  readonly shows: Shows;
  readonly lead: AnswerLead | null;
  readonly selected: ReadonlySet<number>;
}

function turnView(turn: TimelineTurn, checks: TurnChecks | undefined, state: State): TurnView {
  const shows = showsOf(checks);
  const selected = state.sources?.turn === turn.id ? paneTarget(state)?.group.indexes : undefined;
  return { id: turn.id, answer: turn.answer, groups: turnGroups(turn.answer, checks), checks, shows, lead: answerLead(turn.answer, shows), selected: new Set(selected) };
}

function firstSource(view: TurnView, group: SourceGroup): AnswerSource {
  return view.answer.sources[group.indexes[0]!]!;
}

function PrivateHint({ view, citations }: { view: TurnView; citations: readonly number[] }) {
  return <>{privateScopes(view.answer.sources, citations).map(scope => (
    <span key={scope} class="statement-private" data-testid="statement-private"><Lock />{scope}</span>
  ))}</>;
}

function lit(view: TurnView, citations: readonly number[]): boolean {
  return citations.some(at => view.selected.has(at));
}

function statementProps(view: TurnView, statement: AnswerStatement, id: string, base = '') {
  return { class: [base, lit(view, statement.citation_indexes) ? 'on' : ''].filter(Boolean).join(' ') || undefined, 'data-testid': 'statement', 'data-reading-anchor': id };
}

function Said({ view, statement, text }: { view: TurnView; statement: AnswerStatement; text: string }) {
  return <><span data-testid="statement-text">{text}</span><PrivateHint view={view} citations={statement.citation_indexes} /></>;
}

function Statement({ view, statement, id }: { view: TurnView; statement: AnswerStatement; id: string }) {
  if (!view.shows(statement.citation_indexes)) return null;
  return (
    <p {...statementProps(view, statement, id, 'answer-statement selectable')}>
      <Said view={view} statement={statement} text={statement.text} />
    </p>
  );
}

function Found({ view, statement, id }: { view: TurnView; statement: AnswerStatement; id: string }) {
  if (!view.shows(statement.citation_indexes)) return null;
  const source = view.answer.sources[statement.citation_indexes[0]!];
  return (
    <div class={`passage selectable${lit(view, statement.citation_indexes) ? ' on' : ''}`} data-testid="found" data-reading-anchor={id}>
      <Passage text={statement.text} label={source?.label ?? ''} />
      <PrivateHint view={view} citations={statement.citation_indexes} />
    </div>
  );
}

function Claim({ view, statement, id }: { view: TurnView; statement: AnswerStatement; id: string }) {
  return <span {...statementProps(view, statement, id, 'claim')}><Said view={view} statement={statement} text={statement.text} /></span>;
}

function shownPlaces(view: TurnView, part: AnswerPart, index: number, places: readonly number[]): number[] {
  return places.filter(place => view.shows(part.statements[place]!.citation_indexes) && view.lead?.id !== `${index}.${place}`);
}

function Point({ view, statement, id }: { view: TurnView; statement: AnswerStatement; id: string }) {
  return <li {...statementProps(view, statement, id)}><span><Said view={view} statement={statement} text={statement.text} /></span></li>;
}

function Claims({ view, part, index, statements }: { view: TurnView; part: AnswerPart; index: number; statements: readonly number[] }) {
  return <>{statements.map((place, at) => <Fragment key={place}>{at > 0 && ' '}
    <Claim view={view} statement={part.statements[place]!} id={`${index}.${place}`} /></Fragment>)}</>;
}

function Prose({ view, part, index, statements, lead }: {
  view: TurnView; part: AnswerPart; index: number; statements: readonly number[]; lead: boolean;
}) {
  const shown = shownPlaces(view, part, index, statements);
  if (shown.length === 0) return null;
  return (
    <p class={lead ? 'answer-lead selectable' : 'answer-paragraph selectable'}>
      <Claims view={view} part={part} index={index} statements={shown} />
    </p>
  );
}

function Points({ view, part, index, statements, ordered }: {
  view: TurnView; part: AnswerPart; index: number; statements: readonly number[]; ordered: boolean;
}) {
  const List = ordered ? 'ol' : 'ul';
  return (
    <List class={`answer-bullets${ordered ? ' answer-steps' : ''} selectable`}>
      {shownPlaces(view, part, index, statements).map(at => <Point key={at} view={view} statement={part.statements[at]!} id={`${index}.${at}`} />)}
    </List>
  );
}

function Cell({ cell }: { cell: string }) {
  const day = tableDay(cell);
  if (day !== null) return <td class="day"><time dateTime={cell}>{day}</time></td>;
  return <td class={[...cell].length <= 32 ? 'short' : undefined}>{cell}</td>;
}

function Table({ view, index, block, place, opens, label }: {
  view: TurnView; index: number; block: AnswerTable; place: number; opens: boolean; label: string;
}) {
  const rows = block.rows.map((row, at) => ({ row, at })).filter(({ row }) => view.shows(row.citation_indexes));
  return <>
    {block.caption && opens && <p class="answer-lead selectable">{block.caption}</p>}
    <div class="answer-table selectable" role="region" tabIndex={0} aria-label={block.caption ?? label}>
      <table class={`cols-${block.columns.length}`} style={block.columns.length > 6 ? { minWidth: `${block.columns.length * 100}px` } : undefined}>
        <thead><tr>{block.columns.map(column => <th key={column} scope="col">{column}</th>)}</tr></thead>
        <tbody>
          {rows.map(({ row, at }) => {
            const id = rowId(index, place, at);
            return (
              <tr key={at} class={lit(view, row.citation_indexes) ? 'on' : undefined} data-testid="answer-row" data-reading-anchor={id}>
                {row.cells.map((cell, column) => column === 0
                  ? <td key={column}><span class="first">{cell}<PrivateHint view={view} citations={row.citation_indexes} /></span></td>
                  : <Cell key={column} cell={cell} />)}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  </>;
}

function EntityIcon({ entity }: { entity: CardEntity }) {
  if (entity === 'person') return <OnePerson />;
  if (entity === 'project') return <Folder />;
  if (entity === 'ticket') return <Ticket />;
  return entity === 'decision' ? <KindMark kind="approve" /> : null;
}

function EventItem({ view, statement, event, id }: { view: TurnView; statement: AnswerStatement; event: AnswerEvent; id: string }) {
  return (
    <li {...statementProps(view, statement, id)}>
      <time class="event-day" dateTime={event.date}>{tableDay(event.date) ?? event.date}</time>
      <span class="event-body">
        <span class="event-text"><Said view={view} statement={statement} text={event.text} /></span>
        {event.who !== undefined && <span class="event-who">{event.who}</span>}
      </span>
    </li>
  );
}

function FactRow({ view, statement, fact, id }: { view: TurnView; statement: AnswerStatement; fact: AnswerFact; id: string }) {
  return (
    <div {...statementProps(view, statement, id, 'answer-fact')}>
      <dt>{fact.label}</dt>
      <dd><Said view={view} statement={statement} text={fact.value} /></dd>
    </div>
  );
}

function Quote({ view, statement, text, from, id }: { view: TurnView; statement: AnswerStatement; text: string; from?: string; id: string }) {
  return (
    <figure {...statementProps(view, statement, id, 'answer-quote selectable')}>
      <blockquote><Said view={view} statement={statement} text={text} /></blockquote>
      {from !== undefined && <figcaption>{from}</figcaption>}
    </figure>
  );
}

function ArrangedItems({ view, part, index, block, place, opens }: {
  view: TurnView; part: AnswerPart; index: number; block: ArrangedBlock; place: number; opens: boolean;
}) {
  const statement = (at: number) => part.statements[at]!;
  switch (block.kind) {
    case 'answer': case 'text':
      return <Prose view={view} part={part} index={index} statements={block.statements} lead={block.kind === 'answer'} />;
    case 'points':
      return <Points view={view} part={part} index={index} statements={block.statements} ordered={block.ordered} />;
    case 'table':
      return <Table view={view} index={index} block={block} place={place} opens={opens} label={block.title ?? 'Table'} />;
    case 'timeline':
      return (
        <ol class="answer-timeline selectable">
          {shownItems(part, block.statements, view.shows).map(({ place: sentence, at }) => (
            <EventItem key={sentence} view={view} statement={statement(sentence)} event={block.events[at]!} id={`${index}.${sentence}`} />
          ))}
        </ol>
      );
    case 'card': {
      const kind = cardWord(block.entity);
      return (
        <div class="answer-card selectable" role="group" aria-label={`${kind} ${block.title}`}>
          <div class="answer-card-head">
            <span class="answer-card-icon"><EntityIcon entity={block.entity} /></span>
            <span class="answer-card-kind">{kind}</span>
            <span class="answer-card-title">{block.title}</span>
          </div>
          <dl class="answer-facts">
            {shownItems(part, block.statements, view.shows).map(({ place: sentence, at }) => (
              <FactRow key={sentence} view={view} statement={statement(sentence)} fact={block.facts[at]!} id={`${index}.${sentence}`} />
            ))}
          </dl>
        </div>
      );
    }
    case 'quote': {
      const sentence = block.statements[0]!;
      return <Quote view={view} statement={statement(sentence)} text={block.text} from={block.from} id={`${index}.${sentence}`} />;
    }
  }
}

function Arranged({ view, part, index, blocks }: { view: TurnView; part: AnswerPart; index: number; blocks: readonly ArrangedBlock[] }) {
  const showing = shownArranged(part, blocks, view.shows);
  const titles = shownTitles(blocks, showing);
  const left = (block: ArrangedBlock) => (block.kind !== 'answer' && block.kind !== 'text') || shownPlaces(view, part, index, block.statements).length > 0;
  return (
    <div class="answer-layout">
      {blocks.map((block, place) => {
        if (!showing[place] || !left(block)) return null;
        const title = titles[place];
        return (
          <Fragment key={place}>
            {title !== undefined && <h3 class="answer-heading">{title}</h3>}
            <ArrangedItems view={view} part={part} index={index} block={block} place={place} opens={place === 0} />
          </Fragment>
        );
      })}
    </div>
  );
}

function Reply({ view, empty, dimmed = false }: { view: TurnView; empty: string; dimmed?: boolean }) {
  const answer = view.answer;
  const gaps = answerGaps(answer, view.shows);
  const parts = answer.parts.map((part, index) => ({ part, index })).filter(({ part }) => partShows(part, view.shows));
  const said = answerSays(answer, view.shows);
  const opens = view.lead;
  const rest = opens ? opens.more : said || gaps.length > 0 || empty !== null;
  return (
    <div class={`reply${dimmed ? ' dimmed' : ''}`} data-testid="answer">
      {opens && (
        <div class="msg echo lead">
          <Statement view={view} statement={opens.statement} id={opens.id} />
        </div>
      )}
      {rest && (
        <div class="msg echo agentic-answer">
          {parts.map(({ part, index }) => (
            <section class="answer-part" key={index}>
              {part.blocks && <Arranged view={view} part={part} index={index} blocks={part.blocks} />}
              {part.records?.map((statement, place) => <Found key={`record-${place}`} view={view} statement={statement} id={`${index}.r${place}`} />)}
            </section>
          ))}
          {gaps.map(gap => <p key={gap} class="answer-empty" data-testid="answer-gap">{gap}</p>)}
          {!said && gaps.length === 0 && empty !== null && <p class="answer-empty" data-testid="answer-empty">{empty}</p>}
        </div>
      )}
    </div>
  );
}

function ChangedSince({ at }: { at: string | null }) {
  return <div class="since-label" data-testid="changed-since">Changed since {at === null ? 'then' : askedWhen(at)}</div>;
}

function SinceList({ view, since, at }: { view: TurnView; since: readonly AnswerStatement[]; at: string | null }) {
  const shown = since.map((statement, place) => ({ statement, place })).filter(({ statement }) => view.shows(statement.citation_indexes));
  if (shown.length === 0) return null;
  return (
    <div class="msg echo since" data-testid="since">
      <ChangedSince at={at} />
      <ul class="since-items selectable">
        {shown.map(({ statement, place }) => (
          <li key={place} class={lit(view, statement.citation_indexes) ? 'on' : undefined} data-testid="since-item" data-reading-anchor={`since.${place}`}>
            <span><span data-testid="since-text">{statement.text}</span><PrivateHint view={view} citations={statement.citation_indexes} /></span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function originalMeta(source: Extract<AnswerSource, { kind: 'original' }>, group: SourceGroup, passages: string): string {
  const { version } = documentName(source.label);
  const count = group.indexes.length;
  return [version, count > 1 ? `${count} ${passages}` : undefined].filter(Boolean).join(' · ');
}

function KindIcon({ source }: { source: AnswerSource }) {
  if (source.kind === 'record') return <Meeting />;
  if (source.kind === 'follow_up') return <Ticks />;
  if (source.kind === 'project' || source.kind === 'container') return <Folder />;
  if (source.kind === 'person') return <OnePerson />;
  return source.kind === 'tool' ? <Plug /> : <Doc />;
}

function followUpRow(state: State, source: Extract<AnswerSource, { kind: 'follow_up' }>): OpenItemView | null {
  const read = state.sources?.followUps[source.item_id];
  return read !== undefined && !read.loading && 'value' in read ? read.value : null;
}

function containerMeta(source: Extract<AnswerSource, { kind: 'container' }>, provider: string): string {
  return source.key === undefined ? provider : `${provider} · ${source.key}`;
}

const SECTION_WORDS: Record<AnswerSource['kind'], [string, string]> = {
  record: ['meeting', 'meetings'], original: ['original source', 'original sources'], follow_up: ['follow-up', 'follow-ups'],
  project: ['project', 'projects'], person: ['person', 'people'], tool: ['tool', 'tools'], ticket: ['ticket', 'tickets'],
  page: ['page', 'pages'], container: ['container', 'containers'],
};
const SECTION_THRESHOLD = 8;

function SourceRow({ state, view, group, index }: { state: State; view: TurnView; group: SourceGroup; index: number }) {
  const open = state.sources?.turn === view.id && state.sources.open === index;
  const source = firstSource(view, group);
  const row = source.kind === 'follow_up' ? followUpRow(state, source) : null;
  const meta = source.kind === 'original' ? originalMeta(source, group, 'passages')
    : source.kind === 'container' ? containerMeta(source, externalSourceProvider(source, state.tools?.items))
      : row ? ownerAndStatus(row, state.status?.account?.membership_id) : '';
  const scopes = privateScopes(view.answer.sources, group.indexes);
  const button = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  useLayoutEffect(() => {
    if (!wasOpen.current && open) button.current?.parentElement?.querySelector('.inline-source-head')?.scrollIntoView({ block: 'nearest' });
    if (wasOpen.current && !open && state.sources?.open === null) button.current?.focus({ preventScroll: true });
    wasOpen.current = open;
  }, [open]);
  return (
    <div class="source-entry" data-reading-anchor={`source.${index}`}>
      <button type="button" ref={button} class={`source-row${open ? ' on' : ''}`} data-testid="source-row" aria-pressed={open} aria-expanded={open}
        title={source.kind === 'original' ? source.label : undefined} onClick={() => chooseSource(index, view.id)}>
        <KindIcon source={source} />
        <span class="label">{sourceName(source, state.sources)}</span>
        {meta && <span class="meta">{meta}</span>}
        {scopes.map(scope => <span key={scope} class="row-lock" data-testid="source-lock" title={scope}><Lock />{scope}</span>)}
        <Chevron />
      </button>
      {open && <SourceDetail state={state} />}
    </div>
  );
}

function SourceSection({ kind, expanded, count, turn, children }: {
  kind: AnswerSource['kind']; expanded: boolean; count: number; turn: string; children: ComponentChildren;
}) {
  const [singular, plural] = SECTION_WORDS[kind];
  const section = useRef<HTMLDivElement>(null);
  const wasExpanded = useRef(expanded);
  useLayoutEffect(() => {
    if (expanded && !wasExpanded.current) section.current?.querySelector('.source-row')?.scrollIntoView({ block: 'nearest' });
    wasExpanded.current = expanded;
  }, [expanded]);
  return <div class="source-section" ref={section}>
    <button type="button" class="source-section-toggle" data-testid="source-section" aria-expanded={expanded}
      onClick={() => toggleSourceSection(turn, kind)}>
      <Chevron /><span>{count} {count === 1 ? singular : plural}</span>
    </button>
    {expanded && children}
  </div>;
}

function SourceRows({ state, view }: { state: State; view: TurnView }) {
  const row = (group: SourceGroup, index: number) => <SourceRow key={group.indexes[0]} state={state} view={view} group={group} index={index} />;
  if (view.groups.length <= SECTION_THRESHOLD) return <div class="source-rows">{view.groups.map(row)}</div>;
  const sections = new Map<AnswerSource['kind'], { group: SourceGroup; index: number }[]>();
  view.groups.forEach((group, index) => {
    const kind = firstSource(view, group).kind;
    const rows = sections.get(kind) ?? [];
    rows.push({ group, index });
    sections.set(kind, rows);
  });
  return (
    <div class="source-rows">{[...sections].map(([kind, rows]) => {
      const expanded = state.sources?.sections[view.id]?.includes(kind) === true;
      return <SourceSection key={kind} kind={kind} expanded={expanded} count={rows.length} turn={view.id}>
        {expanded && rows.map(({ group, index }) => row(group, index))}
      </SourceSection>;
    })}</div>
  );
}

const COPIED_MS = 1_600;

function CopyAnswer({ turn }: { turn: TimelineTurn }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <button type="button" class="foot-action copy" data-testid="copy-answer" aria-label={copied ? 'Answer copied' : 'Copy answer'}
      onClick={() => void copyAnswer(turn.id).then(done => setCopied(done))}><Copy />{copied ? 'Copied' : 'Copy'}</button>
  );
}

const PLACES_NAMED = 3;

function placesOf(state: State, view: TurnView): string | null {
  const names = new Map([...state.projects.items, ...state.archivedProjects.items].map(project => [project.project_id, project.name]));
  const filed = new Set<string>();
  const restricted = new Set<string>();
  for (const group of view.groups) {
    for (const at of group.indexes) {
      const source = view.answer.sources[at]!;
      for (const id of source.cited?.projects ?? []) {
        const name = names.get(id);
        if (name !== undefined) filed.add(name);
      }
      const scope = privateScope(source);
      if (scope !== undefined) restricted.add(scope);
    }
  }
  if (view.groups.length > SECTION_THRESHOLD && restricted.size > 0) return 'Includes private items';
  const places = [...[...filed].sort((left, right) => left.localeCompare(right)), ...restricted];
  if (places.length === 0) return null;
  if (places.length > PLACES_NAMED) return `${places.slice(0, 2).join(', ')} and ${places.length - 2} more`;
  return places.length === 1 ? places[0]! : `${places.slice(0, -1).join(', ')} and ${places.at(-1)!}`;
}

function TurnFoot({ state, turn, view, took, again, copy, fold = false }: {
  state: State; turn: TimelineTurn; view: TurnView; took: AskTook | undefined; again: boolean; copy: boolean; fold?: boolean;
}) {
  const count = view.groups.length;
  const what = count > 0 ? (count === 1 ? '1 source' : `${count} sources`) : took && !recallOnly(turn) ? lookedThrough(took.receipt) : null;
  const label = [what, count > 0 ? placesOf(state, view) : null, took ? duration(took.took) : null].filter(Boolean).join(' · ');
  const listed = state.sources?.listed.includes(view.id) === true;
  const foot = useRef<HTMLDivElement>(null);
  const wasListed = useRef(listed);
  useLayoutEffect(() => {
    if (listed && !wasListed.current) foot.current?.querySelector('.source-row, .source-section-toggle')?.scrollIntoView({ block: 'nearest' });
    wasListed.current = listed;
  }, [listed]);
  if (label === '' && !again && !copy && !fold) return null;
  return (
    <div class="turn-foot" data-testid="turn-foot" data-reading-anchor="sources" ref={foot}>
      <div class="foot-line">
        {label !== '' && (count > 0 ? (
          <button type="button" class={`foot-toggle${listed ? ' open' : ''}`} data-testid="sources-toggle" aria-expanded={listed} onClick={() => toggleSourceList(view.id)}>
            <span>{label}</span><Chevron />
          </button>
        ) : <span data-testid="foot-label">{label}</span>)}
        <span class="foot-actions">
          {again && (
            <button type="button" class="foot-action" data-testid="ask-again" disabled={askBusy(state)} onClick={() => askAgain(turn.id)}><Refresh />{turn.recalled === undefined ? 'Ask again' : 'Refresh current facts'}</button>
          )}
          {copy && <CopyAnswer turn={turn} />}
          {fold && <button type="button" class="foot-action" data-testid="timeline-fold" aria-expanded="true" onClick={() => toggleTurn(turn.id)}>Show less</button>}
        </span>
      </div>
      {listed && count > 0 && <SourceRows state={state} view={view} />}
    </div>
  );
}

function againAt(state: State, turn: TimelineTurn): string | null {
  return turn.again_of === undefined ? null : turnOf(turn.again_of, state)?.asked_at ?? null;
}

function Asked({ text, testid = 'question', turn, selected, clarificationOf }: { text: string; testid?: string; turn?: string; selected?: boolean; clarificationOf?: string }) {
  return turn ? <button id={`ask-original-${turn}`} type="button" class="msg you selectable" data-testid={testid} aria-label={`Follow up on: ${text}`}
    aria-pressed={selected} onClick={() => toggleTurn(turn, true)}>{text}</button>
    : <div id={clarificationOf && `ask-clarification-${clarificationOf}`} tabIndex={clarificationOf ? -1 : undefined} class="msg you selectable" data-testid={testid}>{text}</div>;
}

function ClarificationMessages({ turn }: { turn: TimelineTurn }) {
  return <>{turn.clarification?.map((text, i, all) => <Asked key={i} text={text} testid="clarification-reply"
    clarificationOf={all.length === 1 ? turn.id : `${turn.id}-${i + 1}`} />)}</>;
}

function EarlierMessages({ turn, state }: { turn: TimelineTurn; state: State }) {
  if (turn.recalled === undefined) return null;
  const messages = recalledMessages(turn, state.timeline.entries);
  const missing = missingEarlierMessage(turn.recalled.length, messages.length);
  return <div class="msg echo recalled">
    {messages.map(message => {
      const target = message.clarification ? `ask-clarification-${message.turn}${message.clarification === true ? '' : '-' + message.clarification}` : `ask-original-${message.turn}`;
      return <figure class="answer-quote" key={target}>
        <blockquote class="selectable" data-testid="recalled-message">{message.text}</blockquote>
        <figcaption><button type="button" class="foot-action" onClick={() => {
          const original = document.getElementById(target);
          original?.focus({ preventScroll: true });
          original?.scrollIntoView({ block: 'center' });
        }}>Earlier message</button></figcaption>
      </figure>;
    })}
    {missing && <p class="answer-empty">{missing}</p>}
  </div>;
}

function DocumentRequest({ state, turn }: { state: State; turn: TimelineTurn }) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ error?: string; target?: ConnectedTarget } | null>(null);
  const update = turn.answer.document_update;
  const open = async () => {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    try { setNotice(await startAskDocumentReview(turn)); }
    finally { setBusy(false); }
  };
  useEffect(() => {
    if (update && takeFreshReview(turn)) void open();
  }, [turn.id]);
  if (!update) return null;
  if (notice?.target && state.status?.adms) return <ConnectedReview key={turn.id} target={notice.target} close={() => setNotice(null)} />;
  return (
    <section class="ask-document" aria-label="Document update" data-testid="ask-document">
      <strong>Document update</strong>
      <div class="selectable">{update.text}</div>
      {state.status?.adms ? <>
        <span>Preview saves this request in Only me. You approve any change to the original here.</span>
        <button type="button" class="primary-button small" disabled={busy} onClick={() => void open()}>
          {busy ? 'Preparing…' : 'Preview changes'}
        </button>
        {notice?.error && <div role="alert">{notice.error}</div>}
      </> : <span>Connected folder review is unavailable.</span>}
    </section>
  );
}

function FullTurn({ state, turn, took, current }: { state: State; turn: TimelineTurn; took: AskTook | undefined; current: boolean }) {
  const view = turnView(turn, checksOf(turn, state), state);
  const omitted = allOmitted(turn, view.checks);
  return (
    <div class="turn" data-testid="turn" data-turn={turn.id}>
      <Asked text={turn.text} turn={turn.id} selected={state.ask?.opened === turn.id && state.ask.openedAt === state.ask.asked.length} />
      <ClarificationMessages turn={turn} />
      <EarlierMessages turn={turn} state={state} />
      {!omitted && turn.since && <SinceList view={view} since={turn.since} at={againAt(state, turn)} />}
      {omitted ? <div class="msg echo answer-empty" data-testid="answer-unreadable">{UNREADABLE_ANSWER}</div>
        : !recallOnly(turn) && turn.answer.parts.length > 0 && <Reply view={view} empty={nothingMatched(turn.answer)} />}
      {!omitted && turn.answer.document_update && <DocumentRequest key={turn.id} state={state} turn={turn} />}
      {turn.answer.follow_ups && <AskFollowUps state={state} ids={turn.answer.follow_ups} />}
      <TurnFoot state={state} turn={turn} view={omitted ? { ...view, groups: [] } : view} took={took} again={!current && askAgainOffered(turn)} copy={!omitted || turn.recalled !== undefined} />
    </div>
  );
}

function FoldedTurn({ state, turn, opened }: { state: State; turn: TimelineTurn; opened: boolean }) {
  const view = turnView(turn, checksOf(turn, state), state);
  const omitted = allOmitted(turn, view.checks);
  const messages = turn.recalled && recalledMessages(turn, state.timeline.entries);
  const first = view.lead?.statement ?? answerSentences(turn.answer).find(([, sentence]) => view.shows(sentence.citation_indexes))?.[1];
  const preview = messages?.[0]?.text ?? missingEarlierMessage(turn.recalled?.length, messages?.length ?? 0);
  return (
    <div class="folded-turn" data-turn={turn.id}>
      <Asked text={turn.text} testid="timeline-question" turn={turn.id} selected={opened && state.ask?.openedAt === state.ask?.asked.length} />
      <ClarificationMessages turn={turn} />
      {opened ? <OpenedTurn state={state} turn={turn} view={view} omitted={omitted} /> : (
        <button type="button" class="msg echo folded" data-testid="timeline-row" aria-expanded="false" onClick={() => toggleTurn(turn.id)}>
          <span class="short">{preview ?? (omitted ? UNREADABLE_ANSWER : first?.text ?? nothingMatched(turn.answer))}</span>{preview === undefined && !omitted && first && <PrivateHint view={view} citations={first.citation_indexes} />}
        </button>
      )}
    </div>
  );
}

function OpenedTurn({ state, turn, view, omitted }: { state: State; turn: TimelineTurn; view: TurnView; omitted: boolean }) {
  return (
    <div class="opened" data-testid="opened-turn">
      <EarlierMessages turn={turn} state={state} />
      {!omitted && turn.since && <SinceList view={view} since={turn.since} at={againAt(state, turn)} />}
      {omitted ? <div class="msg echo answer-empty" data-testid="answer-unreadable">{UNREADABLE_ANSWER}</div>
        : !recallOnly(turn) && turn.answer.parts.length > 0 && <Reply view={view} empty={nothingMatched(turn.answer)} dimmed />}
      {!omitted && turn.answer.document_update && <DocumentRequest key={turn.id} state={state} turn={turn} />}
      {turn.answer.follow_ups && <AskFollowUps state={state} ids={turn.answer.follow_ups} />}
      <TurnFoot state={state} turn={turn} view={omitted ? { ...view, groups: [] } : view} took={undefined} again={askAgainOffered(turn, state)} copy={!omitted || turn.recalled !== undefined} fold />
    </div>
  );
}

function PageAsk({ state }: { state: State }) {
  const view = state.ask;
  if (view?.onPage === undefined) return null;
  if (view.asking) {
    return (
      <div class="page-ask" data-testid="page-asking" role="status">
        <span>Asking about {meetingTitle(state) ?? 'this meeting'}…</span>
        <button type="button" class="link-button" onClick={cancelAsk}>Cancel</button>
      </div>
    );
  }
  if (view.clarify?.kind !== 'choices') return null;
  return (
    <div class="page-ask" data-testid="page-question">
      <span class="page-ask-question">Which one do you mean?</span>
      <div class="choices">
        {view.clarify.choices.map(choice => (
          <button type="button" key={choice.question} class="choice" data-testid="choice" title={choice.question} onClick={() => chooseClarified(choice)}>{choice.label}</button>
        ))}
      </div>
      <button type="button" class="link-button" data-testid="page-open-ask" onClick={showAsk}>Open in Ask</button>
    </div>
  );
}

function Clarify({ state, clarify }: { state: State; clarify: AskClarify }) {
  const asking = askBusy(state);
  return (
    <div class="turn" data-testid="clarify">

      <div class="msg echo lead">Which one do you mean?</div>
      <div class="choices">
        {clarify.kind === 'choices' ? clarify.choices.map(choice => (
          <button type="button" key={choice.question} class="choice" data-testid="choice" disabled={asking} title={choice.question}
            onClick={() => chooseClarified(choice)}>{choice.label}</button>
        )) : (
          <>
            {clarifyThreads(state).map(thread => (
              <button type="button" key={thread.id} class="choice thread-choice" data-testid="choice" disabled={asking} title={thread.name} onClick={() => void chooseThread(thread.id)}>
                <span class="name">{thread.name}</span>
              </button>
            ))}
            <button type="button" class="choice" data-testid="choice" disabled={asking} onClick={askNewQuestion}>New question</button>
          </>
        )}
      </div>
    </div>
  );
}

const DOOR_ID = 'ask-door';

export function AskTitle({ state }: { state: State }) {
  const open = state.ask?.door === true;
  return (
    <button type="button" class="title-button" data-testid="ask-title" aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? DOOR_ID : undefined}
      onClick={() => (open ? closeDoor() : openDoor())}>Ask</button>
  );
}

// A dialog, not a menu or listbox: it holds a field, and focus really moves between its rows.
export function Door({ state }: { state: State }) {
  const [find, setFind] = useState('');
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { field.current?.focus(); }, []);
  // The title's own click closes it itself: counted as inside, so one click never closes it and opens it again.
  const inside = (target: EventTarget | null) => target instanceof Element && (list.current?.contains(target) === true || target.closest('[data-testid="ask-title"]') !== null);
  useLayoutEffect(() => {
    const away = (event: MouseEvent) => { if (!inside(event.target)) closeDoor(); };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, []);
  const busy = askBusy(state);
  const then = (act: () => void) => () => { closeDoor(); act(); };
  const rows = () => Array.from(list.current?.querySelectorAll<HTMLButtonElement>('button') ?? []);
  const onKeyDown = (event: KeyboardEvent) => {
    const all = rows();
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next = event.key === 'ArrowDown' ? all[Math.min(at + 1, all.length - 1)] : at <= 0 ? field.current : all[at - 1];
      next?.focus();
    } else if (event.key === 'Enter' && event.target === field.current) {
      event.preventDefault();
      list.current?.querySelector<HTMLButtonElement>('[data-testid="door-row"]:not(:disabled)')?.click();
    }
  };
  return (
    <div class="menu door" id={DOOR_ID} data-testid="door" role="dialog" aria-label="Conversations" tabIndex={-1} ref={list} onKeyDown={onKeyDown}
      onFocusOut={(event) => { if (event.relatedTarget !== null && !inside(event.relatedTarget)) closeDoor(); }}>
      <input ref={field} class="field small" type="search" autocomplete="off" placeholder="Find" aria-label="Find a conversation" data-testid="door-find"
        value={find} onInput={event => setFind((event.target as HTMLInputElement).value)} />
      <div class="door-rows" role="list">
        <div role="listitem">
          <button type="button" class="menu-item door-new" data-testid="door-new" disabled={busy} onClick={then(newQuestion)}><Plus /><span class="name">New question</span></button>
        </div>
        {doorRows(state, find).map(row => (
          <div role="listitem" key={row.id}>
            <button type="button" class="menu-item door-row" data-testid="door-row" aria-current={row.current ? 'true' : undefined} disabled={busy}
              title={row.label} onClick={then(() => void openThread(row.id))}>
              <span class="name">{row.label}</span>
              {row.project !== null && <span class="where" data-testid="door-project">{row.project}</span>}
              <span class="when">{askedWhen(row.asked_at)}</span>
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

function Stamp({ at }: { at: string }) {
  return <div class="note stamp" role="separator" data-testid="stamp">{askedStamp(at)}</div>;
}

export function AskView({ state }: { state: State }) {
  const thread = state.ask!;
  const turns = askThread(state);
  const entries = entriesInScope(state.barScope, state);
  const { asking, failed } = thread;
  const clarify = thread.clarify?.kind === 'saved' ? null : thread.clarify;
  const live = asking ?? clarify ?? failed;
  // A failed question that could not be saved is in no entry once the timeline is read again.
  const rows = live && !entries.some(turn => turn.id === live.id) && sameScope(live.scope, state.barScope)
    ? [...entries, { id: live.id, text: live.question, asked_at: new Date(asking?.progress.started ?? Date.now()).toISOString() }] : entries;
  const scroller = useRef<HTMLElement>(null);
  // Where the timeline last put the view: the scroll event that records a person's scroll can arrive after a new row.
  const placedAt = useRef<number | null>(null);
  type Anchor = { kind: 'anchor'; element: Element; offset: number; preferBottom: boolean };
  type Position = { kind: 'bottom' } | Anchor;
  const reading = useRef<{ width: number; height: number; position: Position } | null>(null);
  const anchors = useRef<NodeListOf<Element> | null>(null);
  const savePosition = (position: Position) => {
    const view = scroller.current;
    if (view) reading.current = { width: view.clientWidth, height: view.clientHeight, position };
  };
  const anchorPosition = (element: Element, preferBottom = false): Position => ({
    kind: 'anchor', element, offset: element.getBoundingClientRect().top - scroller.current!.getBoundingClientRect().top, preferBottom,
  });
  const rememberReading = () => {
    const view = scroller.current;
    if (!view) return;
    if (view.scrollHeight - view.scrollTop - view.clientHeight < 1) { savePosition({ kind: 'bottom' }); return; }
    // Anchors are in document order.
    const items = anchors.current ??= view.querySelectorAll('[data-reading-anchor], .msg.you, .folded');
    const bounds = view.getBoundingClientRect();
    let low = 0, high = items.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (items[mid]!.getBoundingClientRect().top < bounds.top) low = mid + 1;
      else high = mid;
    }
    const next = items[low];
    const element = next && next.getBoundingClientRect().top < bounds.bottom ? next : items[low - 1];
    if (element) savePosition(anchorPosition(element));
  };
  const hold = (position: Anchor): Anchor => {
    const view = scroller.current!;
    const bounds = position.element.getBoundingClientRect();
    const top = bounds.top - view.getBoundingClientRect().top;
    const atEnd = top - (view.scrollHeight - view.scrollTop - view.clientHeight);
    if (position.preferBottom && atEnd >= 0 && atEnd + bounds.height <= view.clientHeight) {
      view.scrollTop = view.scrollHeight;
      return { ...position, offset: atEnd };
    }
    const target = view.scrollTop + top - position.offset;
    view.scrollTop = target;
    return { ...position, preferBottom: Math.abs(view.scrollHeight - view.clientHeight - target) < 1 };
  };
  const restoreReading = () => {
    const view = scroller.current, saved = reading.current;
    if (!view || !saved) return;
    let position = saved.position;
    if (position.kind === 'anchor' && view.contains(position.element)) position = hold(position);
    if (position.kind === 'bottom') view.scrollTop = view.scrollHeight;
    placedAt.current = view.scrollTop;
    savePosition(position);
  };
  const keepReading = () => {
    const view = scroller.current, saved = reading.current;
    if (view && saved && (view.clientWidth !== saved.width || view.clientHeight !== saved.height)) restoreReading();
  };
  useLayoutEffect(() => { anchors.current = null; }, [thread.seq, turns.length, thread.opened, state.timeline.turns, state.timeline.checks, state.sources?.listed, state.sources?.open, state.sources?.sections]);
  useLayoutEffect(() => {
    const view = scroller.current;
    if (!view) return;
    const active = live?.id ?? thread.asked.at(-1);
    const target = active === rows.at(-1)?.id ? null : active ?? thread.focus;
    const element = target && view.querySelector(`[data-turn="${target}"]`);
    if (element) {
      element.scrollIntoView({ block: 'start' });
      savePosition(anchorPosition(element));
    } else {
      view.scrollTop = view.scrollHeight;
      savePosition({ kind: 'bottom' });
    }
    placedAt.current = view.scrollTop;
  }, [thread.asked, asking === null, failed, clarify]);
  useLayoutEffect(restoreReading, [entries.map(turn => turn.id).join(' ')]);
  // Restored here before paint; the observer below covers native window resizing, which can happen without a render.
  useLayoutEffect(keepReading, [sidebarShown(state)]);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(keepReading);
    if (scroller.current) observer.observe(scroller.current);
    return () => observer.disconnect();
  }, []);
  const onScroll = () => {
    const view = scroller.current, saved = reading.current;
    // Our own placement and a resize fire scroll events too.
    if (view && view.scrollTop !== placedAt.current && view.clientWidth === saved?.width && view.clientHeight === saved.height) {
      placedAt.current = null;
      rememberReading();
    }
  };
  const full = fullTurns(thread);
  return (
    <section class="ask timeline" data-testid="ask-view" aria-live="polite" ref={scroller} onScroll={onScroll}>
      {rows.map((turn, index) => (
        <Fragment key={turn.id}>
          {stamped(turn.asked_at, rows[index - 1]?.asked_at) && <Stamp at={turn.asked_at} />}
          {'answer' in turn && subjectAccess(turn, checksOf(turn, state)) !== 'same'
            ? <div class="turn" data-testid="turn" data-turn={turn.id}>
              <Asked text={turn.text} turn={turn.id} selected={thread.opened === turn.id} />
              <ClarificationMessages turn={turn} />
              <div class="msg echo answer-empty" data-testid="answer-unreadable">
                {checkingAnswerSources(turn.id) ? 'Checking this answer’s sources…' : 'This answer’s sources could not be verified.'}
              </div>
              <button type="button" class="link-button" data-testid="retry-answer-sources" disabled={checkingAnswerSources(turn.id)}
                onClick={() => retryAnswerSources(turn)}>Check sources again</button>
              {askAgainOffered(turn) && <button type="button" class="foot-action" data-testid="ask-again" disabled={askBusy(state)}
                onClick={() => askAgain(turn.id)}><Refresh />{turn.recalled === undefined ? 'Ask again' : 'Refresh current facts'}</button>}
            </div> : 'answer' in turn ? (shownInFull(turn, turns, full)
            ? <FullTurn state={state} turn={turn} took={thread.took[turn.id]} current={thread.asked.includes(turn.id)} />
            : <FoldedTurn state={state} turn={turn} opened={thread.opened === turn.id} />)
            : <div class="turn" data-turn={turn.id} data-testid={failed?.id === turn.id ? 'ask-failed' : 'pending-turn'}>
              <Asked text={turn.text} />
              {'clarification' in turn && turn.clarification && <Asked text={turn.clarification.join('\n')} testid="clarification-reply" />}
              {asking?.id === turn.id ? <Asking progress={asking.progress} /> : clarify?.id === turn.id ? <Clarify state={state} clarify={clarify} />
                : failed?.id === turn.id ? <>
                  <div class="msg echo error" data-testid="ask-error">{message(failed.failure)}</div>
                  {(failed.failure.retryable || failed.how.researchSubjects) && <button type="button" class="link-button" data-testid="ask-retry" onClick={retryAsk}>
                    {failed.how.researchSubjects ? 'Refresh choices' : 'Try again'}</button>}
                </> : <>
                  <div class="msg echo">{'needs_clarification' in turn && turn.needs_clarification ? 'Which subject did you mean?' : 'This question was interrupted.'}</div>
                  <button type="button" class="link-button" data-testid="resume-turn" disabled={askBusy(state)} onClick={() => retryPending(turn.id)}>Resume question</button>
                </>}
            </div>}
        </Fragment>
      ))}
    </section>
  );
}

const TICK_MS = 250;

function useAnnouncement(text: string): string {
  const [said, setSaid] = useState<{ text: string; at: number } | null>(null);
  useEffect(() => {
    const wait = announceAfter(text, said, Date.now());
    if (wait === null) return;
    const timer = setTimeout(() => setSaid({ text, at: Date.now() }), wait);
    return () => clearTimeout(timer);
  }, [text, said]);
  return said?.text ?? '';
}

// The section is a live region: the line and its timer are kept out of it, and a screen reader hears `heard` instead.
function Asking({ progress }: { progress: AskProgress }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, []);
  const elapsed = Math.max(0, now - progress.started);
  const live = elapsed >= PROGRESS_AFTER_MS;
  const heard = useAnnouncement(live ? announcement(progress) || 'Thinking…' : 'Thinking…');
  return <>
    <div class="ask-trail" aria-live="off">
      <div class="ask-line" data-testid="asking">
        <span class="ask-line-words">
          <i class="pulse" aria-hidden="true" />
          <span class="headline working" data-testid="ask-stage">{live ? headline(progress) : 'Thinking…'}</span>
          <span class="timer" data-testid="ask-timer" aria-hidden="true">{duration(elapsed)}</span>
        </span>
        <button type="button" class="link-button faint-link" data-testid="ask-cancel" onClick={cancelAsk}>Cancel</button>
      </div>
    </div>
    <span class="sr-only" aria-live="polite" data-testid="ask-announcement">{heard}</span>
  </>;
}

function Item({ item, on }: { item: RecordItem; on: boolean }) {
  return (
    <div class={`record-item${on ? ' on' : ''}`} data-cited={on ? 'true' : undefined}>
      {on && <span class="sr-only">Cited: </span>}
      {item.status && <div class="status">{item.status === 'proposed' ? 'Proposed' : 'Unresolved'}</div>}
      <div>{item.text}</div>
      {item.owner && <div class="owner" data-testid="record-owner">Owner: {item.owner}</div>}
      {item.excerpts.map((excerpt, index) => (
        <div key={index} class="excerpt">
          <div class="quote">“{excerpt.quote}”</div>
          {excerpt.at && <div class="at">{meetingTime(excerpt.at)}</div>}
        </div>
      ))}
    </div>
  );
}

const SECTIONS = [['decisions', 'Decisions'], ['actions', 'Actions'], ['rationales', 'Rationale']] as const;

const VISIBILITY: Record<ApprovedRecord['visibility'], string> = { project: 'Visible to project members', approver: 'Only the approver' };

export function RecordDetail({ record, headed = true, lit, scrollToCited = true }: { record: ApprovedRecord; headed?: boolean; lit?: ReadonlySet<string>; scrollToCited?: boolean }) {
  const detail = useRef<HTMLDivElement>(null);
  const on = (item: RecordItem) => lit?.has(item.atom_id) === true;
  // Which item is first lit, so the record read again never scrolls back to it.
  const first = SECTIONS.flatMap(([key]) => record[key].items).find(on)?.atom_id;
  useLayoutEffect(() => {
    if (scrollToCited && first !== undefined) detail.current?.querySelector('[data-cited="true"]')?.scrollIntoView({ block: 'center' });
  }, [first, scrollToCited]);
  return (
    <div class="source-detail selectable" data-testid="record" ref={detail}>
      {headed && <h2>{record.title ?? UNTITLED}</h2>}
      {record.started_at && <div class="meta">{meetingTime(record.started_at, record.timezone, record.all_day)}</div>}
      <dl class="fields">
        {record.approved_by && <><dt>Record approved by</dt><dd>{record.approved_by}</dd></>}
        {record.participants.length > 0 && <><dt>Participants</dt><dd>{record.participants.join(', ')}</dd></>}
        {headed && <><dt>Visibility</dt><dd data-testid="record-visibility">{VISIBILITY[record.visibility]}</dd></>}
      </dl>
      {SECTIONS.map(([key, heading]) => {
        const section = record[key];
        if (section.items.length === 0) return null;
        return (
          <div key={key} class="record-section" data-testid={`record-${key}`}>
            <div class="section-label">{heading}</div>
            {section.items.map((item, index) => <Item key={index} item={item} on={on(item)} />)}
          </div>
        );
      })}
    </div>
  );
}

function ExternalSource({ source, provider }: { source: ExternalAnswerSource; provider: string }) {
  return <div class="source-detail">
    <h2>{source.label}</h2>
    {source.kind === 'container' && <div class="meta" data-testid="pane-container-meta">{containerMeta(source, provider)}</div>}
    <OpenIn source={source} provider={provider} />
  </div>;
}

export function OpenIn({ source, provider, item = false }: { source: ExternalAnswerSource; provider: string; item?: boolean }) {
  const [failed, setFailed] = useState(false);
  return <>
    <button type="button" class={item ? 'link-button card-side-link' : 'link-button'} data-testid={item ? undefined : `open-${source.kind}-source`}
      title={source.permalink} onClick={async () => { setFailed(false); setFailed(!(await openExternalSource(source))); }}>Open in {provider}</button>
    {failed && <div class="error">The {item ? 'item' : 'source'} could not be opened. Try again.</div>}
  </>;
}

function Runs({ runs }: { runs: readonly Inline[] }) {
  return <>{runs.map((run, index) => run.bold ? <strong key={index}>{run.text}</strong> : run.code ? <code key={index}>{run.text}</code> : run.text)}</>;
}

export function Passage({ text, label }: { text: string; label: string }) {
  return <>{passageBlocks(text, label).map((block, index) =>
    block.kind === 'heading' ? <h3 key={index}><Runs runs={block.text} /></h3>
      : block.kind === 'paragraph' ? <p key={index}><Runs runs={block.text} /></p>
        : block.ordered ? <ol key={index}>{block.items.map((item, at) => <li key={at}><Runs runs={item} /></li>)}</ol>
          : <ul key={index}>{block.items.map((item, at) => <li key={at}><Runs runs={item} /></li>)}</ul>)}</>;
}

function SourceReviewBadge({ review, shared = false }: { review: 'not_reviewed' | 'reviewed' | 'nothing_to_review'; shared?: boolean }) {
  if (review === 'nothing_to_review') return null;
  return <div class="meta" data-testid={shared ? 'source-review-summary' : undefined}><span class="tag" data-testid="source-review-state">
    {review === 'reviewed' ? 'Reviewed' : 'Not reviewed yet'}
  </span></div>;
}

function OriginalSource({ state, target, source }: { state: State; target: PaneTarget; source: Extract<AnswerSource, { kind: 'original' }> }) {
  const sources = state.sources!;
  const reads = sources.evidence?.group === target.number ? sources.evidence.reads : {};
  const places = target.group.indexes;
  const all = places.map(index => reads[index] ?? { loading: true } as const);
  const failure = all.find(read => !read.loading && 'failure' in read);
  const verified = all.flatMap(read => !read.loading && 'value' in read ? [read.value] : [])[0];
  // One source group can cite several revisions, so they share a badge only once every proof agrees.
  const review = verified?.imported_meeting_review;
  const sharedReview = review !== undefined && all.every(read => !read.loading && 'value' in read && read.value.imported_meeting_review === review) ? review : undefined;
  const label = verified?.label ?? source.label;
  const meta = originalMeta({ ...source, label }, target.group, 'passages cited');
  return (
    <div class="source-detail">
      <h2>{documentName(label).name}</h2>
      {meta && <div class="meta" data-testid="source-meta">{meta}</div>}
      {sharedReview !== undefined && <SourceReviewBadge review={sharedReview} shared />}
      {failure && !failure.loading && 'failure' in failure && (
        <div class="source-failure">
          <div class="error" data-testid="source-error">{message(failure.failure)}</div>
          <button type="button" class="link-button" data-testid="retry-evidence" onClick={retryEvidence}>Try again</button>
        </div>
      )}
      {places.map((index, at) => {
        const read = all[at]!;
        if (read.loading || !('value' in read)) return null;
        return (
          <Fragment key={index}>
            {sharedReview === undefined && read.value.imported_meeting_review !== undefined && <SourceReviewBadge review={read.value.imported_meeting_review} />}
            <div class="passage selectable" data-testid="evidence-text">
              <Passage text={read.value.text} label={read.value.label} />
            </div>
          </Fragment>
        );
      })}
      {all.some(read => read.loading) && <div class="notice">Loading verified evidence…</div>}
    </div>
  );
}

function ReadRecord<T>({ read, children }: { read: Read<T> | undefined; children: (value: T) => ComponentChildren }) {
  if (!read || read.loading) return <div class="notice">Loading…</div>;
  if ('failure' in read) {
    return (
      <div class="source-failure">
        <div class="error" data-testid="source-error">{message(read.failure)}</div>
        {read.failure.retryable && <button type="button" class="link-button" onClick={retryRecord}>Try again</button>}
      </div>
    );
  }
  return <>{children(read.value)}</>;
}

const CONTAINER_WORDS: Readonly<Record<ToolContainerKind, string>> = { jira_project: 'Project', confluence_space: 'Space' };

function paneHeading(source: AnswerSource, state: State): string {
  if (source.kind === 'record') return 'Meeting · Approved record';
  if (source.kind === 'original') return 'Original source';
  if (source.kind === 'follow_up') return 'Follow-up';
  if (source.kind === 'project') return 'Project';
  if (source.kind === 'person') return 'Person';
  if (source.kind === 'tool') return 'Tool';
  const provider = externalSourceProvider(source, state.tools?.items);
  if (source.kind === 'container') return `${provider} · ${CONTAINER_WORDS[source.container]}`;
  return `${provider} · ${source.kind === 'ticket' ? 'Ticket' : 'Page'}`;
}

function FollowUpSource({ state, source, item }: { state: State; source: Extract<AnswerSource, { kind: 'follow_up' }>; item: OpenItemView }) {
  return (
    <div class="source-detail selectable" data-testid="pane-follow-up">
      <h2>{source.label}</h2>
      <div class="meta" data-testid="pane-follow-up-meta">{ownerAndStatus(item, state.status?.account?.membership_id)}</div>
    </div>
  );
}

function WorkspaceSource({ source }: { source: Extract<AnswerSource, { kind: 'project' | 'person' | 'tool' }> }) {
  return (
    <div class="source-detail selectable" data-testid={`pane-${source.kind}`}>
      <h2>{source.label}</h2>
    </div>
  );
}

export function SourceDetail({ state }: { state: State }) {
  const sources = state.sources!;
  const target = paneTarget(state);
  if (!target) return null;
  const source = target.sources[0]!;
  let body;
  if (source.kind === 'record') {
    body = <ReadRecord read={sources.records[source.record.record_sha256]}>{record => <RecordDetail record={record} lit={litAtoms(target)} scrollToCited={false} />}</ReadRecord>;
  } else if ('permalink' in source) {
    body = <ExternalSource key={`${source.tool_id}:${source.permalink}`} source={source} provider={externalSourceProvider(source, state.tools?.items)} />;
  } else if (source.kind === 'original') {
    body = <OriginalSource state={state} target={target} source={source} />;
  } else if (source.kind === 'follow_up') {
    body = <ReadRecord read={sources.followUps[source.item_id]}>{item => <FollowUpSource state={state} source={source} item={item} />}</ReadRecord>;
  } else if (source.kind === 'project' || source.kind === 'person' || source.kind === 'tool') {
    body = <WorkspaceSource source={source} />;
  }
  return (
    <div class="inline-source" data-testid="source-detail" role="region" aria-label="Source">
      <div class="inline-source-head">
        <span class="section-label">{paneHeading(source, state)}</span>
        <div class="inline-source-actions">
          {fullPageOffered(state) && <button type="button" class="link-button" data-testid="source-open" onClick={openFullPage}>Open</button>}
          <button type="button" class="icon-button" aria-label="Close source" data-testid="source-close" onClick={closeSources}><Close /></button>
        </div>
      </div>
      {body}
    </div>
  );
}
