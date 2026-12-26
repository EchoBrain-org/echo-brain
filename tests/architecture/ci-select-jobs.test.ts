import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { JOB_OUTPUTS, REQUIRED_CHECK, TESTED_TREE, selectJobs } from "../../tools/ci-select-jobs.mjs";
import { JOB_INPUTS, gitIn, planTestedMerge } from "../../tools/verification-plan.mjs";

const REPO = resolve(import.meta.dirname, "../..");
const WORKFLOW = readFileSync(resolve(REPO, ".github/workflows/ci.yml"), "utf8");
function jobSteps(id: string) {
  const jobs = WORKFLOW.indexOf("\njobs:\n");
  const start = WORKFLOW.indexOf(`\n  ${id}:\n`, jobs) + 1;
  expect(start, id).toBeGreaterThan(jobs);
  const end = WORKFLOW.slice(start).search(/\n  [a-z-]+:\n/);
  return end === -1 ? WORKFLOW.slice(start) : WORKFLOW.slice(start, start + end + 1);
}
const REPOSITORY = "EchoBrain-org/echo-brain";
const EVERY_JOB = {
  check: true,
  docs: false,
  person_client_package: true,
  desktop_app: true,
  authority_recovery_infrastructure: true,
};
const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "CI selector test",
  GIT_AUTHOR_EMAIL: "ci-selector@example.test",
  GIT_COMMITTER_NAME: "CI selector test",
  GIT_COMMITTER_EMAIL: "ci-selector@example.test",
};

const repositories: string[] = [];
afterAll(() => {
  for (const repository of repositories.splice(0)) rmSync(repository, { recursive: true, force: true });
});

type Fixture = Record<string, any>;

const checksPath = (commit: string) =>
  `/repos/${REPOSITORY}/commits/${commit}/check-runs?check_name=CI%20required%20checks&filter=latest&per_page=100`;
const annotationsPath = (id: number) => `/repos/${REPOSITORY}/check-runs/${id}/annotations?per_page=100`;

function greenCheck(commit: string, tree: string, id = 7): Fixture {
  return {
    [checksPath(commit)]: {
      total_count: 1,
      check_runs: [{
        id, name: REQUIRED_CHECK, head_sha: commit, app: { id: 15368, slug: "github-actions" },
        status: "completed", conclusion: "success",
      }],
    },
    [annotationsPath(id)]: [
      { annotation_level: "notice", title: "", message: "Runner image notice" },
      { annotation_level: "notice", title: TESTED_TREE, message: tree },
    ],
  };
}

function githubFixture(fixture: Fixture) {
  const requested: string[] = [];
  const delays: number[] = [];
  return {
    requested,
    delays,
    api: async (path: string) => {
      requested.push(path);
      const value = fixture[path];
      if (value instanceof Error) throw value;
      if (value === undefined) throw new Error(`unexpected ${path}`);
      return typeof value === "function" ? value() : structuredClone(value);
    },
    sleep: async (ms: number) => { delays.push(ms); },
  };
}

function write(root: string, path: string, content: string) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

// A tested merge commit, as `refs/pull/N/merge`: main advances after the
// branch point, so a correct selector must compare with main, not the branch.
function pullRequestMerge(changed: string[], options: { renameFrom?: string } = {}) {
  const root = mkdtempSync(join(tmpdir(), "echo-ci-select-"));
  repositories.push(root);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, env: GIT_ENV, encoding: "utf8" }).trim();
  git("init", "--quiet", "--initial-branch=main");
  write(root, "README.md", "base\n");
  if (options.renameFrom) write(root, options.renameFrom, "moved\n");
  git("add", "--all");
  git("commit", "--quiet", "--message", "base");
  git("checkout", "--quiet", "-b", "feature");
  if (options.renameFrom) git("rm", "--quiet", options.renameFrom);
  for (const path of changed) write(root, path, `changed ${path}\n`);
  git("add", "--all");
  git("commit", "--quiet", "--message", "feature");
  const head = git("rev-parse", "HEAD");
  git("checkout", "--quiet", "main");
  write(root, "product/echo-desktop/MAIN.md", "main moved on\n");
  write(root, "src/product/person-client/MAIN.md", "main moved on\n");
  git("add", "--all");
  git("commit", "--quiet", "--message", "main");
  git("merge", "--quiet", "--no-ff", "--no-edit", "feature");
  const sha = git("rev-parse", "HEAD");
  const base = git("rev-parse", "HEAD^1");
  return {
    sha,
    head,
    base,
    baseTree: git("rev-parse", "HEAD^1^{tree}"),
    git: gitIn(root),
    event: { pull_request: { base: { ref: "main" }, head: { sha: head } } },
  };
}

type Merge = ReturnType<typeof pullRequestMerge>;

// An Authority-only change deselects both jobs; the cases below share one.
let authorityMerge: Merge | undefined;
const authorityOnly = () => (authorityMerge ??= pullRequestMerge(["services/organization-authority/src/index.ts"]));

function stackedEvent(merge: Merge) {
  return {
    pull_request: {
      base: { ref: "feat/base", sha: merge.base, repo: { full_name: REPOSITORY } },
      head: { sha: merge.head, repo: { full_name: REPOSITORY } },
    },
  };
}

async function selectFor(merge: Merge, change: (fixture: Fixture) => void = () => {}, input: Record<string, unknown> = {}) {
  const fixture = greenCheck(merge.base, merge.baseTree);
  change(fixture);
  const github = githubFixture(fixture);
  const selection = await selectJobs({
    eventName: "pull_request",
    event: merge.event, sha: merge.sha, repository: REPOSITORY, git: merge.git, api: github.api, sleep: github.sleep,
    ...input,
  });
  return { selection, requested: github.requested, delays: github.delays };
}

describe("tested merge verification without a CI provider", () => {
  it("runs every job without a trusted result for the base tree", async () => {
    const { git, sha, head, base } = authorityOnly();
    const candidate = { git, sha, head };
    const verifyBase = async () => "passed";
    for (const input of [
      candidate,
      { ...candidate, verifyBase: async () => "another tree" },
      { ...candidate, verifyBase: async () => { throw new Error("proof unavailable"); } },
      { ...candidate, expectedBase: head, verifyBase },
      { ...candidate, head: base, verifyBase },
    ]) {
      expect(await planTestedMerge(input)).toMatchObject({ mode: "full", jobs: EVERY_JOB });
    }
  });
});

describe("pull-request job selection", () => {
  const pullRequestJobs: Array<[string, string[], typeof EVERY_JOB]> = [
    ["an Authority-only change skips the desktop and Person-client package jobs (#277)", [
      "docs/architecture/connector-contracts.md",
      "services/organization-authority/src/application/ports/person-slack-reader-v1.ts",
      "services/organization-authority/src/composition/person-answer-v3-route.ts",
      "services/organization-authority/test/person-answer-v3-http.test.ts",
    ], { ...EVERY_JOB, person_client_package: false, desktop_app: false }],
    ["a desktop-only change selects the desktop app alone (#299)", [
      "product/echo-desktop/README.md",
      "product/echo-desktop/src/renderer/screens/home.tsx",
      "product/echo-desktop/test/e2e/projects.spec.ts",
    ], { ...EVERY_JOB, person_client_package: false }],
    ["a Person-client change selects every job", ["src/product/person-client/main.ts"], EVERY_JOB],
  ];
  it.each(pullRequestJobs)("%s", async (_name, changed, jobs) => {
    const merge = pullRequestMerge(changed);
    const skipsAJob = !jobs.desktop_app || !jobs.person_client_package;
    const proofs: string[][] = [];
    const plan = await planTestedMerge({
      git: merge.git, sha: merge.sha, head: merge.head,
      async verifyBase(base, tree) {
        proofs.push([base, tree]);
        return "passed";
      },
    });
    expect(plan).toMatchObject({ mode: "pull-request", jobs });
    expect(proofs).toEqual(skipsAJob ? [[merge.base, merge.baseTree]] : []);
    for (const event of [merge.event, stackedEvent(merge)]) {
      const { selection, requested, delays } = await selectFor(merge, undefined, { event });
      expect(selection.jobs).toEqual(plan.jobs);
      expect(selection.mode).toBe(plan.mode);
      expect(requested.sort()).toEqual(skipsAJob ? Object.keys(greenCheck(merge.base, merge.baseTree)).sort() : []);
      expect(delays).toEqual([]);
    }
  });

  const changes: Array<[string, boolean, boolean]> = [
    ["src/product/person-client/main.ts", true, true],
    ["packages/organization-api/src/index.ts", true, true],
    ["providers/jira/client/src/index.ts", true, true],
    ["packages/organization-record/package.json", true, true],
    ["providers/slack/server/package.json", true, true],
    ["npm-shrinkwrap.json", true, true],
    ["tsconfig.build.json", true, true],
    ["services/organization-authority/.gitignore", true, true],
    [".github/workflows/ci.yml", true, true],
    ["tools/ci-select-jobs.mjs", true, true],
    ["tools/verification-plan.mjs", true, true],
    ["tools/ci-runner-info.mjs", true, false],
    ["tools/clean-v1-release.mjs", true, true],
    ["deploy/release/release-artifact-validation.mjs", true, true],
    ["deploy/release/start-person-cli-kit-macos.sh", false, true],
    ["deploy/organization-authority/Caddyfile.clean-v1.ec2", false, true],
    ["deploy/organization-authority/compose.clean-v1.yaml", false, true],
    ["tests/person-client/client-update.test.ts", false, true],
    ["tests/support/clean-v1-release.ts", false, true],
    ["tests/support/test-canonical-json.ts", false, true],
    ["tests/support/isolated-home.ts", false, true],
    ["tests/support/isolated-home-global-setup.ts", false, true],
    ["vitest.config.ts", false, true],
    ["packages/organization-record/src/index.ts", false, false],
    ["providers/slack/server/src/index.ts", false, false],
    ["deploy/organization-authority/Dockerfile", false, false],
    ["tests/person-client/other.test.ts", false, false],
    ["tools/check-docs.mjs", false, false],
    ["docs/operations/RB-OPERATIONS-003-protect-canonical-source-and-releases.md", false, false],
  ];
  it("matches each job's inputs with the pathspecs git diff uses", () => {
    const root = mkdtempSync(join(tmpdir(), "echo-ci-select-paths-"));
    repositories.push(root);
    for (const [path] of changes) write(root, path, "# changed\n");
    execFileSync("git", ["init", "--quiet"], { cwd: root, env: GIT_ENV });
    execFileSync("git", ["add", "--all"], { cwd: root, env: GIT_ENV });
    const [desktop, personClientPackage] = [JOB_INPUTS.desktop_app, JOB_INPUTS.person_client_package]
      .map((paths) => execFileSync("git", ["ls-files", "-z", "--", ...paths], { cwd: root, encoding: "utf8" }))
      .map((listed) => new Set(listed.split("\0")));
    for (const [path, inDesktop, inPersonClientPackage] of changes) {
      expect({ path, desktop: desktop!.has(path), personClientPackage: personClientPackage!.has(path) })
        .toEqual({ path, desktop: inDesktop, personClientPackage: inPersonClientPackage });
    }
  });

  it("selects the desktop app when a file moves out of its inputs", async () => {
    const merge = pullRequestMerge(["services/organization-authority/src/moved.ts"], {
      renameFrom: "product/echo-desktop/src/moved.ts",
    });
    expect((await selectFor(merge)).selection.jobs.desktop_app).toBe(true);
  });

  it.each(["base", "head"] as const)("rejects a stacked %s from another repository or commit", async (side) => {
    const merge = authorityOnly();
    for (const change of [{ repo: { full_name: "other/echo-brain" } }, { sha: "f".repeat(40) }, { sha: undefined }]) {
      const event = stackedEvent(merge);
      Object.assign(event.pull_request[side], change);
      const { selection, requested } = await selectFor(merge, undefined, { event });
      expect(selection).toMatchObject({ mode: "full", jobs: EVERY_JOB });
      expect(requested).toEqual([]);
    }
  });

  type FullCase = [string, (merge: Merge) => Record<string, unknown>, string];
  const fullSelections: FullCase[] = [
    ["a stack without repository data", (merge) => ({ event: { pull_request: { ...merge.event.pull_request, base: { ref: "feat/base" } } } }), "not in this repository"],
    ["no pull request", () => ({ event: {} }), "missing pull request base"],
    ["a moved head", (merge) => ({ event: { pull_request: { ...merge.event.pull_request, head: { sha: "f".repeat(40) } } } }), "unexpected shape"],
    ["a checkout other than the merge", (merge) => ({ sha: merge.head }), "not the tested merge commit"],
    ["a short sha", (merge) => ({ sha: merge.sha.slice(0, 12) }), "not the tested merge commit"],
    ["a single-parent commit", (merge) => ({
      event: { pull_request: { base: { ref: "main" }, head: { sha: merge.base } } },
      git: (args: readonly string[]) => args[0] === "rev-list" ? { status: 0, stdout: `${merge.sha} ${merge.base}` } : merge.git(args),
    }), "unexpected shape"],
    ["a git failure", (merge) => ({
      git: (args: readonly string[]) => args[0] === "diff" ? { status: 128, stdout: "" } : merge.git(args),
    }), "selection failed"],
    ...["workflow_dispatch", "schedule", "merge_group"].map((eventName): FullCase =>
      [`a ${eventName} event`, () => ({ eventName }), "runs every job"]),
  ];
  it.each(fullSelections)("selects every job for %s", async (_name, input, reason) => {
    const merge = authorityOnly();
    const { selection, requested } = await selectFor(merge, undefined, input(merge));
    expect(selection).toMatchObject({ mode: "full", jobs: EVERY_JOB });
    expect(selection.reason).toContain(reason);
    expect(requested).toEqual([]);
  });

  it("waits for main's required check to finish, then selects every job if it never does", async () => {
    const merge = authorityOnly();
    let reads = 0;
    const finishing = await selectFor(merge, (fixture) => {
      const green = fixture[checksPath(merge.base)];
      const running = structuredClone(green);
      running.check_runs[0].status = "in_progress";
      running.check_runs[0].conclusion = null;
      // GitHub reports the aggregate only once its dependencies finish.
      fixture[checksPath(merge.base)] = () => [{ total_count: 0, check_runs: [] }, running][reads++] ?? green;
    });
    expect(finishing.selection).toMatchObject({ mode: "pull-request", jobs: { desktop_app: false } });
    expect(finishing.delays).toEqual([15_000, 15_000]);
    const running = await selectFor(merge, (fixture) => {
      const run = fixture[checksPath(merge.base)].check_runs[0];
      run.status = "in_progress";
      run.conclusion = null;
    });
    expect(running.selection).toMatchObject({ mode: "full", jobs: EVERY_JOB });
    expect(running.delays).toEqual([15_000, 15_000, 30_000, 30_000, 30_000, 30_000]);
  });

  type BaseCase = [string, (fixture: Fixture, merge: Merge) => void, number];
  const unverifiedBases: BaseCase[] = [
    ["a red base", (fixture, merge) => { fixture[checksPath(merge.base)].check_runs[0].conclusion = "failure"; }, 0],
    ["a cancelled base", (fixture, merge) => { fixture[checksPath(merge.base)].check_runs[0].conclusion = "cancelled"; }, 0],
    ["a pending base", (fixture, merge) => {
      const run = fixture[checksPath(merge.base)].check_runs[0];
      run.status = "in_progress";
      run.conclusion = null;
    }, 6],
    ["a base with no check", (fixture, merge) => { fixture[checksPath(merge.base)] = { total_count: 0, check_runs: [] }; }, 6],
    ["an API error", (fixture, merge) => { fixture[checksPath(merge.base)] = new Error("GitHub API returned 502"); }, 0],
    ["a base check from another app", (fixture, merge) => { fixture[checksPath(merge.base)].check_runs[0].app.id = 1; }, 0],
    ["a base check that tested another tree", (fixture) => { fixture[annotationsPath(7)][1].message = "f".repeat(40); }, 0],
    ["a base check that recorded no tree", (fixture) => { fixture[annotationsPath(7)].pop(); }, 0],
  ];
  it.each(unverifiedBases)("selects every job for %s", async (_name, change, waits) => {
    const merge = authorityOnly();
    for (const event of [merge.event, stackedEvent(merge)]) {
      const { selection, delays } = await selectFor(merge, (fixture) => change(fixture, merge), { event });
      expect(selection).toMatchObject({ mode: "full", jobs: EVERY_JOB });
      expect(delays).toHaveLength(event.pull_request.base.ref === "main" ? waits : 0);
    }
  });
});

describe("plan outputs", () => {
  it("writes every job output and the tree that every job checks out", () => {
    const root = mkdtempSync(join(tmpdir(), "echo-ci-select-output-"));
    repositories.push(root);
    writeFileSync(join(root, "event.json"), "{}");
    const revision = (spec: string) => execFileSync("git", ["rev-parse", spec], { cwd: REPO, encoding: "utf8" }).trim();
    execFileSync(process.execPath, [join(REPO, "tools/ci-select-jobs.mjs")], {
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        GITHUB_EVENT_NAME: "workflow_dispatch",
        GITHUB_EVENT_PATH: join(root, "event.json"),
        GITHUB_SHA: revision("HEAD"),
        GITHUB_REPOSITORY: REPOSITORY,
        GITHUB_OUTPUT: join(root, "output"),
        GITHUB_API_URL: "http://127.0.0.1:9",
        GITHUB_TOKEN: "unused",
      },
    });
    expect(readFileSync(join(root, "output"), "utf8").split("\n")).toEqual([
      "mode=full",
      `tree=${revision("HEAD^{tree}")}`,
      ...JOB_OUTPUTS.map((job) => `${job}=${EVERY_JOB[job as keyof typeof EVERY_JOB]}`),
      "",
    ]);
  });
});

describe("verified main push", () => {
  const repository = REPOSITORY;
  const before = "b".repeat(40);
  const sha = "c".repeat(40);
  const head = "d".repeat(40);
  const tree = "e".repeat(40);
  const event = { ref: "refs/heads/main", before, after: sha, forced: false };

  function responses(): Fixture {
    return {
      [`/repos/${repository}/commits/${sha}/pulls?per_page=100`]: [
        { number: 301, merged_at: "2026-10-09T00:00:00Z", merge_commit_sha: sha, base: { ref: "main" }, head: { sha: head } },
      ],
      [`/repos/${repository}/git/commits/${sha}`]: { sha, tree: { sha: tree } },
      [`/repos/${repository}/git/commits/${head}`]: { sha: head, tree: { sha: tree } },
      ...greenCheck(head, tree),
    };
  }

  async function verify(change: (fixture: Fixture) => void = () => {}, input: Record<string, unknown> = {}) {
    const fixture = responses();
    change(fixture);
    const github = githubFixture(fixture);
    const selection = await selectJobs({
      eventName: "push",
      event,
      sha,
      repository,
      git: () => { throw new Error("unused"); },
      api: github.api,
      sleep: github.sleep,
      ...input,
    });
    return { selection, requested: github.requested, delays: github.delays };
  }

  it("runs only the docs proof for a tree already green on its merged pull-request head", async () => {
    const { selection, requested, delays } = await verify();
    expect(selection).toMatchObject({
      mode: "verified-main",
      jobs: {
        check: false,
        docs: true,
        person_client_package: false,
        desktop_app: false,
        authority_recovery_infrastructure: false,
      },
    });
    expect(selection.reason).toContain("#301");
    expect(requested.sort()).toEqual(Object.keys(responses()).sort());
    expect(delays).toEqual([]);
  });

  it("waits for GitHub to associate a fresh merge commit with its pull request", async () => {
    const pulls = `/repos/${repository}/commits/${sha}/pulls?per_page=100`;
    let lookups = 0;
    const { selection, delays } = await verify((fixture) => {
      const merged = fixture[pulls];
      fixture[pulls] = () => (++lookups === 1 ? [] : merged);
    });
    expect(selection.mode).toBe("verified-main");
    expect(delays).toEqual([5_000]);
    const missing = await verify((fixture) => { fixture[pulls] = []; });
    expect(missing.selection).toMatchObject({ mode: "full", jobs: EVERY_JOB });
    expect(missing.delays).toEqual([5_000, 15_000]);
  });

  const pull = (fixture: Fixture) => fixture[`/repos/${repository}/commits/${sha}/pulls?per_page=100`][0];
  const checks = (fixture: Fixture) => fixture[checksPath(head)];
  const run = (fixture: Fixture) => checks(fixture).check_runs[0];
  const tested = (fixture: Fixture) => fixture[annotationsPath(7)];
  const unverifiable: Array<[string, (fixture: Fixture) => void]> = [
    ["an unmerged pull request", (fixture: Fixture) => { pull(fixture).merged_at = null; }],
    ["another merge commit", (fixture: Fixture) => { pull(fixture).merge_commit_sha = head; }],
    ["a pull request into another branch", (fixture: Fixture) => { pull(fixture).base.ref = "release"; }],
    ["two merged pull requests", (fixture: Fixture) => {
      const pulls = fixture[`/repos/${repository}/commits/${sha}/pulls?per_page=100`];
      pulls.push({ ...pulls[0], number: 302 });
    }],
    ["a malformed head", (fixture: Fixture) => { pull(fixture).head.sha = "main"; }],
    ["a different tree", (fixture: Fixture) => {
      fixture[`/repos/${repository}/git/commits/${head}`].tree.sha = "f".repeat(40);
    }],
    ["a green run that tested a merge with another base", (fixture: Fixture) => {
      tested(fixture)[1].message = "f".repeat(40);
    }],
    ["a green run that recorded no tested tree", (fixture: Fixture) => { tested(fixture).pop(); }],
    ["a green run that recorded two trees", (fixture: Fixture) => { tested(fixture).push(tested(fixture)[1]); }],
    ["a tested tree recorded as a warning", (fixture: Fixture) => { tested(fixture)[1].annotation_level = "warning"; }],
    ["a failed required check", (fixture: Fixture) => { run(fixture).conclusion = "failure"; }],
    ["a running required check", (fixture: Fixture) => {
      run(fixture).status = "in_progress";
      run(fixture).conclusion = null;
    }],
    ["a required check from another app", (fixture: Fixture) => { run(fixture).app.id = 1; }],
    ["no required check", (fixture: Fixture) => { fixture[checksPath(head)] = { total_count: 0, check_runs: [] }; }],
    ["a second failed required check", (fixture: Fixture) => {
      checks(fixture).check_runs.push({ ...run(fixture), id: 8, conclusion: "failure" });
      checks(fixture).total_count = 2;
    }],
    ["a second green run on another tree", (fixture: Fixture) => {
      checks(fixture).check_runs.push({ ...run(fixture), id: 8 });
      checks(fixture).total_count = 2;
      fixture[annotationsPath(8)] = [{ annotation_level: "notice", title: TESTED_TREE, message: "f".repeat(40) }];
    }],
    ["an unread page of checks", (fixture: Fixture) => { checks(fixture).total_count = 101; }],
    ["an API error", (fixture: Fixture) => { fixture[checksPath(head)] = new Error("GitHub API returned 502"); }],
    ["an annotations API error", (fixture: Fixture) => { fixture[annotationsPath(7)] = new Error("GitHub API returned 502"); }],
  ];
  it.each(unverifiable)("selects every job for %s", async (_name, change) => {
    const { selection } = await verify(change);
    expect(selection).toMatchObject({ mode: "full", jobs: EVERY_JOB });
  });

  const pushes: Array<[string, Record<string, unknown>]> = [
    ["a forced push", { ...event, forced: true }],
    ["a push without the forced flag", { ref: event.ref, before, after: sha }],
    ["another branch", { ...event, ref: "refs/heads/release" }],
    ["a created branch", { ...event, before: "0".repeat(40) }],
    ["a stale event", { ...event, after: head }],
  ];
  it.each(pushes)("selects every job for %s without calling GitHub", async (_name, pushed) => {
    const { selection, requested } = await verify(undefined, { event: pushed });
    expect(selection).toMatchObject({ mode: "full", jobs: EVERY_JOB });
    expect(requested).toEqual([]);
  });
});

describe("job input closures", () => {
  const tracked = (paths: readonly string[]) => new Set(
    execFileSync("git", ["ls-files", "-z", "--", ...paths], { cwd: REPO, encoding: "utf8" })
      .split("\0").filter(Boolean),
  );
  const inputs = {
    desktop_app: tracked(JOB_INPUTS.desktop_app),
    person_client_package: tracked(JOB_INPUTS.person_client_package),
  };

  const repositoryFiles = [...tracked([])];
  const trackedAt = (path: string) =>
    repositoryFiles.filter((file) => file === path || file.startsWith(`${path}/`));

  // A path is covered when every tracked file at or below it, or below its
  // nearest tracked ancestor for build output, is a job input.
  function expectCovered(job: keyof typeof inputs, path: string) {
    let files = trackedAt(path);
    for (let parent = path; files.length === 0 && parent !== "."; parent = posix.dirname(parent)) {
      files = trackedAt(posix.dirname(parent));
    }
    expect(files.length, path).toBeGreaterThan(0);
    for (const file of files) expect(inputs[job].has(file), `${job} input ${file} (from ${path})`).toBe(true);
  }

  const rootManifest = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8"));
  const workspaceByName = new Map<string, string>(rootManifest.workspaces.map((workspace: string) => [
    JSON.parse(readFileSync(join(REPO, workspace, "package.json"), "utf8")).name,
    workspace,
  ]));

  function personClientClosure() {
    const closure = new Set<string>();
    const visit = (workspace: string) => {
      if (closure.has(workspace)) return;
      closure.add(workspace);
      const config = JSON.parse(readFileSync(join(REPO, workspace, "tsconfig.json"), "utf8"));
      for (const reference of config.references ?? []) visit(posix.join(workspace, reference.path));
    };
    visit("src/product/person-client");
    return [...closure];
  }

  it("treats the install, build configuration, workflow, and selector as inputs of both jobs", () => {
    for (const job of ["desktop_app", "person_client_package"] as const) {
      for (const path of [
        ".github/workflows/ci.yml",
        "tools/ci-select-jobs.mjs",
        "tools/verification-plan.mjs",
        "package.json",
        "npm-shrinkwrap.json",
        "tsconfig.build.json",
        ".gitignore",
        "tools/build.mjs",
        "tools/pack-person-client.mjs",
        ...rootManifest.workspaces.map((workspace: string) => `${workspace}/package.json`),
      ]) expectCovered(job, path);
    }
  });

  it("covers the Person-client build closure in both jobs", () => {
    const build = readFileSync(join(REPO, "tools/build.mjs"), "utf8");
    const listed = build.slice(build.indexOf("const personClientWorkspaces = ["), build.indexOf("];", build.indexOf("const personClientWorkspaces")));
    const built = [...listed.matchAll(/\[('[^\]]+')\]/g)].map((match) =>
      match[1]!.split(",").map((part) => part.trim().slice(1, -1)).join("/"));
    expect(new Set(personClientClosure())).toEqual(new Set(built));
    for (const job of ["desktop_app", "person_client_package"] as const) {
      for (const workspace of built) expectCovered(job, workspace);
    }
  });

  it("covers everything the desktop job reads outside the desktop app", () => {
    const desktop = jobSteps("desktop-app");
    for (const path of desktop.match(/tools\/[a-z0-9-]+\.mjs/g) ?? []) expectCovered("desktop_app", path);
    const sources = execFileSync("git", ["ls-files", "--", "product/echo-desktop/src", "product/echo-desktop/test", "product/echo-desktop/scripts"], { cwd: REPO, encoding: "utf8" })
      .split("\n").filter(Boolean);
    const packages = new Set<string>();
    for (const source of sources) {
      const text = readFileSync(join(REPO, source), "utf8");
      for (const match of text.matchAll(/from ['"](\.[^'"]+)['"]/g)) {
        expectCovered("desktop_app", posix.join(posix.dirname(source), match[1]!).replace(/\.js$/, ".ts"));
      }
      for (const match of text.matchAll(/['"](@echo-brain\/[a-z-]+)/g)) packages.add(match[1]!);
      for (const match of text.matchAll(/join\(repository, '([^']+)'\)/g)) expectCovered("desktop_app", match[1]!);
      for (const match of text.matchAll(/\['(tools\/[^']+)'/g)) expectCovered("desktop_app", match[1]!);
    }
    expect(packages.size).toBeGreaterThan(0);
    for (const name of packages) expectCovered("desktop_app", workspaceByName.get(name)!);
    expectCovered("desktop_app", "product/echo-desktop/package-lock.json");
  });

  it("covers every committed source the Person-client package job runs", async () => {
    const steps = jobSteps("person-client-package");
    for (const path of steps.match(/(?:tests|tools)\/[A-Za-z0-9/._-]+\.(?:mjs|ts)/g) ?? []) {
      expectCovered("person_client_package", path);
    }
    for (const script of steps.match(/npm run ([a-z:-]+)/g) ?? []) {
      const command: string = rootManifest.scripts[script.slice("npm run ".length)];
      expect(command, script).toMatch(/^node [a-z0-9/.-]+\.mjs/);
      expectCovered("person_client_package", command.split(" ")[1]!);
    }
    const { RUNTIME_PROFILE_FILES } = await import(pathToFileURL(join(REPO, "tools/clean-v1-runtime-profile.mjs")).href) as {
      RUNTIME_PROFILE_FILES: readonly string[];
    };
    for (const file of RUNTIME_PROFILE_FILES) expectCovered("person_client_package", `deploy/organization-authority/${file}`);
    const committed = readFileSync(join(REPO, "deploy/release/create-person-onboarding-kit.mjs"), "utf8");
    for (const match of committed.matchAll(/'((?:deploy|tools)\/[^']+)'/g)) expectCovered("person_client_package", match[1]!);
    for (const test of [
      "tests/architecture/mac-person-cli-kit.test.ts",
      "tests/architecture/client-update-dispatch.test.ts",
      "tests/person-client/client-update.test.ts",
    ]) {
      expect(steps).toContain(test);
      const text = readFileSync(join(REPO, test), "utf8");
      for (const match of text.matchAll(/from ['"](\.[^'"]+)['"]/g)) {
        expectCovered("person_client_package", posix.join(posix.dirname(test), match[1]!).replace(/\.js$/, ".ts"));
      }
      for (const match of text.matchAll(/['"]((?:deploy|tools|src)\/[A-Za-z0-9/._-]+)['"]/g)) {
        expectCovered("person_client_package", match[1]!);
      }
    }
    expectCovered("person_client_package", "vitest.config.ts");
    const config = readFileSync(join(REPO, "vitest.config.ts"), "utf8");
    const setupPaths = [...config.matchAll(/(?:globalSetup|setupFiles): \[([^\]]*)\]/g)]
      .flatMap((match) => [...match[1]!.matchAll(/['"]([^'"]+)['"]/g)].map((path) => path[1]!));
    expect(setupPaths.length).toBeGreaterThan(0);
    for (const path of setupPaths) expectCovered("person_client_package", path);
    expectCovered("person_client_package", "tsconfig.json");
  });
});

// The workflow wiring that code and files outside ci.yml can silently outgrow.
describe("CI workflow gate", () => {
  const scripts = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8")).scripts as Record<string, string>;
  const legCommands = (leg: string) => jobSteps("check").split(/(?=^      - )/m)
    .filter((step) => step.includes(`        if: matrix.leg == '${leg}'\n`))
    .map((step) => step.match(/^        run: (.+)$/m)![1]!);
  const aggregate = (env: Record<string, string>) => spawnSync("bash", [
    "-c", jobSteps("required-checks").split("        run: |\n")[1]!.replace(/^ {10}/gm, ""),
  ], { env: { PATH: process.env.PATH!, ...env }, encoding: "utf8" });

  it("runs the aggregate after every other job, whatever their results", () => {
    const required = jobSteps("required-checks");
    // Without always(), one failed job skips the aggregate, and GitHub counts a
    // skipped required check as passed.
    expect(required.match(/^    if: .*$/gm)).toEqual(["    if: ${{ always() }}"]);
    expect(required).toContain(`    name: ${REQUIRED_CHECK}\n`);
    const jobs = [...WORKFLOW.slice(WORKFLOW.indexOf("\njobs:\n")).matchAll(/^  ([a-z-]+):$/gm)]
      .map((match) => match[1]!);
    const needs = required.match(/^    needs: \[(.*)\]$/m)![1]!.split(/,\s*/);
    expect([...needs].sort()).toEqual(jobs.filter((id) => id !== "required-checks").sort());
  });

  it("runs each check step in exactly one declared leg and lets none fail silently", () => {
    const check = jobSteps("check");
    const legs = check.match(/^        leg: \[(.*)\]$/m)![1]!.split(/,\s*/);
    expect(legs.length).toBeGreaterThan(1);
    expect(check).not.toMatch(/^    continue-on-error:|exclude:|include:/m);
    for (const step of check.split(/(?=^      - )/m).slice(1)) {
      const conditions = step.match(/^        if: .*$/gm) ?? [];
      const expected = step.includes("uses: actions/upload-artifact@")
        ? ["        if: ${{ !cancelled() }}"]
        : conditions.filter((line) => legs.some((leg) => line === `        if: matrix.leg == '${leg}'`));
      expect(conditions, step).toEqual(expected);
      expect(step).not.toContain("continue-on-error:");
    }
  });

  it("lets no desktop test or package proof be skipped while the matrix reports success", () => {
    const desktop = jobSteps("desktop-app");
    expect(desktop.match(/^    if:.*$/gm)).toEqual(["    if: ${{ needs.plan.outputs.desktop_app == 'true' }}"]);
    expect(desktop).not.toMatch(/exclude:|matrix\.[a-z-]+ ==/);
    expect(desktop).not.toMatch(/secrets\.|--allow-dirty|continue-on-error|--publish always/);
    // Native setup and diagnostics may vary by runner; shared tests and package proofs may not.
    const conditional = desktop.split(/(?=^      - )/m)
      .filter((step) => /^        if:/m.test(step))
      .map((step) => step.match(/^      - name: (.*)\n        if: (.*)$/m)?.slice(1));
    expect(conditional).toEqual([
      ["Prepare Linux for sandboxed Electron", "runner.os == 'Linux'"],
      ["Verify the macOS signature", "runner.os == 'macOS'"],
      ["Check the deb's root-run files and footprint against the commit", "runner.os == 'Linux'"],
      ["Install and smoke the deb and validate its desktop launcher", "runner.os == 'Linux'"],
      ["Preserve desktop diagnostics", "${{ !cancelled() }}"],
    ]);
    // A committed test.only must fail the e2e step rather than skip the rest.
    expect(readFileSync(join(REPO, "product/echo-desktop/playwright.config.ts"), "utf8"))
      .toContain("forbidOnly: !!process.env.CI,");
  });

  it("gives the workflow token only read scopes and the plan and desktop jobs no secrets", () => {
    expect(WORKFLOW).toMatch(/^permissions:\n  contents: read\n/m);
    const blocks = [...WORKFLOW.matchAll(/^( *)permissions:\n((?:\1  [a-z-]+: [a-z-]+\n)+)/gm)];
    expect(WORKFLOW.match(/permissions:/g)).toHaveLength(blocks.length);
    for (const [, , scopes] of blocks)
      for (const scope of scopes!.trim().split("\n")) expect(scope.trim()).toMatch(/^[a-z-]+: read$/);
    for (const id of ["plan", "desktop-app"]) expect(jobSteps(id)).not.toMatch(/secrets\./);
  });

  it("accepts a skipped job only when the plan deselected it, for every planned job", () => {
    const required = jobSteps("required-checks");
    for (const output of JOB_OUTPUTS) {
      const variable = output.toUpperCase();
      expect(required).toContain(`${variable}_SELECTED: \${{ needs.plan.outputs.${output} }}`);
      expect(required).toContain(`selected "$${variable}_RESULT" "$${variable}_SELECTED"`);
    }
    const pullRequest = {
      PLAN_RESULT: "success",
      CHECK_RESULT: "success", CHECK_SELECTED: "true",
      DOCS_RESULT: "skipped", DOCS_SELECTED: "false",
      PERSON_CLIENT_PACKAGE_RESULT: "skipped", PERSON_CLIENT_PACKAGE_SELECTED: "false",
      DESKTOP_APP_RESULT: "success", DESKTOP_APP_SELECTED: "true",
      AUTHORITY_CONTAINER_RESULT: "success",
      AUTHORITY_RECOVERY_INFRASTRUCTURE_RESULT: "success", AUTHORITY_RECOVERY_INFRASTRUCTURE_SELECTED: "true",
      TESTED_TREE: "e".repeat(40),
    };
    const verifiedMain = {
      ...pullRequest,
      CHECK_RESULT: "skipped", CHECK_SELECTED: "false",
      DOCS_RESULT: "success", DOCS_SELECTED: "true",
      DESKTOP_APP_RESULT: "skipped", DESKTOP_APP_SELECTED: "false",
      AUTHORITY_RECOVERY_INFRASTRUCTURE_RESULT: "skipped", AUTHORITY_RECOVERY_INFRASTRUCTURE_SELECTED: "false",
    };
    for (const passing of [pullRequest, verifiedMain]) {
      const { status, stdout } = aggregate(passing);
      expect(status).toBe(0);
      expect(stdout).toBe(`::notice title=${TESTED_TREE}::${"e".repeat(40)}\n`);
    }
    for (const failing of [
      { PLAN_RESULT: "failure" },
      { PLAN_RESULT: "cancelled" },
      { DESKTOP_APP_RESULT: "skipped" },
      { DESKTOP_APP_RESULT: "failure" },
      { DESKTOP_APP_RESULT: "cancelled" },
      { DESKTOP_APP_SELECTED: "" },
      { PERSON_CLIENT_PACKAGE_RESULT: "success" },
      { PERSON_CLIENT_PACKAGE_RESULT: "failure" },
      { PERSON_CLIENT_PACKAGE_SELECTED: "" },
      { CHECK_RESULT: "skipped" },
      { DOCS_RESULT: "success" },
      { AUTHORITY_CONTAINER_RESULT: "skipped" },
      { AUTHORITY_RECOVERY_INFRASTRUCTURE_RESULT: "skipped" },
    ]) {
      const { status, stdout } = aggregate({ ...pullRequest, ...failing });
      expect(status, JSON.stringify(failing)).not.toBe(0);
      expect(stdout, JSON.stringify(failing)).not.toContain(TESTED_TREE);
    }
    for (const failing of [
      { DOCS_RESULT: "skipped" },
      { DOCS_RESULT: "failure" },
      { CHECK_SELECTED: "" },
      { CHECK_RESULT: "failure" },
      { AUTHORITY_CONTAINER_RESULT: "failure" },
    ]) {
      expect(aggregate({ ...verifiedMain, ...failing }).status, JSON.stringify(failing)).not.toBe(0);
    }
  });

  it("runs every deterministic evaluator test in the tail leg", () => {
    const commands = legCommands("tail").map((command) =>
      command.replace(/npm run ([\w:-]+)/g, (_match, name: string) => scripts[name] ?? ""),
    );
    const patterns = commands.flatMap((command) =>
      [...command.matchAll(/(?:^| && )node --test ([^&]+)/g)]
        .flatMap((match) => match[1]!.trim().split(/\s+/)),
    );
    const scheduled = new Set(globSync(patterns, { cwd: REPO }));
    const tests = globSync("tools/evals/*/test/**/*.test.mjs", { cwd: REPO });
    expect(tests.length).toBeGreaterThan(0);
    expect(tests.filter((path) => !scheduled.has(path))).toEqual([]);
  });

  it("runs every npm run check step in the static and vitest legs", () => {
    // Adding a step to npm run check fails here until CI runs it too.
    const localSteps = scripts.check!.split(" && ");
    expect(localSteps.shift()).toBe("umask 022");
    const commands = localSteps.map((command) => command.replace(/^(tsc|vitest) /, "npx $1 "));
    expect(commands.at(-1)).toBe("npx vitest run --config vitest.config.ts");
    expect(legCommands("static").join(" && ")).toContain(commands.slice(0, -1).join(" && "));
    expect(legCommands("vitest")).toContain(`${commands.at(-1)} --maxWorkers=3`);
  });

  it("pulls every container image by digest, so the registry mirror cannot change it", () => {
    const compose = readFileSync(join(REPO, "deploy/organization-authority/compose.clean-v1.yaml"), "utf8");
    const dockerfile = readFileSync(join(REPO, "deploy/organization-authority/Dockerfile"), "utf8");
    const images = [
      jobSteps("authority-container").match(/driver-opts: image=(\S+)$/m)![1]!,
      ...compose.match(/^ +image: [^"].*$/gm)!.map((line) => line.trim().slice("image: ".length)),
      ...[...dockerfile.matchAll(/^FROM (\S+)/gm)].map((match) => match[1]!),
    ];
    expect(images.length).toBeGreaterThan(2);
    for (const image of images) expect(image).toMatch(/^[a-z0-9./-]+:[\w.-]+@sha256:[0-9a-f]{64}$/);
  });

  it("validates every committed Guard policy with its same-named template", () => {
    expect(jobSteps("authority-recovery-infrastructure")).toContain("npm run check:authority-recovery-infrastructure");
    expect(scripts["check:authority-recovery-infrastructure"]).toBe("node tools/validate-authority-recovery-templates.mjs");
    const validator = readFileSync(join(REPO, "tools/validate-authority-recovery-templates.mjs"), "utf8");
    const deployment = join(REPO, "deploy/organization-authority");
    const guards = globSync("*.guard", { cwd: deployment });
    expect(guards.length).toBeGreaterThan(0);
    for (const guard of guards) {
      const template = guard.replace(/\.guard$/, ".template.json");
      expect(existsSync(join(deployment, template)), template).toBe(true);
      expect(validator).toContain(`"${guard}"`);
      expect(validator).toContain(`"${template}"`);
    }
  });
});
