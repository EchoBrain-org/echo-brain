import { canonicalSha256, type Sha256Digest } from "@echo-brain/federation-protocol";
import type { PersonAnswerResponseV8 } from "@echo-brain/organization-api";
import type { StructuredGenerationUsageV1 } from "./structured-generation-v1.js";
import { raceAbort, revalidateWithTransientRetryV1, type AgenticAskGenerationObservationV1, type AgenticModelGateStatsV1 } from "./agentic-model-gate-v1.js";
import { observeAgenticLifecycleV1 } from './agentic-diagnostics-v1.js';

/**
 * Every trigger's result leaves a request here, in this order: a final access check, one content-free audit record, a second
 * access check, then hand over. A stopped request writes a terminal witness instead and releases nothing.
 */

export interface AgenticAskAuditEntryV1 {
  readonly kind: "echo-agentic-ask-audit-v1";
  readonly trigger?: string;
  readonly budget?: "background";
  readonly outcome: PersonAnswerResponseV8["outcome"] | "cancelled" | "timed_out";
  readonly receipt_digests: readonly Sha256Digest[];
  readonly rounds: number;
  readonly model_calls: number;
  readonly repairs: number;
  readonly fallbacks: number;
  readonly citation_count: number;
  readonly checked_at: string | null;
  /** Hashes bind terminal output without retaining question, evidence, or prose. */
  readonly prompt_sha256: Sha256Digest | null;
  readonly answer_sha256: Sha256Digest | null;
  readonly response_sha256: Sha256Digest | null;
  /** Provider metadata only. It deliberately carries no prompt, output, or evidence. */
  readonly generations: readonly AgenticAskGenerationObservationV1[];
  readonly generation_usage: { readonly input_tokens: number | null; readonly output_tokens: number | null; readonly total_tokens: number | null };
  readonly finish_reason_counts: Readonly<Record<string, number>>;
  /**
   * Present exactly when the request streamed progress, on a witness too: `canonicalSha256` of each named item's citation, in
   * naming order. Commitments only, never labels.
   */
  readonly named_citation_digests?: readonly Sha256Digest[];
}

export interface AgenticAskAuditPortV1 {
  append(entry: AgenticAskAuditEntryV1): Promise<unknown> | unknown;
}

export interface AgenticAuditContextV1 {
  readonly audit: AgenticAskAuditPortV1;
  readonly generation_adapter_id: string;
  /** Read when the record is written, after the final check. */
  readonly gate_stats: () => AgenticModelGateStatsV1;
  readonly trigger?: string;
  readonly background: boolean;
  readonly receipts: readonly Sha256Digest[];
  readonly rounds: number;
  readonly fallbacks: number;
  readonly named_citation_digests?: readonly Sha256Digest[];
}

export interface ReleaseAgenticResultV1Options<R> extends AgenticAuditContextV1 {
  readonly desk: { revalidate(input: { readonly signal: AbortSignal }): Promise<{ readonly checked_at: string }> };
  readonly outcome: PersonAnswerResponseV8["outcome"];
  readonly citation_count: number;
  readonly result: R;
  readonly answer_sha256: Sha256Digest;
  readonly signal: AbortSignal;
  readonly assert_live: () => void;
  readonly on_checked: (checked_at: string) => void;
  /** The audit record is durable; the request must not write a terminal witness after this. */
  readonly on_audited: () => void;
  /**
   * Runs once every check has passed, so a cancelled, refused or failed request saves nothing. What it throws fails the
   * request.
   */
  readonly on_released?: () => void;
}

function auditEntry(context: AgenticAuditContextV1, outcome: AgenticAskAuditEntryV1["outcome"], citations: number, checkedAt: string | null, released: { readonly answer_sha256: Sha256Digest; readonly result: unknown } | null): AgenticAskAuditEntryV1 {
  const { calls, repairs, generations, invocation_digests: invocationDigests } = context.gate_stats();
  const aggregate = (field: keyof StructuredGenerationUsageV1): number | null => {
    const values = generations.map(entry => entry.usage?.[field]);
    return values.length === 0 || values.some(value => typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) ? null : values.reduce<number>((total, value) => total + value!, 0);
  };
  const finishReasonCounts: Record<string, number> = {};
  for (const generation of generations) if (generation.finish_reason !== null) finishReasonCounts[generation.finish_reason] = (finishReasonCounts[generation.finish_reason] ?? 0) + 1;
  return Object.freeze({
    kind: "echo-agentic-ask-audit-v1", ...(context.trigger === undefined ? {} : { trigger: context.trigger }),
    ...(context.background ? { budget: "background" as const } : {}),
    outcome, receipt_digests: Object.freeze([...context.receipts]), rounds: context.rounds, model_calls: calls, repairs, fallbacks: context.fallbacks, citation_count: citations, checked_at: checkedAt,
    prompt_sha256: outcome === "cancelled" || outcome === "timed_out" ? null : canonicalSha256({ generation: context.generation_adapter_id, invocations: invocationDigests }),
    answer_sha256: released?.answer_sha256 ?? null,
    response_sha256: released === null ? null : canonicalSha256(released.result),
    generations: Object.freeze([...generations]),
    generation_usage: Object.freeze({ input_tokens: aggregate("input_tokens"), output_tokens: aggregate("output_tokens"), total_tokens: aggregate("total_tokens") }),
    finish_reason_counts: Object.freeze(finishReasonCounts),
    ...(context.named_citation_digests === undefined ? {} : { named_citation_digests: Object.freeze([...context.named_citation_digests]) }),
  });
}

export async function releaseAgenticResultV1<R>(options: ReleaseAgenticResultV1Options<R>): Promise<R> {
  return observeAgenticLifecycleV1('release', 'research_release', { outcome: options.outcome }, async () => {
  const { desk, signal, assert_live: assertLive } = options;
  assertLive();
  const fenced = await revalidateWithTransientRetryV1(() => observeAgenticLifecycleV1('revalidation', 'research_revalidation', { purpose: 'before_audit' },
    () => raceAbort(signal, desk.revalidate({ signal })), value => ({ checked_at: value.checked_at })), { signal, assert_live: assertLive });
  options.on_checked(fenced.checked_at);
  await observeAgenticLifecycleV1('audit', 'research_audit', { outcome: options.outcome },
    async () => { await options.audit.append(auditEntry(options, options.outcome, options.citation_count, fenced.checked_at, options)); });
  options.on_audited();
  // A disconnect or a membership change during the durable append still suppresses release.
  assertLive();
  const released = await revalidateWithTransientRetryV1(() => observeAgenticLifecycleV1('revalidation', 'research_revalidation', { purpose: 'after_audit' },
    () => raceAbort(signal, desk.revalidate({ signal })), value => ({ checked_at: value.checked_at })), { signal, assert_live: assertLive });
  options.on_checked(released.checked_at);
  // An abort that races the terminal audit still suppresses publication.
  assertLive();
  options.on_released?.();
  return options.result;
  }, result => ({ outcome: options.outcome, result }));
}

export async function auditAgenticTerminalV1(kind: "timed_out" | "cancelled", context: AgenticAuditContextV1 & { readonly checked_at: string | null }): Promise<void> {
  await observeAgenticLifecycleV1('audit', 'research_audit', { outcome: kind },
    async () => { await context.audit.append(auditEntry(context, kind, 0, context.checked_at, null)); });
}
