import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { identity, initials } from '../format.js';
import { Chevron } from './icons.js';

interface CardSignal {
  text: string;
  subject: string | null;
  status: string | null;
}

interface SaidLine {
  time: string | null;
  speaker: string | null;
  text: string;
}

const SPOKEN = /^\[(\d{1,2}:\d{2}(?::\d{2})?)\]\s+([^:\n]{1,80}):\s*(.*)$/u;

export function saidLines(quote: string): SaidLine[] {
  const said: SaidLine[] = [];
  let apart = true;
  for (const raw of quote.split('\n')) {
    const line = raw.trim();
    if (line === '') { apart = true; continue; }
    const spoken = SPOKEN.exec(line);
    if (spoken) { said.push({ time: spoken[1]!, speaker: spoken[2]!.trim(), text: spoken[3]!.trim() }); apart = false; continue; }
    const last = said.at(-1);
    if (last && !apart) last.text = `${last.text} ${line}`.trim();
    else said.push({ time: null, speaker: null, text: line });
    apart = false;
  }
  return said;
}

export function CardHead({ kind, verb, where, title, meta, id }: {
  kind: 'approve' | 'done'; verb: string; where?: ComponentChildren; title: string; meta?: ComponentChildren; id: string;
}) {
  return (
    <header class="card-head">
      <div class="card-top"><span class={`card-kind ${kind}`}>{verb}</span>{where && <span>· {where}</span>}</div>
      <h1 id={id} class="card-title" tabIndex={-1}>{title}</h1>
      {meta && <div class="card-meta">{meta}</div>}
    </header>
  );
}

export function Face({ name, keyed = name }: { name: string; keyed?: string }) {
  return <span class="face" style={identity(keyed)} aria-hidden="true">{initials(name)}</span>;
}

function Said({ quotes }: { quotes: readonly string[] }) {
  return (
    <div class="said selectable">
      {quotes.flatMap(quote => saidLines(quote)).map((line, index) => (
        <div class="said-line" key={index}>
          {(line.time !== null || line.speaker !== null) && (
            <div class="said-meta">
              {line.time !== null && <span class="said-time">{line.time}</span>}
              {line.speaker !== null && <span class="said-who">{line.speaker}</span>}
            </div>
          )}
          <div class="said-text">{line.speaker === null ? `…${line.text}` : line.text}</div>
        </div>
      ))}
    </div>
  );
}

const STATUS: Readonly<Record<string, string>> = { proposed: 'Proposed', unresolved: 'Unresolved' };

export function SignalRow({ signal, number, under, children }: { signal: CardSignal; number?: number; under?: ComponentChildren; children?: ComponentChildren }) {
  const status = signal.status && signal.status !== 'decided' ? STATUS[signal.status] ?? signal.status : null;
  return (
    <div class="card-row" data-testid="card-signal">
      {number !== undefined && <span class="card-num" aria-hidden="true">{number}</span>}
      <div class="card-row-body">
        <div class="card-text selectable">
          {signal.text}
          {status && <span class="card-tag">{status}</span>}
          {signal.subject && <span class="card-subject">{signal.subject}</span>}
        </div>
        {under}
      </div>
      {children}
    </div>
  );
}

export function NotesButton({ open, onToggle }: { open: boolean; onToggle(): void }) {
  return (
    <button type="button" class="notes-toggle" data-testid="card-notes-toggle" aria-expanded={open} aria-controls={open ? 'card-notes' : undefined} onClick={onToggle}>
      {open ? 'Hide the notes' : 'See the notes'}
    </button>
  );
}

export function NotesPanel({ quotes }: { quotes: readonly string[] }) {
  return <section id="card-notes" class="card-notes" aria-label="The notes" data-testid="card-notes"><Said quotes={quotes} /></section>;
}

export function Reasons({ reasons }: { reasons: readonly Pick<CardSignal, 'text'>[] }) {
  const [open, setOpen] = useState(false);
  if (reasons.length === 0) return null;
  return (
    <section class="card-section" aria-label="Why">
      <button type="button" class={`card-toggle${open ? ' open' : ''}`} aria-expanded={open} onClick={() => setOpen(!open)}>
        <Chevron />Why · {reasons.length === 1 ? '1 reason' : `${reasons.length} reasons`} from the meeting
      </button>
      {open && <ul class="card-reasons selectable">{reasons.map((reason, index) => <li key={index}>{reason.text}</li>)}</ul>}
    </section>
  );
}
