import type { AgenticListEvidenceV1 } from "./agentic-list-evidence-v1.js";
import type { AskFollowUpDraftV1 } from "./ask-follow-ups-v1.js";


/** Who waits on a run: a person in the app (`live`) or nobody (`background`). The audit records it; it sets no limit. */
export interface AgenticResearchBudgetV1 {
  readonly profile: "live" | "background";
}

export const AGENTIC_RESEARCH_LIVE_BUDGET_V1: AgenticResearchBudgetV1 = Object.freeze({ profile: "live" });

export const AGENTIC_RESEARCH_BACKGROUND_BUDGET_V1: AgenticResearchBudgetV1 = Object.freeze({ profile: "background" });

export const AGENTIC_RESEARCH_BUDGETS_V1: Readonly<Record<"live" | "background", AgenticResearchBudgetV1>> = Object.freeze({
  live: AGENTIC_RESEARCH_LIVE_BUDGET_V1, background: AGENTIC_RESEARCH_BACKGROUND_BUDGET_V1,
});

export type AgenticResearchGoalV1 =
  | { readonly kind: "question"; readonly question: string }
  | { readonly kind: "task"; readonly task: string };

/** `stalled`: a research model call sent nothing for its silence period, twice. */
export type AgenticResearchStopReasonV1 = "finished" | "empty_catalog" | "no_progress" | "stalled" | "unusable_step";

/**
 * `which_items`: which items exist, answered by a list. `which_say`: which members of a list say something. `content`:
 * anything else, answered by text read in full.
 */
export const AGENTIC_RESEARCH_NEED_KINDS_V1 = Object.freeze(["which_items", "which_say", "content"] as const);
export type AgenticResearchNeedKindV1 = (typeof AGENTIC_RESEARCH_NEED_KINDS_V1)[number];

/**
 * A found which_items need records its list ids and every requested member id; with list ids alone the whole list is its
 * fallback when the writer selects none. A need without `kind` is content.
 */
export interface AgenticResearchNeedV1 { readonly need: string; readonly kind?: AgenticResearchNeedKindV1; readonly status: "open" | "found" | "not_found"; readonly evidence: readonly string[] }
export interface AgenticResearchPartV1 { readonly part: number; readonly question: string; readonly notes: string; readonly needs: readonly AgenticResearchNeedV1[] }

/** One released item as the eval sees it: no desk id, open ref or receipt. */
export interface AgenticResearchItemV1 {
  readonly id: string;
  readonly source: string;
  readonly kind: string;
  readonly title: string;
  readonly citation: unknown;
  readonly date?: string;
  readonly date_kind?: string;
  readonly attributes?: Readonly<Record<string, string>>;
  readonly text?: string;
  readonly read_in_full: boolean;
  readonly opened: boolean;
  readonly preloaded: boolean;
  readonly cited_by_plan: boolean;
}

export interface AgenticResearchActionV1 {
  readonly tool: string;
  readonly args: Readonly<Record<string, string>>;
  readonly result: {
    readonly items: readonly string[];
    readonly opened: readonly string[];
    /** Ask only: the item an open resolved to, whatever form the model gave its id. */
    readonly id?: string;
    readonly note?: string;
    readonly error?: string;
    readonly truncated?: boolean;
    /** Ask only: a truncated open left the opened item's own text whole. Absent, `truncated` covers the item. */
    readonly anchor_truncated?: false;
    readonly more?: boolean;
    readonly notice?: boolean;
    readonly filters?: Readonly<Record<string, unknown>>;
    readonly supports?: Readonly<Record<string, unknown>>;
    readonly unchecked?: Readonly<Record<string, unknown>>;
  };
}

export interface AgenticResearchRoundV1 {
  readonly round: number;
  readonly elapsed_ms: number;
  readonly plan: readonly AgenticResearchPartV1[];
  readonly actions: readonly AgenticResearchActionV1[];
  readonly rejected: readonly string[];
}

/** Every item in it was already released to the person running the trigger. */
export interface AgenticResearchResultV1 {
  readonly schema_version: 1;
  readonly kind: "echo-agentic-research-result-v1";
  readonly trigger: string;
  readonly goal: AgenticResearchGoalV1;
  readonly budget: AgenticResearchBudgetV1;
  readonly plan: readonly AgenticResearchPartV1[];
  readonly items: readonly AgenticResearchItemV1[];
  /** Ask only. */
  readonly lists?: readonly AgenticListEvidenceV1[];
  readonly unreadable_starting?: readonly unknown[];
  readonly rounds: readonly AgenticResearchRoundV1[];
  readonly coverage: {
    readonly reads: readonly { readonly tool: string; readonly source: string; readonly returned_items: number; readonly truncated: boolean; readonly notice: boolean; readonly unavailable: boolean }[];
    readonly inventories: readonly Readonly<Record<string, unknown>>[];
    readonly notices: readonly string[];
  };
  readonly stop: {
    readonly reason: AgenticResearchStopReasonV1;
    readonly completed: boolean;
    readonly unsupported_action?: true;
    /** Ask only: the person asked for a task to be handed to someone or tracked. */
    readonly follow_up_requested?: true;
  };
  readonly cost: {
    readonly rounds: number;
    readonly model_calls: number;
    readonly repairs: number;
    readonly fallbacks: number;
    readonly input_tokens: number | null;
    readonly output_tokens: number | null;
    readonly total_tokens: number | null;
    readonly model_ms: number;
    readonly desk_ms: number;
    readonly elapsed_ms: number;
  };
}

export interface AgenticAskWithResearchV1<R> {
  readonly response: R;
  readonly research: AgenticResearchResultV1;
  readonly writer_evidence: readonly string[];
  readonly follow_ups?: readonly AskFollowUpDraftV1[];
}
