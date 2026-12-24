import { useEffect, useState } from 'preact/hooks';
import { message } from '../messages.js';
import { chatCardLine, dueOnWords, itemTitle, sendLabel, STAGES } from '../needs.js';
import { answerOfTask, canDismissFollowUp, dismissable, editAskCard, EMPTY_CARD, openAnswerOfTask, openCardList, openFollowUp, readAskCards, sendable, sendAskCard, type AskCard, type State } from '../store.js';
import { EditFollowUp } from './edit-follow-up.js';
import { Owner, OwnerPicker, StateMark } from './follow-ups.js';

const sentences = new Intl.Segmenter(undefined, { granularity: 'sentence' });

function Retry({ what, card, item_id }: { what: string; card: AskCard; item_id: string }) {
  return <>
    Couldn't {what} this follow-up. {message(card.failure!)}
    <button type="button" class="link-button" disabled={card.loading} onClick={() => void readAskCards([item_id])}>Try again</button>
  </>;
}

function Card({ state, item_id, card, meeting }: { state: State; item_id: string; card: AskCard; meeting: boolean }) {
  const [editing, setEditing] = useState(false);
  const me = state.status?.account?.membership_id ?? null;
  const item = card.item;
  if (card.gone) {
    return <div class="ask-follow-up faint" data-testid="ask-follow-up" data-status="gone">You no longer see this follow-up</div>;
  }
  if (!item) {
    return card.failure ? (
      <div class="ask-follow-up error" data-testid="ask-follow-up" data-status="failed"><Retry what="load" card={card} item_id={item_id} /></div>
    ) : (
      <div class="ask-follow-up faint" data-testid="ask-follow-up" data-status="loading" aria-busy="true">
        Loading follow-up… <span class="asking" aria-hidden="true"><i /><i /><i /></span>
      </div>
    );
  }
  const now = Date.now();
  const title = itemTitle(item);
  const headline = meeting ? sentences.segment(title).containing(0)?.segment.trimEnd() || title : title;
  const context = title.slice(headline.length).trimStart();
  const due = (item.state === 'open' || item.state === 'unsent') && dueOnWords(item.due_on, now);
  const status = item.state === 'unsent' ? 'Draft' : STAGES[item.state];
  const result = card.said?.words === status ? null : card.said;
  const added = meeting && answerOfTask(item_id, state) !== undefined;
  const picker = state.askCards.picker?.item_id === item_id ? state.askCards.picker : null;
  const stale = card.failure !== undefined;
  return (
    <div class="ask-follow-up" data-testid="ask-follow-up" data-status="loaded" data-item={item_id} data-state={item.state} aria-busy={card.busy || card.loading}>
      <div class="follow-up-row">
        <StateMark item={item} now={now} />
        <button type="button" class="follow-up-open" data-testid="ask-follow-up-title" title="Open this follow-up" onClick={() => void openFollowUp(item_id, item)}>
          <span class="follow-up-title">{headline}</span>
          {context && <span class="meeting-task-context">{context}</span>}
        </button>
        <Owner state={state} busy={card.busy || stale} picking={picker !== null} item={item} name={title} flat />
      </div>
      {picker && <OwnerPicker state={state} picker={picker} item={item} />}
      <div class="ask-follow-up-line" data-testid="ask-follow-up-line">
        {meeting ? [status, due, added ? 'Added by ECHO' : null].filter(Boolean).join(' · ') : chatCardLine(item, me, now)}
        {added && <> · <button type="button" class="link-button inline" data-testid="see-answer" onClick={() => openAnswerOfTask(item_id)}>See answer</button></>}
      </div>
      {stale ? (
        <div class="ask-follow-up-stale error" data-testid="ask-follow-up-stale" role="status"><Retry what="refresh" card={card} item_id={item_id} /></div>
      ) : editing ? <EditFollowUp item={item} meeting={meeting} busy={card.busy} save={edit => editAskCard(item_id, edit)} close={() => setEditing(false)} /> : (
        <div class="ask-follow-up-actions">
          {sendable(item) && (
            <button type="button" class="primary-button small" data-testid="ask-follow-up-send" disabled={card.busy} onClick={() => void sendAskCard(item_id, true)}>
              {sendLabel(item, me)}
            </button>
          )}
          {item.can.edit && <button type="button" class="link-button" data-testid="ask-follow-up-edit" disabled={card.busy} onClick={() => setEditing(true)}>Edit</button>}
          {dismissable(item) && (
            <button type="button" class="link-button" data-testid="ask-follow-up-dismiss" disabled={card.busy} onClick={() => void sendAskCard(item_id, false)}>Dismiss</button>
          )}
          {card.busy && <span class="asking" aria-hidden="true"><i /><i /><i /></span>}
        </div>
      )}
      <div class={`result-line${result?.error ? ' error' : ''}${result ? '' : ' sr-only'}`} data-testid="ask-follow-up-said" role="status">{result?.words}</div>
    </div>
  );
}

export function AskFollowUps({ state, ids, meeting = false }: { state: State; ids: readonly string[]; meeting?: boolean }) {
  useEffect(() => { void readAskCards(ids); }, [ids.join()]);
  const current: string[] = [];
  const dismissed: string[] = [];
  const selectable: string[] = [];
  for (const id of ids) {
    const card = state.askCards.cards[id];
    const item = card && !card.gone && !card.failure && !card.busy ? card.item : null;
    if (item?.state === 'not_relevant' && !card?.said?.error) dismissed.push(id);
    else current.push(id);
    if (item && canDismissFollowUp(item)) selectable.push(id);
  }
  const show = (id: string) => <Card key={id} meeting={meeting} state={state} item_id={id} card={state.askCards.cards[id] ?? { ...EMPTY_CARD, loading: true }} />;
  return (
    <section class="ask-follow-ups" data-testid="ask-follow-ups" aria-label={ids.length === 1 ? 'Follow-up' : 'Follow-ups'}>
      {(meeting || selectable.length > 1) && <div class="card-list-head">
        {meeting && <h2>Follow-ups</h2>}
        {selectable.length > 1 && <button type="button" class="link-button" onClick={() => void openCardList(selectable)}>Select follow-ups</button>}
      </div>}
      {current.map(show)}
      {dismissed.length > 0 && <details class="dismissed-cards">
        <summary>Dismissed · {dismissed.length}</summary>
        {dismissed.map(show)}
      </details>}
    </section>
  );
}
