import type { AgenticResearchBudgetV1, AgenticResearchGoalV1 } from "./agentic-research-v1.js";

/**
 * What every trigger hands the research loop, which never learns which one wrote it. The person and the scope are not in it:
 * the request's access-checked desk binds them.
 */

/** One starting item: a citation released by an earlier request, re-read fresh through the desk before round one. */
export interface AgenticBriefStartingItemV1 {
  readonly citation: unknown;
  /** An Ask choice must still name this exact item and phrase before it can qualify the research goal. */
  readonly selected_label?: string;
  /**
   * `fail` stops the run when the item cannot be read; `report` lists it and research goes on. `skip`, for a question's items
   * only, is `report`, and an item its tool cannot read for now is left out as if never named.
   */
  readonly if_unreadable: "fail" | "report" | "skip";
}

export type AgenticBriefGoalV1 =
  | Extract<AgenticResearchGoalV1, { readonly kind: "question" }>
  | { readonly kind: "task"; readonly task: string };

export interface AgenticBriefV1 {
  readonly goal: AgenticBriefGoalV1;
  readonly starting: readonly AgenticBriefStartingItemV1[];
  /** Recorded in the audit; it sets no limit. */
  readonly budget: AgenticResearchBudgetV1;
  readonly options: {
    /** False: research has only search and open. Only a task can run without list. */
    readonly list?: boolean;
    readonly starting_only?: boolean;
  };
}

export function agenticStartingSlotV1(position: number): string {
  return `{{starting:${position}}}`;
}

const TASK_SLOT = /\{\{starting:(\d+)\}\}/gu;

/** Every slot in the task has something to fill it: positions 1 to the brief's starting items. */
export function agenticTaskSlotsFitV1(task: string, starting: number): boolean {
  return [...task.matchAll(TASK_SLOT)].every(([, position]) => Number(position) >= 1 && Number(position) <= starting);
}

/** A slot with nothing to fill it is a definition bug: the runner refuses it first, and this stops one that gets through. */
export function fillAgenticTaskV1(task: string, ids: readonly (string | null)[]): string {
  return task.replace(TASK_SLOT, (slot, position: string) => {
    const value = ids[Number(position) - 1];
    if (value === undefined) throw new Error(`Task slot ${slot} has nothing to fill it`);
    return value ?? "an item that could not be read";
  });
}
