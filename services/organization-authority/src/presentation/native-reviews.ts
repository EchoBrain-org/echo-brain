import { NATIVE_REVIEW_MAX_BYTES, nativeExchange, type NativeJob, type NativeReply, type NativeView } from '@echo-brain/organization-api';
import type { PersonAccessAuthorization } from '@echo-brain/organization-authority-kernel/application/ports/person-access-authorization';
import { AuthorityOperationError } from '@echo-brain/organization-authority-kernel/domain/errors';

const EXCHANGE_TTL_MS = 5 * 60_000;

interface Delivery {
  job: NativeJob;
  owner: string;
  sender: string;
  expires: number;
  claimed?: string;
  view?: NativeView;
}

function parseExchange(raw: Uint8Array) {
  try {
    if (raw.byteLength <= NATIVE_REVIEW_MAX_BYTES) {
      return nativeExchange(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)));
    }
  } catch { /* Keep private payloads out of error responses. */ }
  throw new AuthorityOperationError('invalid_request', 'Invalid review request');
}

// A lost response must never requeue an approval. Reopening consults the Mac's receipt.
export function nativeReviews(now = Date.now) {
  const deliveries = new Map<string, Delivery>();
  function purge() {
    const time = now();
    for (const [key, delivery] of deliveries) if (delivery.expires <= time) deliveries.delete(key);
  }

  return (person: PersonAccessAuthorization, raw: Uint8Array): NativeReply => {
    const req = parseExchange(raw);
    const { organization_id, membership_id, principal_id, identity_binding_id, session_family_id } = person;
    const base = { organization_id, membership_id };
    const owner = JSON.stringify([organization_id, membership_id, principal_id, identity_binding_id]);
    const worker = 'worker' in req ? JSON.stringify([session_family_id, req.worker]) : '';
    purge();
    if (req.op === 'poll') {
      for (const delivery of deliveries.values()) {
        if (delivery.owner !== owner || delivery.claimed) continue;
        delivery.claimed = worker;
        return { ...base, status: 'work', job: delivery.job };
      }
      return { ...base, status: 'idle' };
    }

    const key = owner + req.request_id;
    const delivery = deliveries.get(key);
    if (req.op === 'complete') {
      if (!delivery || delivery.claimed !== worker) throw new AuthorityOperationError('not_found', 'No matching review');
      delivery.view ??= req.view;
      return { ...base, status: 'idle' };
    }
    if (delivery) {
      if (delivery.sender !== session_family_id) throw new AuthorityOperationError('not_found', 'No matching review');
      if (req.op === 'submit') {
        const { context_id, command } = delivery.job;
        if (context_id !== req.context_id || JSON.stringify(command) !== JSON.stringify(req.command)) {
          throw new AuthorityOperationError('conflict', 'Review changed');
        }
      }
      return delivery.view ? { ...base, status: 'done', view: delivery.view } : { ...base, status: 'waiting' };
    }
    if (req.op === 'check') return { ...base, status: 'expired' };
    if (deliveries.size >= 512 || [...deliveries.values()].filter(item => item.owner === owner).length >= 64) {
      throw new AuthorityOperationError('rate_limited', 'Too many reviews');
    }
    const { context_id, request_id, command } = req;
    deliveries.set(key, { owner, sender: session_family_id, job: { context_id, request_id, command }, expires: now() + EXCHANGE_TTL_MS });
    setTimeout(purge, EXCHANGE_TTL_MS).unref();
    return { ...base, status: 'waiting' };
  };
}
