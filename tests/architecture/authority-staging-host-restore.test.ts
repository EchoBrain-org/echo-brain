import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const REPO = resolve(import.meta.dirname, "../..");
const RESTORER = resolve(
  REPO,
  "deploy/organization-authority/restore-clean-v1-host.sh",
);
const ROOT_CHECK =
  "[[ " + "$" + "{EUID} -eq 0 ]] || fail 'run this restore command as root'";

function restoreScript(): string {
  return readFileSync(RESTORER, "utf8");
}

describe("Authority retained-host restore", () => {
  it("materializes a blank volume as a no-op and refuses to resume it, or to restore a partial, foreign-owned, staged or locked one", () => {
    const root = mkdtempSync(join(tmpdir(), "echo-retained-host-restore-"));
    const deploy = join(root, "deploy");
    const data = join(deploy, "clean-data");
    const bin = join(root, "bin");
    const testableRestorer = join(root, "restore-clean-v1-host.sh");
    try {
      mkdirSync(join(data, "lost+found"), { recursive: true });
      mkdirSync(join(deploy, "release"), { recursive: true });
      mkdirSync(bin, { recursive: true });
      writeFileSync(join(deploy, "release", "clean-v1-release.py"), "#!/bin/sh\n");
      writeFileSync(
        join(deploy, "release", "clean-v1-runtime-profile.py"),
        "#!/bin/sh\n",
      );
      writeFileSync(
        join(bin, "id"),
        "#!/bin/sh\ncase \"$1\" in -u) printf '999\\n' ;; -g) printf '988\\n' ;; esac\n",
      );
      // Root owns the release boundary; the Authority user owns the rest.
      writeFileSync(join(bin, "stat"), `#!/bin/sh
if [ "$2" != %a ] && [ "$3" = "$ECHO_TEST_FOREIGN" ]; then echo 1:1:700; exit; fi
case "$2 $3" in
  "%a "*) echo 600 ;;
  "%u:%g:%a "*/release) echo 0:0:700 ;;
  "%u:%g:%a "*) echo 999:988:700 ;;
  *.conf) echo 999:988 ;;
  *) echo 0:0 ;;
esac
`);
      chmodSync(join(bin, "id"), 0o755);
      chmodSync(join(bin, "stat"), 0o755);

      const source = restoreScript();
      expect(source).toContain(ROOT_CHECK);
      writeFileSync(
        testableRestorer,
        source.replace(
          ROOT_CHECK,
          ": # isolated behavior test supplies Linux ownership facts",
        ),
        { mode: 0o700 },
      );

      const environment = {
        ...process.env,
        PATH: bin + ":" + (process.env.PATH ?? ""),
      };
      const run = (foreign = "") => spawnSync(
        "bash",
        [testableRestorer, "materialize", "--deploy-dir", deploy],
        { encoding: "utf8", env: { ...environment, ECHO_TEST_FOREIGN: foreign && join(data, foreign) } },
      );
      const materialize = run();
      expect(materialize.status).toBe(0);
      expect(materialize.stdout).toContain(
        '{"ok":true,"state":"unprepared","action":"no_op"}',
      );
      expect(materialize.stderr).toBe("");

      const resume = spawnSync(
        "bash",
        [testableRestorer, "resume", "--deploy-dir", deploy],
        { encoding: "utf8", env: environment },
      );
      expect(resume.status).toBe(1);
      expect(resume.stdout).toContain(
        '{"ok":true,"state":"unprepared","action":"no_op"}',
      );
      expect(resume.stderr).toContain(
        "restore-clean-v1-host: retained host resume requires an accepted release tuple",
      );

      const expectRefused = (refusal: string, foreign?: string) =>
        expect(run(foreign)).toMatchObject({ status: 1, stdout: "", stderr: expect.stringContaining(refusal) });
      mkdirSync(join(data, "private"));
      expectRefused("retained clean-data is partial or contains an unsafe state directory");
      for (const directory of ["state", "release/runtime-profiles", "release/runtime-environments"]) {
        mkdirSync(join(data, directory), { recursive: true });
      }
      const [setup, record, profile, candidate] = ["private/onboard-clean-v1.conf", "release/current.clean-v1.json",
        "release/runtime-profile.active", "release/candidate.clean-v1.json"] as const;
      for (const file of [setup, record, profile, candidate]) writeFileSync(join(data, file), "", { mode: 0o600 });
      for (const [refusal, foreign] of [
        ["clean-data root must be owned by fixed Authority UID/GID", "."],
        ["state directory has an unexpected Authority UID/GID", "state"],
        ["retained release directory must preserve its root-owned control boundary", "release"],
        ["retained onboarding setup file has an unexpected Authority UID/GID", setup],
        ["accepted retained release record must preserve its root-owned control boundary", record],
        ["active retained runtime profile must preserve its root-owned control boundary", profile],
      ] as const) expectRefused(refusal, foreign);
      expectRefused("a candidate release is present");
      rmSync(join(data, candidate));
      mkdirSync(join(data, ".authority-operation-lock"));
      expectRefused("an Authority operation lock is present");
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  it("keeps the parent guard through onboarding resume and refuses a host that is not terminal green", () => {
    const root = mkdtempSync(join(tmpdir(), "echo-restore-handoff-"));
    try {
      mkdirSync(join(root, "release"), { mode: 0o700 });
      writeFileSync(join(root, "release", "clean-v1-release.py"), "# fixture\n");
      writeFileSync(join(root, "release", "clean-v1-runtime-profile.py"), "# fixture\n");
      const original = restoreScript();
      const materializer = /^restore_or_no_op\(\) \{\n.*?^\}/ms;
      expect(original).toMatch(materializer);
      writeFileSync(join(root, "restore.sh"), original.replace(ROOT_CHECK, ": # isolated handoff proof").replace(materializer, "restore_or_no_op() { return 0; }"));
      writeFileSync(join(root, "onboard-clean-v1.sh"), `#!/usr/bin/env bash
set -euo pipefail
guard="$ECHO_TEST_DEPLOY/.staging-release-guard"
test -f "$guard/owner-pid" || exit 42
if mkdir "$guard" 2>/dev/null; then exit 43; fi
if [[ "$1" == resume ]]; then
  test "\${ECHO_CLEAN_PARENT_GUARD_PID:-}" = "$PPID" || exit 44
  printf 'terminal_green=%s\\n' "$ECHO_TEST_GREEN" > "$ECHO_TEST_DEPLOY/status"
else
  cat "$ECHO_TEST_DEPLOY/status"
fi
`, { mode: 0o700 });
      const resume = (green: boolean) => spawnSync("bash", [join(root, "restore.sh"), "resume", "--deploy-dir", root], {
        encoding: "utf8", env: { ...process.env, ECHO_TEST_DEPLOY: root, ECHO_TEST_GREEN: String(green) },
      });
      const result = resume(true);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain("terminal_green=true");
      expect(() => readFileSync(join(root, ".staging-release-guard", "owner-pid"))).toThrow();
      expect(resume(false)).toMatchObject({ status: 1, stderr: expect.stringContaining("the Authority is not terminal green") });
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  it("restores a selected staging connector profile from its digest alone", () => {
    const recovery = /^require_staging_connector_rehearsal_recovery_state\(\) \{\n.*?<<'PY'\n(.*?\n)PY\n/ms.exec(restoreScript());
    expect(recovery).not.toBeNull();
    const root = mkdtempSync(join(tmpdir(), "echo-restore-connector-profile-"));
    try {
      const sorted = (value: unknown): unknown => value === null || typeof value !== "object" ? value
        : Object.fromEntries(Object.entries(value).sort(([left], [right]) => left < right ? -1 : 1).map(([key, child]) => [key, sorted(child)]));
      const canonical = JSON.stringify(sorted({
        schema_version: 3, kind: "echo-staging-connector-rehearsal-profile-v3", read_policy: "initial-owner-jira-pointer-v3",
        jira: { cloud_id: "11111111-1111-4111-8111-111111111111", integration_key: "jira", project: "ECHO" },
      }));
      const digest = `sha256:${createHash("sha256").update(canonical).digest("hex")}`;
      const environment = join(root, "runtime.env");
      const setup = join(root, "onboard-clean-v1.conf");
      const profile = join(root, "staging-connector-rehearsal.json");
      const run = () => spawnSync("python3", ["-", environment, setup, profile], { input: recovery![1], encoding: "utf8" });
      writeFileSync(environment, "ECHO_STAGING_CONNECTOR_REHEARSAL_PROFILE_FILE=/echo-clean/private/staging-connector-rehearsal.json\n");
      writeFileSync(setup, `staging_connector_rehearsal_profile_sha256=${digest}\n`);
      writeFileSync(profile, `${canonical}\n`, { mode: 0o600 });
      expect(run()).toMatchObject({ status: 0, stdout: "enabled\n" });
      writeFileSync(setup, `staging_connector_rehearsal_profile_sha256=sha256:${"0".repeat(64)}\n`);
      expect(run().status).toBe(1);
      writeFileSync(environment, "ECHO_STAGING_CONNECTOR_REHEARSAL_PROFILE_FILE=\n");
      writeFileSync(setup, "");
      expect(run().status).toBe(1);
      rmSync(profile);
      expect(run()).toMatchObject({ status: 0, stdout: "disabled\n" });
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  it("reads no secret value and names no stored credential", () => {
    expect(restoreScript()).not.toMatch(/get-secret-value|oidc-client-secret|nango-secret-key/i);
  });
});
