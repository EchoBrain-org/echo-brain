import type { StructuredGenerationPort } from "../answer-composition/structured-generation-v1.js";
import type { AgenticResearchDriverV1 } from "../answer-composition/agentic-research-driver-v1.js";

/** Non-secret: it must never hold an adapter credential. */
export interface AnswerCompositionGenerationProfileV1 {
  readonly generation_adapter_id: string;
  readonly planner_model: string;
  readonly answer_model: string;
  /** The longest silence in one model call, not its total time: each streamed piece of the reply restarts it. */
  readonly timeout_ms: number;
  /** The model's own context window. */
  readonly context_tokens: number;
  /** The model's own maximum output, reasoning included. */
  readonly max_output_tokens: number;
}

export interface AnswerCompositionGenerationBindingV1 {
  readonly structured_output: StructuredGenerationPort;
  readonly generation: AnswerCompositionGenerationProfileV1;
  readonly research_driver?: AgenticResearchDriverV1;
}

/** Nothing may reach the provider before `load()`. */
export interface AnswerCompositionGenerationBundleV1 {
  load(): AnswerCompositionGenerationBindingV1;
}
