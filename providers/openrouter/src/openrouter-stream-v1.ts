import { annotateCoreRuntimeV1 } from '@echo-brain/organization-authority-kernel/shared/core-runtime-observation-v1';

// Never re-send a request on a redirect: the first endpoint may already have run and billed it.
// Keep-alive comments and control fields are not progress; the bytes of an event still arriving are.

export type OpenRouterReplyV1 =
  | { readonly streamed: true; readonly payload: Record<string, unknown>; readonly bytes: number }
  | { readonly streamed: false; readonly text: string; readonly bytes: number };

/** `unsent`: no connection was made, so the request cannot have been billed. `cut`: the model may have run. */
export class OpenRouterCallFailureV1 extends Error {
  constructor(
    readonly kind: 'timeout' | 'cancelled' | 'transport' | 'redirect' | 'too_large' | 'not_json' | 'cut',
    readonly response?: Response,
    readonly unsent = false,
  ) {
    super(`OpenRouter call failed (${kind})`);
    this.name = 'OpenRouterCallFailureV1';
  }
}

const CONNECT_FAILURE_CODES: ReadonlySet<string> = new Set([
  'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT',
  'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'ERR_TLS_CERT_ALTNAME_INVALID',
]);

function connectFailure(error: unknown): boolean {
  for (let cause: unknown = error, depth = 0; cause instanceof Error && depth < 4; cause = cause.cause, depth += 1) {
    const code = (cause as { readonly code?: unknown }).code;
    if (typeof code === 'string' && CONNECT_FAILURE_CODES.has(code)) return true;
  }
  return false;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** Every retained byte is charged against `capacity`; reasoning is discarded as read. */
class OpenRouterStreamAssemblerV1 {
  private kept = 0;
  private readonly fieldBytes = new Map<string, number>();
  private readonly root: Record<string, unknown> = {};
  private content = '';
  private refusal = '';
  private readonly calls: Array<{ id?: unknown; type?: unknown; name: string; arguments: string }> = [];
  private finishReason: unknown;
  private choiceError: unknown;

  constructor(private readonly capacity: number) {}

  private charge(bytes: number): void {
    this.kept += bytes;
    if (this.kept > this.capacity) throw new OpenRouterCallFailureV1('too_large');
  }

  private keep(value: string): string {
    this.charge(Buffer.byteLength(value));
    return value;
  }

  line(line: string): boolean {
    if (!line.startsWith('data:')) return false;
    const data = line.slice('data:'.length).trim();
    if (data === '' || data === '[DONE]') return false;
    const event = record(JSON.parse(data) as unknown);
    if (event === undefined) return false;
    for (const [key, value] of Object.entries(event)) {
      if (key === 'choices' || value === undefined || value === null) continue;
      const size = Buffer.byteLength(key) + Buffer.byteLength(JSON.stringify(value));
      this.charge(size - (this.fieldBytes.get(key) ?? 0));
      this.fieldBytes.set(key, size);
      this.root[key] = value;
    }
    const choice = Array.isArray(event['choices']) ? event['choices'].map(record).find(value => value !== undefined) : undefined;
    if (choice === undefined) return false;
    const delta = record(choice['delta']) ?? {};
    let produced = false;
    if (text(delta['content']) !== '') { this.content += this.keep(text(delta['content'])); produced = true; }
    if (text(delta['refusal']) !== '') { this.refusal += this.keep(text(delta['refusal'])); produced = true; }
    if (text(delta['reasoning']) !== '' || (Array.isArray(delta['reasoning_details']) && delta['reasoning_details'].length > 0)) produced = true;
    for (const raw of Array.isArray(delta['tool_calls']) ? delta['tool_calls'] : []) {
      const call = record(raw);
      if (call === undefined) continue;
      const index = call['index'] ?? this.calls.length;
      // OpenRouter numbers calls 0, 1, 2... as they start, so any other index is a malformed event.
      if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0 || index > this.calls.length) throw new SyntaxError('OpenRouter tool call index is out of sequence');
      const kept = this.calls[index] ??= { name: '', arguments: '' };
      if (kept.id === undefined && call['id'] !== undefined && call['id'] !== null) { this.keep(JSON.stringify(call['id'])); kept.id = call['id']; }
      if (kept.type === undefined && call['type'] !== undefined && call['type'] !== null) { this.keep(JSON.stringify(call['type'])); kept.type = call['type']; }
      const fn = record(call['function']);
      if (text(fn?.['name']) !== '') { kept.name += this.keep(text(fn?.['name'])); produced = true; }
      if (text(fn?.['arguments']) !== '') { kept.arguments += this.keep(text(fn?.['arguments'])); produced = true; }
    }
    if (choice['finish_reason'] !== undefined && choice['finish_reason'] !== null) { this.keep(JSON.stringify(choice['finish_reason'])); this.finishReason = choice['finish_reason']; produced = true; }
    if (choice['error'] !== undefined && choice['error'] !== null) { this.keep(JSON.stringify(choice['error'])); this.choiceError = choice['error']; produced = true; }
    return produced;
  }

  payload(): Record<string, unknown> {
    const toolCalls = this.calls.map(call => ({ ...(call.id === undefined ? {} : { id: call.id }), type: call.type ?? 'function',
      function: { name: call.name, arguments: call.arguments } }));
    const message = { content: this.content, ...(this.refusal === '' ? {} : { refusal: this.refusal }), ...(toolCalls.length === 0 ? {} : { tool_calls: toolCalls }) };
    return { ...this.root, choices: [{ message, ...(this.finishReason === undefined ? {} : { finish_reason: this.finishReason }),
      ...(this.choiceError === undefined ? {} : { error: this.choiceError }) }] };
  }
}

function assertOpenRouterChatCompletionsControlsV1(url: string, init: RequestInit): void {
  if ((init.method ?? 'GET').toUpperCase() !== 'POST') return;
  let pathname: string;
  try { pathname = new URL(url).pathname.replace(/\/+$/u, ''); } catch { return; }
  if (!pathname.endsWith('/chat/completions')) return;
  let parsed: Record<string, unknown> | undefined;
  if (typeof init.body === 'string') {
    try { parsed = record(JSON.parse(init.body) as unknown); } catch { parsed = undefined; }
  }
  const provider = record(parsed?.['provider']);
  if (provider?.['data_collection'] !== 'deny' || provider?.['require_parameters'] !== true) {
    throw new Error('OpenRouter /chat/completions requests must set provider.data_collection="deny" and provider.require_parameters=true');
  }
}

export async function callOpenRouterV1(input: {
  readonly fetch: typeof fetch;
  readonly url: string;
  readonly init: RequestInit;
  readonly signal?: AbortSignal;
  readonly silence_ms: number;
  /** 0 for a lookup that generates nothing. */
  readonly max_output_tokens: number;
  readonly on_progress?: () => void;
}): Promise<{ readonly response: Response; readonly reply: OpenRouterReplyV1 }> {
  assertOpenRouterChatCompletionsControlsV1(input.url, input.init);
  // No output token decodes to more than 4 KiB, and 256 more such allowances hold the framing kept beside the output.
  const capacity = (Math.max(0, input.max_output_tokens) + 256) * 4096;
  // Held before it is decoded: a JSON escape takes up to six wire bytes per decoded byte (`\u0041` for `A`).
  const lineCapacity = capacity * 6;
  const silence = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastOutput = Date.now();
  let lastPiece = 0;
  let partial = false;
  const stalled = (): void => silence.abort(new DOMException('OpenRouter sent nothing for the silence period', 'TimeoutError'));
  const watch = (): void => {
    clearTimeout(timer);
    const left = Math.max(lastOutput, partial ? lastPiece : 0) + input.silence_ms - Date.now();
    // End at once when overdue: a later line's first bytes must not hold a period that has already run out.
    if (left <= 0) stalled(); else timer = setTimeout(stalled, left);
  };
  let response: Response | undefined;
  const failure = (error: unknown): OpenRouterCallFailureV1 => {
    if (error instanceof OpenRouterCallFailureV1) return new OpenRouterCallFailureV1(error.kind, response, error.unsent);
    if (silence.signal.aborted) return new OpenRouterCallFailureV1('timeout', response);
    if (input.signal?.aborted === true) return new OpenRouterCallFailureV1('cancelled', response);
    if (error instanceof Error && error.name === 'TimeoutError') return new OpenRouterCallFailureV1('timeout', response);
    if (error instanceof SyntaxError) return new OpenRouterCallFailureV1('not_json', response);
    return new OpenRouterCallFailureV1('transport', response, response === undefined && connectFailure(error));
  };
  watch();
  try {
    response = await input.fetch(input.url, { ...input.init, redirect: 'error',
      signal: input.signal === undefined ? silence.signal : AbortSignal.any([silence.signal, input.signal]) });
    annotateCoreRuntimeV1({ counts: { http_status: response.status } });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => undefined);
      throw new OpenRouterCallFailureV1('redirect', response);
    }
    const streamed = (response.headers.get('content-type') ?? '').includes('text/event-stream');
    const assembler = new OpenRouterStreamAssemblerV1(capacity);
    const decoder = new TextDecoder();
    let bytes = 0;
    // The line being read, or the whole body when not streamed.
    let line = '';
    let comment = false;
    const hold = (more: string): void => {
      if (comment) return;
      if (streamed && line === '' && more.startsWith(':')) { comment = true; return; }
      line += more;
      if (line.length > lineCapacity) throw new OpenRouterCallFailureV1('too_large', response);
    };
    const take = (piece: string): void => {
      if (piece === '') return;
      if (!streamed) {
        hold(piece);
        lastOutput = Date.now();
        input.on_progress?.();
        return;
      }
      let produced = false;
      let rest = piece;
      for (let end = rest.indexOf('\n'); end !== -1; end = rest.indexOf('\n')) {
        hold(rest.slice(0, end));
        rest = rest.slice(end + 1);
        if (!comment && assembler.line(line.replace(/\r$/u, ''))) { produced = true; lastOutput = Date.now(); }
        // A line that ended with no model output gives back any hold its bytes had.
        else if (Date.now() - lastOutput >= input.silence_ms) { stalled(); throw silence.signal.reason; }
        line = ''; comment = false;
      }
      hold(rest);
      partial = line.startsWith('data:');
      const arriving = partial && rest !== '';
      if (arriving) lastPiece = Date.now();
      if (produced || arriving) input.on_progress?.();
    };
    if (response.body !== null) {
      const reader = response.body.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          bytes += value.byteLength;
          take(decoder.decode(value, { stream: true }));
          watch();
          silence.signal.throwIfAborted();
        }
      } catch (error) {
        await reader.cancel().catch(() => undefined);
        throw error;
      }
    }
    take(decoder.decode());
    if (!streamed) return { response, reply: { streamed: false, text: line, bytes } };
    if (line !== '') {
      // An unfinished last event that does not parse was cut in transit, not malformed.
      try { assembler.line(line.replace(/\r$/u, '')); }
      catch (error) { throw error instanceof SyntaxError ? new OpenRouterCallFailureV1('cut', response) : error; }
    }
    return { response, reply: { streamed: true, payload: assembler.payload(), bytes } };
  } catch (error) {
    throw failure(error);
  } finally {
    clearTimeout(timer);
  }
}
