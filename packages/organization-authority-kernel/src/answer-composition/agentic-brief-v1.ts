import type { AgenticResearchBudgetV1, AgenticResearchGoalV1 } from "./agentic-research-v1.js";

/** The brief never names the person or the scope: the request's access-checked desk binds them. */

/** A citation an earlier request released; it is re-read through the desk before round one. */
export interface AgenticBriefStartingItemV1 {
  readonly citation: unknown;
  readonly selected_label?: string;
  readonly if_unreadable: "fail" | "report" | "skip";
}

export type AgenticBriefGoalV1 =
  | Extract<AgenticResearchGoalV1, { readonly kind: "question" }>
  | { readonly kind: "task"; readonly task: string };

export interface AgenticBriefV1 {
  readonly goal: AgenticBriefGoalV1;
  readonly starting: readonly AgenticBriefStartingItemV1[];
  readonly budget: AgenticResearchBudgetV1;
  readonly options: {
    readonly list?: boolean;
    readonly starting_only?: boolean;
  };
}

export function agenticStartingSlotV1(position: number): string {
  return `{{starting:${position}}}`;
}

const TASK_SLOT = /\{\{starting:(\d+)\}\}/gu;

export function agenticTaskSlotsFitV1(task: string, starting: number): boolean {
  return [...task.matchAll(TASK_SLOT)].every(([, position]) => Number(position) >= 1 && Number(position) <= starting);
}

export function fillAgenticTaskV1(task: string, ids: readonly (string | null)[]): string {
  return task.replace(TASK_SLOT, (slot, position: string) => {
    const value = ids[Number(position) - 1];
    if (value === undefined) throw new Error(`Task slot ${slot} has nothing to fill it`);
    return value ?? "an item that could not be read";
  });
}
