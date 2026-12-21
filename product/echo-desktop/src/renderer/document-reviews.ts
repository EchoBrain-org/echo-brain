import type { DocumentReviewRequestV1, ReviewTargetV1 } from '../shared/document-review.js';
import type { Expect } from '../shared/protocol.js';

type Pending = Extract<DocumentReviewRequestV1, { op: 'approve' | 'undo' }>;
type ReviewLink = { kind: 'draft' | 'receipt' } | { kind: 'pending'; request: Pending };

const memory = new Map<string, Record<string, ReviewLink>>();
const keyOf = (account: Expect) => 'echo.document-reviews.v1.' + JSON.stringify([account.authority, account.membership_id]);

function links(account: Expect): Record<string, ReviewLink> {
  const key = keyOf(account);
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (stored && typeof stored === 'object' && !Array.isArray(stored)) return stored as Record<string, ReviewLink>;
  } catch { /* Storage may be unavailable. */ }
  return memory.get(key) ?? {};
}

export function reviewLink(account: Expect, contextId: string): ReviewLink | undefined {
  return links(account)[contextId];
}

export function retainReviewLink(account: Expect, contextId: string, link?: ReviewLink): void {
  const next = links(account);
  if (link) next[contextId] = link;
  else delete next[contextId];
  const key = keyOf(account);
  memory.set(key, next);
  try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* Reopening the note can still recover from Authority. */ }
}

export function reviewsForHome(account: Expect) {
  return Object.entries(links(account)).filter(([, link]) => link.kind !== 'receipt');
}

export function targetLabel(target: ReviewTargetV1, choices: readonly ReviewTargetV1[]): string {
  const name = target.filename === target.title ? target.filename : `${target.title} · ${target.filename}`;
  const duplicate = choices.filter(other => other.filename === target.filename).length > 1;
  return `${name} · v${target.version}${duplicate ? ' · ' + target.document_id.slice(-8) : ''}`;
}
