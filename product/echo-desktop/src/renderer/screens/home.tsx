import { useEffect, useState } from 'preact/hooks';
import type { Expect } from '../../shared/protocol.js';
import { reviewsForHome, watchReviewLinks } from '../document-reviews.js';
import { identity, initial, when } from '../format.js';
import { message } from '../messages.js';
import { actionCount, itemLine, itemNames, meetingSuffix, monthDay, shortNames, titleLine, toSend } from '../needs.js';
import {
  awaitingLive, categoryOf, homeCategories, homeRows, loadHome, needAt, needsCount, openCategory, openDecision, openFollowUp, openFollowUps, openNewProject, openPrivateNoteFromHome,
  type HomeCategory, type NeedCategory, type NeedRow, type State,
} from '../store.js';
import { Altitude, MyProjects } from './altitude.js';
import { Chevron, KindMark, Page, Plus } from './icons.js';
import { draftLine } from '../needs.js';

const KIND: Record<NeedRow['kind'], string> = { approve: 'Approve', send: 'Send', update: 'Update', failed: 'Retry', checking: 'Checking' };
const CATEGORY: Record<HomeCategory['category'], NeedRow['kind']> = { approve: 'approve', retry: 'failed', send: 'send', update: 'update', checking: 'checking' };

const busy = (home: State['home']) => (home ? home.loading || home.reading : true);

function age(iso: string | null, now = Date.now()): string {
  const minutes = iso === null ? Number.NaN : Math.floor(Math.max(0, now - Date.parse(iso)) / 60_000);
  if (Number.isNaN(minutes)) return '';
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  return minutes < 1_440 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1_440)}d`;
}

function projectNames(state: State, ids: readonly string[]): { id: string; name: string }[] {
  const known = [...state.projects.items, ...state.archivedProjects.items];
  return ids.flatMap(id => {
    const project = known.find(item => item.project_id === id);
    return project ? [{ id, name: project.name }] : [];
  });
}

export function Where({ state, at, projects }: { state: State; at?: string | null; projects: readonly string[] }) {
  const names = projectNames(state, projects);
  const first = names[0];
  const time = at ? when(at) : '';
  if (!first && time === '') return null;
  return (
    <>
      {first && (
        <span class="need-where" title={names.map(name => name.name).join(', ')}>
          <span class="need-dot" style={identity(first.id)} aria-hidden="true">{initial(first.name)}</span>
          <span class="need-where-name">{first.name}</span>
          {names.length > 1 && <span class="need-where-more">+{names.length - 1}</span>}
        </span>
      )}
      {first && time !== '' && ' · '}
      {time !== '' && <span class="need-when">{time}</span>}
      {' · '}
    </>
  );
}

export function ReviewLine({ row }: { row: Extract<NeedRow, { review: unknown }> }) {
  const review = row.review;
  if (row.kind === 'checking') return <>{review.status === 'publishing' && !row.run ? 'Approved · publishing to ECHO' : 'Approved · checking what it changes'}</>;
  if (row.kind === 'failed') return <>Approved · the check did not finish</>;
  // A whole day is its UTC date, the same day wherever Home shows it.
  const day = review.meeting_at === null ? null : monthDay(review.all_day ? review.meeting_at.slice(0, 10) : review.meeting_at);
  const actions = actionCount(review.action_count);
  return <>Decision{actions ? ` · ${actions}` : ''} · <b>{review.title}</b>{meetingSuffix(review.title)}{day ? `, ${day}` : ''}</>;
}

function Row({ state, row }: { state: State; row: Exclude<NeedRow, { item: unknown }> }) {
  if (row.kind === 'send') {
    const send = row.send;
    const owners = shortNames(send.owners);
    return (
      <button type="button" class="need-row send" data-testid="need-row" data-kind="send" data-category="send" data-alt-nav={`send:${send.run_id}`}
        onClick={() => void openFollowUps('record', send.decision.record_sha256, send.decision.title)}>
        <span class="need-kind"><KindMark kind="send" />{KIND.send}</span>
        <span class="need-text">
          <span class="need-title">{titleLine(send.decision.first_line ?? send.decision.title)} — {toSend(send.items)}</span>
          <span class="need-detail">
            <Where state={state} at={send.finished_at} projects={send.decision.project_ids} />
            From <b>{send.decision.title}</b>{owners.length > 0 ? ` · owners ${owners.join(', ')}` : ''}
          </span>
        </span>
      </button>
    );
  }
  const review = row.review;
  const run = row.kind === 'approve' ? undefined : row.run;
  return (
    <button type="button" class={`need-row ${row.kind}`} data-testid="need-row" data-kind={row.kind} data-category={categoryOf(row)} data-alt-nav={`meeting:${review.approval_id}`} disabled={row.kind === 'checking'}
      onClick={() => void openDecision(review.approval_id, run ?? null)}>
      <span class="need-kind"><KindMark kind={row.kind} />{KIND[row.kind]}</span>
      <span class="need-text">
        <span class="need-title">{titleLine(review.first_line ?? review.title)}</span>
        <span class="need-detail">
          <Where state={state} at={run?.updated_at} projects={review.project_ids} />
          <ReviewLine row={row} />
          {row.kind === 'checking' && <span class="asking" aria-hidden="true"><i /><i /><i /></span>}
        </span>
      </span>
    </button>
  );
}

function ItemRow({ state, row, label }: { state: State; row: Extract<NeedRow, { item: unknown }>; label: string }) {
  const { item } = row;
  const reading = state.home?.reading === true && awaitingLive(item);
  return (
    <button type="button" class={`need-row ${row.kind}`} data-testid="need-row" data-kind={row.kind} data-category={categoryOf(row)} data-alt-nav={`item:${item.item_id}`} aria-busy={reading || undefined}
      onClick={() => void openFollowUp(item.item_id, item)}>
      <span class="need-kind"><KindMark kind={row.kind} />{KIND[row.kind]}</span>
      <span class="need-text">
        <span class={`need-title${reading ? ' reading-title' : ''}`} data-reading={reading || undefined}>{label}</span>
        <span class="need-change">
          <Where state={state} projects={item.decision?.project_ids ?? []} />
          {/* A follow-up of yours from a chat, not sent yet (ADR-0053): where it stands, "From a chat · For Sam · Due Nov 20". */}
          {row.kind === 'send' ? draftLine(item, state.status?.account?.membership_id ?? null)
            : itemLine(item, state.status?.account?.membership_id ?? null, state.tools?.items)}
        </span>
      </span>
    </button>
  );
}

function needRowsOf(state: State, rows: readonly NeedRow[]) {
  const names = itemNames(rows.flatMap(row => ('item' in row ? [row.item] : [])));
  return {
    shown: (row: NeedRow) => ('item' in row
      ? <ItemRow key={row.item.item_id} state={state} row={row} label={names.get(row.item.item_id)!.name} />
      : <Row key={row.kind === 'send' ? row.send.run_id : row.review.approval_id} state={state} row={row} />),
    name: (row: NeedRow) => ('item' in row ? names.get(row.item.item_id)!.name : row.kind === 'send' ? row.send.decision.title : row.review.title),
  };
}

function CategoryLine({ category: { category, rows }, name }: { category: HomeCategory; name: string }) {
  const mark = CATEGORY[category];
  const verb = KIND[mark];
  const words = <>
    <span class="need-kind"><KindMark kind={mark} />{verb}</span>
    {category !== 'checking' && <span class="need-category-count">{rows.length}</span>}
    <span class="need-category-name">{name}</span>
    <span class="need-category-more">and {rows.length - 1} more</span>
  </>;
  if (category === 'checking') return <div class="need-category checking" data-testid="need-category" data-category={category}>{words}</div>;
  return (
    <button type="button" class="need-category" data-testid="need-category" data-category={category} data-alt-nav={`category:${category}`} data-zoom={`category:${category}`}
      title={`See all ${rows.length} to ${verb.toLowerCase()}`} onClick={() => openCategory(category)}>
      {words}<span class="need-category-age">{age(needAt(rows[0]!))}</span><Chevron />
    </button>
  );
}

export function Home({ state }: { state: State }) {
  const { category } = state.altitude;
  return (
    <div class="home" data-testid="home">
      <Altitude state={state} top={category === null ? <Top state={state} /> : <CategoryList state={state} category={category} />} />
    </div>
  );
}

function useReviewLinks(account: Expect | null) {
  const [, redraw] = useState(0);
  useEffect(() => watchReviewLinks(() => redraw(count => count + 1)), []);
  return account ? reviewsForHome(account) : [];
}

function Top({ state }: { state: State }) {
  const home = state.home;
  const rows = homeRows(state);
  const noProjects = !state.projects.loading && !state.projects.failure && state.projects.items.length === 0 &&
    !state.archivedProjects.loading && !state.archivedProjects.failure && state.archivedProjects.items.length === 0;
  const account = state.status?.document_reviews ? state.status.account : null;
  const notes = account ? state.privateNotes : [];
  const reviews = new Map(useReviewLinks(account));
  const privateNotes = [...new Set([...reviews.keys(), ...notes.map(note => note.ref.id)])];
  if (noProjects && privateNotes.length === 0 && rows.length === 0 && !home?.loading && !home?.failure) {
    return (
      <div class="alt-level-body alt-empty" data-testid="home-empty">
        <button type="button" class="empty-capture" data-testid="empty-new-project" onClick={openNewProject}>
          <span class="ring" aria-hidden="true"><Plus /></span>
          <span>New project</span>
        </button>
      </div>
    );
  }
  return (
    <div class="alt-level-body home-top">
      <NeedsYou state={state} rows={rows} />
      {account && privateNotes.length > 0 && <section class="needs-section" aria-labelledby="private-notes-head">
        <h2 class="home-label" id="private-notes-head">Private notes</h2>
        {privateNotes.map(id => {
          const entry = reviews.get(id);
          const note = notes.find(item => item.ref.id === id);
          const action = entry?.kind === 'pending' ? 'Verify' : entry ? 'Review' : 'Open';
          return <button key={id} type="button" class={entry ? "need-row approve" : "need-row"} data-testid={entry ? 'document-review-link' : 'private-note-link'}
            data-alt-nav={`private-note:${id}`} onClick={() => void openPrivateNoteFromHome(id, account)}>
            <span class="need-kind"><Page />{action}</span>
            <span class="need-text">
              <span class="need-title">{note?.title ?? (entry?.kind === 'pending' ? 'Check last document change' : 'Resume document draft')}</span>
              {note && <span class="need-detail">{when(note.added_at)}</span>}
            </span><Chevron />
          </button>;
        })}
      </section>}
      <MyProjects state={state} />
    </div>
  );
}

function Failed({ home }: { home: State['home'] }) {
  if (!home?.failure) return null;
  return <div class="error more">{message(home.failure)} <button type="button" class="link-button" onClick={() => void loadHome()}>Try again</button></div>;
}

function NeedsYou({ state, rows }: { state: State; rows: readonly NeedRow[] }) {
  const home = state.home;
  if (home?.failure && rows.length === 0) return <section class="needs-section" data-testid="home-error"><Failed home={home} /></section>;
  if (rows.length === 0) {
    // One quick empty response does not settle Home: reviews and runs may still be on their first read.
    const first = !home || (home.loading && !home.settled);
    return (
      <section class="needs-section" data-testid="needs" aria-busy={busy(home)}>
        <div class="home-clear" data-testid="home-clear">{first ? 'Loading what needs you…' : 'Nothing needs you'}</div>
      </section>
    );
  }
  const waiting = needsCount(state);
  const { shown, name } = needRowsOf(state, rows);
  return (
    <section class="needs-section" data-testid="needs" aria-busy={busy(home)} aria-labelledby="needs-head">
      <h2 class="home-label" id="needs-head" data-testid="needs-head">Needs you{waiting > 0 && <span class="n">{waiting}</span>}</h2>
      {homeCategories(rows).map(category => (category.rows.length === 1 ? shown(category.rows[0]!)
        : <CategoryLine key={category.category} category={category} name={name(category.rows[0]!)} />))}
      <Failed home={home} />
    </section>
  );
}

function CategoryList({ state, category }: { state: State; category: NeedCategory }) {
  const all = homeRows(state);
  const rows = homeCategories(all).find(each => each.category === category)?.rows ?? [];
  const { shown } = needRowsOf(state, all);
  return (
    <div class="alt-level-body">
      <section class="needs-section" data-testid="needs" data-category={category} aria-busy={busy(state.home)} aria-labelledby="need-list-head">
        <h2 class="need-list-head" id="need-list-head" data-testid="need-list-head">
          <span class="need-list-verb">{KIND[CATEGORY[category]]}</span><span class="need-category-count">{rows.length}</span>
        </h2>
        {rows.map(shown)}
        <Failed home={state.home} />
      </section>
    </div>
  );
}
