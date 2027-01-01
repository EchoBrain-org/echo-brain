import { nativeExchange, type NativeJob, type NativeReply, type NativeView } from '@echo-brain/organization-api';
import type { PersonAccessAuthorization } from '@echo-brain/organization-authority-kernel/application/ports/person-access-authorization';
import { AuthorityOperationError } from '@echo-brain/organization-authority-kernel/domain/errors';

interface Delivery {
  job: NativeJob;
  owner: string;
  sender: string;
  expires: number;
  claimed?: string;
  view?: NativeView;
}

// The Mac owns proposals and durable receipts. Never replay an approval after a
// timeout or restart. A fresh open consults the Mac's original receipt instead.
export function nativeReviews(now = Date.now) {
  const deliveries = new Map<string, Delivery>();
  function purge() {
    for (const [key, d] of deliveries) if (d.expires <= now()) deliveries.delete(key);
  }
  const timer = setInterval(purge, 60_000);
  timer.unref();
  return (person: PersonAccessAuthorization, raw: Uint8Array): NativeReply => {
    const req = (() => {
      try {
        if (raw.byteLength <= 60000) return nativeExchange(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)));
      } catch { /* malformed requests fail before touching the queue */ }
      throw new AuthorityOperationError('invalid_request', 'Invalid review request');
    })();
    const { organization_id, membership_id, principal_id, identity_binding_id, session_family_id } = person;
    const base = { organization_id, membership_id };
    const owner = JSON.stringify([organization_id, membership_id, principal_id, identity_binding_id]);
    const worker = 'worker' in req ? JSON.stringify([session_family_id, req.worker]) : '';
    purge();
    if (req.op === 'poll') {
      for (const d of deliveries.values()) {
        if (d.owner !== owner || d.claimed || d.view) continue;
        d.claimed = worker;
        return { ...base, status: 'work', job: d.job };
      }
      return { ...base, status: 'idle' };
    }
    const key = owner + req.request_id;
    const d = deliveries.get(key);
    if (req.op === 'complete') {
      if (!d || d.claimed !== worker) throw new AuthorityOperationError('not_found', 'No matching review');
      d.view ??= req.view;
      return { ...base, status: 'idle' };
    }
    if (d && d.sender !== session_family_id) throw new AuthorityOperationError('not_found', 'No matching review');
    if (req.op === 'submit') {
      const job = { context_id: req.context_id, request_id: req.request_id, command: req.command };
      if (d && JSON.stringify(job) !== JSON.stringify(d.job)) throw new AuthorityOperationError('conflict', 'Review changed');
      if (!d) {
        if (deliveries.size >= 512 || [...deliveries.values()].filter(x => x.owner === owner).length >= 64)
          throw new AuthorityOperationError('rate_limited', 'Too many reviews');
        deliveries.set(key, { owner, sender: session_family_id, job, expires: now() + 300000 });
      }
    } else if (!d) return { ...base, status: 'expired' };
    return d?.view ? { ...base, status: 'done', view: d.view } : { ...base, status: 'waiting' };
  };
}
