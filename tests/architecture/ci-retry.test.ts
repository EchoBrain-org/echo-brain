import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { retryCi, shouldRetry } from "../../tools/ci-retry.mjs";

const repository = "EchoBrain-org/echo-brain";
const apiUrl = "https://api.github.com";
const repo = { full_name: repository };
const head = { repo, ref: "topic", sha: "a".repeat(40) };
const base = { repo, ref: "main", sha: "b".repeat(40) };
const pull = { number: 7, head, base, state: "open" };
const workflow = { id: 9, path: ".github/workflows/ci.yml", name: "ci" };
const run = {
  id: 42, name: "ci", workflow_id: 9, path: workflow.path, event: "pull_request",
  status: "completed", conclusion: "failure", run_attempt: 1,
  head_repository: repo, head_sha: head.sha, pull_requests: [{ number: 7, head, base }],
};
const event = { action: "completed", workflow, workflow_run: run };
const mac = {
  check_run_url: `${apiUrl}/repos/${repository}/check-runs/2001`,
  id: 1, name: "macOS arm64 Person-client package", status: "completed", conclusion: "cancelled", steps: [],
};
const desktop = { ...mac, id: 2, name: "macOS arm64 desktop app" };
const gate = {
  id: 3, name: "CI required checks", status: "completed", conclusion: "failure",
  steps: [{ name: "Require every selected CI proof to succeed", conclusion: "failure" }],
};
const check = { id: 4, name: "check (static)", status: "completed", conclusion: "success" };
const jobs = [mac, gate, check, { ...check, id: 5, name: "Documentation history", conclusion: "skipped" }];
const annotation = {
  annotation_level: "failure", message: "The job was not acquired by Runner of type hosted even after multiple attempts",
};
const capacity = {
  annotation_level: "notice",
  message: "Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times.",
};
const annotations = { 1: [annotation, capacity], 2: [annotation] };

it("executes only the trusted retry script when ci finishes", () => {
  const file = (name: string) => readFileSync(new URL(`../../.github/workflows/${name}.yml`, import.meta.url), "utf8");
  const listener = file("ci-retry");
  expect(listener).toContain("workflow_run:\n    workflows: [ci]\n    types: [completed]");
  expect(listener.match(/- uses: .+/g)).toEqual([expect.stringMatching(/^- uses: actions\/checkout@[a-f0-9]{40}$/)]);
  expect(listener).toContain("ref: ${{ github.sha }}\n          persist-credentials: false");
  expect(listener.match(/- run: .+/g)).toEqual(["- run: node tools/ci-retry.mjs"]);
  const ci = file("ci");
  expect(ci).toContain("github.run_attempt == 1 && format('pr-{0}', github.event.pull_request.number) || format('run-{0}', github.run_id)");
  expect(ci).toContain(`name: ${mac.name}`);
  expect(ci).toContain(`name: ${gate.steps[0]!.name}`);
  expect(ci).toContain("name: ${{ matrix.name }} desktop app");
  expect(ci).toContain("- name: macOS arm64");
});

describe("hosted macOS runner acquisition", () => {
  it("allows either macOS job or both, with a failing aggregate", () => {
    for (const affected of [[mac], [desktop], [mac, desktop]]) {
      expect(shouldRetry({ run, jobs: [...affected, ...jobs.slice(1)], annotations })).toBe(true);
    }
  });

  it.each([
    ["no cancellation", [gate, check]],
    ["no aggregate", [mac, check]],
    ["unrelated gate failure", [mac, { ...gate, steps: [{ name: "Set up job", conclusion: "failure" }] }]],
    ["real failure", [mac, gate, { ...check, conclusion: "failure" }]],
    ["other cancellation", [mac, gate, { ...check, conclusion: "cancelled", steps: [] }]],
    ["started job", [{ ...mac, steps: [{ name: "Set up job" }] }, gate]],
    ["missing steps", [{ ...mac, steps: undefined }, gate]],
    ["timeout", [mac, gate, { ...check, conclusion: "timed_out" }]],
    ["unfinished job", [mac, gate, { ...check, status: "in_progress" }]],
  ])("rejects %s", (_, value) => {
    expect(shouldRetry({ run, jobs: value, annotations })).toBe(false);
  });

  it("requires the exact failure annotation on each cancelled job", () => {
    for (const other of [[], [annotation, annotation], [annotation, ...Array(99).fill(capacity)], [capacity],
      [{ ...annotation, message: annotation.message + " (other)" }]]) {
      expect(shouldRetry({ run, jobs: [...jobs, desktop], annotations: { 1: [annotation], 2: other } })).toBe(false);
    }
  });
});

const runs = `/actions/workflows/ci.yml/runs?event=pull_request&head_sha=${head.sha}&per_page=1`;
const listJobs = "/actions/runs/42/attempts/1/jobs?per_page=100";
const responses = {
  [listJobs]: { total_count: jobs.length, jobs },
  "/check-runs/2001/annotations?per_page=100": [annotation, capacity],
  [runs]: { total_count: 1, workflow_runs: [run] },
  "/pulls/7": pull,
  "/actions/runs/42": run,
};

function github(overrides: Record<string, unknown> = {}) {
  const reads: Record<string, unknown> = { ...responses, ...overrides };
  const writes: string[] = [];
  async function request(path: string, method = "GET") {
    if (method === "POST") {
      writes.push(path);
      reads["/actions/runs/42"] = { ...run, run_attempt: 2 };
      return;
    }
    if (!(path in reads)) throw new Error(`Unexpected request ${path}`);
    return reads[path];
  }
  return { event, repository, apiUrl, request, writes };
}

describe("retrying a current CI run", () => {
  it("requests failed jobs once, even on duplicate delivery", async () => {
    const api = github();
    await retryCi(api);
    await retryCi(api);
    expect(api.writes).toEqual(["/actions/runs/42/rerun-failed-jobs"]);
  });

  it("rejects missing or foreign check links before it reads annotations", async () => {
    for (const check_run_url of [undefined, mac.check_run_url.replace(repository, "fork/repo"), mac.check_run_url + "/other"]) {
      const altered = [{ ...mac, check_run_url }, gate];
      const api = github({ [listJobs]: { total_count: altered.length, jobs: altered } });
      await retryCi(api);
      expect(api.writes).toEqual([]);
    }
  });

  it("ignores other workflows, events, attempts, forks and ambiguous PRs", async () => {
    for (const change of [
      { name: "other" }, { path: ".github/workflows/other.yml" }, { workflow_id: 13 },
      { event: "push" }, { status: "queued" }, { conclusion: "cancelled" }, { run_attempt: 2 },
      { head_repository: { full_name: "other/fork" } }, { pull_requests: [] }, { pull_requests: [pull, pull] },
    ]) {
      const api = github();
      await retryCi({ ...api, event: { ...event, workflow_run: { ...run, ...change } } });
      expect(api.writes).toEqual([]);
    }
  });

  it("does not post with partial evidence or a stale run or pull request", async () => {
    for (const change of [
      { [listJobs]: { total_count: jobs.length + 1, jobs } },
      { [runs]: { total_count: 2, workflow_runs: [{ ...run, id: 43 }] } },
      { "/actions/runs/42": { ...run, status: "queued" } },
      { "/pulls/7": { ...pull, state: "closed" } },
      { "/pulls/7": { ...pull, head: { ...head, sha: base.sha } } },
      { "/pulls/7": { ...pull, base: { ...base, sha: head.sha } } },
      { "/pulls/7": { ...pull, base: { ...base, ref: "other" } } },
      { "/pulls/7": { ...pull, head: { ...head, repo: { full_name: "other/fork" } } } },
    ]) {
      const api = github(change);
      await retryCi(api);
      expect(api.writes).toEqual([]);
    }
  });
});
