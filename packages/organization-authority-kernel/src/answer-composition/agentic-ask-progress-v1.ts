import type { PersonAnswerPreviousV1, PersonAnswerResearchSubjectV1, PersonAnswerResponseV8, PersonAnswerThreadV1, PersonAskProgressStepEventV3, PersonAskReceiptV3 } from "@echo-brain/organization-api";
import type { AgenticFollowUpCarryV1 } from "./agentic-follow-up-resolver-v1.js";

/** Privacy: never fed from the diagnostics observer, whose events carry full prompts. */
export type AgenticAskProgressSinkV3 = (event: PersonAskProgressStepEventV3) => void;

/** Shared by every attempt of one streamed request, so no attempt names an item twice. */
export interface AgenticAskProgressRequestV1 {
  readonly named: Set<string>;
  /** Milliseconds since the request started, not the attempt. */
  elapsed(): number;
}

export interface AgenticAskProgressInputV3 {
  readonly question: string;
  readonly signal?: AbortSignal;
  readonly on_progress: AgenticAskProgressSinkV3;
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
