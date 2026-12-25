import { query, type Options, type SDKResultMessage } from '@anthropic-ai/claude-agent-sdk';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { claudeAccountEnvironmentV1, type ClaudeAccountProfileV1 } from './account-profile.js';

interface ClaudeResearchRunV1 {
  readonly prompt: string;
  readonly system: string;
  readonly model: string;
  readonly base_url: string;
  readonly signal: AbortSignal;
  readonly servers: NonNullable<Options['mcpServers']>;
  readonly tools: readonly string[];
  readonly account?: ClaudeAccountProfileV1;
  readonly single_generation?: true;
}

export interface ClaudeResultFailureV1 {
  readonly subtype: string;
  readonly stop_reason: string | null;
}
/** Never lets text from the session through: only a plain SDK word. */
function token(value: unknown, fallback: string): string {
  return typeof value === 'string' && /^[a-z_]{1,64}$/u.test(value) ? value : fallback;
}

export class ClaudeResearchResultErrorV1 extends Error {
  readonly subtype: string;
  readonly stop_reason: string | null;
  constructor(failure: ClaudeResultFailureV1 = { subtype: 'session_failed', stop_reason: null }) {
    super(`Claude research did not complete (${failure.subtype})`);
    this.name = 'ClaudeResearchResultErrorV1';
    this.subtype = failure.subtype;
    this.stop_reason = failure.stop_reason;
  }
}
function resultFailure(result: SDKResultMessage | undefined, subtype?: string): ClaudeResearchResultErrorV1 {
  const stop = (result as { readonly stop_reason?: unknown } | undefined)?.stop_reason;
  return new ClaudeResearchResultErrorV1({
    subtype: subtype ?? (result === undefined ? 'session_failed' : token(result.subtype, 'other')),
    stop_reason: stop === undefined || stop === null ? null : token(stop, 'other'),
  });
}

export async function runClaudeResearchV1(input: ClaudeResearchRunV1, sdkQuery: typeof query = query): Promise<void> {
  await runClaudeSessionV1(input, { type: 'object', additionalProperties: false, required: ['finished'], properties: { finished: { type: 'boolean' } } }, sdkQuery);
}

export async function runClaudeStructuredV1(input: Omit<ClaudeResearchRunV1, 'servers' | 'tools'> & { readonly schema: Record<string, unknown>; readonly max_output_tokens: number }, sdkQuery: typeof query = query): Promise<unknown> {
  const result = await runClaudeSessionV1({ ...input, servers: {}, tools: [] }, input.schema, sdkQuery, input.max_output_tokens);
  if (result.structured_output === undefined) throw resultFailure(result, 'no_structured_output');
  return result.structured_output;
}

async function runClaudeSessionV1(input: ClaudeResearchRunV1, schema: Record<string, unknown>, sdkQuery: typeof query, maxOutputTokens?: number) {
  input.signal.throwIfAborted();
  const cwd = await mkdtemp(join(tmpdir(), 'echo-research-'));
  const abortController = new AbortController();
  const cancel = () => abortController.abort(input.signal.reason);
  input.signal.addEventListener('abort', cancel, { once: true });
  if (input.signal.aborted) cancel();
  // A service run's child gets no provider credential. Every run must pass the loopback admission gate.
  const env: Record<string, string> = {
    HOME: cwd, XDG_CONFIG_HOME: join(cwd, 'config'), XDG_DATA_HOME: join(cwd, 'data'), XDG_STATE_HOME: join(cwd, 'state'),
    CLAUDE_CONFIG_DIR: join(cwd, 'claude'), TMPDIR: cwd, PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, LANG: 'C.UTF-8',
    ANTHROPIC_BASE_URL: input.base_url, ANTHROPIC_AUTH_TOKEN: 'echo-loopback-only', ANTHROPIC_API_KEY: '',
    ANTHROPIC_DEFAULT_SONNET_MODEL: input.model, ANTHROPIC_DEFAULT_OPUS_MODEL: input.model,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: input.model, ANTHROPIC_DEFAULT_FABLE_MODEL: input.model,
    CLAUDE_CODE_SUBAGENT_MODEL: input.model, ANTHROPIC_SMALL_FAST_MODEL: input.model,
    DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_GATEWAY_HINT_HEADERS: '1',
    // Source text and questions are not the operator's input: never read `@path` mentions from the host.
    CLAUDE_CODE_DISABLE_FILE_MENTIONS: '1',
    // Each research retry is admitted separately; extraction's durable attempt permits only one generation.
    CLAUDE_CODE_MAX_RETRIES: input.single_generation ? '0' : '1',
    // Without these the child drops a request that has had no reply for about six minutes, though it may only wait for its turn.
    API_FORCE_IDLE_TIMEOUT: '0', API_TIMEOUT_MS: '2147483647',
    ...(maxOutputTokens === undefined ? {} : { CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(maxOutputTokens) }),
  };
  let session: ReturnType<typeof query> | undefined;
  let child: ChildProcessWithoutNullStreams | undefined, exited: Promise<void> | undefined;
  let result: SDKResultMessage | undefined;
  try {
    if (input.account !== undefined) {
      // Native Claude Code owns sign-in, so drop ECHO's own credential variables.
      Object.assign(env, await claudeAccountEnvironmentV1(input.account, input.signal));
      delete env.ANTHROPIC_AUTH_TOKEN;
      delete env.ANTHROPIC_API_KEY;
      delete env.CLAUDE_CONFIG_DIR;
    }
    session = sdkQuery({ prompt: input.prompt, options: {
      cwd, env, model: input.model, systemPrompt: input.system, abortController,
      ...(input.single_generation ? { maxTurns: 1 } : {}),
      ...(input.account === undefined ? {} : { pathToClaudeCodeExecutable: input.account.executable_path }),
      tools: [], allowedTools: [...input.tools, 'StructuredOutput'], mcpServers: input.servers,
      strictMcpConfig: true, settingSources: [], plugins: [], persistSession: false, permissionMode: 'dontAsk', verbatimPrompts: true,
      outputFormat: { type: 'json_schema', schema },
      // The SDK merges the parent environment; an explicit one keeps host credentials and config out.
      spawnClaudeCodeProcess: options => {
        child = spawn(options.command, options.args, { cwd, env, signal: options.signal, stdio: ['pipe', 'pipe', 'pipe'] });
        // Drain stderr: it can hold source content, which must not reach service logs.
        child.stderr.resume();
        // Abort emits an error before the child has exited, so wait for close, which a failed spawn emits too.
        exited = new Promise(resolve => { child!.once('close', () => resolve()); child!.once('error', () => undefined); });
        return child;
      },
    } });
    try {
      for await (const message of session) if (message.type === 'result') result = message;
    } catch {
      input.signal.throwIfAborted();
      // Never retain the session's error text.
      throw new ClaudeResearchResultErrorV1();
    }
    input.signal.throwIfAborted();
    if (result?.subtype !== 'success' || result.is_error) throw resultFailure(result, result?.subtype === 'success' ? 'error_result' : undefined);
    return result;
  } finally {
    input.signal.removeEventListener('abort', cancel);
    session?.close();
    if (child !== undefined && exited !== undefined) {
      // The SDK's close gives the child a grace period, so bound it.
      const kill = setTimeout(() => child?.kill('SIGKILL'), 5_000);
      try { await exited; } finally { clearTimeout(kill); }
    }
    await rm(cwd, { recursive: true, force: true });
  }
}
