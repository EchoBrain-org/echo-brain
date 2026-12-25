import { expect, it, vi } from 'vitest';
import type { StructuredGenerationInput, StructuredGenerationRequestV1 } from '@echo-brain/organization-authority-kernel/answer-composition/structured-generation-v1';
import { createClaudeAccountStructuredGenerationV1 } from '../src/claude-research/structured-generation.js';
import { ClaudeModelResponseErrorV1, ClaudeModelTransportErrorV1 } from '../src/claude-research/model-transport.js';
import { ClaudeResearchResultErrorV1 } from '../src/claude-research/sdk-client.js';

const model = 'claude-sonnet-5-5';
const account = { home_directory: '/synthetic/owner', executable_path: '/synthetic/claude' };
const input: StructuredGenerationInput = { model, system_prompt: 'Synthetic writer instructions', user_prompt: '{"evidence":"Synthetic E1"}',
  schema: { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'] }, max_output_tokens: 1500, timeout_ms: 20_000 };
const body = JSON.stringify({ model, max_tokens: 1500, system: input.system_prompt, messages: [{ role: 'user', content: input.user_prompt }] });

it('uses native account writing with the original evidence/schema and fresh admission for every request', async () => {
  const requests: StructuredGenerationRequestV1[] = [];
  let admitted = 0, forwarded = 0;
  const port = createClaudeAccountStructuredGenerationV1({ account, model,
    forward: async ({ res }) => { expect(admitted).toBe(++forwarded); res.end('{}'); return { content: [{ type: 'text', text: 'synthetic' }], finish_reason: 'stop' }; },
    run: async request => {
      // The caller's allowance is the model's whole output, thinking included: nothing is added to it.
      expect(request).toMatchObject({ account, schema: input.schema, prompt: input.user_prompt, system: input.system_prompt, max_output_tokens: 1500 });
      for (const path of ['messages', 'messages/count_tokens', 'messages']) {
        const response = await fetch(`${request.base_url}/v1/${path}`, { method: 'POST', body });
        expect(response.status).toBe(200); await response.text();
      }
      return { answer: 'Synthetic E1' };
    },
  });
  await expect(port.generate(input)).rejects.toThrow('per-request admission');
  await expect(port.generate_with_admission!(input, async (request, forward) => {
    admitted++; requests.push(request); return (await forward(new AbortController().signal)).value;
  })).resolves.toEqual({ answer: 'Synthetic E1' });
  expect(requests.map(request => request.operation)).toEqual(['messages', 'count_tokens', 'messages']);
  expect(requests.every(request => /^sha256:[a-f0-9]{64}$/u.test(request.body_sha256))).toBe(true);
  expect(requests[0]!.diagnostic_input).toMatchObject({ model });
  expect(requests[0]!.signal?.aborted).toBe(true);
});

it('refuses an SDK request exceeding the admitted writer allowance', async () => {
  const forward = vi.fn();
  const port = createClaudeAccountStructuredGenerationV1({ account, model, forward,
    run: async request => {
      await fetch(`${request.base_url}/v1/messages`, { method: 'POST', body: body.replace('1500', '5597') }).catch(() => undefined);
      return {};
    },
  });
  await expect(port.generate_with_admission!(input, async (_request, send) => (await send(new AbortController().signal)).value)).rejects.toThrow('output allowance');
  expect(forward).not.toHaveBeenCalled();
});

it.each(['model', 'evidence'] as const)('refuses a native writer that changes its %s before forwarding', async field => {
  const forward = vi.fn();
  const port = createClaudeAccountStructuredGenerationV1({ account, model, forward,
    run: async request => {
      await fetch(`${request.base_url}/v1/messages`, { method: 'POST', body: field === 'model' ? body.replace(model, 'other-model') : body.replace('Synthetic E1', 'different evidence') }).catch(() => undefined);
      return {};
    },
  });
  await expect(port.generate_with_admission!(input, async (_request, send) => (await send(new AbortController().signal)).value)).rejects.toThrow();
  expect(forward).not.toHaveBeenCalled();
});

it('preserves a native provider failure instead of switching to a shared account or hiding its status', async () => {
  const port = createClaudeAccountStructuredGenerationV1({ account, model,
    forward: async ({ res }) => { res.writeHead(429); res.end('{}'); throw new ClaudeModelResponseErrorV1(429); },
    run: async request => {
      expect((await fetch(`${request.base_url}/v1/messages`, { method: 'POST', body })).status).toBe(429);
      throw new ClaudeResearchResultErrorV1();
    },
  });
  await expect(port.generate_with_admission!(input, async (_request, send) => (await send(new AbortController().signal)).value)).rejects.toMatchObject({ diagnostic: { http_status: 429, unbilled: true } });
});

it('never admits the SDK\'s retry of a writer request whose billing is unknown, and reports the original failure', async () => {
  let admissions = 0;
  const port = createClaudeAccountStructuredGenerationV1({ account, model,
    forward: async () => { throw new ClaudeModelTransportErrorV1(); },
    run: async request => {
      expect((await fetch(`${request.base_url}/v1/messages`, { method: 'POST', body })).status).toBe(502);
      expect((await fetch(`${request.base_url}/v1/messages`, { method: 'POST', body })).status).toBe(403);
      throw new ClaudeResearchResultErrorV1();
    },
  });
  await expect(port.generate_with_admission!(input, async (_request, send) => { admissions++; return (await send(new AbortController().signal)).value; }))
    .rejects.toMatchObject({ diagnostic: { failure_class: 'adapter_transport' } });
  expect(admissions).toBe(1);
});

it('cannot succeed without any admitted model request', async () => {
  const port = createClaudeAccountStructuredGenerationV1({ account, model, run: async () => ({ answer: 'not admitted' }) });
  await expect(port.generate_with_admission!(input, vi.fn())).rejects.toThrow('did not use model admission');
});

const waited = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

it.each([['first', 1], ['second', 2]] as const)('writes after its %s request waited for admission longer than the silence period', async (_which, requests) => {
  const port = createClaudeAccountStructuredGenerationV1({ account, model,
    forward: async ({ res }) => { res.end('{}'); return { content: [], finish_reason: 'stop' }; },
    run: async request => {
      for (let sent = 0; sent < requests; sent++) await (await fetch(`${request.base_url}/v1/messages`, { method: 'POST', body, signal: request.signal })).text();
      return { answer: 'Synthetic E1' };
    },
  });
  let asked = 0;
  await expect(port.generate_with_admission!({ ...input, timeout_ms: 100 }, async (request, forward) => {
    if (++asked === requests) await waited(300);
    request.signal!.throwIfAborted();
    return (await forward(request.signal!)).value;
  })).resolves.toEqual({ answer: 'Synthetic E1' });
});

it('reports a session that sends nothing after its first reply as an adapter timeout', async () => {
  const port = createClaudeAccountStructuredGenerationV1({ account, model,
    forward: async ({ res }) => { res.end('{}'); return { content: [], finish_reason: 'stop' }; },
    run: async request => {
      await (await fetch(`${request.base_url}/v1/messages`, { method: 'POST', body, signal: request.signal })).text();
      return new Promise((_resolve, reject) => { request.signal.addEventListener('abort', () => reject(request.signal.reason), { once: true }); });
    },
  });
  await expect(port.generate_with_admission!({ ...input, timeout_ms: 100 }, async (request, forward) => (await forward(request.signal!)).value))
    .rejects.toMatchObject({ diagnostic: { failure_class: 'adapter_timeout', http_status: null } });
}, 10_000);

it.each([['alone', 1], ['while another waits for admission', 2]] as const)('reports a request that was sent and gets nothing as an adapter timeout (%s)', async (_when, requests) => {
  const port = createClaudeAccountStructuredGenerationV1({ account, model,
    forward: ({ signal }) => new Promise((_resolve, reject) => { signal.addEventListener('abort', () => reject(signal.reason), { once: true }); }),
    run: async request => {
      await Promise.allSettled(Array.from({ length: requests }, () => fetch(`${request.base_url}/v1/messages`, { method: 'POST', body, signal: request.signal })));
      throw new ClaudeResearchResultErrorV1();
    },
  });
  let queue: Promise<unknown> = Promise.resolve();
  await expect(port.generate_with_admission!({ ...input, timeout_ms: 100 }, (request, forward) => {
    const next = queue.then(async () => { request.signal!.throwIfAborted(); return (await forward(request.signal!)).value; });
    queue = next.catch(() => undefined);
    return next;
  })).rejects.toMatchObject({ diagnostic: { failure_class: 'adapter_timeout', http_status: null } });
});

it.each(['sequential', 'concurrent'] as const)('fences a second extraction generation before forwarding (%s)', async mode => {
  const forward = vi.fn(async ({ res }) => { res.end('{}'); return {}; });
  const port = createClaudeAccountStructuredGenerationV1({ account, model, max_model_requests: 1, forward,
    run: async request => {
      const send = () => fetch(`${request.base_url}/v1/messages`, { method: 'POST', body }).then(response => response.text()).catch(() => undefined);
      if (mode === 'concurrent') await Promise.all([send(), send()]);
      else { await send(); await send(); }
      return { answer: 'should not succeed' };
    },
  });
  await expect(port.generate_with_admission!(input, async (_request, send) => (await send(new AbortController().signal)).value))
    .rejects.toThrow('single generation');
  expect(forward).toHaveBeenCalledTimes(1);
});

it('does not forward hidden token-count requests for extraction', async () => {
  const forward = vi.fn(async ({ res }) => { res.end('{}'); return {}; });
  const port = createClaudeAccountStructuredGenerationV1({ account, model, max_model_requests: 1, forward,
    run: async request => {
      await fetch(`${request.base_url}/v1/messages/count_tokens`, { method: 'POST', body }).catch(() => undefined);
      return {};
    },
  });
  await expect(port.generate_with_admission!(input, async (_request, send) => (await send(new AbortController().signal)).value))
    .rejects.toThrow('single generation');
  expect(forward).not.toHaveBeenCalled();
});

it('turns a native writer stopped at its output allowance into an unfinished reply the gate repairs, naming the SDK result', async () => {
  const port = createClaudeAccountStructuredGenerationV1({ account, model,
    forward: async ({ res }) => { res.end('{}'); return { content: [], finish_reason: 'length' }; },
    run: async request => {
      await (await fetch(`${request.base_url}/v1/messages`, { method: 'POST', body })).text();
      throw new ClaudeResearchResultErrorV1({ subtype: 'error_max_structured_output_retries', stop_reason: 'max_tokens' });
    },
  });
  await expect(port.generate_with_admission!(input, async (_request, send) => (await send(new AbortController().signal)).value)).rejects.toMatchObject({
    diagnostic: { failure_class: 'adapter_finish', finish_reason: 'length', http_status: 200, sdk_subtype: 'error_max_structured_output_retries', sdk_stop_reason: 'max_tokens' },
  });
});

it('passes model output to the admitting gate per request and to the caller, and honours the gate\'s abort', async () => {
  let callerProgress = 0, gateProgress = 0, seenSignal: AbortSignal | undefined;
  const gateAbort = new AbortController();
  const port = createClaudeAccountStructuredGenerationV1({ account, model,
    forward: async ({ res, alive, signal }) => {
      seenSignal = signal;
      for (let piece = 0; piece < 3; piece += 1) alive?.();
      res.end('{}');
      return { content: [], finish_reason: 'stop' };
    },
    run: async request => { await (await fetch(`${request.base_url}/v1/messages`, { method: 'POST', body })).text(); return { answer: 'x' }; },
  });
  await port.generate_with_admission!({ ...input, on_progress: () => { callerProgress += 1; } },
    async (_request, forward) => (await forward(gateAbort.signal, () => { gateProgress += 1; })).value);
  expect([callerProgress, gateProgress]).toEqual([3, 3]);
  gateAbort.abort();
  expect(seenSignal?.aborted).toBe(true);
});
