import type { PersonAnswerPreviousV1, PersonAnswerResearchSubjectV1, PersonAnswerResponseV8, PersonAnswerThreadV1, PersonAskProgressStepEventV3, PersonAskReceiptV3 } from "@echo-brain/organization-api";
import type { AgenticFollowUpCarryV1 } from "./agentic-follow-up-resolver-v1.js";

/** Privacy: never fed from the diagnostics observer, whose events carry full prompts. */
export type AgenticAskProgressSinkV3 = (event: PersonAskProgressStepEventV3) => void;

export interface AgenticAskProgressInputV3 {
  readonly question: string;
  readonly signal?: AbortSignal;
  readonly on_progress: AgenticAskProgressSinkV3;
  /** Shared by every attempt of one streamed request, so no attempt names an item twice. */
  readonly named?: Set<string>;
  readonly previous?: PersonAnswerPreviousV1;
  /** Context for placing the question, never evidence. */
  readonly threads?: readonly PersonAnswerThreadV1[];
  readonly research_clarification?: true;
  readonly research_subjects?: readonly PersonAnswerResearchSubjectV1[];
  readonly follow_up?: AgenticFollowUpCarryV1;
}

export interface AgenticAskAnswerWithReceiptV3 {
  readonly response: PersonAnswerResponseV8;
  readonly receipt: PersonAskReceiptV3;
}
