import { canonicalSha256, type Sha256Digest } from '@echo-brain/federation-protocol';
import { AuthorityOperationError } from '@echo-brain/organization-authority-kernel/domain/errors';
import type { OrganizationPersonToolV4 } from '@echo-brain/organization-api';
import type { PersonConnectorReadBindingV1 } from '@echo-brain/organization-authority-kernel/shared/person-live-evidence-v1';
import type { PersonConnectionStoreV1, PersonConnectionAttemptFailureV1, PersonConnectionAttemptV1, ConnectedPersonV1 } from './person-connection-store-v1.js';
import type { NangoPersonConnectionV1 } from './nango-person-connection-v1.js';
import type { PersonProviderAuthenticatedFetchV1 } from './person-provider-json-transport-v1.js';
import type { PersonProviderV1 } from './person-provider-v1.js';
import { abortableProviderOperationV1 } from './bounded-json-response-v1.js';

export interface PersonConnectionAuthorizationV1 extends ConnectedPersonV1 { readonly authorization_sha256: Sha256Digest }
type PersonConnectionAttemptResponseV1 = Readonly<{
  schema_version: 1;
  attempt: string;
  expires_at: string;
  status: 'pending' | 'complete' | 'cancelled' | 'expired' | 'failed';
  failure_reason: PersonConnectionAttemptFailureV1 | null;
}>;

class PersonConnectionCompletionFailure extends Error {
  constructor(readonly reason: PersonConnectionAttemptFailureV1) { super(reason); }
}

function expiresAt(value: number): string { return new Date(value).toISOString(); }
const credentialMaxAgeMs = 5 * 60_000;
const credentialExpiryMarginMs = 60_000;
function attemptResponse(value: PersonConnectionAttemptV1): PersonConnectionAttemptResponseV1 {
  return Object.freeze({ schema_version: 1 as const, attempt: value.attempt, expires_at: expiresAt(value.expires), status: value.status, failure_reason: value.failure_reason });
}
function completionFailure(error: unknown): PersonConnectionAttemptFailureV1 {
  if (error instanceof PersonConnectionCompletionFailure) return error.reason;
  if (error instanceof AuthorityOperationError && (error.code === 'unavailable' || error.code === 'rate_limited')) return 'provider_unavailable';
  return 'provider_rejected';
}

/** Nango owns token storage and refresh. */
export function createPersonConnectionLifecycleV1(options: {
  readonly provider: PersonProviderV1;
  readonly store: PersonConnectionStoreV1;
  readonly nango: NangoPersonConnectionV1;
  /** Omit only when the provider verifies the person's active scope during consent. */
  readonly scope_id?: string;
  readonly fetch: typeof fetch;
  readonly authenticate: (access_token: string) => PersonConnectionAuthorizationV1;
  readonly verify: (authenticated: PersonProviderAuthenticatedFetchV1, input: {
    readonly signal?: AbortSignal;
    readonly require_account: (account: string) => void;
  }) => Promise<Readonly<{ account_id: string; origin: string; scope_id?: string }>>;
}) {
  const { provider } = options;
  const { string, copyBinding } = provider;
  const failure: PersonProviderV1['failure'] = provider.failure;
  if ((options.scope_id !== undefined && !provider.scope_id_pattern.test(options.scope_id)) || options.store.provider.id !== provider.id) failure('invalid_request');
  function actor(token: string) {
    const authorization = Object.freeze({ ...options.authenticate(token) });
    const person = Object.freeze({ organization_id: authorization.organization_id, principal_id: authorization.principal_id, membership_id: authorization.membership_id });
    const requirePerson = () => { if (canonicalSha256(options.authenticate(token)) !== canonicalSha256(authorization)) failure('stale_access_state'); };
    return { person, requirePerson };
  }
  function tags(person: ConnectedPersonV1, attempt: string) { return { organization_id: person.organization_id, end_user_id: person.principal_id, echo_membership: person.membership_id, echo_attempt: attempt }; }
  function authenticated(binding: PersonConnectorReadBindingV1, reference: string, expectedTags: Record<string, string>, current: () => void): PersonProviderAuthenticatedFetchV1 {
    type Connection = Awaited<ReturnType<NangoPersonConnectionV1['connection']>>;
    type Lookup = { promise: Promise<Connection>; controller: AbortController; waiters: number; settled: boolean;
      cache_until: number; usable_until: number; expires_at: number | undefined };
    // Keep the verified credential in this request-scoped transport, never in the process-wide lifecycle or store.
    const expectedTagsHash = canonicalSha256(expectedTags);
    let lookup: Lookup | undefined;
    const reusable = (selected: Lookup) => performance.now() < selected.cache_until &&
      (selected.expires_at === undefined || Date.now() < selected.expires_at - credentialExpiryMarginMs);
    function requireUsable(selected: Lookup) {
      if (performance.now() >= selected.usable_until || (selected.expires_at !== undefined && Date.now() >= selected.expires_at)) {
        if (lookup === selected) lookup = undefined;
        failure('unavailable');
      }
    }
    async function connection(signal?: AbortSignal): Promise<{ credentials: Connection; lookup: Lookup; cached: boolean }> {
      signal?.throwIfAborted();
      if (lookup?.settled && !reusable(lookup)) lookup = undefined;
      if (lookup === undefined) {
        const controller = new AbortController();
        const selected: Lookup = { controller, waiters: 0, settled: false, cache_until: 0, usable_until: 0, expires_at: undefined,
          promise: Promise.resolve().then(() => {
            controller.signal.throwIfAborted();
            return options.nango.connection(reference, controller.signal);
          }).then(value => {
            controller.signal.throwIfAborted();
            if (canonicalSha256(value.tags) !== expectedTagsHash) failure('unauthorized');
            const received = performance.now();
            const expiration = value.expires_at === undefined ? undefined : Date.parse(value.expires_at);
            if (expiration !== undefined && !Number.isFinite(expiration)) failure('invalid_output');
            selected.expires_at = expiration;
            // Monotonic deadlines prevent clock rollback from extending reuse.
            const tokenDeadline = expiration === undefined ? Infinity : received + expiration - Date.now();
            selected.usable_until = Math.min(received + credentialMaxAgeMs, tokenDeadline);
            selected.cache_until = Math.min(received + credentialMaxAgeMs, tokenDeadline - credentialExpiryMarginMs);
            requireUsable(selected);
            // A valid token already within the margin serves this lookup's waiters once; a later read gets a fresh one.
            if (!reusable(selected) && lookup === selected) lookup = undefined;
            return value;
          }).catch(error => {
            if (lookup === selected) lookup = undefined;
            throw error;
          }).finally(() => { selected.settled = true; }),
        };
        lookup = selected;
      }
      const selected = lookup;
      const cached = selected.settled;
      selected.waiters += 1;
      try {
        // Cancelling one parallel evidence read must not cancel other waiters.
        const credentials = await (signal === undefined ? selected.promise
          : abortableProviderOperationV1(() => selected.promise, signal));
        return { credentials, lookup: selected, cached };
      } finally {
        selected.waiters -= 1;
        if (!selected.settled && selected.waiters === 0) {
          if (lookup === selected) lookup = undefined;
          selected.controller.abort();
        }
      }
    }
    return Object.freeze<PersonProviderAuthenticatedFetchV1>({ binding, async fetch(url, init) {
      current(); init.signal?.throwIfAborted();
      // Check the allowlist before obtaining a credential, even if a caller bypasses the transport.
      const target = new URL(url);
      if (target.origin !== provider.credential_origin || target.username !== '' || target.password !== '' || target.hash !== '' ||
          !provider.credential_paths(binding.external_scope_id ?? '').some(path => path.endsWith('/') ? target.pathname.startsWith(path) : target.pathname === path) ||
          init.redirect !== 'error') failure('unauthorized');
      let lease: Awaited<ReturnType<typeof connection>> | undefined;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        lease = await connection(init.signal ?? undefined);
        if (canonicalSha256(lease.credentials.tags) !== expectedTagsHash) {
          if (lookup === lease.lookup) lookup = undefined;
          failure('unauthorized');
        }
        current(); init.signal?.throwIfAborted();
        if (lease.cached && !reusable(lease.lookup)) {
          if (lookup === lease.lookup) lookup = undefined;
          // A cached lease can age while awaited, so acquire once more. No provider read has run yet, so none is retried.
          if (attempt === 0) continue;
          failure('unavailable');
        }
        requireUsable(lease.lookup);
        break;
      }
      if (lease === undefined) failure('unavailable');
      const headers = new Headers(init.headers); headers.set('Authorization', `Bearer ${lease.credentials.access_token}`);
      try {
        const response = await options.fetch(url, { ...init, headers });
        // Drop a rejected token so that a later read fetches a fresh one; never retry this read.
        if ((response.status === 401 || response.status === 403) && lookup === lease.lookup) lookup = undefined;
        try { current(); init.signal?.throwIfAborted(); } catch (error) { await response.body?.cancel().catch(() => {}); throw error; }
        return response;
      } catch { init.signal?.throwIfAborted(); failure('unavailable'); }
    } });
  }
  async function finish(person: ConnectedPersonV1, requirePerson: () => void, attempt: string, reference: string, signal?: AbortSignal): Promise<void> {
    const pending = options.store.pending(person, attempt);
    const current = () => { requirePerson(); options.store.pending(person, attempt); signal?.throwIfAborted(); };
    const safeReference = string(reference, 512);
    const temporary = copyBinding({ ...person, tool_id: provider.id, external_scope_id: options.scope_id ?? 'unverified', external_subject_id: pending.expected_account ?? 'unverified', read_grant_sha256: canonicalSha256({ attempt }) });
    const verified = await options.verify(authenticated(temporary, safeReference, tags(person, attempt), current), {
      signal,
      require_account(account) {
        if (pending.expected_account !== undefined && account !== pending.expected_account) throw new PersonConnectionCompletionFailure('account_mismatch');
      },
    });
    const scope = verified.scope_id ?? options.scope_id;
    if (scope === undefined || !provider.scope_id_pattern.test(scope)) failure('invalid_output');
    if ((options.scope_id !== undefined && scope !== options.scope_id) ||
        (pending.expected_scope !== undefined && scope !== pending.expected_scope)) throw new PersonConnectionCompletionFailure('account_mismatch');
    current(); options.store.complete(person, attempt, safeReference, scope, verified.account_id, verified.origin);
  }
  /** `requirePerson` is the caller's own current-person fence; no session token is saved. */
  function open(person: ConnectedPersonV1, requirePerson: () => void, signal?: AbortSignal) {
    requirePerson(); signal?.throwIfAborted();
    const stored = options.store.current(person);
    if (stored === undefined || !stored.active) failure('unauthorized');
    const current = () => { requirePerson(); options.store.requireCurrent(stored.binding); signal?.throwIfAborted(); };
    return Object.freeze({ stored, current, transport: authenticated(stored.binding, stored.reference, tags(person, stored.attempt), current) });
  }
  return Object.freeze({ actor, tags, authenticated, open, application: Object.freeze({
    /** Listing tools must never read the provider or refresh consent. */
    tool(input: { readonly access_token: string }): OrganizationPersonToolV4 {
      const { person, requirePerson } = actor(input.access_token);
      const stored = options.store.current(person);
      if (stored?.active === true) options.store.requireCurrent(stored.binding);
      requirePerson();
      return Object.freeze({
        tool_id: provider.id, display_name: provider.display_name, availability: 'enabled',
        personal_status: stored === undefined ? 'unlinked' : stored.active ? 'linked' : 'revoked',
        external_scope_id: stored?.active === true ? stored.binding.external_scope_id : null,
        external_subject_id: stored?.active === true ? stored.binding.external_subject_id : null,
        organization_setup: null,
      });
    },
    async connect(input: { readonly access_token: string; readonly signal?: AbortSignal }) {
      const { person, requirePerson } = actor(input.access_token); input.signal?.throwIfAborted();
      const previous = options.store.current(person);
      const pending = options.store.begin(person);
      const current = () => { requirePerson(); options.store.pending(person, pending.attempt); input.signal?.throwIfAborted(); };
      // Always fresh consent: a token refresh or a changed connection timestamp must not complete this attempt.
      if (previous !== undefined) {
        await options.nango.disconnect(previous.reference, input.signal);
        current();
      }
      const result = await options.nango.connect(tags(person, pending.attempt), input.signal);
      current();
      return Object.freeze({ schema_version: 1 as const, attempt: pending.attempt, connect_link: result.link, expires_at: expiresAt(pending.expires) });
    },
    async status(input: { readonly access_token: string; readonly attempt: string; readonly signal?: AbortSignal }): Promise<PersonConnectionAttemptResponseV1> {
      const { person, requirePerson } = actor(input.access_token); input.signal?.throwIfAborted();
      const attempt = string(input.attempt, 128);
      const saved = options.store.status(person, attempt);
      if (saved.status !== 'pending') return attemptResponse(saved);
      const current = () => { requirePerson(); options.store.pending(person, attempt); input.signal?.throwIfAborted(); };
      try {
        const reference = await options.nango.find(tags(person, attempt), input.signal);
        current();
        if (reference === undefined) return attemptResponse(options.store.status(person, attempt));
        await finish(person, requirePerson, attempt, reference, input.signal);
        return attemptResponse(options.store.status(person, attempt));
      } catch (error) {
        if (input.signal?.aborted) throw error;
        // A concurrent status, cancellation or expiry can settle this attempt while Nango is in flight.
        requirePerson(); input.signal?.throwIfAborted();
        const settled = options.store.status(person, attempt);
        if (settled.status !== 'pending') return attemptResponse(settled);
        return attemptResponse(options.store.fail(person, attempt, completionFailure(error)));
      }
    },
    async cancel(input: { readonly access_token: string; readonly attempt: string; readonly signal?: AbortSignal }): Promise<PersonConnectionAttemptResponseV1> {
      const { person, requirePerson } = actor(input.access_token); input.signal?.throwIfAborted();
      const attempt = string(input.attempt, 128);
      const before = options.store.status(person, attempt);
      const cancelled = options.store.cancel(person, attempt);
      requirePerson(); input.signal?.throwIfAborted();
      if (before.status !== 'pending') return attemptResponse(cancelled);
      // A connection that completes after this point stays unusable: finish() requires a still-pending local attempt.
      try {
        const reference = await options.nango.find(tags(person, attempt), input.signal);
        requirePerson(); input.signal?.throwIfAborted();
        if (reference !== undefined) await options.nango.disconnect(reference, input.signal);
      } catch (error) {
        if (input.signal?.aborted) throw error;
        // Best effort: the settled attempt cannot bind late consent.
      }
      // A stale actor must never receive the terminal state.
      requirePerson(); input.signal?.throwIfAborted();
      return attemptResponse(options.store.status(person, attempt));
    },
    async disconnect(input: { readonly access_token: string; readonly signal?: AbortSignal }) {
      const { person, requirePerson } = actor(input.access_token); input.signal?.throwIfAborted();
      const stored = options.store.current(person);
      options.store.revoke(person); // Local revocation wins even if remote deletion/abort fails.
      if (stored !== undefined) await options.nango.disconnect(stored.reference, input.signal);
      // Only a Disconnect that got through ends the account pin; after a failure the switched-off row keeps it.
      requirePerson(); input.signal?.throwIfAborted();
      // A connection completed while the deletion ran is not this Disconnect's to end.
      if (stored !== undefined) options.store.forget(person, stored.version);
      return Object.freeze({ schema_version: 1 as const, connected: false as const });
    },
  }) });
}
