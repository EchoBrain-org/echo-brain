import type { PersonAnswerPreviousV1, PersonAnswerResearchSubjectV1, PersonAnswerResponseV8, PersonAnswerThreadV1, PersonAskProgressStepEventV3, PersonAskReceiptV3 } from "@echo-brain/organization-api";
import type { AgenticFollowUpCarryV1 } from "./agentic-follow-up-resolver-v1.js";

/**
 * Built from what the run ran, never from model output and never from the diagnostics observer, whose events carry full
 * prompts. A sink can never change research: what it throws is ignored, and it is not called once the run has settled,
 * cancelled, stalled or failed.
 */
export type AgenticAskProgressSinkV3 = (event: PersonAskProgressStepEventV3) => void;

/**
 * One streamed request across its attempts. An item an earlier attempt named is not named again, and each attempt audits
 * only what it named itself. Only the released attempt's receipt is sent.
 */
export interface AgenticAskProgressRequestV1 {
  /** By the citation's canonical JSON. */
  readonly named: Set<string>;
  /** Milliseconds since the request started, not the attempt. */
  elapsed(): number;
}

export interface AgenticAskProgressInputV3 {
  readonly question: string;
  readonly signal?: AbortSignal;
  readonly on_progress: AgenticAskProgressSinkV3;
  /** The request this run is an attempt of; without it, the run is the whole request. */
  readonly request?: AgenticAskProgressRequestV1;
  readonly previous?: PersonAnswerPreviousV1;
  /** Context for placing the question, never evidence. */
  readonly threads?: readonly PersonAnswerThreadV1[];
  readonly labels?: true;
  readonly research_clarification?: true;
  readonly research_subjects?: readonly PersonAnswerResearchSubjectV1[];
  readonly follow_up?: AgenticFollowUpCarryV1;
}

export interface AgenticAskAnswerWithReceiptV3 {
  readonly response: PersonAnswerResponseV8;
  readonly receipt: PersonAskReceiptV3;
}
