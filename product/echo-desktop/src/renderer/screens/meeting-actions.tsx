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

const sentences = new Intl.Segmenter(undefined, { granularity: 'sentence' });

/** Keep the saved wording. Older captures can contain an entire meeting recap in a single paragraph. */
function summaryParagraphs(text: string): string[] {
  return text.trim().split(/\n\s*\n/u).flatMap(paragraph => {
    if (paragraph.length < 500 || paragraph.includes('\n')) return [paragraph];
    const blocks: string[] = [];
    let block = '';
    for (const { segment } of sentences.segment(paragraph)) {
      block += segment;
      if (block.length >= 240) {
        blocks.push(block.trim());
        block = '';
      }
    }
    if (block.trim()) blocks.push(block.trim());
    return blocks;
  });
}

export function MeetingActions({ state, contextId, start, text, omitBody }: { state: State; contextId: string; start: boolean; text: string; omitBody?: boolean }) {
  const [status, setStatus] = useState<CaptureTaskStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [shared, setShared] = useState<string[]>([]);
  const [sharing, setSharing] = useState(false);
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
  // An answer kept since: a task Ask added may now be filed on this meeting (ADR-0059). Only its cards are read again;
  // nothing is drafted by it.
  const answers = state.timeline.turns.length;
  const seenAnswers = useRef(answers);
  useEffect(() => {
    if (seenAnswers.current === answers) return;
    seenAnswers.current = answers;
    void meetingCommand({ operation: 'capture_status', context_ids: [contextId] }, 'desktop').then(result => {
      const found = result.meetings[0];
      if (found && active.current) setStatus(found);
    }).catch(() => undefined);
  }, [answers, contextId]);
  async function share(project_id: string) {
    if (sharing) return;
    setSharing(true); setError('');
    try {
      await meetingCommand({ operation: 'share_summary', context_id: contextId, project_id }, 'desktop');
      if (active.current) setShared(previous => [...previous, project_id]);
    } catch { if (active.current) setError('Couldn’t share the summary. Try again.'); }
    finally { if (active.current) setSharing(false); }
  }
  if (!status) return <>
    {!omitBody && <div class="body selectable" data-testid="reader-text">{text}</div>}
    {error && <button class="link-button" onClick={() => { setError(''); setRetry(retry + 1); }}>{error} Try again</button>}
  </>;
  return <>
    <div class="body selectable meeting-summary" data-testid="reader-text" aria-label="Meeting summary">
      {summaryParagraphs(text).map((paragraph, i) => <p key={i}>{paragraph}</p>)}
    </div>
    <section class="meeting-actions" aria-label="Meeting actions">
      <div class="actions">
        {!status.extracted && <button type="button" class="primary-button small" disabled={busy} onClick={() => void draft()}>{busy ? 'Drafting tasks…' : 'Draft tasks'}</button>}
        {status.extracted && !status.items.length && <span class="notice">No tasks found</span>}
      </div>
      {state.projects.items.filter(p => state.reader?.content?.project_ids.includes(p.project_id)).map(p =>
        <button type="button" key={p.project_id} class="link-button" disabled={sharing || shared.includes(p.project_id)} onClick={() => void share(p.project_id)}>
          {shared.includes(p.project_id) ? 'Summary shared with ' : 'Share summary copy with '}{p.name}
        </button>)}
      {error && <p role="status" class="error">{error}</p>}
      {!!status.items.length && <AskFollowUps state={state} ids={status.items.map(item => item.id)} meeting />}
    </section>
  </>;
}
