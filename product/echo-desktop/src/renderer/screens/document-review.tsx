import { useEffect, useRef, useState } from 'preact/hooks';
import type { DocumentReviewRequestV1, DocumentReviewResultV1 } from '@echo-brain/organization-api';
import type { Expect } from '../../shared/protocol.js';
import { retainReviewLink, reviewLink, targetLabel } from '../document-reviews.js';
import { message } from '../messages.js';
import { openCapture, openFolderReview, reviewNote, setReviewCorrection, type ReaderState } from '../store.js';
import { Page } from './icons.js';

type Draft = Extract<DocumentReviewResultV1, { kind: 'draft' }>;

const SAVE_DESTINATION = 'Approval updates your private uploaded copy in ECHO. The original file on your computer stays unchanged.';

const textOf = (lines: readonly string[]) => lines.join('\n');
const linesOf = (text: string) => (text === '' ? [] : text.split('\n'));
const sameLines = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((line, at) => line === b[at]);

function Diff({ draft }: { draft: Draft }) {
  const lines = draft.original.split(/\r\n|[\r\n]/u);
  if (lines.at(-1) === '') lines.pop();
  const row = (number: number, text: string) => <div key={`same-${number}`} class="review-line"><span aria-hidden="true">{number}</span><code>{text || ' '}</code></div>;
  let shown = 0;
  return <div class="review-diff selectable" aria-label="Proposed Markdown changes">
    {draft.changes.map((change, index) => {
      const first = change.line - 1;
      const end = first + change.before.length;
      const from = Math.max(first - 2, shown);
      const to = Math.min(end + 2, lines.length, (draft.changes[index + 1]?.line ?? Infinity) - 1);
      const gap = from > shown;
      shown = to;
      return <div key={change.line}>
        {gap && <div class="review-gap" aria-hidden="true">⋯</div>}
        {lines.slice(from, first).map((text, at) => row(from + at + 1, text))}
        <div data-testid="review-change">
          {change.before.map((text, at) => <div key={`before-${at}`} class="review-line before">
            <span aria-hidden="true">− {change.line + at}</span><code aria-label="Before">{text || ' '}</code></div>)}
          {change.after.map((text, at) => <div key={`after-${at}`} class="review-line after">
            <span aria-hidden="true">+</span><code aria-label="After">{text || ' '}</code></div>)}
        </div>
        {lines.slice(end, to).map((text, at) => row(end + at + 1, text))}
      </div>;
    })}
  </div>;
}

export function DocumentReview({ account, contextId, correction, adms }: { account: Expect; contextId: string; correction: ReaderState['correction']; adms: boolean }) {
  const [link, setLink] = useState(() => reviewLink(account, contextId));
  const [view, setView] = useState<DocumentReviewResultV1 | null>(null);
  const [screen, setScreen] = useState<'closed' | 'destination' | 'upload'>('closed');
  const [folderStatus, setFolderStatus] = useState<'opening' | 'opened' | null>(null);
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState<DocumentReviewRequestV1['op'] | null>(null);
  const [error, setError] = useState('');
  const edit = view?.kind === 'draft' && correction?.token === view.token ? correction.replacements : null;
  const [undo, setUndo] = useState(false);
  const working = useRef(false);
  const mounted = useRef(true);
  const summary = useRef<HTMLElement>(null);
  const pending = link?.kind === 'pending' ? link.request : null;
  const open = { op: 'open' as const, context_id: contextId };
  const saveLink = (next?: typeof link) => {
    retainReviewLink(account, contextId, next);
    if (mounted.current) setLink(next);
  };

  async function run(request: DocumentReviewRequestV1) {
    if (working.current) return;
    working.current = true;
    setScreen('upload');
    setBusy(request.op);
    setError('');
    if ('request_id' in request) saveLink({ kind: 'pending', request });
    const result = await reviewNote(request);
    working.current = false;
    if (mounted.current) setBusy(null);
    if (!result) {
      if (mounted.current) setError('Reopen this note to check its document review.');
      return;
    }
    if (!result.ok) {
      const code = result.failure.code;
      if (code === 'conflict' || code === 'not_found') {
        saveLink();
        if (mounted.current) setView(null);
      } else if ('request_id' in request && result.failure.mutation_outcome === 'not_submitted') {
        saveLink({ kind: request.op === 'approve' ? 'draft' : 'receipt' });
        if (mounted.current) setUndo(false);
      }
      if (mounted.current) {
        if (request.op === 'prepare' || request.op === 'discard' || (request.op === 'correct' && code !== 'invalid_request')) setView(null);
        setError(message(result.failure));
      }
      return;
    }
    const next = result.value;
    saveLink(next.kind === 'draft' ? { kind: 'draft' }
      : next.kind === 'saved' || next.kind === 'restored' ? { kind: 'receipt' } : undefined);
    if (!mounted.current) return;
    if (request.op === 'open' && request.cursor && view?.kind === 'choose' && next.kind === 'choose') {
      const files = new Map(view.documents.map(file => [file.document_id, file]));
      for (const file of next.documents) files.set(file.document_id, file);
      setView({ ...next, documents: [...files.values()] });
    } else {
      setView(next);
      setSelected('');
    }
    setUndo(false);
    requestAnimationFrame(() => summary.current?.scrollIntoView({ block: 'nearest' }));
  }

  async function openFolder() {
    if (working.current) return;
    working.current = true;
    setFolderStatus('opening');
    setError('');
    const result = await openFolderReview(contextId);
    working.current = false;
    if (!mounted.current) return;
    setFolderStatus(result?.ok ? 'opened' : null);
    if (!result) setError('Reopen this note to start a connected folder review.');
    else if (!result.ok) setError(result.failure.code === 'unavailable'
      ? 'Connected folder review is unavailable. Start ADMS on this computer and try again.'
      : message(result.failure));
  }

  useEffect(() => {
    mounted.current = true;
    if (link?.kind === 'pending') setScreen('upload');
    if (link?.kind === 'draft' || link?.kind === 'receipt') void run(open);
    return () => { mounted.current = false; };
  }, []);

  const close = () => { setScreen('closed'); setFolderStatus(null); setView(null); setError(''); setReviewCorrection(undefined); setUndo(false); };
  const choices = view?.kind === 'choose' ? view.documents : [];
  const target = choices.find(item => item.document_id === selected);
  const replacements = view?.kind === 'draft' && edit !== null
    ? view.changes.map(({ after }, at) => edit[at] === textOf(after) ? after : linesOf(edit[at]!)) : [];
  const validCorrection = view?.kind === 'draft' && edit !== null && edit.every(text => !/[\0\r\p{Surrogate}]/u.test(text))
    && view.changes.some(({ after }, at) => !sameLines(after, replacements[at]!))
    && view.changes.some(({ before }, at) => !sameLines(before, replacements[at]!));
  const isReceipt = view?.kind === 'saved' || view?.kind === 'restored';
  const title = isReceipt ? `${view.kind === 'saved' ? 'Saved' : 'Restored'} version ${view.document.version}`
    : view?.kind === 'draft' && !pending ? 'Review document change' : 'Update document';

  if (screen === 'closed') return <div class="actions review-actions">
    {!pending && <button type="button" class="plain-button small" onClick={() => setScreen('destination')}>Update document</button>}
    {link && <button type="button" class="plain-button small" onClick={() => pending ? setScreen('upload') : void run(open)}>Reopen document review</button>}
  </div>;

  const waiting = busy !== null || folderStatus === 'opening';
  return <section class="document-review" data-testid="document-review" ref={summary} aria-labelledby="document-review-title" aria-busy={waiting}>
    <header class="review-heading"><Page /><h2 id="document-review-title">{title}</h2></header>
    <fieldset class="review-fields" disabled={waiting}>
      {screen === 'destination' ? <>
        {adms && <>
          <p class="notice">Choose a folder in the ADMS browser review. Approval changes the original file there. ECHO does not upload it. Check which model receives your note and file contents before drafting.</p>
          <div class="actions review-actions">
            <button type="button" class="primary-button small" onClick={() => void openFolder()}>Connected folder</button>
          </div>
          {folderStatus === 'opening' && <p class="notice" role="status">Opening connected folder review…</p>}
          {folderStatus === 'opened' && <p class="notice" role="status">Connected folder review opened in your browser.</p>}
        </>}
        {error && <p class="error" role="alert">{error}</p>}
        <p class="notice">{link && adms ? 'Your earlier ECHO review stays available when you use a connected folder.' : 'Review a private Markdown copy already uploaded to ECHO.'}</p>
        <div class="actions review-actions">
          <button type="button" class="plain-button small" onClick={() => void run(open)}>{link ? 'Reopen document review' : 'ECHO upload'}</button>
          <button type="button" class="link-button" onClick={close}>Close</button>
        </div>
      </> : pending ? <>
        <p class="notice" role="status">{pending.op === 'approve' ? 'Save' : 'Undo'} is awaiting confirmation. Check its outcome before making another change.</p>
        <div class="actions review-actions">
          <button type="button" class="primary-button small" onClick={() => void run(open)}>Check {pending.op === 'approve' ? 'save' : 'undo'}</button>
          <button type="button" class="plain-button small" onClick={close}>Close</button>
        </div>
      </> : view?.kind === 'choose' ? <>
        {choices.length > 0 ? <>
          <p class="notice">To prepare a draft, ECHO sends this note and the full selected file to its hosted model.
            {' '}{SAVE_DESTINATION}</p>
          <label class="review-target">
            <span class="section-label">Private Markdown file</span>
            <select class="field small" value={selected} onChange={event => setSelected(event.currentTarget.value)}>
              <option value="">Choose a file</option>
              {choices.map(choice => <option key={choice.document_id} value={choice.document_id}>{targetLabel(choice)}</option>)}
            </select>
          </label>
          {view.next_cursor && <button type="button" class="link-button"
            onClick={() => void run({ ...open, cursor: view.next_cursor })}>Load more files</button>}
          <div class="actions review-actions">
            <button type="button" class="primary-button small" disabled={!target}
              onClick={() => target && void run({ op: 'prepare', context_id: contextId, document_id: target.document_id })}>Prepare draft</button>
            <button type="button" class="plain-button small" onClick={close}>Close</button>
          </div>
        </> : <>
          <p class="notice">To start, upload a Markdown file as Only me, without adding it to a project. Try again when Echo finishes reading the file.</p>
          <div class="actions review-actions">
            <button type="button" class="primary-button small" onClick={openCapture}>Open Capture</button>
            <button type="button" class="plain-button small" onClick={() => void run(open)}>Check for files</button>
            <button type="button" class="plain-button small" onClick={close}>Close</button>
          </div>
        </>}
      </> : view?.kind === 'draft' ? <>
        <p class="review-file" title={view.document.document_id}>{targetLabel(view.document)} · Only me</p>
        <Diff draft={view} />
        {edit !== null && view.changes.map((change, at) => <label key={change.line} class="review-target">
          <span class="section-label">Replacement at line {change.line}</span>
          <textarea class="field review-replacement" rows={Math.max(2, replacements[at]!.length + 1)} value={edit[at]} autoFocus={at === 0}
            placeholder={change.after.length === 1 && change.after[0] === '' ? 'Leave empty to keep one blank line'
              : change.before.length > 0 ? 'Leave empty to remove these lines' : 'Leave empty to add nothing here'}
            onInput={event => setReviewCorrection({ token: view.token, replacements: edit.map((text, index) => index === at ? event.currentTarget.value : text) })} />
        </label>)}
        {edit === null && <p class="notice">{SAVE_DESTINATION}</p>}
        <div class="actions review-actions">
          {edit !== null ? <>
            <button type="button" class="primary-button small" disabled={!validCorrection}
              onClick={() => void run({ op: 'correct', context_id: contextId, token: view.token, replacements })}>Apply correction</button>
            <button type="button" class="plain-button small" onClick={() => setReviewCorrection(undefined)}>Cancel edit</button>
          </> : <>
            <button type="button" class="primary-button small" onClick={() => void run({ op: 'approve', context_id: contextId, token: view.token, request_id: crypto.randomUUID() })}>Approve &amp; save</button>
            <button type="button" class="plain-button small" onClick={() => setReviewCorrection({ token: view.token, replacements: view.changes.map(change => textOf(change.after)) })}>Edit change{view.changes.length > 1 ? 's' : ''}</button>
            <button type="button" class="plain-button small" onClick={() => void run({ op: 'discard', context_id: contextId, token: view.token })}>Discard draft</button>
            <button type="button" class="link-button" onClick={close}>Close</button>
          </>}
        </div>
      </> : isReceipt ? <>
        <p class="review-file" title={view.document.document_id}>{view.document.filename} · {view.document.document_id.slice(-8)} · Only me</p>
        <p class="notice" role="status">{view.current ? 'Verified in Echo · Current version' : 'Verified in Echo · A newer version is current'}</p>
        {view.kind === 'saved' && view.current && !view.can_undo && <p class="notice">Undo is unavailable while this document is filed in a project.</p>}
        <details class="review-readback">
          <summary>Read verified Markdown</summary>
          <pre class="selectable">{view.text}</pre>
        </details>
        {undo && <p class="notice">This restores the previous contents as a new version if this version is still current.</p>}
        {!undo && view.can_undo && <p class="notice">Starting another update ends Undo for this one.</p>}
        <div class="actions review-actions">
          {view.can_undo && (undo
            ? <button type="button" class="primary-button small" onClick={() => void run({ op: 'undo', context_id: contextId, token: view.token, request_id: crypto.randomUUID() })}>Restore previous version</button>
            : <button type="button" class="plain-button small" onClick={() => setUndo(true)}>Undo</button>)}
          <button type="button" class="plain-button small" onClick={() => undo ? setUndo(false) : close()}>{undo ? 'Cancel' : 'Done'}</button>
          {!undo && <button type="button" class="link-button" onClick={() => void run({ op: 'discard', context_id: contextId, token: view.token })}>Start another update</button>}
        </div>
      </> : (view?.kind === 'stopped' || error) && <>
        {view?.kind === 'stopped' && <p class="notice" role="status">{view.message}</p>}
        <div class="actions review-actions">
          <button type="button" class="primary-button small" onClick={() => void run(open)}>Check review</button>
          <button type="button" class="plain-button small" onClick={close}>Close</button>
        </div>
      </>}
    </fieldset>
    {busy && <p class="notice" role="status">{busy === 'prepare' ? 'Preparing draft…' : busy === 'approve' || busy === 'undo' ? 'Verifying this version…' : 'Checking review…'}</p>}
    {screen === 'upload' && error && <p class="error" role="alert">{error}</p>}
  </section>;
}
