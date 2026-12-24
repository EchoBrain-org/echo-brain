/**
 * Deterministic grading for the gate's follow-up cases (README.md, "Follow-up cases", ADR-0053). No model judges: each
 * trial is measured from the follow-ups the kernel checked and the release saved, beside the released answer's ids.
 */
import { readFileSync } from "node:fs";
import { checkedCases, says } from "../shared/grading.mjs";

export const CASES_FILE = new URL("./follow-ups-cases.json", import.meta.url);
export const CASE_IDS = Object.freeze(["clear-request", "implied-task", "ordinary-question", "unknown-owner", "relative-date"]);
/** The gate passes when at least this share of all trials passes every check of its case. */
const THRESHOLD = 0.9;

export const loadCases = () => checkedCases(JSON.parse(readFileSync(CASES_FILE, "utf8")));

/**
 * One trial's checks. `response` is the released V8 answer, or null when the trial failed; `drafts` are the follow-ups
 * the release saved. `listed`: the answer lists exactly the saved drafts' ids, or none when none were saved. `count`: as
 * many drafts as the case expects (a case that expects one may get no more than one). `owner`, `due_on` and `task`: the
 * first draft's owner (absent for null), day and task words, when the case names them.
 */
export function gradeTrial(caseDefinition, response, drafts) {
  const expect = caseDefinition.expect;
  const saved = drafts ?? [];
  const first = saved[0];
  const checks = {
    released: response !== null,
    listed: response !== null && JSON.stringify(response.follow_ups ?? []) === JSON.stringify(saved.map((draft) => draft.item_id)),
    count: saved.length === expect.drafts,
    ...(Object.hasOwn(expect, "owner") ? { owner: first !== undefined && (expect.owner === null ? first.owner_name === undefined : first.owner_name === expect.owner) } : {}),
    ...(Object.hasOwn(expect, "due_on") ? { due_on: first?.due_on === expect.due_on } : {}),
    ...(expect.task_mentions === undefined ? {} : { task: first !== undefined && expect.task_mentions.every((word) => says(first.task, word)) }),
  };
  return Object.freeze({
    drafts: Object.freeze(saved.map(({ item_id: _id, ...draft }) => draft)),
    checks: Object.freeze(checks),
    passed: Object.values(checks).every(Boolean),
  });
}

/** Each check's passes over graded trials, each case's, and whether at least 90% of all trials passed every check. */
export function summarize(trials) {
  const passed = trials.filter((trial) => trial.grade.passed).length;
  const checks = {};
  for (const trial of trials) for (const [name, value] of Object.entries(trial.grade.checks)) {
    checks[name] ??= { passed: 0, trials: 0 };
    checks[name].trials += 1;
    if (value) checks[name].passed += 1;
  }
  return Object.freeze({
    trials: trials.length, passed, rate: trials.length === 0 ? null : passed / trials.length, threshold: THRESHOLD,
    passes: trials.length > 0 && passed / trials.length >= THRESHOLD,
    // An ordinary question that drafts a follow-up leaves a card the person has to dismiss: counted on its own.
    drafted_on_ordinary_question: trials.filter((trial) => trial.case_id === "ordinary-question" && trial.grade.drafts.length > 0).length,
    checks: Object.freeze(checks),
    cases: Object.freeze(Object.fromEntries(CASE_IDS.map((id) => {
      const own = trials.filter((trial) => trial.case_id === id);
      return [id, Object.freeze({ trials: own.length, passed: own.filter((trial) => trial.grade.passed).length, errors: own.filter((trial) => trial.error !== undefined).length })];
    }))),
  });
}
