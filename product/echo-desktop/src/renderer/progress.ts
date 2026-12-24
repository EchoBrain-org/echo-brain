import type { AnswerSource, AskReceipt, AskStage, AskStep } from '../shared/protocol.js';
import { documentName, groupKey } from './answer.js';

/** Built only from the steps the Authority reports, never from model text. */
export interface AskProgress {
  readonly started: number;
  readonly stage: AskStage | null;
  readonly pending: number;
  readonly read: readonly AnswerSource[];
}

export const PROGRESS_AFTER_MS = 3_000;
export const ANNOUNCE_MS = 5_000;

export function startProgress(now: number): AskProgress {
  return { started: now, stage: null, pending: 0, read: [] };
}

export function withStep(progress: AskProgress, step: AskStep): AskProgress {
  if (step.type === 'stage') return { ...progress, stage: step.stage, pending: step.stage === 'reading' ? step.pending ?? 0 : 0 };
  if (step.type === 'searched') return { ...progress, read: [] };
  const items = step.items;
  const pending = Math.max(0, progress.pending - items.length);
  return items.length === 0 ? { ...progress, pending } : { ...progress, pending, read: [...progress.read, ...items] };
}

const VERBS: Record<AskStage, string> = { searching: 'Searching', reading: 'Reading', checking_access: 'Checking access', writing: 'Writing' };

export function headline(progress: AskProgress | null): string {
  if (!progress?.stage) return 'Thinking…';
  if (progress.stage === 'writing') return 'Writing the answer';
  if (progress.stage !== 'reading') return VERBS[progress.stage];
  if (progress.pending > 0) return `Reading ${progress.pending} ${progress.pending === 1 ? 'item' : 'items'}`;
  if (progress.read.length === 0) return VERBS.reading;
  const others = new Set(progress.read.map(groupKey)).size - 1;
  return `Reading ${placeLabel(progress.read[0]!)}${others > 0 ? ` and ${others} more` : ''}`;
}

export function placeLabel(source: AnswerSource): string {
  return source.kind === 'original' ? documentName(source.label).name : source.label;
}

export function duration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

export function lookedThrough(receipt: AskReceipt): string {
  return `Looked through ${receipt.looked_through.toLocaleString('en-US')} ${receipt.looked_through === 1 ? 'item' : 'items'}`;
}

export function announcement(progress: AskProgress | null): string {
  if (!progress?.stage) return '';
  return progress.stage === 'reading' && progress.pending > 0 ? `Reading ${progress.pending} ${progress.pending === 1 ? 'item' : 'items'}` : VERBS[progress.stage];
}

export function announceAfter(text: string, last: { text: string; at: number } | null, now: number): number | null {
  if (text === '' || text === last?.text) return null;
  return last === null ? 0 : Math.max(0, last.at + ANNOUNCE_MS - now);
}
