import { useEffect, useRef, useState } from 'preact/hooks';
import type { DocumentReviewRequestV1, DocumentReviewResultV1 } from '@echo-brain/organization-api';
import type { Expect } from '../../shared/protocol.js';
import { retainReviewLink, reviewLink, targetLabel } from '../document-reviews.js';
import { message } from '../messages.js';
import { openCapture, reviewNote, setReviewCorrection, type ReaderState } from '../store.js';
import { Page } from './icons.js';

type Draft = Extract<DocumentReviewResultV1, { kind: 'draft' }>;

function Diff({ draft }: { draft: Draft }) {
  const original = draft.original.split(/\r\n|[\r\n]/u);
  if (original.at(-1) === '') original.pop();
  const line = original.indexOf(draft.expected);
  const shown = original.slice(Math.max(0, line - 2), line + 3);
  return <div class="review-diff selectable" aria-label="Proposed Markdown change">
    {shown.map((text, index) => {
      const number = Math.max(0, line - 2) + index + 1;
      return number === line + 1
        ? <div key={number} data-testid="review-change">
          <div class="review-line before"><span aria-hidden="true">− {number}</span><code aria-label="Before">{draft.expected}</code></div>
          <div class="review-line after"><span aria-hidden="true">+ {number}</span><code aria-label="After">{draft.replacement}</code></div>
        </div>
        : <div key={number} class="review-line"><span aria-hidden="true">{number}</span><code>{text || ' '}</code></div>;
    })}
  </div>;
}

export function DocumentReview({ account, contextId, correction }: { account: Expect; contextId: string; correction: ReaderState['correction'] }) {
  const [link, setLink] = useState(() => reviewLink(account, contextId));
  const [view, setView] = useState<DocumentReviewResultV1 | null>(null);
  const [visible, setVisible] = useState(false);
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState<DocumentReviewRequestV1['op'] | null>(null);
  const [error, setError] = useState('');
  const edit = view?.kind === 'draft' && correction?.token === view.token ? correction.replacement : null;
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
    setVisible(true);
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

  useEffect(() => {
    mounted.current = true;
    if (link?.kind === 'pending') setVisible(true);
    if (link?.kind === 'draft' || link?.kind === 'receipt') void run(open);
    return () => { mounted.current = false; };
  }, []);

  const close = () => { setVisible(false); setView(null); setError(''); setReviewCorrection(undefined); setUndo(false); };
  const choices = view?.kind === 'choose' ? view.documents : [];
  const target = choices.find(item => item.document_id === selected);
  const validCorrection = view?.kind === 'draft' && edit !== null && edit.trim() !== '' && !/[\0\r\n\u2028\u2029\p{Surrogate}]/u.test(edit)
    && edit !== view.expected && edit !== view.replacement && new TextEncoder().encode(edit).length <= 16 * 1024;
  const isReceipt = view?.kind === 'saved' || view?.kind === 'restored';
  const title = isReceipt ? `${view.kind === 'saved' ? 'Saved' : 'Restored'} version ${view.document.version}`
    : view?.kind === 'draft' && !pending ? 'Review document change' : 'Update document';

  if (!visible) return <button type="button" class="plain-button small" onClick={() => pending ? setVisible(true) : void run(open)}>
    {link ? 'Reopen document review' : 'Update document'}
  </button>;

  return <section class="document-review" data-testid="document-review" ref={summary} aria-labelledby="document-review-title" aria-busy={busy !== null}>
    <header class="review-heading"><Page /><h2 id="document-review-title">{title}</h2></header>
    <fieldset class="review-fields" disabled={busy !== null}>
      {pending ? <>
        <p class="notice" role="status">{pending.op === 'approve' ? 'Save' : 'Undo'} is awaiting confirmation. Check its outcome before making another change.</p>
        <div class="actions review-actions">
          <button type="button" class="primary-button small" onClick={() => void run(open)}>Check {pending.op === 'approve' ? 'save' : 'undo'}</button>
          <button type="button" class="plain-button small" onClick={close}>Close</button>
        </div>
      </> : view?.kind === 'choose' ? <>
        {choices.length > 0 ? <>
          <label class="review-target">
            <span class="section-label">Private Markdown file</span>
            <select class="field small" value={selected} onChange={event => setSelected(event.currentTarget.value)}>
              <option value="">Choose a file</option>
              {choices.map(choice => <option key={choice.document_id} value={choice.document_id}>{targetLabel(choice)}</option>)}
            </select>
          </label>
          {view.next_cursor && <button type="button" class="link-button"
            onClick={() => void run({ ...open, cursor: view.next_cursor })}>Load more files</button>}
          <p class="notice">To prepare a draft, Echo sends this note and the full selected file (up to 16 KiB) to its hosted model.
            The update is saved to your private copy in Echo.</p>
          <div class="actions review-actions">
            <button type="button" class="primary-button small" disabled={!target}
              onClick={() => target && void run({ op: 'prepare', context_id: contextId, document_id: target.document_id })}>Prepare draft</button>
            <button type="button" class="plain-button small" onClick={close}>Close</button>
          </div>
        </> : <>
          <p class="notice">To start, upload a Markdown file up to 16 KiB as Only me, without adding it to a project. Try again when Echo finishes reading the file.</p>
          <div class="actions review-actions">
            <button type="button" class="primary-button small" onClick={openCapture}>Open Capture</button>
            <button type="button" class="plain-button small" onClick={() => void run(open)}>Check for files</button>
            <button type="button" class="plain-button small" onClick={close}>Close</button>
          </div>
        </>}
      </> : view?.kind === 'draft' ? <>
        <p class="review-file" title={view.document.document_id}>{targetLabel(view.document)} · Only me</p>
        <Diff draft={view} />
        {edit !== null && <label class="review-target">
          <span class="section-label">Replacement line</span>
          <textarea class="field review-replacement" rows={2} value={edit} autoFocus
            onInput={event => setReviewCorrection({ token: view.token, replacement: event.currentTarget.value })} />
          {/[\r\n\u2028\u2029]/u.test(edit) && <span class="notice">Keep the replacement to one line.</span>}
        </label>}
        <div class="actions review-actions">
          {edit !== null ? <>
            <button type="button" class="primary-button small" disabled={!validCorrection}
              onClick={() => void run({ op: 'correct', context_id: contextId, token: view.token, replacement: edit })}>Apply correction</button>
            <button type="button" class="plain-button small" onClick={() => setReviewCorrection(undefined)}>Cancel edit</button>
          </> : <>
            <button type="button" class="primary-button small" onClick={() => void run({ op: 'approve', context_id: contextId, token: view.token, request_id: crypto.randomUUID() })}>Approve &amp; save</button>
            <button type="button" class="plain-button small" onClick={() => setReviewCorrection({ token: view.token, replacement: view.replacement })}>Edit one line</button>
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
    {error && <p class="error" role="alert">{error}</p>}
  </section>;
}
