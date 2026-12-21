import type { AgenticResearchBudgetV1, AgenticResearchGoalV1 } from "./agentic-research-v1.js";

/**
 * The brief (research trigger contract v1, section 1): what every trigger
 * hands the research loop. A trigger definition writes it from its event; the
 * loop never learns which trigger wrote it. The person and the scope are not
 * in it: the request's access-checked desk binds them.
 */

/** One starting item: a citation released by an earlier request, re-read fresh through the desk before round one. */
export interface AgenticBriefStartingItemV1 {
  readonly citation: unknown;
  /** An Ask choice must still name this exact item and phrase before it can qualify the research goal. */
  readonly selected_label?: string;
  /**
   * `fail` stops the run when the item cannot be read; `report` lists it in the bundle and research goes on. `skip` (a
   * question's starting items only: a follow-up's, ADR-0047) is `report`, and an item its tool cannot read for now
   * (`unavailable`, `rate_limited`, `quota_exceeded`) is left out as if never named: research goes on, and neither the
   * bundle, the planner nor the writer hears of it. Under every mode, anything else still stops the run.
   */
  readonly if_unreadable: "fail" | "report" | "skip";
}

/** A person's question (Ask), passed through as asked, or a task ECHO wrote from its trigger's fixed template. */
export type AgenticBriefGoalV1 =
  | Extract<AgenticResearchGoalV1, { readonly kind: "question" }>
  | { readonly kind: "task"; readonly task: string };

export interface AgenticBriefV1 {
  readonly goal: AgenticBriefGoalV1;
  readonly starting: readonly AgenticBriefStartingItemV1[];
  /** Who waits on the run (live or background), recorded in its audit; it sets no limit. */
  readonly budget: AgenticResearchBudgetV1;
  readonly options: {
    /**
     * False: research has no list tool, only search and open, and is never told of list-only source options. Only a task can
     * run without it: an approved record in no project reads everything its approver can read, so it searches the record's
     * own terms, never whole inventories.
     */
    readonly list?: boolean;
    readonly starting_only?: boolean;
  };
}

/** How a task names its starting item `position` (1-based, in brief order) before the loop has read it. */
export function agenticStartingSlotV1(position: number): string {
  return `{{starting:${position}}}`;
}

const TASK_SLOT = /\{\{starting:(\d+)\}\}/gu;

/** Every slot in the task has something to fill it: positions 1 to the brief's starting items. */
export function agenticTaskSlotsFitV1(task: string, starting: number): boolean {
  return [...task.matchAll(TASK_SLOT)].every(([, position]) => Number(position) >= 1 && Number(position) <= starting);
}

/**
 * The task as the model sees it. One pass over the fixed template: each
 * starting slot gets its item's id, or says the item could not be read. A slot
 * with nothing to fill it is a definition bug: the runner refuses such a brief
 * before any read (`agenticTaskSlotsFitV1`), and this stops the run if one gets
 * through.
 */
export function fillAgenticTaskV1(task: string, ids: readonly (string | null)[]): string {
  return task.replace(TASK_SLOT, (slot, position: string) => {
    const value = ids[Number(position) - 1];
    if (value === undefined) throw new Error(`Task slot ${slot} has nothing to fill it`);
    return value ?? "an item that could not be read";
  });
}
