import type { DocumentReviewRequestV1, ReviewTargetV1 } from '@echo-brain/organization-api';
import type { Expect } from '../shared/protocol.js';

type Pending = Extract<DocumentReviewRequestV1, { op: 'approve' | 'undo' }>;
type ReviewLink = { kind: 'draft' | 'receipt' } | { kind: 'pending'; request: Pending };
type ReviewLinks = Record<string, ReviewLink>;

const memory = new Map<string, { links: ReviewLinks; unsaved: boolean }>();
const keyOf = (account: Expect) => 'echo.document-reviews.v1.' + JSON.stringify([account.authority, account.membership_id]);
const requestId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseLink(contextId: string, value: unknown): ReviewLink | undefined {
  if (!/^ctx_[0-9a-f]{64}$/.test(contextId) || !isRecord(value)) return;
  const { kind, request } = value;
  if (kind === 'draft' || kind === 'receipt') return { kind };
  if (kind !== 'pending' || !isRecord(request) || Object.keys(request).length !== 4) return;
  const { op, context_id, token, request_id } = request;
  if ((op !== 'approve' && op !== 'undo') || context_id !== contextId ||
    typeof token !== 'string' || !requestId.test(token) ||
    typeof request_id !== 'string' || !requestId.test(request_id)) return;
  return { kind, request: { op, context_id, token, request_id } };
}

function links(account: Expect): ReviewLinks {
  const key = keyOf(account);
  const latest = memory.get(key);
  if (latest?.unsaved) return latest.links;
  let stored: unknown;
  try { stored = JSON.parse(localStorage.getItem(key) ?? 'null'); }
  catch { return latest?.links ?? {}; }
  if (!isRecord(stored)) return latest?.links ?? {};
  const valid: ReviewLinks = {};
  for (const [contextId, value] of Object.entries(stored)) {
    const link = parseLink(contextId, value);
    if (link) valid[contextId] = link;
  }
  return valid;
}

export function reviewLink(account: Expect, contextId: string): ReviewLink | undefined {
  return links(account)[contextId];
}

export function retainReviewLink(account: Expect, contextId: string, link?: ReviewLink): void {
  const next = links(account);
  if (link) next[contextId] = link;
  else delete next[contextId];
  const key = keyOf(account);
  const latest = { links: next, unsaved: false };
  try { localStorage.setItem(key, JSON.stringify(next)); }
  catch { latest.unsaved = true; }
  memory.set(key, latest);
  for (const watcher of watchers) watcher(account);
}

const watchers = new Set<(account: Expect) => void>();

export function watchReviewLinks(watcher: (account: Expect) => void): () => void {
  watchers.add(watcher);
  return () => { watchers.delete(watcher); };
}

export function reviewsForHome(account: Expect) {
  return Object.entries(links(account)).filter(([, link]) => link.kind !== 'receipt');
}

export function targetLabel(target: ReviewTargetV1): string {
  const name = target.filename === target.title ? target.filename : `${target.title} · ${target.filename}`;
  return `${name} · v${target.version} · ${target.document_id.slice(-8)}`;
}
