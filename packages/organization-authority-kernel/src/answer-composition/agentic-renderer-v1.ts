import type { Sha256Digest } from "@echo-brain/federation-protocol";
import type { PersonAnswerResponseV8 } from "@echo-brain/organization-api";
import { AgenticAskOutputErrorV1 } from "./agentic-ask-v1-model-protocol.js";
import type { AgenticEvidenceBundleV1 } from "./agentic-evidence-bundle-v1.js";
import { isAbort, type AgenticModelCallV1, type AgenticModelGateV1 } from "./agentic-model-gate-v1.js";
import type { StructuredGenerationJsonSchema } from "./structured-generation-v1.js";

/**
 * A renderer never reads anything new: no desk, no search, no open, only the bundle, and it cites only bundle items. When
 * the model fails it still ends with an honest result that needs no model.
 */
export interface AgenticRenderInputV1<In> {
  readonly bundle: AgenticEvidenceBundleV1;
  readonly trigger_input: In;
  readonly gate: AgenticModelGateV1;
  /**
   * Bytes a user prompt may fill beside `system_prompt` and the reply (the model's own maximum output) in the model's
   * context window.
   */
  readonly prompt_budget: (system_prompt: string) => number;
  readonly signal: AbortSignal;
  /** Called once, before any model call, with the short ids the renderer chose to show the model. */
  readonly on_context?: (selected: readonly string[]) => void;
}

export interface AgenticRenderOutputV1<Out> {
  readonly result: Out;
  /** In citation order. */
  readonly cited: readonly string[];
  /** Only a follow-up's resolver asks which one (ADR-0047): no renderer does. */
  readonly outcome: Exclude<PersonAnswerResponseV8["outcome"], "clarify">;
  readonly fallbacks: number;
  readonly answer_sha256: Sha256Digest;
}

export interface AgenticRendererV1<In, Out> {
  render(input: AgenticRenderInputV1<In>): Promise<AgenticRenderOutputV1<Out>>;
}

/** Null when the gate has stopped; `value` is null when the replies stayed unusable. A cancel or a stall still throws. */
export async function callRendererModelV1<T>(input: AgenticRenderInputV1<unknown>, call: AgenticModelCallV1, system: string, user: unknown, schema: StructuredGenerationJsonSchema, parse: (value: unknown) => T): Promise<{ readonly value: T | null } | null> {
  const stats = input.gate.stats();
  if (stats.stopped) return null;
  try { return { value: await input.gate.withRepair(call, system, user, schema, parse) }; }
  catch (error) {
    if (isAbort(error, input.signal) || !(error instanceof AgenticAskOutputErrorV1)) throw error;
    return { value: null };
  }
}
