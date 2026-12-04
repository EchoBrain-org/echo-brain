import { useEffect, useRef, useState } from 'preact/hooks';
import type { CaptureTaskStatus } from '@echo-brain/organization-api';
import { meetingCommand, meetingRecorded, type State } from '../store.js';
import { AskFollowUps } from './ask-follow-ups.js';

export function taskLabel(status: CaptureTaskStatus): string {
  if (!status.extracted) return 'Draft tasks';
  if (!status.items.length) return 'No tasks found';
  const drafts = status.items.filter(item => item.state === 'draft').length;
  const sent = status.items.filter(item => item.state === 'sent').length;
  return [drafts ? drafts + (drafts === 1 ? ' draft' : ' drafts') : '', sent ? sent + ' sent' : ''].filter(Boolean).join(' · ') || 'Drafts dismissed';
}

/** One owner-scoped lookup per list page. Ordinary notes have no entry. */
export function useCaptureStatuses(ids: readonly string[], accountKey: string) {
  const [rows, setRows] = useState<{ key: string; values: CaptureTaskStatus[] } | null>(null);
  const key = accountKey + ':' + ids.join(',');
  useEffect(() => {
    let active = true;
    async function read() {
      const values: CaptureTaskStatus[] = [];
      for (let i = 0; i < ids.length; i += 200) {
        const result = await meetingCommand({ operation: 'capture_status', context_ids: ids.slice(i, i + 200) }, 'desktop');
        values.push(...result.meetings);
      }
      if (active) setRows({ key, values });
    }
    void read().catch(() => { if (active) setRows(null); });
    return () => { active = false; };
  }, [key]);
  return rows?.key === key ? rows.values : [];
}

export function MeetingActions({ state, contextId, start }: { state: State; contextId: string; start: boolean }) {
  const [status, setStatus] = useState<CaptureTaskStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [transcript, setTranscript] = useState<string | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const [shared, setShared] = useState<string[]>([]);
  const [brief, setBrief] = useState<string | null>(null);
  const [briefing, setBriefing] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [reading, setReading] = useState(false);
  const [showText, setShowText] = useState(false);
  const active = useRef(false);
  const lock = useRef(false);
  const [retry, setRetry] = useState(0);
  async function draft() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true); setError('');
    try {
      const saved = await meetingCommand({ operation: 'draft_tasks', context_id: contextId }, 'desktop');
      if (active.current) setStatus(saved);
    } catch { if (active.current) setError('Couldn’t draft tasks. Try again.'); }
    finally { lock.current = false; if (active.current) setBusy(false); }
  }
  useEffect(() => {
    active.current = true;
    let here = true;
    void meetingCommand({ operation: 'capture_status', context_ids: [contextId] }, 'desktop').then(result => {
      if (!here) return;
      const found = result.meetings[0];
      if (found) {
        // A meeting the person recorded: an Ask from this page names it (ADR-0059).
        meetingRecorded(contextId);
        setStatus(found);
        if (start && !found.extracted) void draft();
      }
    }).catch(() => { if (here && start) setError('Couldn’t load meeting tasks.'); });
    return () => { active.current = false; here = false; };
  }, [contextId, start, retry]);
  async function readText(offset: number) {
    if (reading) return;
    setReading(true); setError('');
    try {
      const page = await meetingCommand({ operation: 'capture_transcript', context_id: contextId, offset }, 'desktop');
      if (active.current) { setTranscript(old => (offset ? old ?? '' : '') + page.text); setNext(page.next); setShowText(true); }
    } catch { if (active.current) setError('Couldn’t read the transcript. Try again.'); }
    finally { if (active.current) setReading(false); }
  }
  async function getBrief() {
    if (brief) { setBrief(null); return; }
    setBriefing(true); setError('');
    try {
      const result = await meetingCommand({ operation: 'capture_brief', context_id: contextId }, 'desktop');
      if (active.current) setBrief(result.text);
    } catch { if (active.current) setError('Couldn’t load your brief. Try again.'); }
    finally { if (active.current) setBriefing(false); }
  }
  async function share(project_id: string) {
    if (sharing) return;
    setSharing(true); setError('');
    try {
      await meetingCommand({ operation: 'share_summary', context_id: contextId, project_id }, 'desktop');
      if (active.current) setShared(previous => [...previous, project_id]);
    } catch { if (active.current) setError('Couldn’t share the summary. Try again.'); }
    finally { if (active.current) setSharing(false); }
  }
  if (!status) return error ? <button class="link-button" onClick={() => { setError(''); setRetry(retry + 1); }}>{error} Try again</button> : null;
  return <section class="meeting-actions" aria-label="Meeting actions">
    <div class="actions">
      {!status.extracted && <button type="button" class="primary-button small" disabled={busy} onClick={() => void draft()}>{busy ? 'Drafting tasks…' : 'Draft tasks'}</button>}
      {status.extracted && !status.items.length && <span class="notice">No tasks found</span>}
      <button class="link-button" disabled={briefing} onClick={() => void getBrief()}>{brief ? 'Hide brief' : 'Get brief'}</button>
      <button class="link-button" disabled={reading} onClick={() => transcript === null ? void readText(0) : setShowText(!showText)}>{showText ? 'Hide transcript' : 'View transcript'}</button>
    </div>
    {state.projects.items.filter(p => state.reader?.content?.project_ids.includes(p.project_id)).map(p =>
      <button type="button" key={p.project_id} class="link-button" disabled={sharing || shared.includes(p.project_id)} onClick={() => void share(p.project_id)}>
        {shared.includes(p.project_id) ? 'Summary shared with ' : 'Share summary copy with '}{p.name}
      </button>)}
    {error && <p role="status" class="error">{error}</p>}
    {brief && <div class="body selectable" aria-label="Meeting brief" style={{ whiteSpace: 'pre-wrap' }}>{brief}</div>}
    {showText && <div class="body selectable">{transcript}{next !== null && <button class="link-button" disabled={reading} onClick={() => void readText(next)}>More transcript</button>}</div>}
    {!!status.items.length && <AskFollowUps state={state} ids={status.items.map(item => item.id)} meeting />}
  </section>;
}
