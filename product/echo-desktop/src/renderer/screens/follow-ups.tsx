import { Fragment } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Member, OpenItemView, ProjectSummary } from '../../shared/protocol.js';
import { externalSourceProvider } from '../answer.js';
import { message } from '../messages.js';
import {
  CLOSED_STATES, dueOnWords, followUpAge, followUpHover, followUpMark, followUpOrder, followUpProgress, fromChat, itemHistory, itemKind, itemNames, itemTitle,
  liveFacts, markWords, monthDay, ownerLine, ownerRows, ownerShown, ownerUnmatched, ownerWords, progressWords, reopenLabel, saysNow, sendLabel, STAGES,
  summaryTotal, taskOrigin, type OwnerFace,
} from '../needs.js';
import {
  altitudeProjects, awaitingLive, closeFollowUp, closeOwnerPicker, canDismissFollowUp, dismissable, editFollowUp, filterOwner, findOwner, listActs, listDecision, moreAfter, moreFollowUps,
  openCapturedSummary, openFollowUp, openFollowUps, openListDecision, ownerChoices, pageActs, pickFollowUpOwner, retryFollowUp, retryFollowUps, selectableRows, selectFollowUps, sendable,
  sendFollowUp, sendTicked, setFollowUpState, shownItem, tickedRows, tickFollowUp, toggleClosedGroup, toggleOwnerPicker, undoFollowUp, type FollowUpList, type ItemPage, type OwnerPicker as Picker, type Said, type State,
} from '../store.js';
import { FaceMark, KIND_ICON, Tile } from './altitude.js';
import { OpenIn } from './ask.js';
import { Face } from './card.js';
import { within } from './change.js';
import { EditFollowUp } from './edit-follow-up.js';
import { Chevron } from './icons.js';
import { useKeptPlace } from './items.js';
import { ProgressBar } from './progress-bar.js';

function Chip({ person, label }: { person: { membership_id: string; name: string }; label: string }) {
  return <span class="owner-chip"><Face name={person.name} keyed={person.membership_id} /><span class="owner-chip-name">{label}</span></span>;
}

function meOf(state: State): Member | null {
  const account = state.status?.account;
  return account ? { membership_id: account.membership_id, display_name: account.display_name } : null;
}

function focusLost(): boolean {
  return document.activeElement === null || document.activeElement === document.body;
}

function usePickerFocus(pickerItem: string | undefined, box: { current: HTMLElement | null }, said: { current: HTMLElement | null }) {
  const last = useRef<string | undefined>(undefined);
  useEffect(() => {
    const closed = last.current;
    last.current = pickerItem;
    if (closed === undefined || pickerItem !== undefined) return;
    const chip = box.current?.querySelector<HTMLElement>(`[data-owner="${closed}"]`);
    (chip ?? said.current)?.focus({ preventScroll: true });
  }, [pickerItem]);
}

function useSaidFocus(shown: Said | null, said: { current: HTMLElement | null }) {
  useEffect(() => { if (shown && focusLost()) said.current?.focus({ preventScroll: true }); }, [shown]);
}

/** aria-disabled while a change is on its way, not disabled, so the button keeps the focus. */
export function Owner({ state, busy, picking, item, name, flat = false }: { state: State; busy: boolean; picking: boolean; item: OpenItemView; name: string; flat?: boolean }) {
  const me = state.status?.account?.membership_id;
  const unmatched = ownerUnmatched(item);
  const label = ownerWords(item, me);
  const person = flat ? (
    <span class={`follow-up-owner${item.state === 'unsent' ? ' later' : ''}`}>
      <FaceMark membership_id={item.owner.membership_id} name={item.owner.name} /><span class="follow-up-owner-name">{label}</span>
    </span>
  ) : <Chip person={item.owner} label={label} />;
  const pick = (words: string) => (flat ? <span class="follow-up-owner"><span class="follow-up-none" aria-hidden="true" /><span class={words}>Pick owner</span></span> : 'Pick owner');
  if (!item.can.assign) {
    return <span class="owner-slot">{unmatched ? (flat ? pick('faint') : <span class="faint">Pick owner</span>) : person}</span>;
  }
  return (
    <span class="owner-slot">
      <button type="button" class={flat ? 'follow-up-owner-button' : unmatched ? 'pick-button' : 'owner-button'} data-owner={item.item_id}
        aria-label={unmatched ? `Pick owner: ${name}` : `Owner: ${label}. Change owner of ${name}`} aria-expanded={picking} aria-disabled={busy ? 'true' : undefined}
        onClick={() => toggleOwnerPicker(item.item_id)}>
        {unmatched ? pick('follow-up-pick') : person}
      </button>
    </span>
  );
}

export function OwnerPicker({ state, picker, item }: { state: State; picker: Picker; item: OpenItemView }) {
  const field = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => { field.current?.focus(); }, []);
  const choices = ownerChoices(picker, item, meOf(state));
  return (
    <div class="picker" data-testid="owner-picker">
      <input ref={field} class="field small" type="search" autocomplete="off" placeholder="Find a person" aria-label="Find a person"
        value={picker.query} onInput={event => void findOwner((event.target as HTMLInputElement).value)} />
      <div class="picker-list" role="listbox" aria-label="People" aria-busy={picker.loading}>
        {choices.map(({ person, me }) => (
          <button type="button" role="option" aria-selected={false} class="picker-option" key={person.membership_id} onClick={() => void pickFollowUpOwner(person)}>
            <Face name={person.display_name} keyed={person.membership_id} />
            <span class="name">{me ? 'You' : person.display_name}</span>
          </button>
        ))}
      </div>
      {picker.failure && <div class="error">{picker.failure}</div>}
      {!picker.loading && !picker.failure && choices.length === 0 && <div class="notice">{picker.query.trim() ? 'No one by that name' : 'No one to pick'}</div>}
      <div class="picker-foot"><button type="button" class="link-button" onClick={closeOwnerPicker}>Cancel</button></div>
    </div>
  );
}

/** Always mounted, so a screen reader announces each change. */
function SaidLine({ said, testid, line, undoLabel = 'Undo', disabled = false }: { said: Said | null; testid: string; line: { current: HTMLDivElement | null }; undoLabel?: string; disabled?: boolean }) {
  return (
    <div ref={line} class={`result-line${said?.error ? ' error' : ''}${said ? '' : ' sr-only'}`} data-testid={testid} role="status" tabIndex={-1}>
      {said && <>{said.words}{said.undo && <> · <button type="button" class="link-button" disabled={disabled} onClick={() => void undoFollowUp()}>{undoLabel}</button></>}</>}
    </div>
  );
}

export function StateMark({ item, now }: { item: OpenItemView; now: number }) {
  const { state, tone } = followUpMark(item, now);
  const words = markWords(item, now);
  return (
    <span class="follow-up-state" role="img" aria-label={words} title={words} data-mark={state} data-tone={tone}>
      <svg class={`follow-up-mark ${tone}`} width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
        {state === 'done' ? <path class="tick" d="M3 7.4 5.8 10.1 11 4.2" />
          : tone === 'late' ? <circle class="fill" cx="7" cy="7" r="6.75" />
          : <circle cx="7" cy="7" r="6" stroke-dasharray={state === 'unsent' ? '2.8 1.91' : undefined} />}
        {state === 'not_relevant' && <path d="M3.4 10.6 10.6 3.4" />}
      </svg>
    </span>
  );
}

function projectsOf(state: State, ids: readonly string[]): ProjectSummary[] {
  const known = [...altitudeProjects(state), ...state.archivedProjects.items];
  return ids.flatMap(id => known.find(project => project.project_id === id) ?? []);
}

function Row({ state, list, item, label, name, now, ticking }: {
  state: State; list: FollowUpList; item: OpenItemView; label: string; name: string; now: number; ticking: boolean;
}) {
  const reading = list.reading && awaitingLive(item);
  const me = state.status?.account?.membership_id ?? null;
  const projects = projectsOf(state, item.decision?.project_ids ?? []);
  const age = followUpAge(item, now);
  return <>
    <div class={`follow-up-row${ticking ? ' ticking' : ''}`} data-testid="follow-up-row" data-item={item.item_id} data-state={item.state}
      title={followUpHover(item, me, now, state.tools?.items)}
      onClick={event => { if (!within(event, '.send-box, .follow-up-owner-button')) void openFollowUp(item.item_id, item); }}>
      {ticking && (canDismissFollowUp(item) ? (
        <input type="checkbox" class="send-box" aria-label={name} checked={list.ticks[item.item_id] === true} disabled={!listActs(list)}
          onChange={() => tickFollowUp(item.item_id)} />
      ) : <span aria-hidden="true" />)}
      <StateMark item={item} now={now} />
      <button type="button" class="follow-up-open" aria-busy={reading || undefined}>
        <span class={`follow-up-title${reading ? ' reading-title' : ''}`} data-reading={reading || undefined}>{label}</span>
        {item.kind !== 'action' && <span class="follow-up-kind" title={itemKind(item, state.tools?.items)}>{KIND_ICON[item.kind]()}</span>}
        {fromChat(item) && <span class="follow-up-from" data-testid="follow-up-from">{taskOrigin(item)}</span>}
        {item.due_on !== null && <span class="follow-up-from" data-testid="follow-up-row-due">{dueOnWords(item.due_on, now)}</span>}
      </button>
      <Owner state={state} busy={list.busy} picking={list.picker?.item_id === item.item_id} item={item} name={name} flat />
      <span class="follow-up-tile" title={projects.length > 0 ? projects.map(project => project.name).join(', ') : undefined}>
        {projects[0] && <Tile project={projects[0]} />}
      </span>
      <span class="follow-up-age" title={age.words}>{age.days}d</span>
    </div>
    {list.picker?.item_id === item.item_id && <OwnerPicker state={state} picker={list.picker} item={item} />}
  </>;
}

function Owners({ faces, shown, me }: { faces: readonly OwnerFace[]; shown: string | null; me: string | null }) {
  const pick = (face: OwnerFace) => {
    const who = face.key === me ? 'You' : face.name;
    return (
      <button key={face.key} type="button" class="follow-ups-owner" data-testid="follow-ups-owner" aria-pressed={shown === face.key}
        aria-label={`${who}, ${face.key === 'none' ? face.count : `${face.count} open`}`}
        title={face.key === 'none' ? `No owner yet · ${face.count} · show only those` : `${who} · ${face.count} open now · show only ${face.key === me ? 'yours' : 'theirs'}`}
        onClick={() => filterOwner(face.key)}>
        {face.key === 'none' ? <span class="follow-up-none" aria-hidden="true" /> : <FaceMark membership_id={face.key} name={face.name} titled={false} />}
        {(face.key === 'none' || face.count > 0) && <span class="follow-ups-n">{face.count}</span>}
      </button>
    );
  };
  return (
    <div class="follow-ups-owners" role="group" aria-label="Show follow-ups by owner">
      <button type="button" class="follow-ups-owner all" data-testid="follow-ups-owner" aria-pressed={shown === null} aria-label="All owners"
        title="Show every follow-up" onClick={() => filterOwner(null)}>All</button>
      {faces.map(pick)}
    </div>
  );
}

function Head({ list }: { list: FollowUpList }) {
  const progress = list.scope === 'record' && list.summary ? followUpProgress(list.summary) : null;
  const decision = listDecision(list);
  const heading = list.scope === 'record' ? list.title ?? decision?.title ?? 'Follow-ups' : list.ids ? list.title ?? 'Follow-ups' : 'Follow-ups';
  const day = decision ? monthDay(decision.approved_at) : null;
  const approved = list.scope !== 'record' || !day ? null
    : list.stage?.mine ? <button type="button" class="link-button inline faint-link" onClick={() => void openListDecision()}>Approved {day}</button> : <span>Approved {day}</span>;
  const count = progress && progress.total > 0 ? progressWords(progress) : null;
  // Yours has no visible heading (the title row names it), but a screen reader hears one and it takes the focus.
  return (
    <header class={`follow-ups-head${list.scope === 'involved' ? ' sr-only' : ''}`}>
      <h1 tabIndex={-1}>{heading}</h1>
      {(list.scope === 'record' || list.scope === 'project') && (
        <div class="follow-ups-sub">
          <span>{list.scope === 'project' ? list.title : <>{approved}{approved && count ? ' · ' : ''}{count}</>}</span>
        </div>
      )}
      {progress && <ProgressBar progress={progress} />}
    </header>
  );
}

export function FollowUps({ state, list }: { state: State; list: FollowUpList }) {
  const { column, returned } = useKeptPlace(`follow-ups:${list.seq}`);
  const said = useRef<HTMLDivElement>(null);
  const openedRow = () => (list.opened ? column.current?.querySelector<HTMLElement>(`[data-item="${list.opened}"] .follow-up-open`) ?? null : null);
  useEffect(() => {
    const row = returned.current ? openedRow() : null;
    if (row) row.focus({ preventScroll: true });
    else if (!returned.current) column.current?.querySelector<HTMLElement>('h1')?.focus({ preventScroll: true });
  }, [list.seq]);
  useEffect(() => { if (!list.loading && returned.current && focusLost()) openedRow()?.focus({ preventScroll: true }); }, [list.loading]);
  usePickerFocus(list.picker?.item_id, column, said);
  useSaidFocus(list.said, said);
  const items = useMemo(() => list.items.map(item => shownItem(item, list.live)), [list.items, list.live]);
  const names = useMemo(() => itemNames(items), [items]);
  const now = Date.now();
  const me = state.status?.account?.membership_id ?? null;
  const faces = ownerLine(items, now);
  const owner = ownerShown(items, list.owner);
  const rows = followUpOrder(ownerRows(items, list.owner), now);
  const ticked = tickedRows(list).length;
  const toSend = tickedRows(list, 'send').length;
  const eligible = selectableRows(list).length;
  const frozen = !listActs(list);
  const ticking = eligible > 0;
  const mores = moreAfter(list);
  const listed = (entries: readonly OpenItemView[]) => entries.map(item => (
    <Row key={item.item_id} state={state} list={list} item={item} label={names.get(item.item_id)!.label} name={names.get(item.item_id)!.name} now={now} ticking={ticking} />
  ));
  const more = (part: 'active' | (typeof CLOSED_STATES)[number]) => mores.includes(part) && (
    <button type="button" class="link-button more" data-testid={part === 'active' ? 'follow-ups-more' : 'follow-ups-more-closed'} disabled={list.loading}
      onClick={() => void moreFollowUps(part)}>More</button>
  );
  const ended = list.reads.some(read => read.parts.includes('active') && read.next === null);
  const fold = (status: (typeof CLOSED_STATES)[number]) => {
    const total = list.summary?.[status] ?? rows[status].length;
    if (!ended && !list.reads.some(read => read.parts.includes(status))) return null;
    const open = list.expanded[status] === true;
    const count = owner === null ? total : null;
    return (
      <Fragment key={status}>
        {(total > 0 || rows[status].length > 0) && (
          <section class="follow-ups-fold" aria-label={STAGES[status]}>
            <button type="button" class="follow-ups-fold-head" aria-expanded={open} aria-label={count === null ? STAGES[status] : `${STAGES[status]} · ${count}`}
              onClick={() => toggleClosedGroup(status)}>
              <span>{STAGES[status]}</span>{count !== null && <span class="follow-ups-n">{count}</span>}<Chevron />
            </button>
            {open && rows[status].length > 0 && <div class="follow-ups-rows">{listed(rows[status])}</div>}
          </section>
        )}
        {more(status)}
      </Fragment>
    );
  };
  const foot = ticked > 0 || list.said !== null;
  return (
    <div class="column follow-ups" data-testid="follow-ups" ref={column} aria-busy={list.loading || list.busy}>
      <Head list={list} />
      {faces.length > 1 && <Owners faces={faces} shown={owner} me={me} />}
      {ticking && <div class="follow-ups-select" role="group" aria-label="Select follow-ups">
        <button type="button" class="link-button" disabled={frozen || ticked === eligible} onClick={() => selectFollowUps(true)}>Select all shown</button>
        <button type="button" class="link-button" disabled={frozen || ticked === 0} onClick={() => selectFollowUps(false)}>Clear selection</button>
        <span class="faint" aria-live="polite">{ticked} selected</span>
      </div>}
      {rows.active.length > 0 && <section class="follow-ups-rows" aria-label="Follow-ups not done yet">{listed(rows.active)}</section>}
      {/* Always mounted, so its status line stays where a screen reader hears it. */}
      <div class={foot ? 'follow-ups-foot' : 'sr-only'} data-testid="follow-ups-foot">
        {ticked > 0 && <>
          {toSend > 0 && <button type="button" class="primary-button small" title="Send selected follow-ups ready to send" disabled={frozen} onClick={() => void sendTicked(true)}>Send {toSend}</button>}
          <button type="button" class="plain-button small" title="Dismiss all selected follow-ups" disabled={frozen} onClick={() => void sendTicked(false)}>Dismiss {ticked}</button>
        </>}
        {list.busy && <span class="asking" aria-hidden="true"><i /><i /><i /></span>}
        <SaidLine said={list.said} testid="follow-ups-said" line={said} disabled={frozen} undoLabel={`Reopen ${list.undoDismissals?.length ?? 0}`} />
      </div>
      {more('active')}
      {CLOSED_STATES.map(fold)}
      {list.loading && list.items.length === 0 && <span class="asking" aria-hidden="true"><i /><i /><i /></span>}
      {!list.loading && !list.failed && (list.summary ? summaryTotal(list.summary) : list.items.length) === 0 && <div class="notice">No follow-ups</div>}
      {list.failed && (
        <div class="error more">
          {message(list.failed.failure)}
          <button type="button" class="link-button" disabled={list.loading} onClick={() => void retryFollowUps()}>Try again</button>
        </div>
      )}
    </div>
  );
}

function OpenInTool({ state, item }: { state: State; item: OpenItemView }) {
  const source = item.reach === 'opened' ? item.current?.source : undefined;
  if (!source || !('permalink' in source)) return null;
  return <OpenIn source={source} provider={externalSourceProvider(source, state.tools?.items)} item />;
}

function Why({ state, item, reading }: { state: State; item: OpenItemView; reading: boolean }) {
  const facts = liveFacts(item);
  return (
    <section class="card-section" aria-labelledby="follow-up-why">
      <div id="follow-up-why" class="section-label">Why it's here</div>
      {item.relation === null && <div class="card-text">May be affected by the meeting</div>}
      <div class="card-delta">
        <div>
          <span class="card-delta-label">Says now</span>
          <span class={`card-delta-now${reading ? ' reading-title' : ''}`}>{reading ? 'Reading…' : saysNow(item)}</span>
          {facts && <span class="card-delta-facts faint" data-testid="follow-up-facts">{facts}</span>}
        </div>
        {item.expected !== null && <div><span class="card-delta-label needs">{fromChat(item) ? 'Asked for' : 'Meeting decided'}</span><span>{item.expected}</span></div>}
      </div>
      <OpenInTool state={state} item={item} />
    </section>
  );
}

function Edit({ page, item }: { page: ItemPage; item: OpenItemView }) {
  const [editing, setEditing] = useState(false);
  if (!editing) return <button type="button" class="link-button inline" data-testid="follow-up-edit" disabled={page.busy} onClick={() => setEditing(true)}>Edit</button>;
  return <EditFollowUp item={item} meeting={item.meeting_origin !== undefined} busy={page.busy} save={editFollowUp} close={() => setEditing(false)} />;
}

function Actions({ state, page, item }: { state: State; page: ItemPage; item: OpenItemView }) {
  const me = state.status?.account?.membership_id ?? null;
  const frozen = page.busy;
  if (!pageActs(page)) return null;
  if (sendable(item)) {
    return <>
      <button type="button" class="primary-button" disabled={frozen} onClick={() => void sendFollowUp(true)}>{sendLabel(item, me)}</button>
      <button type="button" class="plain-button" disabled={frozen} onClick={() => void sendFollowUp(false)}>Dismiss</button>
    </>;
  }
  if (dismissable(item)) {
    return <>
      <div class="faint">Pick an owner to send it</div>
      <button type="button" class="plain-button" disabled={frozen} onClick={() => void sendFollowUp(false)}>Dismiss</button>
    </>;
  }
  if (!item.can.set_state || item.state === 'unsent') return null;
  if (item.state === 'open') {
    return <>
      <button type="button" class="primary-button" disabled={frozen} onClick={() => void setFollowUpState('done')}>Mark done</button>
      <button type="button" class="plain-button" disabled={frozen} onClick={() => void setFollowUpState('not_relevant')}>Dismiss</button>
    </>;
  }
  return <button type="button" class="primary-button" disabled={frozen} onClick={() => void setFollowUpState('open')}>{reopenLabel(item, me)}</button>;
}

export function FollowUp({ state, page }: { state: State; page: ItemPage }) {
  const box = useRef<HTMLDivElement>(null);
  const said = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.querySelector<HTMLElement>('h1')?.focus({ preventScroll: true }); }, [page.seq, page.item !== null, page.gone === true]);
  usePickerFocus(page.picker?.item_id, box, said);
  useSaidFocus(page.said, said);
  const item = page.item && shownItem(page.item, page.live);
  if (!item && !page.gone) {
    return (
      <div class="column center" data-testid="follow-up-loading" aria-busy={page.loading}>
        {page.failure ? <>
          <div class="error">{message(page.failure)}</div>
          <button type="button" class="link-button" disabled={page.loading} onClick={retryFollowUp}>Try again</button>
        </> : <span class="asking"><i /><i /><i /></span>}
      </div>
    );
  }
  if (page.gone || !item) {
    return (
      <div class="column center" ref={box} data-testid="follow-up-gone">
        <h1 class="card-title" tabIndex={-1}>{item ? itemTitle(item) : 'Follow-up'}</h1>
        <SaidLine said={page.said && { ...page.said, undo: undefined }} testid="follow-up-said" line={said} />
        <div class="notice">You no longer see this follow-up</div>
        <button type="button" class="link-button" onClick={closeFollowUp}>Back</button>
      </div>
    );
  }
  const me = state.status?.account?.membership_id ?? null;
  const { decision } = item;
  const day = decision ? monthDay(decision.approved_at) : null;
  const due = dueOnWords(item.due_on);
  const reading = page.loading && awaitingLive(item);
  return (
    <div class="column card" ref={box}>
      <div class="card-page" data-testid="follow-up" aria-busy={page.loading || page.busy}>
        <article class="card-main" aria-labelledby="follow-up-title">
          <header class="card-head">
            <div class="card-top"><span class={`stage-pill ${item.state}`} data-testid="follow-up-state">{STAGES[item.state]}</span></div>
            <h1 id="follow-up-title" class={`card-title${reading ? ' reading-title' : ''}`} tabIndex={-1} data-reading={reading || undefined}>{itemTitle(item)}</h1>
            <div class="card-meta">
              {itemKind(item, state.tools?.items)} · {decision
                ? <button type="button" class="link-button inline" onClick={() => void openFollowUps('record', decision.record_sha256, decision.title)}>
                  from {decision.title}{day ? `, ${day}` : ''}</button>
                : item.meeting_origin ? <button type="button" class="link-button inline" onClick={() => void openCapturedSummary(item.meeting_origin!, false)}>From this meeting</button>
                : fromChat(item) ? taskOrigin(item) : `Sent by ${item.approver.membership_id === me ? 'you' : item.approver.name}`}
              {due && <span data-testid="follow-up-due"> · {due}</span>}
            </div>
            {item.can.edit && pageActs(page) && <Edit page={page} item={item} />}
          </header>
          {item.kind !== 'action' && <Why state={state} item={item} reading={reading} />}
          <section class="card-section" aria-labelledby="follow-up-history">
            <div id="follow-up-history" class="section-label">History</div>
            <ol class="history" data-testid="follow-up-history">
              {itemHistory(item, me).map((event, index) => (
                <li key={index}><span class="history-when">{monthDay(event.at)}</span><span>{event.words}</span></li>
              ))}
            </ol>
          </section>
          {(page.failure || item.reach === 'unavailable') && <div class="error" role="status">
            {page.failure ? message(page.failure) : 'ECHO couldn’t read the details just now.'}
            <button type="button" class="link-button" disabled={page.loading || page.busy} onClick={retryFollowUp}>Try again</button>
          </div>}
        </article>
        <aside class="card-rail" aria-label="Owner and next step">
          <section class="card-panel" aria-labelledby="follow-up-owner">
            <div id="follow-up-owner" class="section-label">Owner</div>
            <Owner state={state} busy={page.busy} picking={page.picker !== null} item={pageActs(page) ? item : { ...item, can: { ...item.can, assign: false } }} name={itemTitle(item)} />
            {page.picker && <OwnerPicker state={state} picker={page.picker} item={item} />}
            <div class="card-rule" />
            <SaidLine said={page.said && !pageActs(page) ? { ...page.said, undo: undefined } : page.said} testid="follow-up-said" line={said} />
            <Actions state={state} page={page} item={item} />
            {page.busy && <span class="asking card-busy"><i /><i /><i /></span>}
          </section>
        </aside>
      </div>
    </div>
  );
}
