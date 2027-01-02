import type { RefObject } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { NativeCommand, NativeView } from '@echo-brain/organization-api';
import type { Expect } from '../../shared/protocol.js';
import { connectedReview } from '../store.js';
import { Page } from './icons.js';

export interface ConnectedTarget { account: Expect; contextId: string }

type Values = Record<string, string>;
export interface ConnectedEdits { id: string; values: Values }
type ReviewField = NonNullable<NativeView['fields']>[number];

function fieldValues(view: NativeView, suggested = false): Values {
  return Object.fromEntries((view.fields ?? []).map(field => [field.key, suggested ? field.suggestion ?? field.value : field.value]));
}

function suggests(view: NativeView): boolean {
  return view.kind === 'form' && !!view.fields?.some(field => field.suggestion);
}

function FieldValue({ field, values, edit }: { field: ReviewField; values: Values | null; edit(values: Values): void }) {
  if (!values) return field.suggestion ? <strong class="suggestion">{field.suggestion}</strong> : <>{field.value || '—'}</>;
  const value = values[field.key] ?? '';
  const change = (next: string) => edit({ ...values, [field.key]: next });
  if (!field.options?.length) {
    return <input aria-label={field.label} value={value} onInput={event => change(event.currentTarget.value)} />;
  }
  return <select aria-label={field.label} value={value} onChange={event => change(event.currentTarget.value)}>
    <option value="">Choose a part</option>
    {field.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
  </select>;
}

export function ConnectedReview({ target, close, edits }: {
  target: ConnectedTarget; close(): void; edits?: RefObject<ConnectedEdits>;
}) {
  const [view, show] = useState<NativeView | null>(null);
  const [values, setValues] = useState<Values | null>(null);
  const [busy, wait] = useState('');
  const [error, warn] = useState('');
  const panel = useRef<HTMLElement>(null);
  const active = useRef(false);
  const working = useRef(false);

  function edit(next: Values) {
    if (edits && view?.id) edits.current = { id: view.id, values: next };
    setValues(next);
  }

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
    const saved = edits?.current;
    if (command.action === 'open' && saved && saved.id === next.id && (next.kind === 'form' || next.kind === 'draft')) {
      setValues(saved.values);
    } else {
      if (edits) edits.current = null;
      setValues(next.kind === 'form' && !suggests(next) ? fieldValues(next) : null);
    }
  }
  useEffect(() => {
    active.current = true;
    void run({ action: 'open' });
    return () => { active.current = false; };
  }, []);
  const id = view?.id;
  const canApprove = view?.kind === 'draft' && !values;
  const proposal = view && !values && suggests(view);
  const fields = view?.fields ?? [];
  const missing = fields.filter(f => f.value === '' && f.key !== 'location');
  const focused = view?.kind === 'form' && !suggests(view) && values && missing.length > 0;
  const identifiers = focused ? [values.slip, values.key].filter(Boolean).join(' · ') : '';
  const renderField = (field: ReviewField) => {
    const quantity = canApprove && (field.key === 'counted' || field.key === 'damaged') && /^\d{1,8}$/.test(field.value);
    const change = (delta: number) => {
      if (id && view && quantity) void run({ action: 'correct', id,
        values: { ...fieldValues(view), [field.key]: String(Number(field.value) + delta) } });
    };
    const name = field.key === 'key' ? 'Part' : field.key === 'counted' ? 'Counted' : field.key === 'date' ? 'Date' : field.label;
    return <div key={field.key}>
      <dt>{name}</dt>
      <dd>
        <FieldValue field={field} values={values} edit={edit} />
        {quantity && <span class="quantity-buttons">
          <button type="button" aria-label={'Decrease ' + name} disabled={Number(field.value) === 0} onClick={() => change(-1)}>−</button>
          <button type="button" aria-label={'Increase ' + name} onClick={() => change(1)}>+</button>
        </span>}
      </dd>
    </div>;
  };
  return <section ref={panel} class="document-review native-review" data-testid="connected-review" aria-busy={!!busy}>
    <header class="review-heading"><Page /><h2>{view?.title ?? 'Connected document'}</h2></header>
    {busy && <p role="status">{busy}</p>}
    {error && <p role="alert">{error}</p>}
    <fieldset class="review-fields" disabled={!!busy} onKeyDown={event => {
      if (event.key === 'Enter' && !event.isComposing && event.target instanceof HTMLInputElement && id && values) {
        event.preventDefault();
        void run({ action: 'correct', id, values });
      }
    }}>
      {view && <p role="status">{view.detail}</p>}
      {identifiers && <strong>{identifiers}</strong>}
      {view?.choices?.map(item => <button type="button" key={item.id} class="plain-button"
        onClick={() => void run({ action: 'choose', id: item.id })}>{item.label}</button>)}
      {fields.length > 0 && <dl class={values ? 'editing' : 'summary'}>
        {(focused ? missing : fields.filter(f => values || f.key !== 'location' || f.value)).map(renderField)}
      </dl>}
      {focused && missing.length < fields.length && <details>
        <summary>Other details</summary>
        <dl class="editing">{fields.filter(f => !missing.includes(f)).map(renderField)}</dl>
      </details>}
      {!values && view?.lines?.length ? <div class="review-diff selectable">{view.lines.map((line, i) =>
        <div key={i} class={'review-line ' + (line.startsWith('+') ? 'after' : line.startsWith('-') ? 'before' : '')}>
          <code>{line}</code></div>)}</div> : null}
      {canApprove && <p class="notice">Approval changes the original on this Mac.</p>}
      {proposal && <p class="notice">Check the suggested counts. Previewing will not save changes.</p>}
      <div class="actions">
        {id && proposal && <><button class="primary-button small" type="button" onClick={() =>
          void run({ action: 'correct', id, values: fieldValues(view, true) })}>Yes, preview</button>
          <button class="plain-button small" type="button" onClick={() => edit(fieldValues(view, true))}>Edit details</button>
        </>}
        {id && canApprove && <>
          <button class="primary-button small" type="button" onClick={() => void run({ action: 'approve', id })}>Approve &amp; save</button>
          {!!view.fields?.length && <button type="button" class="plain-button small" onClick={() => edit(fieldValues(view))}>Edit change</button>}
        </>}
        {id && values && <button class="primary-button small" type="button" onClick={() => void run({ action: 'correct', id, values })}>Preview changes</button>}
        {id && <button class="plain-button small" type="button"
          onClick={() => void run({ action: 'discard', id })}>Discard draft</button>}
        {(error || view?.kind === 'message') && <button type="button" class="plain-button small" onClick={() => void run({ action: 'open' })}>Check review</button>}
        <button class="link-button" type="button" onClick={close}>{view?.kind === 'saved' ? 'Done' : 'Close'}</button>
      </div>
    </fieldset>
  </section>;
}
