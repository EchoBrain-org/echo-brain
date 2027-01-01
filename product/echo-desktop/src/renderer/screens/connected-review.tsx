import { useEffect, useRef, useState } from 'preact/hooks';
import type { NativeCommand, NativeView } from '@echo-brain/organization-api';
import type { Expect } from '../../shared/protocol.js';
import { connectedReview } from '../store.js';
import { Page } from './icons.js';

export interface ConnectedTarget { account: Expect; contextId: string }

export function ConnectedReview({ target, close }: { target: ConnectedTarget; close(): void }) {
  const [view, show] = useState<NativeView | null>(null);
  const [values, edit] = useState<Record<string, string> | null>(null);
  const [busy, wait] = useState('');
  const [error, warn] = useState('');
  const panel = useRef<HTMLElement>(null);
  const active = useRef(false);
  const working = useRef(false);

  async function run(command: NativeCommand) {
    if (working.current) return;
    working.current = true;
    wait(command.action === 'approve' ? 'Saving and verifying…' : 'Checking the document…');
    warn('');
    const next = await connectedReview(target.account, target.contextId, command);
    working.current = false;
    if (!active.current) return;
    wait('');
    if (!next) {
      show(null);
      warn(command.action === 'approve' ? 'Save unconfirmed. Check the result before making another change.'
        : 'Review unavailable. Check that ADMS is running and up to date on this Mac.');
      return;
    }
    show(next);
    requestAnimationFrame(() => panel.current?.scrollIntoView({ block: 'nearest' }));
    edit(next.kind === 'form' ? fields(next) : null);
  }
  function fields(screen: NativeView) {
    return Object.fromEntries((screen.fields ?? []).map(f => [f.key, f.value]));
  }
  useEffect(() => {
    active.current = true;
    void run({ action: 'open' });
    return () => { active.current = false; };
  }, []);
  const id = view?.id;
  return <section ref={panel} class="document-review native-review" data-testid="connected-review" aria-busy={!!busy}>
    <header class="review-heading"><Page /><h2>{view?.title ?? 'Connected document'}</h2></header>
    {busy && <p role="status">{busy}</p>}
    {error && <p role="alert">{error}</p>}
    <fieldset class="review-fields" disabled={!!busy}>
      {view && <p role="status">{view.detail}</p>}
      {view?.choices?.map(item => <button type="button" key={item.id} class="plain-button"
        onClick={() => void run({ action: 'choose', id: item.id })}>{item.label}</button>)}
      {!!view?.fields?.length && <dl class={values ? 'editing' : 'summary'}>{view.fields.map(f => <div key={f.key}>
        <dt>{f.label}</dt><dd>{values && f.options?.length ? <select aria-label={f.label} value={values[f.key]}
          onChange={e => edit({ ...values, [f.key]: e.currentTarget.value })}>
          <option value="">Choose a part</option>
          {f.options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select> : values ? <input aria-label={f.label} value={values[f.key] ?? ''}
          onInput={e => edit({ ...values, [f.key]: e.currentTarget.value })} /> : f.value || '—'}</dd>
      </div>)}</dl>}
      {!values && view?.lines?.length ? <div class="review-diff selectable">{view.lines.map((line, i) =>
        <div key={i} class={'review-line ' + (line.startsWith('+') ? 'after' : line.startsWith('-') ? 'before' : '')}>
          <code>{line}</code></div>)}</div> : null}
      {view?.kind === 'draft' && !values && <p class="notice">Approval changes the original on this Mac.</p>}
      <div class="actions">
        {id && view?.kind === 'draft' && !values && <>
          <button class="primary-button small" type="button" onClick={() => void run({ action: 'approve', id })}>Approve &amp; save</button>
          {!!view.fields?.length && <button type="button" class="plain-button small" onClick={() => edit(fields(view))}>Edit change</button>}
        </>}
        {id && values && <button class="primary-button small" type="button" onClick={() => void run({ action: 'correct', id, values })}>Preview changes</button>}
        {id && view?.kind !== 'saved' && <button class="plain-button small" type="button"
          onClick={() => void run({ action: 'discard', id })}>Discard draft</button>}
        {(error || view?.kind === 'message') && <button type="button" class="plain-button small" onClick={() => void run({ action: 'open' })}>Check review</button>}
        <button class="link-button" type="button" onClick={close}>{view?.kind === 'saved' ? 'Done' : 'Close'}</button>
      </div>
    </fieldset>
  </section>;
}
