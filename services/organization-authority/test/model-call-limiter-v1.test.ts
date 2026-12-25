import { afterEach, describe, expect, it, vi } from 'vitest';
import { createModelCallLimiterV1, limitResearchDriverV1, limitStructuredGenerationPortV1, type ModelCallPriorityV1 } from '../src/composition/model-call-limiter-v1.js';
import { canonicalSha256 } from '@echo-brain/federation-protocol';
import { createAgenticAskV5, type AgenticResearchDriverSessionV1, type AgenticResearchDriverV1 } from '@echo-brain/organization-authority-kernel/answer-composition/agentic-ask-v1';
import type { StructuredGenerationPort } from '@echo-brain/organization-authority-kernel/answer-composition/structured-generation-v1';
import { AuthorityOperationError } from '@echo-brain/organization-authority-kernel/domain/errors';
import type { EvidenceDeskItemV2 } from '@echo-brain/organization-authority-kernel/shared/evidence-desk-v2';
import { fromOpened, ticket } from './fixtures/ask-over-http.js';

afterEach(() => { vi.useRealTimers(); });
const flush = () => new Promise(resolve => setImmediate(resolve));

/** Calls held open until released: `started` names them in the order the limiter admitted them. */
function held(limiter = createModelCallLimiterV1()) {
  const started: string[] = [];
  const release = new Map<string, (error?: unknown) => void>();
  const call = (name: string, priority: ModelCallPriorityV1, signal?: AbortSignal) => limiter.run(priority, signal, () => {
    started.push(name);
    return new Promise<string>((resolve, reject) => release.set(name, error => error === undefined ? resolve(name) : reject(error)));
  });
  return { limiter, started, release: async (name: string, error?: unknown) => { release.get(name)!(error); await flush(); }, call };
}

const SILENCE_MS = 30_000;
const checked = async () => ({ checked_at: '2026-12-24T00:00:00.000Z' });
const oneSlot = () => held(createModelCallLimiterV1({ concurrent: 1, background: 1 }));
/** Asks through a limiter with one slot. */
function limitedAsk(priority: ModelCallPriorityV1, options: { readonly revalidate?: typeof checked; readonly generate?: StructuredGenerationPort['generate']; readonly signal?: AbortSignal;
  readonly research?: AgenticResearchDriverV1['run']; readonly calls?: ReturnType<typeof held>; readonly sessions?: ReturnType<typeof held> } = {}) {
  const calls = options.calls ?? oneSlot(), sessions = options.sessions ?? oneSlot();
  const item: EvidenceDeskItemV2 = { ...ticket, id: 'desk_ticket', text: 'ECHO-12 ships on Oct 30.', receipt_sha256: canonicalSha256('ticket receipt') };
  const found = async () => ({ items: [item], truncated: false, receipt_digests: [] });
  const generate = vi.fn(options.generate ?? fromOpened().generate);
  const audit = vi.fn();
  const { answer } = createAgenticAskV5({
    desk: { scope: { kind: 'global' }, search: found, open: found, list: found, revalidate: options.revalidate ?? checked },
    audit: { append: audit },
    generation: { generation_adapter_id: 'fixture', planner_model: 'fixture', answer_model: 'fixture', timeout_ms: SILENCE_MS, context_tokens: 32_768, max_output_tokens: 8_000 },
    model: limitStructuredGenerationPortV1({ generate }, (signal, op) => calls.limiter.run(priority, signal, op)),
    ...(options.research === undefined ? {} : { research_driver: limitResearchDriverV1({ run: options.research },
      (signal, op) => calls.limiter.run(priority, signal, op), (signal, op) => sessions.limiter.run(priority, signal, op)) }),
  });
  return { calls, generate, audit, ask: () => answer({ question: 'When does ECHO-12 ship?', ...(options.signal === undefined ? {} : { signal: options.signal }) }) };
}

const sdkRequest = <T>(session: AgenticResearchDriverSessionV1, forward: () => Promise<T>, seen: readonly unknown[] = []) => session.model_request(
  { model: 'fixture', body_sha256: canonicalSha256('body'), payload_digests: seen.map(value => canonicalSha256(value)), operation: 'messages' }, async () => ({ value: await forward() }));
/** SDK research that searches once, reads the result and finishes on it. */
const sdkResearch = async (session: AgenticResearchDriverSessionV1): Promise<void> => {
  await sdkRequest(session, async () => true);
  const found = await session.call('search', { query: 'launch' });
  await sdkRequest(session, async () => true, [found]);
  await session.call('finish', { completed: true, parts: [{ question: 'When does ECHO-12 ship?', notes: 'Found it.', needs: [{ need: 'date', kind: 'content', status: 'found', evidence: ['E1'] }] }] });
};

describe('model call limiter', () => {
  it('answers an Ask whose model call waited for its turn longer than the silence period', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { calls, generate, ask } = limitedAsk('interactive');
    void calls.call('occupied', 'interactive');
    const answer = ask();
    await vi.advanceTimersByTimeAsync(3 * SILENCE_MS);
    expect(generate).not.toHaveBeenCalled();
    await calls.release('occupied');
    expect(await answer).toMatchObject({ outcome: 'answered', parts: [{ statements: [{ text: 'ECHO-12 ships on Oct 30.' }] }] });
  });
  it.each(['session', 'call'] as const)('answers an Ask whose SDK research waited for a %s slot longer than the silence period', async waits => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const sessions = oneSlot();
    const { calls, ask } = limitedAsk('interactive', { research: sdkResearch, sessions });
    const slot = waits === 'session' ? sessions : calls;
    void slot.call('occupied', 'interactive');
    const answer = ask();
    await vi.advanceTimersByTimeAsync(3 * SILENCE_MS);
    await slot.release('occupied');
    expect(await answer).toMatchObject({ outcome: 'answered', parts: [{ statements: [{ text: 'ECHO-12 ships on Oct 30.' }] }] });
  });
  it('sends the model nothing for an Ask whose access was revoked while its call waited', async () => {
    let revoked = false;
    const { calls, generate, ask } = limitedAsk('interactive', { revalidate: async () => {
      if (revoked) throw new AuthorityOperationError('unauthorized', 'revoked while queued');
      return checked();
    } });
    void calls.call('occupied', 'interactive');
    const refused = expect(ask()).rejects.toMatchObject({ code: 'unauthorized' });
    await flush(); revoked = true;
    await calls.release('occupied'); await refused;
    expect(generate).not.toHaveBeenCalled();
  });
  it.each([['waits for its turn', true], ['is having its access checked', false]] as const)('stops an Ask at once when it is cancelled while its model call %s, and audits no model call', async (_at, waiting) => {
    const stop = new AbortController();
    const revalidate = vi.fn(() => new Promise<never>(() => undefined));
    const { calls, generate, audit, ask } = limitedAsk('interactive', { revalidate, signal: stop.signal });
    if (waiting) void calls.call('occupied', 'interactive');
    let stopped: unknown;
    void ask().catch(error => { stopped = error; });
    await flush(); stop.abort(); await flush();
    expect(stopped).toMatchObject({ name: 'AbortError' });
    expect(audit.mock.calls).toEqual([[expect.objectContaining({ outcome: 'cancelled', model_calls: 0, generations: [] })]]);
    expect(revalidate).toHaveBeenCalledTimes(waiting ? 0 : 1); expect(generate).not.toHaveBeenCalled();
  });
  it.each(['session', 'call'] as const)('stops an Ask at once when it is cancelled while its SDK research waits for a %s slot, and audits no model call', async waits => {
    const stop = new AbortController(), sessions = oneSlot();
    const revalidate = vi.fn(checked);
    const { calls, audit, ask } = limitedAsk('interactive', { research: sdkResearch, sessions, revalidate, signal: stop.signal });
    void (waits === 'session' ? sessions : calls).call('occupied', 'interactive');
    let stopped: unknown;
    void ask().catch(error => { stopped = error; });
    await flush(); stop.abort(); await flush();
    expect(stopped).toMatchObject({ name: 'AbortError' });
    expect(audit.mock.calls).toEqual([[expect.objectContaining({ outcome: 'cancelled', model_calls: 0, generations: [] })]]);
    expect(revalidate).not.toHaveBeenCalled();
  });
  it('pauses background calls when the provider refuses a research call with a 429', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const { calls, generate, ask } = limitedAsk('background', { generate: async () => { throw Object.assign(new Error('refused'), { diagnostic: { failure_class: 'adapter_http', http_status: 429 } }); } });
    void ask().catch(() => undefined); await flush();
    expect(generate).toHaveBeenCalledTimes(1);
    void calls.call('b1', 'background');
    await vi.advanceTimersByTimeAsync(4_999); expect(calls.started).toEqual([]);
    await vi.advanceTimersByTimeAsync(1); await flush(); expect(generate).toHaveBeenCalledTimes(2);
  });
  it('removes an expired native writer from the call queue before any access check or budget admission', async () => {
    const calls = held(createModelCallLimiterV1({ concurrent: 1, background: 1 }));
    const occupied = calls.call('occupied', 'interactive');
    const stop = new AbortController(), expired = new Error('native session expired');
    const admit = vi.fn();
    const port = limitStructuredGenerationPortV1({ generate: async () => false,
      generate_with_admission: async (input, admission) => admission({ model: input.model, signal: stop.signal,
        body_sha256: canonicalSha256('writer'), operation: 'messages' }, async () => ({ value: true })),
    }, (signal, op) => calls.limiter.run('interactive', signal, op));
    let settled = false;
    const pending = port.generate_with_admission!({ model: 'fixture', system_prompt: 'system', user_prompt: '{}', schema: {}, max_output_tokens: 1500, timeout_ms: 20_000 }, async (_request, send) => {
      admit(); return (await send(new AbortController().signal)).value;
    })
      .then(value => { settled = true; return value; }, error => { settled = true; return error; });
    await flush(); stop.abort(expired); await flush();
    const cancelledWhileQueued = settled;
    await calls.release('occupied'); await occupied;
    const result = await pending;
    expect(cancelledWhileQueued).toBe(true);
    expect(result).toBe(expired);
    expect(admit).not.toHaveBeenCalled();
  });
  it('queues native writer calls before revalidation and releases its session after access is revoked', async () => {
    const calls = held(createModelCallLimiterV1({ concurrent: 1, background: 1 }));
    const occupied = calls.call('occupied', 'interactive');
    let checks = 0, revoked = false, forwarded = false, activeSessions = 0;
    const port = limitStructuredGenerationPortV1({ generate: async () => { throw new Error('must use admission'); },
      generate_with_admission: async (input, admit) => admit({ model: input.model, body_sha256: canonicalSha256('writer'), operation: 'messages' }, async () => { forwarded = true; return { value: true }; }),
    }, (signal, op) => calls.limiter.run('interactive', signal, op), async (_signal, op) => {
      activeSessions++; try { return await op(); } finally { activeSessions--; }
    });
    const pending = port.generate_with_admission!({ model: 'fixture', system_prompt: 'system', user_prompt: '{}', schema: {}, max_output_tokens: 1500, timeout_ms: 20_000 }, async (_request, send) => {
      checks++; if (revoked) throw new Error('revoked while queued'); return (await send(new AbortController().signal)).value;
    });
    const rejected = expect(pending).rejects.toThrow('revoked while queued');
    await flush(); expect(checks).toBe(0); expect(activeSessions).toBe(1);
    revoked = true; await calls.release('occupied'); await occupied; await rejected;
    expect(checks).toBe(1); expect(forwarded).toBe(false); expect(activeSessions).toBe(0);
  });
  it('checks SDK access after queuing so a revocation while waiting prevents forwarding', async () => {
    let revoked = false, checks = 0, forwarded = false;
    const { calls, ask } = limitedAsk('interactive', { research: session => sdkRequest(session, async () => { forwarded = true; }), revalidate: async () => {
      checks++; if (revoked) throw new AuthorityOperationError('unauthorized', 'revoked while queued');
      return checked();
    } });
    void calls.call('occupied', 'interactive');
    const refused = expect(ask()).rejects.toMatchObject({ code: 'unauthorized' });
    await flush(); expect(checks).toBe(0);
    revoked = true;
    await calls.release('occupied'); await refused;
    expect(checks).toBe(1); expect(forwarded).toBe(false);
  });

  it('takes one call slot at a time per SDK session, inside its session slot', async () => {
    const calls = held(createModelCallLimiterV1({ concurrent: 2, background: 2 })), requests = held(), sent: string[] = [];
    let sessions = 0;
    const { ask } = limitedAsk('interactive', { calls, research: async session => {
      sessions++;
      await Promise.all(['a', 'b'].map(label => sdkRequest(session, () => { sent.push(label); return requests.call(label, 'interactive'); })));
    } });
    const first = ask(), second = ask();
    await flush();
    expect([sessions, sent]).toEqual([1, ['a']]);
    void calls.call('other', 'interactive'); await flush();
    expect(calls.started).toEqual(['other']);
    await requests.release('a'); expect(sent).toEqual(['a', 'b']);
    await requests.release('b'); await first; await flush();
    expect([sessions, sent]).toEqual([2, ['a', 'b', 'a']]);
    await requests.release('a'); await requests.release('b'); await second;
  });

  it('serves queued interactive calls before background ones, and gives them every slot', async () => {
    const f = held();
    for (const name of ['i1', 'i2', 'i3', 'i4', 'i5', 'i6']) void f.call(name, 'interactive');
    void f.call('b1', 'background'); void f.call('i7', 'interactive');
    await flush();
    expect(f.started).toEqual(['i1', 'i2', 'i3', 'i4', 'i5', 'i6']);
    await f.release('i1');
    expect(f.started.at(-1)).toBe('i7');
    await f.release('i2');
    expect(f.started.at(-1)).toBe('b1');
  });

  it('runs at most four background calls and keeps the other slots for interactive ones', async () => {
    const f = held();
    for (const name of ['b1', 'b2', 'b3', 'b4', 'b5']) void f.call(name, 'background');
    void f.call('i1', 'interactive'); void f.call('i2', 'interactive'); void f.call('i3', 'interactive');
    await flush();
    expect(f.started).toEqual(['b1', 'b2', 'b3', 'b4', 'i1', 'i2']);
    await f.release('i1');
    expect(f.started.at(-1)).toBe('i3');
    await f.release('b1');
    expect(f.started.at(-1)).toBe('b5');
  });

  it('drops an aborted waiter from the queue with its reason, and frees a slot when a call throws', async () => {
    const f = held();
    for (const name of ['i1', 'i2', 'i3', 'i4', 'i5', 'i6']) void f.call(name, 'interactive').catch(() => undefined);
    const controller = new AbortController();
    const aborted = f.call('gone', 'interactive', controller.signal);
    const queued = f.call('next', 'interactive');
    controller.abort(new Error('caller left'));
    await expect(aborted).rejects.toThrow('caller left');
    await f.release('i1', new Error('provider failed'));
    expect(f.started).toEqual(['i1', 'i2', 'i3', 'i4', 'i5', 'i6', 'next']);
    await f.release('next');
    await expect(queued).resolves.toBe('next');
  });

  it('pauses background calls after a 429, doubling until a success resets it, and never pauses interactive calls', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const f = held();
    const limited = { diagnostic: { http_status: 429 } };
    void f.call('b1', 'background').catch(() => undefined); await flush();
    await f.release('b1', limited);
    void f.call('b2', 'background').catch(() => undefined); void f.call('i1', 'interactive'); await flush();
    expect(f.started).toEqual(['b1', 'i1']);
    await vi.advanceTimersByTimeAsync(4_999); expect(f.started).not.toContain('b2');
    await vi.advanceTimersByTimeAsync(1); await flush(); expect(f.started).toContain('b2');
    await f.release('b2', { code: 'rate_limited' });
    void f.call('b3', 'background'); await vi.advanceTimersByTimeAsync(9_999); expect(f.started).not.toContain('b3');
    await vi.advanceTimersByTimeAsync(1); await flush(); await f.release('b3');
    void f.call('b4', 'background').catch(() => undefined); await flush(); await f.release('b4', limited);
    void f.call('b5', 'background'); await vi.advanceTimersByTimeAsync(5_000); await flush();
    expect(f.started.at(-1)).toBe('b5');
  });

  it.each([{ diagnostic: { http_status: 503 } }, { code: 'temporarily_unavailable' }, { code: 'timeout' }])('pauses background calls after a provider outage: %o', async (outage) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const f = held();
    void f.call('b1', 'background').catch(() => undefined); await flush();
    await f.release('b1', outage);
    void f.call('b2', 'background'); void f.call('i1', 'interactive'); await flush();
    expect(f.started).toEqual(['b1', 'i1']);
    await vi.advanceTimersByTimeAsync(5_000); await flush();
    expect(f.started).toEqual(['b1', 'i1', 'b2']);
  });

  it('pauses once for concurrent 429s, ignores calls admitted before the pause, and doubles on the next episode', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const f = held();
    const limited = { diagnostic: { http_status: 429 } };
    for (const name of ['b1', 'b2', 'b3']) void f.call(name, 'background').catch(() => undefined);
    await flush();
    await f.release('b1', limited); await f.release('b2', limited);
    await f.release('b3'); // admitted before the pause: its success resets nothing
    void f.call('b4', 'background').catch(() => undefined);
    await vi.advanceTimersByTimeAsync(4_999); expect(f.started).not.toContain('b4');
    await vi.advanceTimersByTimeAsync(1); await flush(); await f.release('b4', limited);
    void f.call('b5', 'background');
    await vi.advanceTimersByTimeAsync(9_999); expect(f.started).not.toContain('b5');
    await vi.advanceTimersByTimeAsync(1); await flush(); expect(f.started.at(-1)).toBe('b5');
  });
});
