import { afterEach, describe, expect, it, vi } from 'vitest';
import { canonicalSha256 } from '@echo-brain/federation-protocol';
import type { PersonConnectorReadBindingV1 } from '@echo-brain/organization-authority-kernel/shared/person-live-evidence-v1';
import { createPersonProviderJsonTransportV1, PERSON_PROVIDER_RESPONSE_MAX_BYTES_V1, type PersonProviderAuthenticatedFetchV1 } from '../src/person-provider-json-transport-v1.js';
import { createPersonProviderValidationV1 } from '../src/person-provider-v1.js';

const READ = 'https://fixture.example.test/read';
const message = 'Fixture live evidence operation could not be completed';
const binding: PersonConnectorReadBindingV1 = Object.freeze({
  organization_id: 'synthetic-org', principal_id: 'synthetic-person', membership_id: 'synthetic-membership',
  tool_id: 'fixture', external_scope_id: 'site-1', external_subject_id: 'synthetic-account',
  read_grant_sha256: canonicalSha256({ synthetic_grant: 1 }),
});
const transportOver = (fetch: PersonProviderAuthenticatedFetchV1['fetch']) => createPersonProviderJsonTransportV1<{ readonly signal?: AbortSignal }>(
  createPersonProviderValidationV1('fixture', /^site-1$/, message), { binding, fetch }, () => ({ url: new URL(READ) }));
const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
afterEach(() => { vi.restoreAllMocks(); });

describe('the shared bounded JSON transport', () => {
  it.each([[401, 'unauthorized'], [403, 'unauthorized'], [404, 'not_found'], [429, 'rate_limited'], [500, 'unavailable'], [302, 'unavailable'], [204, 'unavailable']])('sanitizes HTTP %i and cancels its body', async (status, code) => {
    const cancel = vi.fn();
    const body = Number(status) === 204 ? null : new ReadableStream<Uint8Array>({ cancel });
    const transport = transportOver(async () => new Response(body, { status: Number(status) }));
    await expect(transport.request({})).rejects.toMatchObject({ code, message });
    if (body !== null) expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('sanitizes network/provider exceptions without retries or leaking their text', async () => {
    const fetch = vi.fn(async () => { throw new Error('synthetic-secret provider response'); });
    await expect(transportOver(fetch).request({})).rejects.toMatchObject({ code: 'unavailable', message });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each(['https://evil.example.test', `${READ}/other`, `${READ}?unexpected=1`])('refuses unexpected final response URL %s', async url => {
    const cancel = vi.fn();
    const response = new Response(new ReadableStream<Uint8Array>({ cancel }), { headers: { 'content-type': 'application/json' } });
    Object.defineProperty(response, 'url', { value: url });
    const transport = transportOver(async () => response);
    await expect(transport.request({})).rejects.toMatchObject({ code: 'invalid_output', message });
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('refuses responses that report having followed a redirect, even back to the exact URL', async () => {
    const response = json({});
    Object.defineProperties(response, { redirected: { value: true }, url: { value: READ } });
    await expect(transportOver(async () => response).request({})).rejects.toMatchObject({ code: 'invalid_output' });
  });

  it('rejects malformed JSON, invalid UTF-8, unsafe media types and declared oversize before releasing content', async () => {
    const values = [
      new Response('{bad', { headers: { 'content-type': 'application/json' } }),
      new Response(new Uint8Array([0xff]), { headers: { 'content-type': 'application/json' } }),
      new Response('{}', { headers: { 'content-type': 'text/html' } }),
      new Response('{}', { headers: { 'content-type': 'application/json-secret' } }),
      new Response('{}', { headers: { 'content-type': 'application/json', 'content-length': '-1' } }),
      new Response('{}', { headers: { 'content-type': 'application/json', 'content-length': String(PERSON_PROVIDER_RESPONSE_MAX_BYTES_V1 + 1) } }),
      new Response(null, { headers: { 'content-type': 'application/json' } }),
    ];
    for (const response of values) await expect(transportOver(async () => response).request({})).rejects.toMatchObject({ code: 'invalid_output', message });
    expect(await transportOver(async () => new Response('{}', { headers: { 'content-type': 'application/vendor+json; charset=utf-8' } })).request({})).toEqual({});
  });

  it('bounds the streamed body even when content-length lies and cancels oversized streams', async () => {
    const cancel = vi.fn();
    let chunks = 0;
    const response = new Response(new ReadableStream<Uint8Array>({
      pull(controller) { chunks += 1; controller.enqueue(new Uint8Array(600_000)); }, cancel,
    }), { headers: { 'content-type': 'application/json', 'content-length': '1' } });
    await expect(transportOver(async () => response).request({})).rejects.toMatchObject({ code: 'invalid_output', message });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(chunks).toBeLessThanOrEqual(3);
  });

  it('does not fetch for an already-aborted caller signal', async () => {
    const controller = new AbortController(); controller.abort();
    const fetch = vi.fn();
    await expect(transportOver(fetch).request({ signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('honors caller cancellation during a stalled stream and closes it without awaiting a stuck cancel', async () => {
    const controller = new AbortController();
    const reading = deferred<void>();
    const cancel = vi.fn(() => new Promise<void>(() => {}));
    const response = new Response(new ReadableStream<Uint8Array>({ pull() { reading.resolve(); }, cancel }, { highWaterMark: 0 }), { headers: { 'content-type': 'application/json' } });
    const pending = transportOver(async () => response).request({ signal: controller.signal });
    await reading.promise; controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(response.body!.locked).toBe(false);
  });

  // The fetch phase also proves a late response is disposed after the deadline.
  it.each(['fetch', 'body'])('applies its 15-second deadline to a stalled %s even when cancellation is ignored', async phase => {
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
    const reading = deferred<void>();
    const late = deferred<Response>();
    const cancel = vi.fn(() => new Promise<void>(() => {}));
    const response = new Response(new ReadableStream<Uint8Array>({ pull() { reading.resolve(); }, cancel }, { highWaterMark: 0 }), { headers: { 'content-type': 'application/json' } });
    const fetch = vi.fn(() => phase === 'fetch' ? late.promise : Promise.resolve(response));
    const pending = transportOver(fetch).request({});
    if (phase === 'body') await reading.promise;
    deadline.abort(new DOMException('synthetic deadline', 'TimeoutError'));
    await expect(pending).rejects.toMatchObject({ code: 'unavailable', message });
    if (phase === 'fetch') { late.resolve(response); await Promise.resolve(); await Promise.resolve(); }
    expect(timeout).toHaveBeenCalledExactlyOnceWith(15_000);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});
