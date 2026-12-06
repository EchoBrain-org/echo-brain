import { Fragment, type ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type {
  TimelineAnswer, AnswerEvent, AnswerFact, AnswerPart, AnswerSource, ArrangedBlock, CardEntity, ExternalAnswerSource, AnswerStatement,
  ApprovedRecord, OpenItemView, RecordItem, TimelineTurn, ToolContainerKind,
} from '../../shared/protocol.js';
import {
  answerGaps, answerLead, answerSays, answerSentences, cardWord, documentName, drawnBlocks, externalSourceProvider, partShows, passageBlocks, rowId, rowStatement,
  missingEarlierMessage, nothingMatched, shownArranged, shownItems, shownTitles, statementGroups, tableDay, type AnswerLead, type AnswerTable, type Inline, type Sentence, type Shows, type SourceGroup,
} from '../answer.js';
import { askedStamp, askedWhen, meetingTime, stamped } from '../format.js';
import { message } from '../messages.js';
import { ownerAndStatus } from '../needs.js';
import { announceAfter, announcement, duration, headline, lookedThrough, PROGRESS_AFTER_MS, type AskProgress } from '../progress.js';
import {
  activeTurn, askAgain, askAgainOffered, askBusy, askNewQuestion, askOnScreen, askThread, barSuggestions, cancelAsk, checkingAnswerSources, checksOf, chooseClarified, chooseSource,
  chooseThread, clarifyThreads, closeDoor, closeSources, copyAnswer, doorRows, entriesInScope, fullTurns,
  fullPageOffered, litAtoms, meetingTitle, newQuestion, openCompose, openDoor, openFullPage, openExternalSource, openThread, pageCovered, paneTarget, pickSuggestion, projectPageName,
  retryAnswerSources, retryAsk, retryPending, retryEvidence, retryRecord, setBarText, sheetUp, showAsk, sourceName, submitBar, suggestionsShown, toggleSourceList,
  toggleTurn, turnOf,
  UNTITLED,
  type AskClarify, type AskTook, type PaneTarget, type Read, type State,
} from '../store.js';
import {
  allOmitted, clarificationParts, originalQuestion, recalledMessages, recallOnly, sameScope, shownInFull, showsOf, subjectAccess, turnGroups, UNREADABLE_ANSWER, type Suggestion, type TurnChecks,
} from '../timeline.js';
import { AskFollowUps } from './ask-follow-ups.js';
import { Chevron, Close, Copy, Doc, Folder, KindMark, Lock, Meeting, OnePerson, Plug, Plus, Refresh, Ticket, Ticks, Up } from './icons.js';

/**
 * "Try asking": the empty bar's suggestions, over the page just above the bar.
 * The caret stays in the bar: the arrow keys light one, and Return or a click
 * asks it, or, for a question you asked, opens its turn (ADR-0047).
 */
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

/**
 * The one bar on every page. ⊕ captures and Return asks, both in the bar's
 * scope. On a project page its hint names the project the question is asked
 * on; Ask still reads everything the person can (ADR-0058).
 *
 * Going to the empty bar (a click, or an arrow key) offers what to ask in its
 * scope; the caret only waiting there, as it does whenever the window comes
 * forward, offers nothing. Typing, Escape or leaving the bar closes them.
 * While Ask is open there are no suggestions, and the up arrow in the empty
 * bar opens the door instead (ADR-0057).
 */
export function Bar({ state }: { state: State }) {
  // While another app is in front nothing says which project is open, or what
  // was typed over a covered page: the text is kept, and shows again on return.
  const page = projectPageName(state);
  const covered = pageCovered(state);
  const loading = state.timeline.loading;
  const text = covered || loading ? '' : state.barText;
  // On a recorded meeting's page the bar names the meeting (ADR-0059); on a project's page, the project (ADR-0058).
  const meeting = meetingTitle(state);
  const name = loading ? 'Loading Ask history…' : meeting !== null ? `Ask about ${meeting}` : page === null ? 'Ask ECHO' : `Ask about ${page}`;
  const [suggesting, setSuggesting] = useState(CLOSED);
  const shown = suggesting.open && suggestionsShown(state) ? barSuggestions(state) : [];
  const active = shown.length === 0 ? -1 : Math.min(suggesting.active, shown.length - 1);
  // Another page, project or scope: the suggestions were for the one before.
  const where = `${state.route.page === 'project' ? state.route.project.project_id : state.route.page} ${state.barScope.kind}`;
  useEffect(() => { setSuggesting(CLOSED); }, [where, loading]);
  const pick = (suggestion: Suggestion) => { setSuggesting(CLOSED); pickSuggestion(suggestion); };
  const onKeyDown = (event: KeyboardEvent) => {
    if (askOnScreen(state) && text === '' && event.key === 'ArrowUp' && !covered && !sheetUp(state)) { event.preventDefault(); openDoor(); return; }
    if (text !== '' || !suggestionsShown(state)) return;
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      const last = (shown.length > 0 ? shown.length : barSuggestions(state).length) - 1;
      // The list is above the bar: Up goes into it from the bar, Down past its last row comes back to the bar.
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
        <button type="submit" class="circle primary" aria-label="Ask" data-testid="ask-send"
          disabled={text.trim() === '' || askBusy(state)}><Up /></button>
      </form>
    </div>
  );
}

/**
 * One turn's answer as the page shows it (ADR-0047): its sources, numbered as
 * its sentences cite them, what a check found unreadable, and so which
 * sentences and rows it shows.
 */
interface TurnView {
  readonly id: string;
  readonly answer: TimelineAnswer;
  readonly groups: readonly SourceGroup[];
  readonly checks: TurnChecks | undefined;
  readonly shows: Shows;
  /** The statement the answer opens with, shown first as its short answer; null when it opens with anything else. */
  readonly lead: AnswerLead | null;
}

function turnView(turn: TimelineTurn, checks: TurnChecks | undefined): TurnView {
  const shows = showsOf(checks);
  return { id: turn.id, answer: turn.answer, groups: turnGroups(turn.answer, checks), checks, shows, lead: answerLead(turn.answer, shows) };
}

/** A source's first citation stands for it: its kind, its label, its record or its link. */
function firstSource(view: TurnView, group: SourceGroup): AnswerSource {
  return view.answer.sources[group.indexes[0]!]!;
}

/** Whether the pane shows a source of this turn. */
function paneOn(state: State, view: TurnView): boolean {
  return state.sources?.turn === view.id;
}

/** A source's number after a sentence: it opens the pane on that source, for that sentence. */
function Marker({ state, view, group, focus }: { state: State; view: TurnView; group: number; focus: string }) {
  const on = paneOn(state, view) && state.sources?.open === group && state.sources.focus === focus;
  const name = sourceName(firstSource(view, view.groups[group]!), state.sources);
  return (
    <button type="button" class={`marker${on ? ' on' : ''}`} data-testid="citation" data-reading-focus={focus} aria-pressed={on} aria-label={`Source ${group + 1}: ${name}`}
      title={name} onClick={() => chooseSource(group, focus, view.id)}>{group + 1}</button>
  );
}

/**
 * Numbers after a sentence, one per source it cites. They show while the
 * pointer is on the sentence, or one of them has focus (ADR-0049); a lock
 * shows only on a source's row. They stay on the line of the sentence's last
 * word, together (`markers`): a number never starts a line alone.
 */
function Markers({ state, view, statement, id }: { state: State; view: TurnView; statement: Sentence; id: string }) {
  const groups = statementGroups(statement.citation_indexes, view.groups);
  if (groups.length === 0) return null;
  return <span class="markers">{groups.map(group => <Marker key={group} state={state} view={view} group={group} focus={id} />)}</span>;
}

/** Whether the sentence or row `id` of a turn is lit: its number opened the pane. */
function lit(state: State, view: TurnView, id: string): boolean {
  return paneOn(state, view) && state.sources?.open != null && state.sources.focus === id;
}

/**
 * What a sentence's element carries, whichever item it reads as: its classes
 * after `base`, if any (lit by its number), and its test id.
 */
function statementProps(state: State, view: TurnView, id: string, base = '') {
  return { class: [base, lit(state, view, id) ? 'on' : ''].filter(Boolean).join(' ') || undefined, 'data-testid': 'statement', 'data-reading-anchor': id };
}

/** A sentence's words as its item reads them (`text`), then the numbers of its sources. */
function Said({ state, view, statement, id, text }: { state: State; view: TurnView; statement: AnswerStatement; id: string; text: string }) {
  return <><span data-testid="statement-text">{text}</span><Markers state={state} view={view} statement={statement} id={id} /></>;
}

/** A sentence and the numbers of its sources. The one whose number opened the pane is lit. One a check left out is not shown. */
function Statement({ state, view, statement, id }: { state: State; view: TurnView; statement: AnswerStatement; id: string }) {
  if (!view.shows(statement.citation_indexes)) return null;
  return (
    <p {...statementProps(state, view, id, 'answer-statement selectable')}>
      <Said state={state} view={view} statement={statement} id={id} text={statement.text} />
    </p>
  );
}

/** No sentence could be written: what research found, as its passages read, with their sources' numbers. */
function Found({ state, view, statement, id }: { state: State; view: TurnView; statement: AnswerStatement; id: string }) {
  if (!view.shows(statement.citation_indexes)) return null;
  const source = view.answer.sources[statement.citation_indexes[0]!];
  return (
    <div class="passage selectable" data-testid="found" data-reading-anchor={id}>
      <Passage text={statement.text} label={source?.label ?? ''} />
      <div><Markers state={state} view={view} statement={statement} id={id} /></div>
    </div>
  );
}

/** A sentence of the lead or a paragraph, inline with the others: its text and its numbers, lit on its own. */
function Claim({ state, view, statement, id }: { state: State; view: TurnView; statement: AnswerStatement; id: string }) {
  return <span {...statementProps(state, view, id, 'claim')}><Said state={state} view={view} statement={statement} id={id} text={statement.text} /></span>;
}

/** The places of a block's sentences Ask shows there: those a check leaves, but the answer's lead, which is its own message. */
function shownPlaces(view: TurnView, part: AnswerPart, index: number, places: readonly number[]): number[] {
  return places.filter(place => view.shows(part.statements[place]!.citation_indexes) && view.lead?.id !== `${index}.${place}`);
}

/** A bullet, or a numbered step: its sentence and its numbers, lit on its own. */
function Point({ state, view, statement, id }: { state: State; view: TurnView; statement: AnswerStatement; id: string }) {
  return <li {...statementProps(state, view, id)}><span><Said state={state} view={view} statement={statement} id={id} text={statement.text} /></span></li>;
}

/** The sentences of a lead or a paragraph, one after another, each with its own numbers. */
function Claims({ state, view, part, index, statements }: { state: State; view: TurnView; part: AnswerPart; index: number; statements: readonly number[] }) {
  return <>{statements.map((place, at) => <Fragment key={place}>{at > 0 && ' '}
    <Claim state={state} view={view} statement={part.statements[place]!} id={`${index}.${place}`} /></Fragment>)}</>;
}

/** A lead (`lead`) or a paragraph: the sentences of `statements` Ask shows there (shownPlaces), one after another; nothing when none is left. */
function Prose({ state, view, part, index, statements, lead }: {
  state: State; view: TurnView; part: AnswerPart; index: number; statements: readonly number[]; lead: boolean;
}) {
  const shown = shownPlaces(view, part, index, statements);
  if (shown.length === 0) return null;
  return (
    <p class={lead ? 'answer-lead selectable' : 'answer-paragraph selectable'}>
      <Claims state={state} view={view} part={part} index={index} statements={shown} />
    </p>
  );
}

/** Bullets, or numbered steps when their order matters (`ordered`): a point for each sentence of `statements` a check leaves to show. */
function Points({ state, view, part, index, statements, ordered }: {
  state: State; view: TurnView; part: AnswerPart; index: number; statements: readonly number[]; ordered: boolean;
}) {
  const List = ordered ? 'ol' : 'ul';
  return (
    <List class={`answer-bullets${ordered ? ' answer-steps' : ''} selectable`}>
      {shownPlaces(view, part, index, statements).map(at => <Point key={at} state={state} view={view} statement={part.statements[at]!} id={`${index}.${at}`} />)}
    </List>
  );
}

/** One cell of a table that is not its first: an ISO date as "Oct 14" in mono. */
function Cell({ cell }: { cell: string }) {
  const day = tableDay(cell);
  if (day !== null) return <td class="day"><time dateTime={cell}>{day}</time></td>;
  return <td class={[...cell].length <= 32 ? 'short' : undefined}>{cell}</td>;
}

/**
 * A table block, on the page with no line around it, in its own box that
 * scrolls when the window is narrow; the page never does. Its caption shows
 * above it only when the table opens the
 * answer (`opens`): after the answer it would say the answer again
 * (ADR-0049), so it only names the table. Each row's numbers are in its first
 * cell, and a row is lit on its own.
 */
function Table({ state, view, index, block, place, opens, label }: {
  state: State; view: TurnView; index: number; block: AnswerTable; place: number; opens: boolean; label: string;
}) {
  const rows = block.rows.map((row, at) => ({ row, at })).filter(({ row }) => view.shows(row.citation_indexes));
  return <>
    {block.caption && opens && <p class="answer-lead selectable">{block.caption}</p>}
    <div class="answer-table selectable" role="region" tabIndex={0} aria-label={block.caption ?? label}>
      {/* A writer's table has as many columns as it needs (ADR-0051): past six, each one widens its own scroll box. */}
      <table class={`cols-${block.columns.length}`} style={block.columns.length > 6 ? { minWidth: `${block.columns.length * 100}px` } : undefined}>
        <thead><tr>{block.columns.map(column => <th key={column} scope="col">{column}</th>)}</tr></thead>
        <tbody>
          {rows.map(({ row, at }) => {
            const id = rowId(index, place, at);
            return (
              <tr key={at} class={lit(state, view, id) ? 'on' : undefined} data-testid="answer-row" data-reading-anchor={id}>
                {row.cells.map((cell, column) => column === 0
                  ? <td key={column}><span class="first">{cell}<Markers state={state} view={view} statement={rowStatement(row)} id={id} /></span></td>
                  : <Cell key={column} cell={cell} />)}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  </>;
}

/** A card's kind, as its icon: a person, a project's folder, a ticket's stub, or a decision's diamond, as Home marks one; another kind has none. */
function EntityIcon({ entity }: { entity: CardEntity }) {
  if (entity === 'person') return <OnePerson />;
  if (entity === 'project') return <Folder />;
  if (entity === 'ticket') return <Ticket />;
  return entity === 'decision' ? <KindMark kind="approve" /> : null;
}

/**
 * One event of a timeline block, a dot on its rail: its day as a person reads
 * it ("Oct 27", with its year when it is not this year's), what happened with
 * its sentence's numbers, and who, when the evidence says. Lit on its own.
 */
function EventItem({ state, view, statement, event, id }: { state: State; view: TurnView; statement: AnswerStatement; event: AnswerEvent; id: string }) {
  return (
    <li {...statementProps(state, view, id)}>
      <time class="event-day" dateTime={event.date}>{tableDay(event.date) ?? event.date}</time>
      <span class="event-body">
        <span class="event-text"><Said state={state} view={view} statement={statement} id={id} text={event.text} /></span>
        {event.who !== undefined && <span class="event-who">{event.who}</span>}
      </span>
    </li>
  );
}

/** One fact of a card: its label, then its value with its sentence's numbers. Lit on its own. */
function FactRow({ state, view, statement, fact, id }: { state: State; view: TurnView; statement: AnswerStatement; fact: AnswerFact; id: string }) {
  return (
    <div {...statementProps(state, view, id, 'answer-fact')}>
      <dt>{fact.label}</dt>
      <dd><Said state={state} view={view} statement={statement} id={id} text={fact.value} /></dd>
    </div>
  );
}

/** A quote, set apart by a rule: the words with their sentence's numbers, then where they come from. Lit on its own. */
function Quote({ state, view, statement, text, from, id }: { state: State; view: TurnView; statement: AnswerStatement; text: string; from?: string; id: string }) {
  return (
    <figure {...statementProps(state, view, id, 'answer-quote selectable')}>
      <blockquote><Said state={state} view={view} statement={statement} id={id} text={text} /></blockquote>
      {from !== undefined && <figcaption>{from}</figcaption>}
    </figure>
  );
}

/**
 * One block of an arranged part, as its kind reads: the answer in the lead's
 * type; text as a paragraph; points as bullets, or numbered steps when their
 * order matters; a table in its own box (`opens`: it opens the answer, so its
 * caption shows above it); a timeline, its days down the side; a card,
 * headed by its kind's icon, its kind and its title, its facts as label and
 * value rows; and a quote. Each item is a sentence, by its place in the part
 * (`${index}.${place}`), or a table's row.
 */
function ArrangedItems({ state, view, part, index, block, place, opens }: {
  state: State; view: TurnView; part: AnswerPart; index: number; block: ArrangedBlock; place: number; opens: boolean;
}) {
  const statement = (at: number) => part.statements[at]!;
  switch (block.kind) {
    case 'answer': case 'text':
      return <Prose state={state} view={view} part={part} index={index} statements={block.statements} lead={block.kind === 'answer'} />;
    case 'points':
      return <Points state={state} view={view} part={part} index={index} statements={block.statements} ordered={block.ordered} />;
    case 'table':
      return <Table state={state} view={view} index={index} block={block} place={place} opens={opens} label={block.title ?? 'Table'} />;
    case 'timeline':
      return (
        <ol class="answer-timeline selectable">
          {shownItems(part, block.statements, view.shows).map(({ place: sentence, at }) => (
            <EventItem key={sentence} state={state} view={view} statement={statement(sentence)} event={block.events[at]!} id={`${index}.${sentence}`} />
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
              <FactRow key={sentence} state={state} view={view} statement={statement(sentence)} fact={block.facts[at]!} id={`${index}.${sentence}`} />
            ))}
          </dl>
        </div>
      );
    }
    case 'quote': {
      const sentence = block.statements[0]!;
      return <Quote state={state} view={view} statement={statement(sentence)} text={block.text} from={block.from} id={`${index}.${sentence}`} />;
    }
  }
}

/**
 * A part the writer arranged in blocks (answer layout v2, ADR-0051), in the
 * desktop's own type, each block under its title, a quiet label (a card's
 * names the card, and the paragraph right after the answer has none:
 * shownTitles). Every item keeps its own numbers and is lit on its
 * own. `opening`: the part opens the answer, so a table first has no answer
 * above it. A block a check leaves with nothing to show goes, and its title
 * with it.
 */
function Arranged({ state, view, part, index, blocks, opening }: {
  state: State; view: TurnView; part: AnswerPart; index: number; blocks: readonly ArrangedBlock[]; opening: boolean;
}) {
  const drawn = drawnBlocks(blocks);
  const showing = shownArranged(part, drawn, view.shows);
  const titles = shownTitles(drawn, showing);
  // A block of sentences whose only one left is the answer's lead has nothing to show here: the lead is the short answer above.
  const left = (block: ArrangedBlock) => (block.kind !== 'answer' && block.kind !== 'text') || shownPlaces(view, part, index, block.statements).length > 0;
  return (
    <div class="answer-layout">
      {drawn.map((block, place) => {
        if (!showing[place] || !left(block)) return null;
        const title = titles[place];
        return (
          <Fragment key={place}>
            {title !== undefined && <h3 class="answer-heading">{title}</h3>}
            <ArrangedItems state={state} view={view} part={part} index={index} block={block} place={place} opens={opening && place === 0} />
          </Fragment>
        );
      })}
    </div>
  );
}

/**
 * ECHO's reply (ADR-0057): plain text on the left, with no box, name or mark. The statement the answer opens with is
 * its short answer, first and in the lead's type (`lead`); the rest follows under it, each part in the blocks the
 * writer arranged its sentences in (ADR-0051), or, when it could write none, what research found. A part with nothing
 * to show is left out, and so is a
 * sentence citing a source you can no longer read (ADR-0047). Only typed actionable explanations are shown. An answer
 * that says nothing and shows no explanation says `empty` (nothingMatched): no answer is left blank.
 */
function Reply({ state, view, empty, dimmed = false }: { state: State; view: TurnView; empty: string; dimmed?: boolean }) {
  const answer = view.answer;
  const gaps = answerGaps(answer, view.shows);
  // A part opens the answer when it is the first and no direct answer is above it.
  const parts = answer.parts.map((part, index) => ({ part, index, opening: index === 0 && !answer.direct })).filter(({ part }) => partShows(part, view.shows));
  const said = answerSays(answer, view.shows);
  const opens = view.lead;
  // The message after the lead: anything else the answer shows, or, with no lead, all of it and the line that stands for nothing.
  const rest = opens ? opens.more : said || gaps.length > 0 || empty !== null;
  return (
    <div class={`reply${dimmed ? ' dimmed' : ''}`} data-testid="answer">
      {opens && (
        <div class="msg echo lead">
          <Statement state={state} view={view} statement={opens.statement} id={opens.id} />
        </div>
      )}
      {rest && (
        <div class="msg echo agentic-answer">
          {answer.direct && !opens && <Statement state={state} view={view} statement={answer.direct} id="direct" />}
          {parts.map(({ part, index, opening }) => (
            <section class="answer-part" key={index}>
              {/* One part answers the question itself: its label would repeat it. */}
              {answer.parts.length > 1 && <div class="section-label">{part.question}</div>}
              {part.blocks && <Arranged state={state} view={view} part={part} index={index} blocks={part.blocks} opening={opening} />}
              {part.records?.map((statement, place) => <Found key={`record-${place}`} state={state} view={view} statement={statement} id={`${index}.r${place}`} />)}
            </section>
          ))}
          {gaps.map(gap => <p key={gap} class="answer-empty" data-testid="answer-gap">{gap}</p>)}
          {!said && gaps.length === 0 && empty !== null && <p class="answer-empty" data-testid="answer-empty">{empty}</p>}
        </div>
      )}
    </div>
  );
}

/**
 * "Changed since 1:19 AM", in the signal colour: over Ask again's list of
 * what is different now. When nothing changed nothing is said (ADR-0049).
 */
function ChangedSince({ at }: { at: string | null }) {
  return <div class="since-label" data-testid="changed-since">Changed since {at === null ? 'then' : askedWhen(at)}</div>;
}

/**
 * Ask again's "Changed since Oct 14": what is different now, each cited, from
 * the answer itself. Nothing when nothing material changed. `at` is when the
 * turn it asked again was asked.
 */
function SinceList({ state, view, since, at }: { state: State; view: TurnView; since: readonly AnswerStatement[]; at: string | null }) {
  const shown = since.map((statement, place) => ({ statement, place })).filter(({ statement }) => view.shows(statement.citation_indexes));
  if (shown.length === 0) return null;
  return (
    <div class="msg echo since" data-testid="since">
      <ChangedSince at={at} />
      <ul class="since-items selectable">
        {shown.map(({ statement, place }) => (
          <li key={place} class={lit(state, view, `since.${place}`) ? 'on' : undefined} data-testid="since-item" data-reading-anchor={`since.${place}`}>
            <span><span data-testid="since-text">{statement.text}</span><Markers state={state} view={view} statement={statement} id={`since.${place}`} /></span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** An original's version, and how many of its passages the answer cites when more than one: "v0.1 · 3 passages". */
function originalMeta(source: Extract<AnswerSource, { kind: 'original' }>, group: SourceGroup, passages: string): string {
  const { version } = documentName(source.label);
  const count = group.indexes.length;
  return [version, count > 1 ? `${count} ${passages}` : undefined].filter(Boolean).join(' · ');
}

/**
 * A source's mark: a meeting, a follow-up, a project (yours in ECHO, a Jira
 * project or a Confluence space), a person, a tool, or a document, ticket or
 * page.
 */
function KindIcon({ source }: { source: AnswerSource }) {
  if (source.kind === 'record') return <Meeting />;
  if (source.kind === 'follow_up') return <Ticks />;
  if (source.kind === 'project' || source.kind === 'container') return <Folder />;
  if (source.kind === 'person') return <OnePerson />;
  return source.kind === 'tool' ? <Plug /> : <Doc />;
}

/** A follow-up's row as read now, once it is: its owner and status ("Mara · Open"), nothing while it is read or when it could not be. */
function followUpRow(state: State, source: Extract<AnswerSource, { kind: 'follow_up' }>): OpenItemView | null {
  const read = state.sources?.followUps[source.item_id];
  return read !== undefined && !read.loading && 'value' in read ? read.value : null;
}

/** A Jira project's or Confluence space's tool, and its key there when it has one: "Jira · THERM", "Confluence". */
function containerMeta(source: Extract<AnswerSource, { kind: 'container' }>, provider: string): string {
  return source.key === undefined ? provider : `${provider} · ${source.key}`;
}

/** Kinds read live from a tool with your own access: they carry no lock (ADR-0049). */
const LIVE_KINDS: ReadonlySet<AnswerSource['kind']> = new Set(['ticket', 'page', 'container']);

/**
 * A turn's sources, opened from the line under its answer: a row per source,
 * numbered as the sentences cite it, with its kind, its name and one short
 * qualifier; a lock only on what ECHO keeps for you alone. Citation numbers
 * open the source pane without opening this list; once it is open, the row
 * the pane shows is lit.
 */
function SourceRows({ state, view }: { state: State; view: TurnView }) {
  const open = paneOn(state, view) ? state.sources?.open ?? null : null;
  return (
    <div class="source-rows">{view.groups.map((group, index) => {
      const source = firstSource(view, group);
      // One short qualifier only where it helps: a document's version and passages, a follow-up's owner and status, a
      // container's tool and key. A project, a person and a tool are named by their label alone.
      const row = source.kind === 'follow_up' ? followUpRow(state, source) : null;
      const meta = source.kind === 'original' ? originalMeta(source, group, 'passages')
        : source.kind === 'container' ? containerMeta(source, externalSourceProvider(source, state.tools?.items))
          : row ? ownerAndStatus(row, state.status?.account?.membership_id) : '';
      return (
        <button type="button" key={index} class={`source-row${open === index ? ' on' : ''}`} data-testid="source-row" aria-pressed={open === index}
          title={source.kind === 'original' ? source.label : undefined} onClick={() => chooseSource(index, null, view.id)}>
          <span class="marker">{index + 1}</span>
          <KindIcon source={source} />
          <span class="label">{sourceName(source, state.sources)}</span>
          {meta && <span class="meta">{meta}</span>}
          {source.private && !LIVE_KINDS.has(source.kind) && (
            <span class="row-lock" data-testid="source-lock" role="img" aria-label="Only you can read this" title="Only you can read this"><Lock /></span>
          )}
        </button>
      );
    })}</div>
  );
}

/** How long Copy answer says Copied. */
const COPIED_MS = 1_600;

/** Copy answer, on the line under a turn's answer: Copied, for a moment, once it is on the clipboard. */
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

/** Kinds ECHO keeps, and so files: a meeting record, and a note's, document's or imported meeting's passage. */
const KEPT_KINDS: ReadonlySet<AnswerSource['kind']> = new Set(['record', 'original']);
/** How many places the line under an answer names; past it, the first two and how many more. */
const PLACES_NAMED = 3;

/**
 * Where the sources a turn shows are filed (ADR-0058): your projects they are
 * in, by the names your project lists give them (an id they cannot name is
 * left out), in name order, then Only me when ECHO keeps one for you alone.
 * "Apollo and Beacon", "Apollo, Beacon and Cassini"; past three, "Apollo,
 * Beacon and 3 more". Null when none says where it is filed.
 */
function placesOf(state: State, view: TurnView): string | null {
  const names = new Map([...state.projects.items, ...state.archivedProjects.items].map(project => [project.project_id, project.name]));
  const filed = new Set<string>();
  let onlyMe = false;
  for (const group of view.groups) {
    for (const at of group.indexes) {
      const source = view.answer.sources[at]!;
      for (const id of source.cited?.projects ?? []) {
        const name = names.get(id);
        if (name !== undefined) filed.add(name);
      }
      if (source.private && KEPT_KINDS.has(source.kind)) onlyMe = true;
    }
  }
  const places = [...[...filed].sort((left, right) => left.localeCompare(right)), ...(onlyMe ? ['Only me'] : [])];
  if (places.length === 0) return null;
  if (places.length > PLACES_NAMED) return `${places.slice(0, 2).join(', ')} and ${places.length - 2} more`;
  return places.length === 1 ? places[0]! : `${places.slice(0, -1).join(', ')} and ${places.at(-1)!}`;
}

/**
 * The one quiet line under an answer (ADR-0049): how many sources, where
 * they are filed (ADR-0058), and how long it took when this Ask asked it
 * ("3 sources · Apollo and Beacon · 20s"), which opens onto a row per source;
 * with no sources, what it looked through ("Looked through 68 items · 41s"),
 * in words alone. On the right, Ask again on a turn
 * asked before this Ask (`again`), Copy answer (`copy`), which shows
 * while the pointer is on the turn or focus is in it, and Show less on an
 * earlier turn opened from its first message (`fold`), which folds it again.
 */
function TurnFoot({ state, turn, view, took, again, copy, fold = false }: {
  state: State; turn: TimelineTurn; view: TurnView; took: AskTook | undefined; again: boolean; copy: boolean; fold?: boolean;
}) {
  const count = view.groups.length;
  const what = count > 0 ? (count === 1 ? '1 source' : `${count} sources`) : took && !recallOnly(turn) ? lookedThrough(took.receipt) : null;
  const label = [what, count > 0 ? placesOf(state, view) : null, took ? duration(took.took) : null].filter(Boolean).join(' · ');
  const listed = state.sources?.listed.includes(view.id) === true;
  if (label === '' && !again && !copy && !fold) return null;
  return (
    <div class="turn-foot" data-testid="turn-foot">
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

/** When the turn a turn asked again was asked, while the timeline still has it. */
function againAt(state: State, turn: TimelineTurn): string | null {
  return turn.again_of === undefined ? null : turnOf(turn.again_of, state)?.asked_at ?? null;
}

/** A question as the person asked it: a message on the right. */
function Asked({ text, testid = 'question', turn, selected, clarificationOf }: { text: string; testid?: string; turn?: string; selected?: boolean; clarificationOf?: string }) {
  return turn ? <button id={`ask-original-${turn}`} type="button" class="msg you selectable" data-testid={testid} aria-label={`Follow up on: ${text}`}
    aria-pressed={selected} onClick={() => toggleTurn(turn, true)}>{text}</button>
    : <div id={clarificationOf && `ask-clarification-${clarificationOf}`} tabIndex={clarificationOf ? -1 : undefined} class="msg you selectable" data-testid={testid}>{text}</div>;
}

function ClarificationMessages({ turn }: { turn: TimelineTurn }) {
  if (!turn.clarification) return null;
  const parts = clarificationParts(turn);
  if (!parts.length) return <Asked text={turn.clarification} testid="clarification-reply" />;
  return <>{parts.map((text, i) => <Asked key={i} text={text} testid="clarification-reply"
    clarificationOf={parts.length === 1 ? turn.id : `${turn.id}-${i + 1}`} />)}</>;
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

/**
 * A turn in full: the latest, or one asked since Ask was opened. The question
 * as the asker typed it, a message on the right; ECHO's reply on the left: Ask
 * again's "Changed since", then the answer (Reply); and the one line under it
 * (TurnFoot), with what it looked through when this Ask asked it (`took`) and
 * Ask again on one asked before this Ask (`current` false).
 */
function FullTurn({ state, turn, took, current }: { state: State; turn: TimelineTurn; took: AskTook | undefined; current: boolean }) {
  const view = turnView(turn, checksOf(turn, state));
  const omitted = allOmitted(turn, view.checks);
  return (
    <div class="turn" data-testid="turn" data-turn={turn.id}>
      <Asked text={originalQuestion(turn)} turn={turn.id} selected={state.ask?.opened === turn.id && state.ask.openedAt === state.ask.asked.length} />
      <ClarificationMessages turn={turn} />
      <EarlierMessages turn={turn} state={state} />
      {!omitted && turn.since && <SinceList state={state} view={view} since={turn.since} at={againAt(state, turn)} />}
      {omitted ? <div class="msg echo answer-empty" data-testid="answer-unreadable">{UNREADABLE_ANSWER}</div>
        : !recallOnly(turn) && <Reply state={state} view={view} empty={nothingMatched(turn.answer)} />}
      {turn.answer.follow_ups && <AskFollowUps state={state} ids={turn.answer.follow_ups} />}
      {/* With every sentence left out, its sources go too; a fixed capability or retry explanation can still be copied. */}
      <TurnFoot state={state} turn={turn} view={omitted ? { ...view, groups: [] } : view} took={took} again={!current && askAgainOffered(turn)} copy={!omitted || turn.recalled !== undefined} />
    </div>
  );
}

/**
 * An earlier turn, short (ADR-0047, ADR-0057): the question as asked, and the
 * reply's first message only, which opens the answer in place as it was
 * (OpenedTurn), with Show less under it to fold it again. The first message is
 * the statement the answer opens with; an answer that opens with anything else
 * shows the first sentence the page shows of it, and one that shows none says
 * so. One behind the earlier questions' line is kept out of Ask's live region
 * (`quiet`), so opening that line does not read them all out.
 */
function FoldedTurn({ state, turn, opened }: { state: State; turn: TimelineTurn; opened: boolean }) {
  const view = turnView(turn, checksOf(turn, state));
  const omitted = allOmitted(turn, view.checks);
  const messages = turn.recalled && recalledMessages(turn, state.timeline.entries);
  const first = view.lead?.statement.text ?? answerSentences(turn.answer).find(([, sentence]) => view.shows(sentence.citation_indexes))?.[1].text;
  const preview = messages?.[0]?.text ?? missingEarlierMessage(turn.recalled?.length, messages?.length ?? 0);
  return (
    <div class="folded-turn" data-turn={turn.id}>
      <Asked text={originalQuestion(turn)} testid="timeline-question" turn={turn.id} selected={opened && state.ask?.openedAt === state.ask?.asked.length} />
      <ClarificationMessages turn={turn} />
      {opened ? <OpenedTurn state={state} turn={turn} view={view} omitted={omitted} /> : (
        <button type="button" class="msg echo folded" data-testid="timeline-row" aria-expanded="false" onClick={() => toggleTurn(turn.id)}>
          <span class="short">{preview ?? (omitted ? UNREADABLE_ANSWER : first ?? nothingMatched(turn.answer))}</span>
        </button>
      )}
    </div>
  );
}

/**
 * An earlier turn opened from its first message: Ask again's "Changed
 * since", its answer as it was, dimmed, what you can no longer read left
 * out, then the line under it with Ask again and Show less.
 */
function OpenedTurn({ state, turn, view, omitted }: { state: State; turn: TimelineTurn; view: TurnView; omitted: boolean }) {
  return (
    <div class="opened" data-testid="opened-turn">
      <EarlierMessages turn={turn} state={state} />
      {!omitted && turn.since && <SinceList state={state} view={view} since={turn.since} at={againAt(state, turn)} />}
      {omitted ? <div class="msg echo answer-empty" data-testid="answer-unreadable">{UNREADABLE_ANSWER}</div>
        : !recallOnly(turn) && <Reply state={state} view={view} empty={nothingMatched(turn.answer)} dimmed />}
      {turn.answer.follow_ups && <AskFollowUps state={state} ids={turn.answer.follow_ups} />}
      <TurnFoot state={state} turn={turn} view={omitted ? { ...view, groups: [] } : view} took={undefined} again={turn.recalled === undefined || askAgainOffered(turn, state)} copy={!omitted || turn.recalled !== undefined} fold />
    </div>
  );
}

/**
 * An Ask running over a recorded meeting's page (ADR-0059), just above the bar: what it is doing, with Cancel; or the
 * question it asks, a button for each choice, and Open in Ask. Nothing once it is done.
 */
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

/** "Which one do you mean?": a reply with a quick reply for each thing an answer named, or each conversation (ADR-0056), "New question" last. */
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

/** The door's id on the page, for the title that opens it to say what it controls. */
const DOOR_ID = 'ask-door';

/**
 * Ask's title (ADR-0057): the one hidden door. It reads as the page's title and is a button; nothing else on the
 * page says a list is behind it.
 */
export function AskTitle({ state }: { state: State }) {
  const open = state.ask?.door === true;
  return (
    <button type="button" class="title-button" data-testid="ask-title" aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? DOOR_ID : undefined}
      onClick={() => (open ? closeDoor() : openDoor())}>Ask</button>
  );
}

/**
 * The door's list (ADR-0057): "Find", then "New question", then one row for each conversation, the one asked in most
 * recently first. Picking a row jumps to that conversation; in another project that is the click a change of scope
 * needs (R5). A dialog, not a menu or listbox: it holds a field, and focus really moves between its rows. Escape
 * (the window's), a click or focus anywhere else closes it; the caret then goes back to the bar.
 */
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
      // Return in "Find" picks the first conversation it found.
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

/** When a turn was asked, in the middle between messages, as a texting app says it. */
function Stamp({ at }: { at: string }) {
  return <div class="note stamp" role="separator" data-testid="stamp">{askedStamp(at)}</div>;
}

/** How near its bottom the timeline counts as read to the end. */
const FOLLOW_PX = 40;

/** A chronological transcript of the composer's scope, with a stable reading position when the viewport changes. */
export function AskView({ state }: { state: State }) {
  const thread = state.ask!;
  const turns = askThread(state);
  const entries = entriesInScope(state.barScope, state);
  const { asking, failed } = thread;
  const clarify = thread.clarify?.kind === 'saved' ? null : thread.clarify;
  const live = asking ?? clarify ?? failed;
  // Derived questions from older clients can have no locally authored words to save before research.
  const rows = live && !entries.some(turn => turn.id === live.id) && sameScope(live.scope, state.barScope)
    ? [...entries, { id: live.id, text: live.question, asked_at: new Date(asking?.progress.started ?? Date.now()).toISOString() }] : entries;
  const scroller = useRef<HTMLElement>(null);
  // Where the timeline last put the view: the scroll event that records a person's scroll can arrive after a new row.
  const placedAt = useRef<number | null>(null);
  // Reading follows the bottom until the person scrolls away or chooses a specific citation. A held sentence that prefers
  // the end (a latest citation chosen at the end, or a sentence held with the view back at the end) follows the end only
  // while the end keeps it wholly in view.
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
    if (view.scrollHeight - view.scrollTop - view.clientHeight < FOLLOW_PX) { savePosition({ kind: 'bottom' }); return; }
    // Anchors follow document order. Locate the first visible one with logarithmic layout reads, only when the person
    // actually scrolls; streaming progress neither scans the thread nor replaces a citation they chose to read.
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
  // Where a held sentence puts the view once the view changes. One that prefers the end goes there while the end keeps
  // the sentence wholly in view, and reads from where it is then; a long answer can push it out of view there, and then
  // the sentence stays where it was, as any other held one does. Held with nothing left below the view, it prefers the
  // end again; one the end cuts short keeps its place for when there is room.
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
  // The reading where it was, in the view as it is now: a held sentence back at its place in the view, or the end.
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
  const chooseReading = (event: MouseEvent) => {
    // Capture the source's turn/focus before chooseSource changes the pane width. Pointer and keyboard activation both
    // produce this click, and every block gives its sentence or row the same focus id the source pane uses.
    const view = scroller.current;
    const marker = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-reading-focus]') : null;
    const turn = marker?.closest('[data-turn]');
    const element = marker && turn?.querySelector(`[data-reading-anchor="${CSS.escape(marker.dataset.readingFocus!)}"]`);
    // A latest citation chosen with the view at the end prefers the end: where the view is, not the position last recorded,
    // which can still hold a sentence after the view came back to the end without the person scrolling there.
    if (view && element) savePosition(anchorPosition(element,
      view.scrollHeight - view.scrollTop - view.clientHeight < FOLLOW_PX && turn?.getAttribute('data-turn') === turns.at(-1)?.id));
  };
  // Content changes invalidate only the cached node list; they do not measure the existing thread.
  useLayoutEffect(() => { anchors.current = null; }, [thread.seq, turns.length, thread.opened, state.timeline.turns, state.timeline.checks]);
  // Follow the turn being asked or answered. A resume stays at its original row; a new submission follows the bottom.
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
  // Pane and sidebar changes restore before paint. Native window resizing can happen without a render.
  const paneOpen = state.sources?.open != null;
  useLayoutEffect(keepReading, [paneOpen, state.sidebarOpen]);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(keepReading);
    if (scroller.current) observer.observe(scroller.current);
    return () => observer.disconnect();
  }, []);
  const onScroll = () => {
    const view = scroller.current, saved = reading.current;
    // Ignore our own placement and browser scrolls caused by a resize. Only the person's new position changes intent.
    if (view && view.scrollTop !== placedAt.current && view.clientWidth === saved?.width && view.clientHeight === saved.height) {
      placedAt.current = null;
      rememberReading();
    }
  };
  const full = fullTurns(thread);
  return (
    <section class="ask timeline" data-testid="ask-view" aria-live="polite" ref={scroller} onScroll={onScroll} onClickCapture={chooseReading}>
      {rows.map((turn, index) => (
        <Fragment key={turn.id}>
          {stamped(turn.asked_at, rows[index - 1]?.asked_at) && <Stamp at={turn.asked_at} />}
          {'answer' in turn && subjectAccess(turn, checksOf(turn, state)) !== 'same'
            ? <div class="turn" data-testid="turn" data-turn={turn.id}>
              <Asked text={originalQuestion(turn)} turn={turn.id} selected={thread.opened === turn.id} />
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
              {'clarification' in turn && turn.clarification && <Asked text={turn.clarification} testid="clarification-reply" />}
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

/** How often the live line's timer moves. */
const TICK_MS = 250;

/** `text`, said to a screen reader at most every few seconds: the latest text once the wait is over. */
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

/**
 * The question on its way: one quiet line (a pulse, the step now, how long,
 * Cancel). The section is a live region: the line and its timer are kept out
 * of it, and a screen reader hears the stage at most every few seconds
 * instead.
 */
function Asking({ progress }: { progress: AskProgress }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, []);
  const elapsed = Math.max(0, now - progress.started);
  // A quick Ask shows nothing more than it always did.
  const live = elapsed >= PROGRESS_AFTER_MS;
  // Heard at once, as the line always was; then the stage, once it shows, at most every few seconds.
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

/**
 * A decision, action or rationale, and the excerpts that support it. One an
 * answer cites is lit (`on`), and says so to a screen reader, not by colour alone.
 */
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

/**
 * MEETING · APPROVED RECORD: who approved it, who was there, who can read it,
 * and what was approved. In the source pane, and in the reader, whose own
 * head names it and who can read it (`headed` false). The items an answer
 * cites are lit, by their atom ids (`lit`). The first is scrolled into view once it shows.
 */
export function RecordDetail({ record, headed = true, lit }: { record: ApprovedRecord; headed?: boolean; lit?: ReadonlySet<string> }) {
  const participants = [...record.participants, ...(record.participants_more ? ['Additional participants not shown'] : [])];
  const detail = useRef<HTMLDivElement>(null);
  const on = (item: RecordItem) => lit?.has(item.atom_id) === true;
  // Which item is first lit, so the record read again never scrolls back to it.
  const first = SECTIONS.flatMap(([key]) => record[key].items).find(on)?.atom_id;
  useLayoutEffect(() => {
    if (first !== undefined) detail.current?.querySelector('[data-cited="true"]')?.scrollIntoView({ block: 'center' });
  }, [first]);
  return (
    <div class="source-detail selectable" data-testid="record" ref={detail}>
      {headed && <h2>{record.title ?? UNTITLED}</h2>}
      {record.started_at && <div class="meta">{meetingTime(record.started_at, record.timezone, record.all_day)}</div>}
      <dl class="fields">
        {record.approved_by && <><dt>Record approved by</dt><dd>{record.approved_by}</dd></>}
        {participants.length > 0 && <><dt>Participants</dt><dd>{participants.join(', ')}</dd></>}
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

/**
 * Live evidence beside Ask: its label, and Open in its own app, where the tool
 * checks your access. A Jira project or Confluence space also says its tool
 * and key, in its source row's words ("Jira · THERM").
 */
function ExternalSource({ source, provider }: { source: ExternalAnswerSource; provider: string }) {
  return <div class="source-detail">
    <h2>{source.label}</h2>
    {source.kind === 'container' && <div class="meta" data-testid="pane-container-meta">{containerMeta(source, provider)}</div>}
    <OpenIn source={source} provider={provider} />
  </div>;
}

/** Open in its own app, beside Ask or on a follow-up's page (`item`): the tool checks your access, and one it could not open says so. */
export function OpenIn({ source, provider, item = false }: { source: ExternalAnswerSource; provider: string; item?: boolean }) {
  const [failed, setFailed] = useState(false);
  return <>
    <button type="button" class={item ? 'link-button card-side-link' : 'link-button'} data-testid={item ? undefined : `open-${source.kind}-source`}
      title={source.permalink} onClick={async () => { setFailed(false); setFailed(!(await openExternalSource(source))); }}>Open in {provider}</button>
    {failed && <div class="error">The {item ? 'item' : 'source'} could not be opened. Try again.</div>}
  </>;
}

/** A run of a passage: bold and code as the document marks them. */
function Runs({ runs }: { runs: readonly Inline[] }) {
  return <>{runs.map((run, index) => run.bold ? <strong key={index}>{run.text}</strong> : run.code ? <code key={index}>{run.text}</code> : run.text)}</>;
}

/** A passage's markdown as its document reads: headings, lists, bold. Never markup from the text itself. */
export function Passage({ text, label }: { text: string; label: string }) {
  return <>{passageBlocks(text, label).map((block, index) =>
    block.kind === 'heading' ? <h3 key={index}><Runs runs={block.text} /></h3>
      : block.kind === 'paragraph' ? <p key={index}><Runs runs={block.text} /></p>
        : block.ordered ? <ol key={index}>{block.items.map((item, at) => <li key={at}><Runs runs={item} /></li>)}</ol>
          : <ul key={index}>{block.items.map((item, at) => <li key={at}><Runs runs={item} /></li>)}</ul>)}</>;
}

/** Imported notes' review badge. Notes with no decision or action have nothing to review, and no badge. */
function SourceReviewBadge({ review, shared = false }: { review: 'not_reviewed' | 'reviewed' | 'nothing_to_review'; shared?: boolean }) {
  if (review === 'nothing_to_review') return null;
  return <div class="meta" data-testid={shared ? 'source-review-summary' : undefined}><span class="tag" data-testid="source-review-state">
    {review === 'reviewed' ? 'Reviewed' : 'Not reviewed yet'}
  </span></div>;
}

/**
 * An original's cited passages, each its verified evidence at most 2,000
 * characters. A sentence's number lights the passages it cites, when it cites
 * only some of them.
 */
function OriginalSource({ state, target, source }: { state: State; target: PaneTarget; source: Extract<AnswerSource, { kind: 'original' }> }) {
  const sources = state.sources!;
  const reads = sources.evidence?.group === target.number ? sources.evidence.reads : {};
  const places = target.group.indexes;
  const count = places.length;
  const answer = activeTurn(state)?.answer;
  const focused = answer ? answerSentences(answer).find(([id]) => id === sources.focus)?.[1].citation_indexes ?? [] : [];
  const lit = places.filter(index => focused.includes(index));
  const light = lit.length > 0 && lit.length < count;
  const all = places.map(index => reads[index] ?? { loading: true } as const);
  const failure = all.find(read => !read.loading && 'failure' in read);
  const verified = all.flatMap(read => !read.loading && 'value' in read ? [read.value] : [])[0];
  // One source group can cite several revisions. Share a badge only once every proof agrees;
  // while loading, after a refusal, or across different states, each passage keeps its own badge.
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
            <div class={`passage selectable${light && lit.includes(index) ? ' on' : ''}`} data-testid="evidence-text">
              <Passage text={read.value.text} label={read.value.label} />
            </div>
          </Fragment>
        );
      })}
      {all.some(read => read.loading) && <div class="notice">Loading verified evidence…</div>}
    </div>
  );
}

/** A record the pane reads: loading, could not be read (with Try again when that can help), or the record. */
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

/** A container, as the pane's head names it after its tool: "Jira · Project", "Confluence · Space". */
const CONTAINER_WORDS: Readonly<Record<ToolContainerKind, string>> = { jira_project: 'Project', confluence_space: 'Space' };

/** What the pane's head calls an item: its kind, or a live tool's name and kind. */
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

/**
 * A follow-up beside Ask (ADR-0040): its title as the answer cites it, then,
 * in its source row's own words and with no labels, who owns it and its
 * status ("Mina · Open"), as Home reads its row now. Its item page, with
 * everything else, is Open, once the answer came.
 */
function FollowUpSource({ state, source, item }: { state: State; source: Extract<AnswerSource, { kind: 'follow_up' }>; item: OpenItemView }) {
  return (
    <div class="source-detail selectable" data-testid="pane-follow-up">
      <h2>{source.label}</h2>
      <div class="meta" data-testid="pane-follow-up-meta">{ownerAndStatus(item, state.status?.account?.membership_id)}</div>
    </div>
  );
}

/**
 * One of your projects, a person in your organization, or one of your tools
 * beside Ask (research tool contract v1): its name, as the answer cites it,
 * and nothing is read for it. A tool's connection is the answer's to say, as
 * the Authority read it for this Ask; a state Tools read earlier may be stale.
 * Once the answer came, Open goes to the project, or to Tools; a person has no
 * page to open.
 */
function WorkspaceSource({ source }: { source: Extract<AnswerSource, { kind: 'project' | 'person' | 'tool' }> }) {
  return (
    <div class="source-detail selectable" data-testid={`pane-${source.kind}`}>
      <h2>{source.label}</h2>
    </div>
  );
}

/**
 * Beside Ask: one of the answer's sources, opened by its kind (openers.ts): a
 * meeting's approved record with the cited items lit, an original's cited
 * passages, a follow-up, a project, a person or a tool, or Open in its own
 * app. Once the answer came, Open goes to the item's own page.
 */
export function SourcePane({ state }: { state: State }) {
  const sources = state.sources!;
  const target = paneTarget(state);
  if (!target) return null;
  const source = target.sources[0]!;
  let body;
  if (source.kind === 'record') {
    body = <ReadRecord read={sources.records[source.record.record_sha256]}>{record => <RecordDetail record={record} lit={litAtoms(state, target)} />}</ReadRecord>;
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
    <aside class="source-pane" data-testid="source-pane" aria-label="Source">
      <div class="pane-head">
        <div class="pane-kind">
          <span class="marker on">{target.number + 1}</span>
          <span class="section-label">{paneHeading(source, state)}</span>
        </div>
        <div class="pane-actions">
          {/* While Ask works there is no Open: leaving Ask would cancel it. */}
          {fullPageOffered(state) && <button type="button" class="link-button" data-testid="source-open" onClick={openFullPage}>Open</button>}
          <button type="button" class="icon-button" aria-label="Close sources" data-testid="source-close" onClick={closeSources}><Close /></button>
        </div>
      </div>
      {body}
    </aside>
  );
}
