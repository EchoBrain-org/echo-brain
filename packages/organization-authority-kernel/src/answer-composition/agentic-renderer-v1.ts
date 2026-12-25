import type { Sha256Digest } from "@echo-brain/federation-protocol";
import type { PersonAnswerResponseV8 } from "@echo-brain/organization-api";
import { AgenticAskOutputErrorV1 } from "./agentic-ask-v1-model-protocol.js";
import type { AgenticEvidenceBundleV1 } from "./agentic-evidence-bundle-v1.js";
import { isAbort, type AgenticModelCallV1, type AgenticModelGateV1 } from "./agentic-model-gate-v1.js";
import type { StructuredGenerationJsonSchema } from "./structured-generation-v1.js";

/** A renderer reads and cites only the bundle, and still returns a result when the model fails. */
export interface AgenticRenderInputV1<In> {
  readonly bundle: AgenticEvidenceBundleV1;
  readonly trigger_input: In;
  readonly gate: AgenticModelGateV1;
  /** Bytes a user prompt may fill beside the system prompt and the reply in the model's context window. */
  readonly prompt_budget: (system_prompt: string) => number;
  readonly signal: AbortSignal;
  /** Call once, before any model call. */
  readonly on_context?: (selected: readonly string[]) => void;
}

export interface AgenticRenderOutputV1<Out> {
  readonly result: Out;
  readonly cited: readonly string[];
  readonly outcome: Exclude<PersonAnswerResponseV8["outcome"], "clarify">;
  readonly fallbacks: number;
  readonly answer_sha256: Sha256Digest;
}

export interface AgenticRendererV1<In, Out> {
  render(input: AgenticRenderInputV1<In>): Promise<AgenticRenderOutputV1<Out>>;
}

export async function callRendererModelV1<T>(input: AgenticRenderInputV1<unknown>, call: AgenticModelCallV1, system: string, user: unknown, schema: StructuredGenerationJsonSchema, parse: (value: unknown) => T): Promise<{ readonly value: T | null } | null> {
  const stats = input.gate.stats();
  if (stats.stopped) return null;
  try { return { value: await input.gate.withRepair(call, system, user, schema, parse) }; }
  catch (error) {
    if (isAbort(error, input.signal) || !(error instanceof AgenticAskOutputErrorV1)) throw error;
    return { value: null };
  }
}
