import { DocumentReview } from './document-review.js';
import type { ApprovedRecord, Visibility } from '../../shared/protocol.js';
import { documentDetail, when } from '../format.js';
import { message } from '../messages.js';
import {
  addToProject, canFile, changeBlocked, closeReader, EXTRACTION, hasReaderMenu, loadProjects, moreImportedMeeting, nextTextPage, projectChoices, refreshDocument, removableFrom, removeFromProject, retryLineCheck, saveOriginal, showProjectChoices, toggleReaderMenu, UNTITLED, type ReaderState,
  type State,
} from '../store.js';
import { MeetingActions } from './meeting-actions.js';
import { RecordDetail } from './ask.js';
import { ChangeLine, changeShownInPlace, within } from './change.js';
import { Chevron, Ellipsis } from './icons.js';
import { FollowUpsLabel, meetingFollowUps } from './impact-card.js';

/** Who can read it, when that is not a project's members: the words Capture uses. */
function readersWord(audience: Visibility | undefined): string | null {
  return audience === 'only-me' ? 'Only me' : audience === 'team' ? 'Organization' : null;
}

/** A meeting's readers, as its row marks them: only its approver can read an approver-only meeting. */
const RECORD_AUDIENCE: Record<ApprovedRecord['visibility'], Visibility> = { approver: 'only-me', project: 'project' };

/** A meeting with no title, as its row names it (the Authority's list). */
const APPROVED_MEETING = 'Approved meeting';

function saveLine(reader: ReaderState): { text: string; error: boolean } | null {
  const save = reader.save;
  if (!save) return null;
  if (save.status === 'saving') return { text: 'Saving the original', error: false };
  if (save.status === 'saved') return { text: 'Original saved to your selected file.', error: false };
  if (save.failure?.code === 'file_exists') return { text: message(save.failure), error: true };
  return { text: 'Could not confirm the download. Check the selected file before trying again.', error: true };
}

/** The ⋯ menu: for a document its original and text pages, and for a note or document where it is filed. */
function Actions({ state, reader }: { state: State; reader: ReaderState }) {
  const blocked = changeBlocked(state);
  const document = reader.document;
  const removable = removableFrom(state);
  const filing = canFile(reader);
  if (reader.menu === 'projects') {
    const choices = projectChoices(state);
    return (
      <div class="menu" role="menu" data-testid="reader-menu">
        {choices.map(project => (
          <button type="button" role="menuitem" key={project.project_id} class="menu-item" data-testid="reader-project" disabled={blocked}
            onClick={() => addToProject(project)}>{project.name}</button>
        ))}
        {state.projects.next && (
          <button type="button" role="menuitem" class="menu-item" disabled={state.projects.loading} onClick={() => void loadProjects(true)}>More</button>
        )}
        {choices.length === 0 && !state.projects.next && <div class="menu-note">No other projects</div>}
      </div>
    );
  }
  return (
    <div class="menu" role="menu" data-testid="reader-menu">
      {reader.ref.kind === 'document' && (
        <>
          <button type="button" role="menuitem" class="menu-item" data-testid="reader-save" disabled={!document || reader.save?.status === 'saving'}
            onClick={() => void saveOriginal()}>Save original…</button>
          <button type="button" role="menuitem" class="menu-item" data-testid="reader-next" disabled={!document?.next_cursor || reader.loading}
            onClick={nextTextPage}>Next text page</button>
          <button type="button" role="menuitem" class="menu-item" data-testid="reader-refresh" disabled={reader.loading}
            onClick={refreshDocument}>Refresh document</button>
          <div class="menu-rule" />
        </>
      )}
      {removable && (
        <button type="button" role="menuitem" class="menu-item" data-testid="reader-remove" disabled={blocked || reader.loading}
          onClick={removeFromProject}>Remove from this project</button>
      )}
      <button type="button" role="menuitem" class="menu-item" data-testid="reader-add" disabled={blocked || reader.loading || !filing}
        onClick={showProjectChoices}>Add to project <Chevron /></button>
    </div>
  );
}

/**
 * An approved meeting's follow-ups line (canvas 9.6): its follow-ups counted
 * by status ("Follow-ups · 1 open · 4 not sent"), which opens that meeting's
 * list; with none, how its check stands, and Try again on your own check that
 * failed.
 */
function ImpactLine({ state, reader, title }: { state: State; reader: ReaderState; title: string }) {
  const line = state.impactLine;
  const counted = reader.ref.kind === 'meeting' && line?.scope === 'record' && line.id === reader.ref.id ? meetingFollowUps(line, title) : null;
  if (!line || !counted) return null;
  return (
    <div class="items-line" data-testid="impact-line">
      <FollowUpsLabel {...counted} class="items-line-open" />
      {!counted.open && line.stage?.state === 'failed' && line.stage.mine && (
        <><span class="faint" aria-hidden="true">·</span><button type="button" class="link-button" disabled={line.busy} onClick={() => void retryLineCheck()}>Try again</button></>
      )}
    </div>
  );
}

/**
 * An item, read in place of the page's list: a note's text as it was saved,
 * a document's text a page at a time, or a meeting's approved record, whole,
 * the items Ask cited lit, and no quote (ADR-0024). Back returns to the list.
 */
export function Reader({ state, reader, backTo }: { state: State; reader: ReaderState; backTo: string }) {
  const content = reader.content;
  const document = reader.document;
  const record = reader.record;
  const title = content?.title ?? document?.document.title ?? (record ? record.title ?? APPROVED_MEETING : undefined);
  const received = content?.received_at ?? document?.document.received_at ?? record?.approved_at;
  const audience = content?.audience ?? document?.document.audience ?? (record ? RECORD_AUDIENCE[record.visibility] : undefined);
  const meta = [readersWord(audience), received ? when(received) : null,
    document ? documentDetail(document.document) : null,
    state.status?.document_reviews && audience === 'only-me' && document?.document.type === 'markdown'
      ? document.document.document_id.slice(-8) : null].filter(Boolean).join(' · ');
  const saving = saveLine(reader);
  const account = state.status?.account;
  const review = state.status?.document_reviews && account && content
    && reader.ref.kind === 'note' && !reader.importedNext && !reader.failure ? { account, audience: content.audience } : null;
  const reviewAccount = review?.audience === 'only-me' ? review.account : null;
  const titleIsNote = reviewAccount !== null && content?.text === title && !/[\r\n]/u.test(title ?? '')
    && !state.recordedMeetings.has(reader.ref.id);
  const readable = Boolean(content || document || record);
  return (
    <article class="reader" data-testid="reader" aria-busy={reader.loading} onClick={event => {
      // A click anywhere but the menu or its ⋯ closes it.
      if (reader.menu !== 'closed' && !within(event, '.menu, [data-testid="reader-actions"]')) toggleReaderMenu();
    }}>
      {readable && (
        <div class="reader-head">
          <div class="reader-title">
            <h1 class={titleIsNote ? "selectable" : undefined} data-testid={titleIsNote ? "reader-text" : undefined}>{title}</h1>
            <div class="notice" data-testid="reader-meta">{meta}</div>
          </div>
          {hasReaderMenu(reader) && (
            <button type="button" class="circle small" aria-label="More actions" aria-haspopup="menu" aria-expanded={reader.menu !== 'closed'}
              data-testid="reader-actions" onClick={toggleReaderMenu}><Ellipsis /></button>
          )}
          {hasReaderMenu(reader) && reader.menu !== 'closed' && <Actions state={state} reader={reader} />}
        </div>
      )}
      {readable && <ImpactLine state={state} reader={reader} title={title ?? UNTITLED} />}
      {state.change?.origin === 'reader' && changeShownInPlace(state) && <ChangeLine change={state.change} />}
      {saving && <div class={saving.error ? 'error' : 'notice'} data-testid="reader-save-status" aria-live="polite">{saving.text}</div>}
      {reader.failure && <div class="error">{message(reader.failure)}</div>}
      {content && reader.ref.kind !== 'note' && <div class="body selectable" data-testid="reader-text">{content.text}</div>}
      {content && reader.ref.kind === 'note' && <MeetingActions text={content.text} omitBody={titleIsNote} key={reader.ref.id} state={state} contextId={reader.ref.id} start={reader.draftCapture === true} />}
      {reader.ref.kind === 'imported_meeting' && reader.importedNext && <button class="plain-button" disabled={reader.loading} onClick={moreImportedMeeting}>More notes</button>}
      {reader.ref.kind === 'note' && reader.importedNext && <button class="plain-button" data-testid="reader-more" disabled={reader.loading} onClick={moreImportedMeeting}>Read more</button>}
      {reviewAccount && <div class="review-entry"><DocumentReview key={JSON.stringify([reviewAccount.authority, reviewAccount.membership_id, reader.ref.id])}
        account={reviewAccount} contextId={reader.ref.id} correction={reader.correction} /></div>}
      {review?.audience === 'project' && !reader.loading && <div class="notice-line">Project members can read this note. To update a document, start with a note in Only me.</div>}
      {document && (document.chunks.length === 0 ? (
        <div class="body notice" data-testid="reader-text">Original saved · {EXTRACTION[document.document.extraction]}.</div>
      ) : (
        <div class="body selectable" data-testid="reader-text">
          {document.chunks.map(chunk => (
            <section key={`${chunk.anchor}-${chunk.start}`} class="chunk">
              <div class="chunk-label">{chunk.anchor === 'page' ? 'Page' : 'Paragraph'} {chunk.start}</div>
              <div data-testid="reader-chunk">{chunk.text}</div>
            </section>
          ))}
        </div>
      ))}
      {record && <RecordDetail record={record} headed={false} lit={reader.cited && new Set(reader.cited)} />}
      <div class="actions"><button type="button" class="link-button" onClick={closeReader}>Back to {backTo}</button></div>
    </article>
  );
}
