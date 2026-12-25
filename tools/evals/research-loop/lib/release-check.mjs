import { sameName } from "./match.mjs";
import { collectionOfSource, reachChecks, traceCounts } from "./reach.mjs";

const metadataOf = run => run?.metadata ?? run?.extra?.metadata ?? {};
// LangSmith exports UTC timestamps without an offset: never read them in the operator's time zone.
const startOf = run => {
  const raw = run?.start_time ?? run?.started_at;
  if (typeof raw !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?$/u.test(raw)) return null;
  const at = Date.parse(/(?:Z|[+-]\d{2}:\d{2})$/u.test(raw) ? raw : `${raw}Z`);
  return Number.isFinite(at) ? new Date(at).toISOString() : null;
};
function runsOf(value) {
  const runs = Array.isArray(value) ? value : Array.isArray(value?.items) ? value.items : Array.isArray(value?.runs) ? value.runs : null;
  if (runs === null) throw new Error("the LangSmith export holds no runs: save an array of runs, or the response of a runs query");
  return runs;
}
/** LangSmith lists `parent_run_ids` from the root down. */
function traceOf(run) {
  if (typeof run.trace_id === "string") return run.trace_id;
  if (Array.isArray(run.parent_run_ids) && run.parent_run_ids.length > 0) return run.parent_run_ids[0];
  if (typeof run.parent_run_id === "string") return run.parent_run_id;
  return run.id;
}
const isRoot = run => run.is_root === true || (run.parent_run_id == null && (run.parent_run_ids ?? []).length === 0 && /^ECHO /u.test(run.name ?? ""));
const TOOLS = new Set(["search", "list", "open", "finish"]);

function roundsFromTools(tools) {
  const ordered = [...tools].sort((left, right) => (metadataOf(left).tool_call_id ?? 0) - (metadataOf(right).tool_call_id ?? 0) || String(startOf(left)).localeCompare(String(startOf(right))));
  const rounds = new Map();
  for (const run of ordered) {
    const round = metadataOf(run).round;
    if (!Number.isSafeInteger(round)) continue;
    const result = run.outputs ?? (typeof run.error === "string" ? { error: run.error } : {});
    rounds.set(round, [...(rounds.get(round) ?? []), { tool: run.name, args: run.inputs ?? {}, result: { items: result.results ?? result.items ?? [], ...result } }]);
  }
  return [...rounds.entries()].sort(([left], [right]) => left - right).map(([round, actions]) => ({ round, actions, rejected: [] }));
}

export function langsmithTraces(value) {
  const byTrace = new Map();
  for (const run of runsOf(value)) {
    if (run === null || typeof run !== "object" || typeof run.id !== "string") continue;
    const id = traceOf(run);
    byTrace.set(id, [...(byTrace.get(id) ?? []), run]);
  }
  return [...byTrace.entries()].flatMap(([traceId, runs]) => {
    const root = runs.find(isRoot);
    const captured = runs.find(run => run.name === "research" && run.outputs?.research !== undefined)?.outputs.research;
    const tools = runs.filter(run => TOOLS.has(run.name) && (run.run_type === undefined || run.run_type === "tool"));
    if (captured === undefined && tools.length === 0) return [];
    const metadata = metadataOf(root);
    const stopReason = captured?.stop?.reason ?? metadata.research_stop_reason ?? null;
    const research = captured ?? { rounds: roundsFromTools(tools), stop: { reason: stopReason }, items: [], lists: [], plan: [], goal: root?.inputs?.brief?.goal };
    const question = research.goal?.question ?? root?.inputs?.brief?.goal?.question ?? null;
    return [{
      trace_id: traceId, question, started_at: startOf(root) ?? startOf(runs.find(run => run.name === "research")) ?? null,
      release_sha: metadata.release_sha ?? null, complete: metadata.complete ?? null, rebuilt_from_tools: captured === undefined,
      stop_reason: stopReason, research, answer: root?.outputs?.result ?? null,
    }];
  });
}

/** An unavailable tool may be an outage, so only an absent, unlinked or revoked one is left out. */
function disconnectedCollections(personTools) {
  if (personTools === undefined) return [];
  return ["jira", "confluence"].filter(id => {
    const tool = personTools.find(row => row.tool_id === id);
    return tool === undefined || tool.personal_status === "unlinked" || tool.personal_status === "revoked";
  }).map(collectionOfSource);
}

export function releaseCheck(value, questions, { release_sha: releaseSha, personTools } = {}) {
  const traces = langsmithTraces(value);
  const disconnected = disconnectedCollections(personTools);
  const results = questions.map(entry => {
    const asked = traces.filter(trace => sameName(trace.question, entry.question)).sort((left, right) => String(right.started_at).localeCompare(String(left.started_at)));
    const trace = asked[0];
    if (trace === undefined) return { case_id: entry.id, question: entry.question, found: false, problems: ["no trace asked this question"], passed: false };
    const run = { outcome: "completed", started_at: trace.started_at, result: { status: "completed", research: trace.research, ...(trace.answer === null ? {} : { ask: { response: trace.answer } }) } };
    const skipped = disconnected.filter(name => entry.reach.collections.flat().includes(name));
    const collections = entry.reach.collections.flatMap(group => {
      if (!Array.isArray(group)) return skipped.includes(group) ? [] : [group];
      const connected = group.filter(name => !skipped.includes(name));
      return connected.length ? [connected] : [];
    });
    const reach = reachChecks({ reach: { ...entry.reach, collections } }, run, { max_rounds: null });
    reach.skipped_disconnected = skipped;
    const problems = [
      ...(releaseSha !== undefined && trace.release_sha !== releaseSha ? [`the trace ran release ${trace.release_sha ?? "unknown"}, not ${releaseSha}`] : []),
      ...(trace.complete === true ? [] : ["the trace's capture is not confirmed complete"]),
      ...(trace.started_at === null ? ["the trace's start time is invalid"] : []),
      ...(reach.looked_at_every_collection ? [] : [`collections not looked at: ${reach.missing.join(", ")}`]),
      ...(reach.no_repeated_refusal ? [] : ["a refused call was sent again"]),
      ...(reach.unchecked_stated === false ? ["unchecked items were not stated"] : []),
      ...(reach.within_rounds ? [] : ["research did not finish"]),
    ];
    return {
      case_id: entry.id, question: entry.question, found: true, trace_id: trace.trace_id, started_at: trace.started_at, release_sha: trace.release_sha,
      rebuilt_from_tools: trace.rebuilt_from_tools, counts: traceCounts(trace.research), reach, problems, passed: problems.length === 0,
    };
  });
  return { schema_version: 1, kind: "echo-research-release-check-v1", passed: results.every(result => result.passed), questions: results };
}

export function releaseCheckLines(report) {
  return report.questions.map(result => {
    if (!result.found) return `FAIL ${result.case_id}: no trace asked "${result.question}"`;
    const counts = result.counts;
    const summary = `rounds ${counts.rounds} (${counts.stop_reason ?? "no stop reason"}), calls per round ${counts.calls_per_round.join("/") || "none"}, refused ${counts.refused}, repeated refusals ${counts.repeated_refusals}, unchecked ${counts.unchecked}, looked at ${counts.collections.join(", ") || "nothing"}`;
    const skipped = result.reach.skipped_disconnected?.length ? `, disconnected: ${result.reach.skipped_disconnected.join(", ")}` : "";
    return `${result.passed ? "PASS" : "FAIL"} ${result.case_id} (trace ${result.trace_id}): ${summary}${skipped}${result.problems.length === 0 ? "" : `; ${result.problems.join("; ")}`}`;
  });
}
