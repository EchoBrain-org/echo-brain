import { CaseNotStartableError, meetingCitation } from "./bindings.mjs";

/** The server refuses a project scope on an approved record: its run reads where the record is. */
export function startRequest(testCase, bindings, budget = testCase.budget) {
  const scope = testCase.scope?.kind === "project" ? { project_id: bindings.project_id } : {};
  if (testCase.scope?.kind === "project" && typeof bindings.project_id !== "string") throw new CaseNotStartableError("bindings need the THERM project id");
  return { schema_version: 1, trigger: testCase.trigger, input: triggerInput(testCase, bindings), budget, ...scope };
}

function triggerInput(testCase, bindings) {
  if (testCase.trigger === "ask") return { question: testCase.question };
  return { record: meetingCitation(bindings, testCase.record.meeting, "decision") };
}

/** Only an Ask question has a product ingress limit; any other refusal is the runner's or the bindings' error. */
export function rejectedAtIngress(testCase, error) {
  return testCase.trigger === "ask" && error?.code === "invalid_request";
}

/** Only these fields are saved: never server records, or anything else a read holds. */
const TRIMMED_BUNDLE = ["schema_version", "kind", "trigger", "goal", "budget", "plan", "items", "lists", "unreadable_starting", "rounds", "coverage", "stop", "cost"];

export function savedResult(read) {
  const research = read.research === undefined ? undefined : Object.fromEntries(TRIMMED_BUNDLE.filter(key => Object.hasOwn(read.research, key)).map(key => [key, read.research[key]]));
  return {
    status: read.status,
    ...(research === undefined ? {} : { research }),
    ...(read.ask === undefined ? {} : { ask: read.ask }),
    ...(read.rendered === undefined ? {} : { rendered: read.rendered }),
    ...(read.error === undefined ? {} : { error: read.error }),
  };
}

export function pollDeadlineMs(budget) {
  return (budget === "live" ? 90_000 : 300_000) + 60_000;
}
