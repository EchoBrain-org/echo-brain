import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  linkSync,
  lstatSync,
  readlinkSync,
  realpathSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import {
  CLEAN_V1_RUNTIME_PROFILE_FILES,
  cleanReleaseRecord,
  cleanRuntimeProfile,
  deployRuntimeProfileFiles,
} from "../support/clean-v1-release.js";
import { canonicalJsonForTest as canonicalJson } from "../support/test-canonical-json.js";

const REPO = resolve(import.meta.dirname, "../..");
const DEPLOYMENT = "deploy/organization-authority";
// The Nango secret key fixture: a bounded visible-ASCII private credential.
const NANGO_SECRET_KEY = "nango-secret-key-fixture-must-never-print";
const fixtureRoots: string[] = [];

function deploymentFile(name: string): string {
  return readFileSync(resolve(REPO, DEPLOYMENT, name), "utf8");
}

function runtimeProfile(sourceSha: string) {
  return cleanRuntimeProfile(sourceSha, deployRuntimeProfileFiles());
}

function releaseRecord({
  image,
  profile,
  releaseId,
  source,
}: {
  image: string;
  profile: ReturnType<typeof runtimeProfile>;
  releaseId: string;
  source: string;
}): string {
  return `${canonicalJson(cleanReleaseRecord({
    release_id: releaseId,
    source_sha: source,
    authority_image: { reference: image },
    person_client: {
      artifact_sha256: "b".repeat(64),
      artifact_url: "https://downloads.example/echo-brain-person-client.tgz",
    },
    runtime_profile: { artifact_sha256: profile.digest },
  }))}\n`;
}

function directorySnapshot(root: string, relative = ""): string[][] {
  const path = join(root, relative);
  const metadata = lstatSync(path);
  const content = metadata.isSymbolicLink() ? readlinkSync(path)
    : metadata.isFile() ? createHash("sha256").update(readFileSync(path)).digest("hex") : "";
  return [[relative, metadata.mode.toString(8), content], ...(metadata.isDirectory()
    ? readdirSync(path).sort().flatMap((name) => directorySnapshot(root, join(relative, name)))
    : [])];
}

async function waitForFile(path: string): Promise<void> {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    if (existsSync(path)) return;
    await new Promise((resolveWait) => setTimeout(resolveWait, 10));
  }
  throw new Error(`timed out waiting for test marker ${path}`);
}

function copyDeployment(root: string): string {
  const deploy = join(root, "deploy", "organization-authority");
  mkdirSync(join(deploy, "release"), { recursive: true });
  for (const file of ["onboard-clean-v1.sh", ...CLEAN_V1_RUNTIME_PROFILE_FILES]) {
    copyFileSync(resolve(REPO, DEPLOYMENT, file), join(deploy, file));
  }
  for (const tool of ["clean-v1-release.py", "clean-v1-runtime-profile.py"]) {
    copyFileSync(resolve(REPO, "deploy/release", tool), join(deploy, "release", tool));
  }
  chmodSync(join(deploy, "onboard-clean-v1.sh"), 0o755);
  return deploy;
}

function preparedStatusFixture() {
  const root = mkdtempSync(join(tmpdir(), "echo-clean-status-"));
  fixtureRoots.push(root);
  const deploy = copyDeployment(root);
  const privateDir = join(deploy, "clean-data", "private");
  const stateCredentialDir = join(
    deploy,
    "clean-data",
    "state",
    "credentials",
  );
  const durableSentinel = join(deploy, "clean-data", "state", "durable-sentinel");
  const releaseDir = join(deploy, "clean-data", "release");
  const bin = join(root, "bin");
  const calls = join(root, "docker-calls");
  const failedUpMarker = join(root, "failed-first-up");
  const installWaitMarker = join(root, "credential-install-waiting");
  const installReleaseMarker = join(root, "credential-install-release");
  const finalizedMarker = join(root, "finalized");
  const credentialsInstalledMarker = join(root, "credentials-installed");
  const runtimeStoppedMarker = join(root, "runtime-stopped");
  const extractionStoppedMarker = join(root, "extraction-stopped");
  const image = "123456789012.dkr.ecr.us-west-2.amazonaws.com/echo-brain/authority@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const source = "c".repeat(40);
  const releaseId = "clean-v1-status-test";
  const profile = runtimeProfile(source);
  mkdirSync(privateDir, { recursive: true });
  mkdirSync(stateCredentialDir, { recursive: true });
  mkdirSync(releaseDir, { recursive: true });
  mkdirSync(bin, { recursive: true });
  const record = releaseRecord({ image, profile, releaseId, source });
  writeFileSync(join(releaseDir, "current.clean-v1.json"), record);
  const profilesDir = join(releaseDir, "runtime-profiles");
  const environmentsDir = join(releaseDir, "runtime-environments");
  mkdirSync(profilesDir, { recursive: true });
  mkdirSync(environmentsDir, { recursive: true });
  writeFileSync(join(profilesDir, `${releaseId}.profile`), profile.bytes);
  writeFileSync(join(releaseDir, "runtime-profile.active"), profile.bytes);
  for (const name of CLEAN_V1_RUNTIME_PROFILE_FILES) {
    writeFileSync(join(deploy, name), profile.files[name]);
  }
  const environmentRecord = [
    `ECHO_CLEAN_AUTHORITY_IMAGE=${image}`,
    `ECHO_CLEAN_RELEASE_ID=${releaseId}`,
    `ECHO_CLEAN_RUNTIME_PROFILE_SHA256=${profile.digest}`,
    "ECHO_CLEAN_RUNTIME_PROFILE_VERSION=clean-v1-profile-1",
    // An older prepare wrote this retired switch; nothing reads it now.
    "ECHO_STAGING_JOURNEY_CONTENT_TELEMETRY_V1=false",
  ].join("\n") + "\n";
  writeFileSync(
    join(deploy, ".env.clean-v1"),
    environmentRecord,
  );
  writeFileSync(
    join(environmentsDir, `${releaseId}.env`),
    environmentRecord,
  );
  chmodSync(privateDir, 0o700);
  const privateFiles: Record<string, string> = {
    "onboard-clean-v1.conf": `runtime_user=${execFileSync("id", ["-un"]).toString().trim()}\nauthority_url=https://authority.example\n`,
    "oidc-config.json": "fixture",
    "oidc-client-secret": "fixture",
    "nango-secret-key": NANGO_SECRET_KEY,
    "llm-credential-source": "b".repeat(43),
  };
  for (const [name, value] of Object.entries(privateFiles)) {
    writeFileSync(join(privateDir, name), value);
    chmodSync(join(privateDir, name), 0o600);
  }
  chmodSync(stateCredentialDir, 0o700);
  writeFileSync(
    join(stateCredentialDir, "llm-credential"),
    privateFiles["llm-credential-source"]!,
    { mode: 0o600 },
  );
  writeFileSync(durableSentinel, "durable-work-must-survive");
  const fakeDocker = join(bin, "docker");
  writeFileSync(
    fakeDocker,
    `#!/usr/bin/env bash
set -eu
printf '%s\\n' "$*" >> ${JSON.stringify(calls)}
if [[ "$1" == compose && "$2" == version ]]; then exit 0; fi
if [[ "$1" == compose ]]; then
  case " $* " in
    *" up -d --no-build --wait --wait-timeout 90 "*)
      rm -f ${JSON.stringify(extractionStoppedMarker)}
      if [[ "$ECHO_FAKE_FAIL_FIRST_UP" == true && ! -f ${JSON.stringify(failedUpMarker)} ]]; then
        touch ${JSON.stringify(failedUpMarker)}
        exit 1
      fi
      rm -f ${JSON.stringify(runtimeStoppedMarker)}
      exit 0
      ;;
    *" down "*) touch ${JSON.stringify(runtimeStoppedMarker)}; exit 0 ;;
    *" stop -t 30 authority "*)
      [[ "$ECHO_FAKE_FAIL_EXTRACTION_STOP" != true ]] || exit 1
      touch ${JSON.stringify(extractionStoppedMarker)}
      exit 0
      ;;
    *" restart proxy "*)
      [[ "$ECHO_FAKE_FAIL_PROXY_RESTART" != true ]] || exit 1
      exit 0
      ;;
    *"services/organization-authority/dist/clean-extraction-attempts-main.js "*)
      if [[ "$ECHO_FAKE_FAIL_EXTRACTION_GRANT" == true ]]; then exit 1; fi
      if [[ " $* " == *" retry "* ]]; then
        [[ -f ${JSON.stringify(extractionStoppedMarker)} ]] || exit 1
        printf '%s\\n' '{"kind":"echo-extraction-attempt-recovery-v1","schema_version":1,"action":"retry","outcome":"authorized"}'
      else
        printf '%s\\n' '{"kind":"echo-extraction-attempt-recovery-v1","schema_version":1,"action":"status","attempts":[]}'
      fi
      exit 0
      ;;
    *" credentials-install "*)
      install -m 0600 ${JSON.stringify(join(privateDir, "llm-credential-source"))} ${JSON.stringify(join(stateCredentialDir, "llm-credential"))}
      touch ${JSON.stringify(credentialsInstalledMarker)}
      if [[ "$ECHO_FAKE_WAIT_DURING_INSTALL" == true ]]; then
        printf '%s\n' "$PPID" > ${JSON.stringify(`${installWaitMarker}.tmp`)}
        mv ${JSON.stringify(`${installWaitMarker}.tmp`)} ${JSON.stringify(installWaitMarker)}
        wait_attempts=0
        while [[ ! -f ${JSON.stringify(installReleaseMarker)} && "$wait_attempts" -lt 500 ]]; do
          sleep 0.01
          wait_attempts=$((wait_attempts + 1))
        done
        [[ -f ${JSON.stringify(installReleaseMarker)} ]] || exit 1
      fi
      printf '%s\\n' '{"ok":true,"credentials_ready":true}'
      exit 0
      ;;
    *" finalize "*) touch ${JSON.stringify(finalizedMarker)}; exit 0 ;;
    *" run "*)
      if [[ -f ${JSON.stringify(finalizedMarker)} && -n "$ECHO_FAKE_SETUP_STATUS_AFTER_FINALIZE" ]]; then
        printf '%s\\n' "$ECHO_FAKE_SETUP_STATUS_AFTER_FINALIZE"
      elif [[ -f ${JSON.stringify(credentialsInstalledMarker)} && -n "$ECHO_FAKE_SETUP_STATUS_AFTER_CREDENTIALS" ]]; then
        printf '%s\\n' "$ECHO_FAKE_SETUP_STATUS_AFTER_CREDENTIALS"
      else
        printf '%s\\n' "$ECHO_FAKE_SETUP_STATUS"
      fi
      exit 0
      ;;
    *" ps -aq authority "*) printf '%s\\n' fake-authority; exit 0 ;;
    *" ps -q authority "*)
      [[ "$ECHO_FAKE_FAIL_AUTHORITY_PS" != true ]] || exit 1
      [[ ! -f ${JSON.stringify(runtimeStoppedMarker)} ]] || exit 0
      printf '%s\\n' fake-authority; exit 0 ;;
    *" ps -q proxy "*) printf '%s\\n' fake-proxy; exit 0 ;;
  esac
  exit 0
fi
if [[ "$1" == image && "$2" == inspect ]]; then
  if [[ "$*" == *org.echobrain.authority.config-capability.staging-claude-account-v1* ]]; then
    printf '%s\\n' "$ECHO_FAKE_PERSONAL_CLAUDE_CAPABILITY"; exit 0
  fi
  if [[ "$*" == *org.echobrain.authority.config-capability.langsmith-persistent-v1* ]]; then
    if [[ "$*" == *sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb ]]; then
      printf '%s\\n' "$ECHO_FAKE_LANGSMITH_RUNNING_CAPABILITY"
    else
      printf '%s\\n' "$ECHO_FAKE_LANGSMITH_ACCEPTED_CAPABILITY"
    fi
    exit 0
  fi
  if [[ "$*" == *RepoDigests* ]]; then printf '%s\\n' "$ECHO_FAKE_REPO_DIGEST"; exit 0; fi
  if [[ "$*" == *org.opencontainers.image.revision* ]]; then printf '%s\\n' "$ECHO_FAKE_SOURCE"; exit 0; fi
  printf '%s\\n' sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
  exit 0
fi
if [[ "$1" == run && "$*" == *claudeAccountEnvironmentV1* ]]; then
  [[ "$ECHO_FAKE_PERSONAL_CLAUDE_SIGNED_IN" == true ]]; exit $?
fi
if [[ "$1" == run && "$*" == *"auth login --claudeai"* ]]; then exit 0; fi
if [[ "$1" == inspect ]]; then
  if [[ "$*" == *io.echo-brain.release-id* ]]; then printf '%s\\n' "$ECHO_FAKE_RELEASE_ID"; exit 0; fi
  if [[ "$*" == *io.echo-brain.runtime-profile-sha256* ]]; then printf '%s\\n' "$ECHO_FAKE_RUNTIME_PROFILE_SHA256"; exit 0; fi
  if [[ "$*" == *.State.Running* ]]; then
    if [[ -f ${JSON.stringify(extractionStoppedMarker)} || -f ${JSON.stringify(runtimeStoppedMarker)} ]]; then printf '%s\\n' false; else printf '%s\\n' "$ECHO_FAKE_RUNNING"; fi
    exit 0
  fi
  if [[ "$*" == *.State.Health* ]]; then printf '%s\\n' "$ECHO_FAKE_HEALTH"; exit 0; fi
  if [[ "$*" == *.Image* ]]; then printf '%s\\n' sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb; exit 0; fi
fi
exit 1
`,
  );
  chmodSync(fakeDocker, 0o755);
  writeFileSync(
    join(bin, "mountpoint"),
    "#!/usr/bin/env bash\nexit 0\n",
  );
  chmodSync(join(bin, "mountpoint"), 0o755);
  writeFileSync(
    join(bin, "systemctl"),
    "#!/usr/bin/env bash\n[[ \"$1 $2\" == 'is-active --quiet' ]]\n",
  );
  chmodSync(join(bin, "systemctl"), 0o755);
  writeFileSync(
    join(bin, "stat"),
    `#!/usr/bin/env bash
if [[ -n "$ECHO_FAKE_UNSAFE_SOURCE_OWNER" && "$1 $2" == '-c %u' && "$3" == */"$ECHO_FAKE_UNSAFE_SOURCE_OWNER" ]]; then
  printf '%s\\n' 999999
  exit 0
fi
exec /usr/bin/stat "$@"
`,
  );
  chmodSync(join(bin, "stat"), 0o755);
  writeFileSync(
    join(bin, "cp"),
    `#!/usr/bin/env bash
if [[ "$ECHO_FAKE_FAIL_REHEARSAL_ARCHIVE" == true && "$*" == *"clean-data/."* && "$*" == *"retired-rehearsals"* ]]; then
  exit 1
fi
exec /bin/cp "$@"
`,
  );
  chmodSync(join(bin, "cp"), 0o755);
  writeFileSync(
    join(bin, "install"),
    `#!/usr/bin/env bash
printf 'install %s\\n' "$*" >> ${JSON.stringify(calls)}
exec /usr/bin/install "$@"
`,
  );
  chmodSync(join(bin, "install"), 0o755);
  const environment = (overrides: Record<string, string>) => ({
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    ECHO_FAKE_REPO_DIGEST: image,
    ECHO_FAKE_SOURCE: source,
    ECHO_FAKE_RELEASE_ID: releaseId,
    ECHO_FAKE_RUNTIME_PROFILE_SHA256: profile.digest,
    ECHO_FAKE_RUNNING: "true",
    ECHO_FAKE_FAIL_AUTHORITY_PS: "false",
    ECHO_FAKE_FAIL_EXTRACTION_STOP: "false",
    ECHO_FAKE_FAIL_EXTRACTION_GRANT: "false",
    ECHO_FAKE_FAIL_PROXY_RESTART: "false",
    ECHO_FAKE_HEALTH: "healthy",
    ECHO_FAKE_LANGSMITH_RUNNING_CAPABILITY: "true",
    ECHO_FAKE_LANGSMITH_ACCEPTED_CAPABILITY: "true",
    ECHO_FAKE_PERSONAL_CLAUDE_CAPABILITY: "true",
    ECHO_FAKE_PERSONAL_CLAUDE_SIGNED_IN: "true",
    ECHO_FAKE_SETUP_STATUS: '{"next_step":"complete"}',
    ECHO_FAKE_SETUP_STATUS_AFTER_FINALIZE: "",
    ECHO_FAKE_SETUP_STATUS_AFTER_CREDENTIALS: "",
    ECHO_FAKE_FAIL_FIRST_UP: "false",
    ECHO_FAKE_FAIL_REHEARSAL_ARCHIVE: "false",
    ECHO_FAKE_WAIT_DURING_INSTALL: "false",
    ECHO_FAKE_UNSAFE_SOURCE_OWNER: "",
    ...overrides,
  });
  const run = (
    command:
      | "activate-provider-credentials"
      | "extraction-attempts"
      | "retry-extraction"
      | "langsmith-tracing"
      | "personal-claude"
      | "replace-rehearsal"
      | "stage-rehearsal-inputs"
      | "prepare-rehearsal"
      | "status"
      | "continue-staged-initial-onboarding"
      | "resume",
    overrides: Record<string, string> = {},
    args: readonly string[] = [],
  ) =>
    spawnSync("bash", [join(deploy, "onboard-clean-v1.sh"), command, ...args], {
      encoding: "utf8",
      env: environment(overrides),
    });
  const spawnRun = (
    command: "activate-provider-credentials",
    overrides: Record<string, string>,
    args: readonly string[],
  ) =>
    spawn("bash", [join(deploy, "onboard-clean-v1.sh"), command, ...args], {
      env: environment(overrides),
      stdio: ["ignore", "pipe", "pipe"],
    });
  return {
    root,
    deploy,
    privateDir,
    stateCredentialDir,
    durableSentinel,
    releaseDir,
    calls,
    installWaitMarker,
    runtimeStoppedMarker,
    profile,
    releaseId,
    run,
    spawnRun,
    terminalLogin: () => spawnSync('python3', ['-c', `
import errno, os, pty, sys
pid, fd = pty.fork()
if pid == 0: os.execvp('bash', ['bash', sys.argv[1], 'personal-claude', 'login'])
while True:
    try: chunk = os.read(fd, 4096)
    except OSError as error:
        if error.errno == errno.EIO: break
        raise
    if not chunk: break
    os.write(1, chunk)
os.close(fd)
_, status = os.waitpid(pid, 0)
sys.exit(os.waitstatus_to_exitcode(status))
`, join(deploy, 'onboard-clean-v1.sh')], { encoding: 'utf8', env: environment({}), timeout: 20_000 }),
  };
}

// Only the fixture notes: a local .DS_Store in demo/meetings is no meeting.
const REHEARSAL_MEETING_FILES = readdirSync(resolve(REPO, "demo/meetings")).filter((name) => name.endsWith(".json")).sort();
const STAGING_CONNECTOR_PROFILE = {
  schema_version: 3,
  kind: "echo-staging-connector-rehearsal-profile-v3",
  read_policy: "initial-owner-jira-pointer-v3",
  jira: {
    cloud_id: "A8C0E112-6F72-4A0E-9C12-B7D8439F0ABC",
    integration_key: "Jira_Staging",
    project: "ECHO_CORE",
  },
};

function rehearsalInputs(
  fixture: ReturnType<typeof preparedStatusFixture>,
  operationId: string,
  connector = false,
) {
  const nonsecret = join(fixture.root, `${operationId}-nonsecret`);
  const meetings = join(fixture.root, `${operationId}-meetings`);
  mkdirSync(nonsecret, { mode: 0o700 });
  mkdirSync(meetings, { mode: 0o700 });
  const manifest = {
    authority_host: "authority-staging.echobrain.org",
    aws_region: "us-west-2",
    kind: "echo-clean-v1-onboarding-input-v1",
    organization_name: "Test Org",
    owner_display_name: "Founder",
    owner_email: "founder@example.com",
    runtime_user: execFileSync("id", ["-un"]).toString().trim(),
    schema_version: 1,
    nango_integration_key: "slack",
    ...(connector ? { staging_connector_rehearsal: STAGING_CONNECTOR_PROFILE } : {}),
  };
  writeFileSync(join(nonsecret, "onboarding.clean-v1.json"), `${JSON.stringify(manifest)}\n`, { mode: 0o600 });
  writeFileSync(join(nonsecret, "release.json"), readFileSync(join(fixture.releaseDir, "current.clean-v1.json")), { mode: 0o600 });
  writeFileSync(join(nonsecret, "runtime-profile.json"), fixture.profile.bytes, { mode: 0o600 });
  for (const name of REHEARSAL_MEETING_FILES) {
    writeFileSync(join(meetings, name), readFileSync(resolve(REPO, "demo/meetings", name)), { mode: 0o600 });
  }
  return {
    nonsecret,
    meetings,
    stage: join(fixture.deploy, "rehearsal-inputs", operationId),
  };
}

function configureReusableProviderInputs(
  fixture: ReturnType<typeof preparedStatusFixture>,
) {
  writeFileSync(
    join(fixture.privateDir, "oidc-config.json"),
    `${JSON.stringify({ redirect_uri: "https://authority-staging.echobrain.org/v2/session/oidc/callback" })}\n`,
    { mode: 0o600 },
  );
  writeFileSync(
    join(fixture.privateDir, "onboard-clean-v1.conf"),
    readFileSync(join(fixture.privateDir, "onboard-clean-v1.conf"), "utf8") +
      "owner_email=founder@example.com\nauthority_host=authority-staging.echobrain.org\naws_region=us-west-2\nnango_integration_key=slack\n",
    { mode: 0o600 },
  );
}

function stageRehearsalInputs(
  fixture: ReturnType<typeof preparedStatusFixture>,
  operationId: string,
) {
  const inputs = rehearsalInputs(fixture, operationId);
  const result = fixture.run("stage-rehearsal-inputs", {}, [
    "--operation-id", operationId,
    "--artifact-sha256", "b".repeat(64),
    "--input-dir", inputs.nonsecret,
    "--staging-synthetic-meetings-dir", inputs.meetings,
  ]);
  expect(result.status, result.stderr).toBe(0);
  return inputs;
}

/** A private provider-credential input holding nextLlm, and a check that it left no trace. */
function providerCredentialInput(
  fixture: ReturnType<typeof preparedStatusFixture>,
  nextLlm: string,
) {
  const inputDir = join(fixture.root, "provider-credentials");
  const source = join(fixture.privateDir, "llm-credential-source");
  const active = join(fixture.stateCredentialDir, "llm-credential");
  const previousSource = readFileSync(source, "utf8");
  const previousActive = readFileSync(active, "utf8");
  mkdirSync(inputDir, { mode: 0o700 });
  writeFileSync(join(inputDir, "llm-credential"), nextLlm, { mode: 0o600 });
  const expectRestored = () => {
    expect(readFileSync(source, "utf8")).toBe(previousSource);
    expect(readFileSync(active, "utf8")).toBe(previousActive);
    expect(readFileSync(fixture.durableSentinel, "utf8")).toBe("durable-work-must-survive");
    expect(readFileSync(fixture.calls, "utf8")).not.toContain(nextLlm);
  };
  return { inputDir, expectRestored };
}

afterEach(() => {
  while (fixtureRoots.length) {
    rmSync(fixtureRoots.pop()!, { force: true, recursive: true });
  }
});

describe("clean-v1 Organization Authority deployment profile", () => {
  function personalClaudeFixture() {
    const fixture = preparedStatusFixture();
    const setup = join(fixture.privateDir, 'onboard-clean-v1.conf');
    writeFileSync(setup, readFileSync(setup, 'utf8').replace('https://authority.example', 'https://authority-staging.echobrain.org'));
    const home = join(fixture.privateDir, 'claude-account');
    mkdirSync(home, { mode: 0o700 });
    mkdirSync(join(home, '.claude'), { mode: 0o700 });
    const credential = join(home, '.claude', 'synthetic-native-session');
    writeFileSync(credential, 'native-owned-never-print', { mode: 0o600 });
    const run: typeof fixture.run = (command, overrides = {}, args = []) =>
      fixture.run(command, {
        ECHO_FAKE_SETUP_STATUS: '{"next_step":"enable_personal_claude","source_admission_present":false}',
        ...overrides,
      }, args);
    return { ...fixture, run, home, credential, selection: join(fixture.privateDir, 'personal-claude.json') };
  }

  it.each(['enable', 'disable'] as const)('preserves the Claude selection when Authority stop fails during %s', action => {
    const fixture = personalClaudeFixture();
    const before = JSON.stringify({ kind: 'echo-staging-claude-account-v1' });
    if (action === 'disable') writeFileSync(fixture.selection, before, { mode: 0o600 });
    const result = fixture.run('personal-claude', { ECHO_FAKE_FAIL_EXTRACTION_STOP: 'true' }, [action]);
    expect(result.status, result.stderr).toBe(1);
    if (action === 'disable') expect(readFileSync(fixture.selection, 'utf8')).toBe(before);
    else expect(existsSync(fixture.selection)).toBe(false);
    expect(result.stderr).toContain('selection unchanged');
    expect(readFileSync(fixture.calls, 'utf8')).not.toContain('up -d');
  });

  it('leaves Authority stopped when persisting the Claude selection fails', () => {
    const fixture = personalClaudeFixture();
    const wrapper = join(fixture.deploy, 'onboard-clean-v1.sh');
    const mutation = `python3 - "$PRIVATE_DIR" "$RUNTIME_UID" "$RUNTIME_GID" "$action" <<'PY'
import json, os, pathlib, sys, tempfile`;
    const source = readFileSync(wrapper, 'utf8');
    expect(source).toContain(mutation);
    // Fault only the final write; the real preflights, auth and stop still execute.
    writeFileSync(wrapper, source.replace(mutation, "false <<'PY'"));
    const result = fixture.run('personal-claude', {}, ['enable']);
    expect(result.status).toBe(1);
    expect(existsSync(fixture.selection)).toBe(false);
    expect(existsSync(join(fixture.root, 'extraction-stopped'))).toBe(true);
    const calls = readFileSync(fixture.calls, 'utf8');
    expect(calls).toContain('stop -t 30 authority');
    expect(calls).not.toContain('up -d');
  });

  it('selects staging Claude after native auth proof and deletes only the selection on disable', () => {
    const fixture = personalClaudeFixture();
    const enabled = fixture.run('personal-claude', {}, ['enable']);
    expect(enabled.status, enabled.stderr).toBe(0);
    expect(enabled.stdout).toContain('personal_claude_enabled=true');
    expect(JSON.parse(readFileSync(fixture.selection, 'utf8'))).toEqual({ kind: 'echo-staging-claude-account-v1' });
    expect(statSync(fixture.selection).mode & 0o777).toBe(0o600);
    const calls = readFileSync(fixture.calls, 'utf8');
    expect(calls).toContain('--log-driver none --read-only --cap-drop ALL --security-opt no-new-privileges');
    expect(calls).toContain(`src=${realpathSync(fixture.home)},dst=/echo-clean/private/claude-account`);
    expect(calls.indexOf('claudeAccountEnvironmentV1')).toBeLessThan(calls.indexOf('stop -t 30 authority'));
    expect(calls).not.toContain('native-owned-never-print');
    const status = fixture.run('personal-claude', {}, ['status']);
    expect(status.status, status.stderr).toBe(0);
    expect(status.stdout).toContain('personal_claude_signed_in=true');
    expect(status.stdout).toContain('personal_claude_enabled=true');
    expect(status.stdout).toContain('personal_claude_model=claude-sonnet-5-5');
    const disabled = fixture.run('personal-claude', {}, ['disable']);
    expect(disabled.status, disabled.stderr).toBe(0);
    expect(existsSync(fixture.selection)).toBe(false);
    expect(readFileSync(fixture.credential, 'utf8')).toBe('native-owned-never-print');
    expect(readFileSync(fixture.durableSentinel, 'utf8')).toBe('durable-work-must-survive');
  });

  it.each(['enable', 'disable'] as const)('requires a fresh rehearsal to %s Claude after source admission', action => {
    const fixture = personalClaudeFixture();
    if (action === 'disable') writeFileSync(fixture.selection, JSON.stringify({ kind: 'echo-staging-claude-account-v1' }), { mode: 0o600 });
    const result = fixture.run('personal-claude', {
      ECHO_FAKE_SETUP_STATUS: '{"next_step":"complete","source_admission_present":true}',
    }, [action]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('after source admission requires a fresh rehearsal');
    expect(existsSync(fixture.selection)).toBe(action === 'disable');
    expect(readFileSync(fixture.calls, 'utf8')).not.toContain('stop -t 30 authority');
  });

  it('refuses unavailable native auth and invalid or unsafe selections before changing routing', () => {
    for (const problem of ['signed-out', 'invalid', 'unsafe']) {
      const fixture = personalClaudeFixture();
      writeFileSync(fixture.selection, JSON.stringify(problem === 'invalid' ? { kind: 'wrong' } : { kind: 'echo-staging-claude-account-v1' }), { mode: 0o600 });
      if (problem === 'unsafe') chmodSync(fixture.selection, 0o644);
      const before = readFileSync(fixture.selection, 'utf8');
      const result = fixture.run('personal-claude', { ECHO_FAKE_PERSONAL_CLAUDE_SIGNED_IN: String(problem !== 'signed-out') }, ['enable']);
      expect(result.status, problem).toBe(1);
      expect(readFileSync(fixture.selection, 'utf8')).toBe(before);
      expect(readFileSync(fixture.calls, 'utf8')).not.toContain('stop -t');
      expect(result.stdout + result.stderr).not.toContain('native-owned-never-print');
    }
  });

  it('refuses non-staging, drift, release locks, unsupported images and unsafe native homes before auth', () => {
    for (const problem of ['production', 'drift', 'guard', 'capability', 'symlink', 'public-home']) {
      const fixture = personalClaudeFixture();
      if (problem === 'production') {
        const setup = join(fixture.privateDir, 'onboard-clean-v1.conf');
        writeFileSync(setup, readFileSync(setup, 'utf8').replace('https://authority-staging.echobrain.org', 'https://authority.example'));
      }
      if (problem === 'drift') writeFileSync(join(fixture.deploy, '.env.clean-v1'), 'drift\n');
      if (problem === 'guard') mkdirSync(join(fixture.deploy, '.staging-release-guard'), { mode: 0o700 });
      if (problem === 'public-home') chmodSync(fixture.home, 0o755);
      if (problem === 'symlink') { renameSync(fixture.home, `${fixture.home}-old`); symlinkSync(`${fixture.home}-old`, fixture.home); }
      const result = fixture.run('personal-claude', { ECHO_FAKE_PERSONAL_CLAUDE_CAPABILITY: String(problem !== 'capability') }, ['enable']);
      expect(result.status, problem).toBe(1);
      expect(existsSync(fixture.selection)).toBe(false);
      const calls = existsSync(fixture.calls) ? readFileSync(fixture.calls, 'utf8') : '';
      expect(calls, problem).not.toContain('claudeAccountEnvironmentV1');
      expect(calls, problem).not.toContain('stop -t');
    }
  });

  it('requires a human terminal for native login and reports a missing profile without creating it', () => {
    const fixture = personalClaudeFixture();
    rmSync(fixture.home, { recursive: true });
    const status = fixture.run('personal-claude', {}, ['status']);
    expect(status.status, status.stderr).toBe(0);
    expect(status.stdout).toContain('personal_claude_enabled=false');
    expect(status.stdout).toContain('personal_claude_signed_in=false');
    const login = fixture.run('personal-claude', {}, ['login']);
    expect(login.status).toBe(1);
    expect(login.stderr).toContain('native Claude sign-in requires a human terminal');
    expect(existsSync(fixture.home)).toBe(false);
    expect(readFileSync(fixture.calls, 'utf8')).not.toContain('auth login');
  });

  it('runs human login in the isolated native container without selecting a provider or restarting ECHO', () => {
    const fixture = personalClaudeFixture();
    rmSync(fixture.home, { recursive: true });
    const login = fixture.terminalLogin();
    expect(login.status, login.stdout + login.stderr).toBe(0);
    expect(login.stdout).toContain('personal_claude_login_complete=true');
    expect(statSync(fixture.home).mode & 0o777).toBe(0o700);
    expect(statSync(join(fixture.home, '.claude')).mode & 0o777).toBe(0o700);
    expect(existsSync(fixture.selection)).toBe(false);
    const calls = readFileSync(fixture.calls, 'utf8');
    expect(calls).toContain('-it --entrypoint /usr/local/bin/echo-claude-native');
    expect(calls).toContain('auth login --claudeai');
    expect(calls).not.toContain('stop -t');
  });

  const admittedModelFailure = JSON.stringify({
    next_step: 'install_provider_credentials',
    source_admission_present: true,
    llm_credential_valid: false,
    founder_oidc_bound: true,
  });

  it('restores the accepted runtime for Claude sign-in after source admission without reinstalling provider credentials', () => {
    const fixture = personalClaudeFixture();
    const selection = JSON.stringify({ kind: 'echo-staging-claude-account-v1' });
    writeFileSync(fixture.selection, selection, { mode: 0o600 });
    writeFileSync(fixture.runtimeStoppedMarker, '');
    const result = fixture.run('resume', {
      ECHO_FAKE_SETUP_STATUS: admittedModelFailure,
      ECHO_FAKE_PERSONAL_CLAUDE_SIGNED_IN: 'false',
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('personal-claude login');
    expect(result.stdout).not.toContain('personal-claude enable');
    expect(result.stdout).toContain('terminal_green=false');
    expect(existsSync(fixture.runtimeStoppedMarker)).toBe(false);
    expect(readFileSync(fixture.selection, 'utf8')).toBe(selection);
    const calls = readFileSync(fixture.calls, 'utf8');
    expect(calls).not.toMatch(/ down\b| credentials-install | auth login /);
  });

  it.each(['unsafe selection', 'inspection failure', 'unhealthy runtime', 'profile drift'] as const)('refuses Claude recovery on %s without changing providers', problem => {
    const fixture = personalClaudeFixture();
    if (problem === 'unsafe selection') symlinkSync('missing', fixture.selection);
    else writeFileSync(fixture.selection, JSON.stringify({ kind: 'echo-staging-claude-account-v1' }), { mode: 0o600 });
    const result = fixture.run('resume', {
      ECHO_FAKE_SETUP_STATUS: admittedModelFailure,
      ECHO_FAKE_FAIL_AUTHORITY_PS: String(problem === 'inspection failure'),
      ...(problem === 'unhealthy runtime' ? { ECHO_FAKE_HEALTH: 'unhealthy' } : {}),
      ...(problem === 'profile drift' ? { ECHO_FAKE_RUNTIME_PROFILE_SHA256: 'drift' } : {}),
    });
    expect(result.status, result.stderr).toBe(1);
    expect(result.stdout).not.toContain('personal-claude login');
    expect(readFileSync(fixture.calls, 'utf8')).not.toMatch(/ down\b| up -d | credentials-install | auth login /);
  });

  it('still installs the file credential on admitted staging without a Claude selection', () => {
    const fixture = personalClaudeFixture();
    const result = fixture.run('resume', {
      ECHO_FAKE_SETUP_STATUS: admittedModelFailure,
      ECHO_FAKE_SETUP_STATUS_AFTER_CREDENTIALS: '{"next_step":"ready_to_start"}',
    });
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(fixture.calls, 'utf8').match(/ credentials-install /g)).toHaveLength(1);
    expect(result.stdout).not.toContain('personal-claude login');
    expect(existsSync(fixture.selection)).toBe(false);
  });

  it('pauses for Claude before founder login and lets the operator reauthenticate without disabling it', () => {
    const fixture = personalClaudeFixture();
    const paused = fixture.run('resume');
    expect(paused.status, paused.stderr).toBe(0);
    expect(paused.stdout).toContain('enable_personal_claude');
    expect(paused.stdout).toContain('personal-claude login');
    expect(fixture.terminalLogin().status).toBe(0);
    const enabled = fixture.run('personal-claude', {}, ['enable']);
    expect(enabled.status, enabled.stderr).toBe(0);
    expect(existsSync(fixture.selection)).toBe(true);
    expect(fixture.terminalLogin().status).toBe(0);
    expect(existsSync(fixture.selection)).toBe(true);
    expect(readFileSync(fixture.calls, 'utf8')).not.toContain(' finalize ');
  });

  it('enables personal Claude on the exact staged tuple without promoting or changing the accepted release', () => {
    const fixture = personalClaudeFixture();
    const acceptedPath = join(fixture.releaseDir, 'current.clean-v1.json');
    const acceptedBytes = readFileSync(acceptedPath, 'utf8');
    const accepted = JSON.parse(acceptedBytes) as { authority_image: { reference: string } };
    const profile = runtimeProfile('d'.repeat(40));
    const releaseId = 'clean-v1-personal-claude-candidate';
    writeFileSync(join(fixture.releaseDir, 'candidate.clean-v1.json'), releaseRecord({ image: accepted.authority_image.reference, profile, releaseId, source: 'd'.repeat(40) }));
    writeFileSync(join(fixture.releaseDir, 'runtime-profiles', `${releaseId}.profile`), profile.bytes);
    writeFileSync(join(fixture.releaseDir, 'runtime-profile.active'), profile.bytes);
    const environment = readFileSync(join(fixture.deploy, '.env.clean-v1'), 'utf8').replace(fixture.releaseId, releaseId).replace(fixture.profile.digest, profile.digest);
    writeFileSync(join(fixture.deploy, '.env.clean-v1'), environment);
    writeFileSync(join(fixture.releaseDir, 'runtime-environments', `${releaseId}.env`), environment);
    const result = fixture.run('personal-claude', { ECHO_FAKE_SOURCE: 'd'.repeat(40), ECHO_FAKE_RELEASE_ID: releaseId, ECHO_FAKE_RUNTIME_PROFILE_SHA256: profile.digest }, ['enable']);
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(acceptedPath, 'utf8')).toBe(acceptedBytes);
    expect(JSON.parse(readFileSync(fixture.selection, 'utf8'))).toEqual({ kind: 'echo-staging-claude-account-v1' });
  });

  it('refuses persistent tracing before secret entry when the running or rollback image is incompatible', () => {
    for (const unsupported of ['ECHO_FAKE_LANGSMITH_RUNNING_CAPABILITY', 'ECHO_FAKE_LANGSMITH_ACCEPTED_CAPABILITY']) {
      const fixture = preparedStatusFixture();
      const setup = join(fixture.privateDir, 'onboard-clean-v1.conf');
      writeFileSync(setup, readFileSync(setup, 'utf8').replace('https://authority.example', 'https://authority-staging.echobrain.org'));
      const selection = join(fixture.privateDir, 'langsmith-tracing.json');
      writeFileSync(selection, 'unchanged-private-selection', { mode: 0o600 });
      const result = fixture.run('langsmith-tracing', { [unsupported]: '<no value>' }, ['--project', 'echo-staging', '--region', 'us', '--until-disabled']);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('persistent LangSmith tracing requires compatible running and accepted images');
      expect(result.stderr).not.toContain('key');
      expect(readFileSync(selection, 'utf8')).toBe('unchanged-private-selection');
      expect(readFileSync(fixture.calls, 'utf8')).not.toContain('stop -t');
    }
  });

  it('enables persistent tracing only when both images support it, and keeps old-image disable working', () => {
    const fixture = preparedStatusFixture();
    const setup = join(fixture.privateDir, 'onboard-clean-v1.conf');
    writeFileSync(setup, readFileSync(setup, 'utf8').replace('https://authority.example', 'https://authority-staging.echobrain.org'));
    writeFileSync(join(fixture.root, 'getpass.py'), "class GetPassWarning(Warning): pass\ndef getpass(prompt): return 'private-fixture-langsmith-key'\n");
    const enabled = fixture.run('langsmith-tracing', { PYTHONPATH: fixture.root }, ['--project', 'echo-staging', '--region', 'us', '--until-disabled']);
    expect(enabled.status, enabled.stderr).toBe(0);
    const selection = join(fixture.privateDir, 'langsmith-tracing.json');
    expect(statSync(selection).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(selection, 'utf8'))).toEqual({ project: 'echo-staging', region: 'us', api_key: 'private-fixture-langsmith-key', expires_at: null });
    expect(enabled.stdout + enabled.stderr).not.toContain('private-fixture-langsmith-key');
    const disabled = fixture.run('langsmith-tracing', { ECHO_FAKE_LANGSMITH_RUNNING_CAPABILITY: '<no value>', ECHO_FAKE_LANGSMITH_ACCEPTED_CAPABILITY: '<no value>' }, ['--disable']);
    expect(disabled.status, disabled.stderr).toBe(0);
    expect(existsSync(selection)).toBe(false);
    const timed = fixture.run('langsmith-tracing', { PYTHONPATH: fixture.root, ECHO_FAKE_LANGSMITH_RUNNING_CAPABILITY: '<no value>', ECHO_FAKE_LANGSMITH_ACCEPTED_CAPABILITY: '<no value>' }, ['--project', 'echo-staging', '--region', 'eu', '--hours', '2']);
    expect(timed.status, timed.stderr).toBe(0);
    expect(statSync(selection).mode & 0o777).toBe(0o600);
    const value = JSON.parse(readFileSync(selection, 'utf8')) as Record<string, string>;
    expect(value).toMatchObject({ project: 'echo-staging', region: 'eu', api_key: 'private-fixture-langsmith-key' });
    expect(Date.parse(value.expires_at!) - Date.now()).toBeGreaterThan(7_100_000);
    expect(Date.parse(value.expires_at!) - Date.now()).toBeLessThanOrEqual(7_200_000);
    expect(timed.stdout + timed.stderr).not.toContain('private-fixture-langsmith-key');
  });

  it('requires exactly one hosted tracing duration before touching the runtime or selection', () => {
    for (const duration of [[], ['--hours', '2', '--until-disabled'], ['--hours', '', '--until-disabled'],
      ['--until-disabled', '--until-disabled'], ['--hours', '2', '--hours', '3'], ['--hours', '25'],
      ['--until-disabled', '--disable']]) {
      const fixture = preparedStatusFixture();
      const selection = join(fixture.privateDir, 'langsmith-tracing.json');
      writeFileSync(selection, 'private-fixture-key', { mode: 0o600 });
      const result = fixture.run('langsmith-tracing', {}, ['--project', 'echo-staging', '--region', 'us', ...duration]);
      expect(result.status, result.stderr).toBe(2);
      expect(readFileSync(selection, 'utf8')).toBe('private-fixture-key');
      expect(existsSync(fixture.calls)).toBe(false);
    }
    const fixture = preparedStatusFixture();
    expect(fixture.run('langsmith-tracing', {}, ['--disable', '--until-disabled']).status).toBe(2);
  });

  it('disables hosted tracing only on the exact running staging runtime and restarts to release its key', () => {
    const fixture = preparedStatusFixture();
    const setup = join(fixture.privateDir, 'onboard-clean-v1.conf');
    writeFileSync(setup, readFileSync(setup, 'utf8').replace('https://authority.example', 'https://authority-staging.echobrain.org'));
    const selection = join(fixture.privateDir, 'langsmith-tracing.json');
    writeFileSync(selection, 'private-fixture-key', { mode: 0o600 });
    const result = fixture.run('langsmith-tracing', {}, ['--disable']);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(existsSync(selection)).toBe(false);
    expect(result.stdout).toContain('langsmith_tracing_configured=false');
    const calls = readFileSync(fixture.calls, 'utf8');
    expect(calls).toContain('stop -t 30 authority');
    expect(calls).toContain('up -d --no-build --wait --wait-timeout 90');
    expect(calls).toContain('restart proxy');
    expect(calls + result.stdout + result.stderr).not.toContain('private-fixture-key');
    expect(existsSync(join(fixture.deploy, '.staging-release-guard'))).toBe(false);
  });

  it('refuses hosted tracing outside staging or with drift before changing the selection', () => {
    for (const [fault, args, message] of [
      ['production', ['--disable'], 'LangSmith tracing is staging-only'],
      // Persistent syntax parses, and the staging host is still required.
      ['production', ['--project', 'echo-staging', '--region', 'us', '--until-disabled'], 'LangSmith tracing is staging-only'],
      ['drift', ['--disable'], 'drifted from the accepted release'],
      ['guard', ['--disable'], 'a bounded staging release operation is in progress'],
    ] as const) {
      const fixture = preparedStatusFixture();
      const setup = join(fixture.privateDir, 'onboard-clean-v1.conf');
      if (fault !== 'production') writeFileSync(setup, readFileSync(setup, 'utf8').replace('https://authority.example', 'https://authority-staging.echobrain.org'));
      if (fault === 'drift') writeFileSync(join(fixture.deploy, '.env.clean-v1'), 'drift\n');
      if (fault === 'guard') mkdirSync(join(fixture.deploy, '.staging-release-guard'), { mode: 0o700 });
      const selection = join(fixture.privateDir, 'langsmith-tracing.json');
      writeFileSync(selection, 'private-fixture-key', { mode: 0o600 });
      const result = fixture.run('langsmith-tracing', {}, args);
      expect(result.status, fault).toBe(1);
      expect(result.stderr, fault).toContain(message);
      expect(readFileSync(selection, 'utf8')).toBe('private-fixture-key');
      expect(existsSync(fixture.calls) ? readFileSync(fixture.calls, 'utf8') : '').not.toContain('stop -t');
    }
  });

  it('uses the staged candidate tuple when changing hosted tracing before promotion', () => {
    const fixture = preparedStatusFixture();
    const setup = join(fixture.privateDir, 'onboard-clean-v1.conf');
    writeFileSync(setup, readFileSync(setup, 'utf8').replace('https://authority.example', 'https://authority-staging.echobrain.org'));
    const accepted = JSON.parse(readFileSync(join(fixture.releaseDir, 'current.clean-v1.json'), 'utf8')) as { authority_image: { reference: string } };
    const profile = runtimeProfile('d'.repeat(40));
    const releaseId = 'clean-v1-langsmith-candidate';
    writeFileSync(join(fixture.releaseDir, 'candidate.clean-v1.json'), releaseRecord({ image: accepted.authority_image.reference, profile, releaseId, source: 'd'.repeat(40) }));
    writeFileSync(join(fixture.releaseDir, 'runtime-profiles', `${releaseId}.profile`), profile.bytes);
    writeFileSync(join(fixture.releaseDir, 'runtime-profile.active'), profile.bytes);
    const environment = readFileSync(join(fixture.deploy, '.env.clean-v1'), 'utf8').replace(fixture.releaseId, releaseId).replace(fixture.profile.digest, profile.digest);
    writeFileSync(join(fixture.deploy, '.env.clean-v1'), environment);
    writeFileSync(join(fixture.releaseDir, 'runtime-environments', `${releaseId}.env`), environment);
    const selection = join(fixture.privateDir, 'langsmith-tracing.json');
    writeFileSync(selection, 'private-fixture-key', { mode: 0o600 });
    const result = fixture.run('langsmith-tracing', { ECHO_FAKE_SOURCE: 'd'.repeat(40), ECHO_FAKE_RELEASE_ID: releaseId, ECHO_FAKE_RUNTIME_PROFILE_SHA256: profile.digest }, ['--disable']);
    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(selection)).toBe(false);
  });
  const extractionRetryArguments = ["--admission-sha256", `sha256:${"a".repeat(64)}`,
    "--review-lineage-id", `rli_${"b".repeat(64)}`, "--review-input-sha256", `sha256:${"c".repeat(64)}`,
    "--expected-attempt", "1", "--expected-outcome", "failed", "--confirm-new-model-call"];

  it("recovery lists metadata without stopping and stops before one explicit extraction retry", () => {
    const fixture = preparedStatusFixture();
    expect(fixture.run("extraction-attempts").status).toBe(0);
    expect(readFileSync(fixture.calls, "utf8")).not.toContain(" stop ");
    const retry = fixture.run("retry-extraction", {}, extractionRetryArguments);
    expect(retry.stderr).toBe("");
    expect(retry.status).toBe(0);
    const calls = readFileSync(fixture.calls, "utf8");
    const stop = calls.indexOf("stop -t 30 authority");
    const grant = calls.indexOf("clean-extraction-attempts-main.js retry");
    const restart = calls.indexOf("up -d --no-build --wait --wait-timeout 90");
    expect(stop).toBeGreaterThan(-1);
    expect(grant).toBeGreaterThan(stop);
    expect(restart).toBeGreaterThan(grant);
    expect(calls.indexOf("restart proxy")).toBeGreaterThan(restart);
    expect(existsSync(join(fixture.deploy, ".staging-release-guard"))).toBe(false);
  });

  it("recovery leaves the runtime stopped when authorization is refused and never grants after a failed stop", () => {
    for (const fault of ["ECHO_FAKE_FAIL_EXTRACTION_STOP", "ECHO_FAKE_FAIL_EXTRACTION_GRANT"]) {
      const fixture = preparedStatusFixture();
      const result = fixture.run("retry-extraction", { [fault]: "true" }, extractionRetryArguments);
      expect(result.status).toBe(1);
      const calls = readFileSync(fixture.calls, "utf8");
      expect(calls).not.toContain("up -d");
      if (fault.endsWith("STOP")) expect(calls).not.toContain("clean-extraction-attempts-main.js retry");
      expect(existsSync(join(fixture.deploy, ".staging-release-guard"))).toBe(false);
    }
  });

  it("reports a proxy restart failure after the grant without granting another attempt", () => {
    const fixture = preparedStatusFixture();
    const result = fixture.run("retry-extraction", { ECHO_FAKE_FAIL_PROXY_RESTART: "true" }, extractionRetryArguments);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('proxy restart failed');
    expect(result.stderr).toContain('never repeat the grant');
    const calls = readFileSync(fixture.calls, "utf8");
    expect(calls.match(/clean-extraction-attempts-main\.js retry/g)).toHaveLength(1);
    expect(existsSync(join(fixture.deploy, ".staging-release-guard"))).toBe(false);
  });

  it("recovery refuses drift, staged releases, and concurrent operations before stopping", () => {
    for (const fault of ["drift", "candidate", "guard", "confirmation"]) {
      const fixture = preparedStatusFixture();
      if (fault === "drift") writeFileSync(join(fixture.deploy, ".env.clean-v1"), "drift\n");
      if (fault === "candidate") copyFileSync(join(fixture.releaseDir, "current.clean-v1.json"), join(fixture.releaseDir, "candidate.clean-v1.json"));
      if (fault === "guard") mkdirSync(join(fixture.deploy, ".staging-release-guard"), { mode: 0o700 });
      const result = fixture.run("retry-extraction", {}, fault === "confirmation" ? extractionRetryArguments.slice(0, -1) : extractionRetryArguments);
      expect(result.status).not.toBe(0);
      const calls = existsSync(fixture.calls) ? readFileSync(fixture.calls, "utf8") : "";
      expect(calls).not.toContain(" stop ");
      expect(calls).not.toContain("clean-extraction-attempts-main.js retry");
    }
  });

  // The behavior tests in this file prove the commands, paths and messages they
  // run; these checks cover what no fixture here exercises.
  it("keeps server onboarding in one resumable wrapper with fixed private inputs", () => {
    const wrapper = resolve(REPO, DEPLOYMENT, "onboard-clean-v1.sh");
    const source = readFileSync(wrapper, "utf8");
    const guide = deploymentFile("README.md");

    // Slack is set up in the ECHO app; the host holds only the Nango key.
    for (const credential of ["slack-bot-token", "slack-signing-secret"]) {
      expect(source).not.toContain(credential);
    }
    expect(source).toContain('redirect: "error"');
    expect(source).toContain('service_uses_release_runtime_profile "$RELEASE_FILE" authority');
    expect(source).toContain('service_uses_release_runtime_profile "$RELEASE_FILE" proxy');
    const compose = deploymentFile("compose.clean-v1.yaml");
    expect(compose).toContain(
      "      - --nango-secret-key-file\n      - /echo-clean/private/nango-secret-key\n      - --nango-integration\n" +
        '      - "${ECHO_CLEAN_NANGO_INTEGRATION:?',
    );
    expect(compose).not.toMatch(/slack-(signing|bot)/);
    // INV-OPERATIONS-001: the proxy lives in the Authority's namespace and restarts with it.
    expect(compose).toContain(
      "      authority:\n        condition: service_healthy\n        restart: true\n    network_mode: service:authority\n",
    );
    expect(source).toContain("compose_clean pull authority");
    expect(source).toContain('"$SETUP_COMMAND" resume --state-dir /echo-clean/state');
    expect(source).toContain("require_image_present");
    // Fixtures run as the runtime user, so only these show the wrapper uses its ids, not the executor's.
    expect(source).toContain('id -u "$runtime_user"');
    expect(source).toContain('id -g "$runtime_user"');
    expect(source).toContain('chown "$RUNTIME_UID:$RUNTIME_GID"');
    expect(source).toContain("runtime user must be a non-root");
    expect(source).toContain("require_safe_directory_target");
    expect(source).not.toContain('uid="$(id -u)"');
    expect(source).not.toContain('gid="$(id -g)"');
    expect(source).not.toContain("compose_clean build");
    expect(source).not.toContain("dist/main.js");
    expect(guide).toContain("never auto-reclaim an existing lock");
    expect(guide).toContain("Recover an interrupted operation lock");
    expect(guide).toContain('rmdir -- "$authority_lock"');
  });

  it("finishes a complete onboarding through both Compose files and refuses extra status arguments with its usage", () => {
    const fixture = preparedStatusFixture();
    const complete = fixture.run("resume");
    expect(complete.status, complete.stderr).toBe(0);
    expect(complete.stdout).toContain("onboarding_complete=true\n");
    expect(readFileSync(fixture.calls, "utf8")).toMatch(
      / -f \S+\/compose\.clean-v1\.yaml -f \S+\/compose\.clean-v1\.ec2\.yaml /,
    );
    const extra = fixture.run("status", {}, ["extra"]);
    expect(extra.status).toBe(2);
    for (const usage of [
      "doctor --input-dir <absolute-private-input-directory>",
      "prepare --input-dir <absolute-private-input-directory>",
      "replace-rehearsal --confirm-no-live-users",
    ]) {
      expect(extra.stderr).toContain(usage);
    }
  });

  it("keeps credential-bearing release URLs out of the founder handoff and prints a kit build the command-line kit accepts", () => {
    const fixture = preparedStatusFixture();
    const urlToken = "founder-handoff-url-token-must-not-be-logged";
    {
      const releasePath = join(
        fixture.releaseDir,
        "current.clean-v1.json",
      );
      writeFileSync(
        releasePath,
        readFileSync(releasePath, "utf8").replace(
          "https://downloads.example/echo-brain-person-client.tgz",
          `https://downloads.example/echo-brain-person-client.tgz?token=${urlToken}`,
        ),
      );
      const onboarding = join(
        fixture.deploy,
        "clean-data",
        "state",
        "onboarding",
      );
      mkdirSync(onboarding, { recursive: true });
      writeFileSync(join(onboarding, "founder-person-invitation.json"), "{}\n", {
        mode: 0o600,
      });

      const result = fixture.run("resume", {
        ECHO_FAKE_SETUP_STATUS:
          '{"next_step":"complete_founder_browser_login"}',
      });

      expect(result.status).toBe(0);
      expect(result.stdout).toMatch(
        /^ACTION: Privately transfer invitation \S+\/founder-person-invitation\.json, canonical accepted release record \S+\/current\.clean-v1\.json, and the verified Person onboarding kit matching that release to the initial-owner machine; preserve the invitation mode 0600\. Do not use a preexisting global echo-brain command\./m,
      );
      expect(result.stdout).toMatch(
        /^RELEASE-MATCHED-KIT: release_id=clean-v1-status-test source_sha=c{40} client_version=\S+ client_artifact_sha256=b{64}$/m,
      );
      expect(result.stdout).toContain(
        "use a reviewed checkout at source_sha above and deploy/release/README.md. Obtain the artifact only from the privately transferred accepted release record",
      );
      expect(result.stdout).not.toContain(urlToken);
      expect(result.stdout).not.toContain("client_artifact_url=");
      expect(result.stdout).toContain(
        '"$HOME/Library/Application Support/ECHO/cli/bin/echo-brain" person logout',
      );
      expect(result.stdout).not.toContain("echo-brain person logout");
      expect(result.stdout).not.toContain("echo-brain person login");
      expect(result.stdout).toContain(
        '"<release-matched-kit>/Start-ECHO.sh" --install-only, then "$HOME/Library/Application Support/ECHO/cli/bin/echo-brain" person login --invitation <transferred-absolute-path> --open-browser.',
      );
      expect(
        readFileSync(
          resolve(REPO, "deploy/release/start-person-cli-kit-macos.sh"),
          "utf8",
        ),
      ).toContain("usage: Start-ECHO.sh --install-only");

      // Run the printed KIT-BUILD command's arguments through the real kit
      // builder: it must get past argument parsing to the first input check.
      const build = /^KIT-BUILD: .*`npm run kit:person-onboarding -- ([^`]+)`/m.exec(
        result.stdout,
      );
      expect(build).not.toBeNull();
      const placeholders = join(fixture.root, "kit-build");
      const args = build![1]
        .split(" ")
        .map((argument) =>
          /^<[a-z0-9.-]+>$/.test(argument)
            ? join(placeholders, argument.slice(1, -1))
            : argument,
        );
      expect(args).toContain(join(placeholders, "private-kit.zip"));
      const built = spawnSync(
        process.execPath,
        [resolve(REPO, "deploy/release/create-person-onboarding-kit.mjs"), ...args],
        { cwd: REPO, encoding: "utf8" },
      );
      expect(built.status).toBe(1);
      expect(built.stderr).not.toContain("usage:");
      expect(built.stderr).toContain("Person onboarding kit: release record is missing");
      expect(existsSync(placeholders)).toBe(false);
    }
  });

  it("hands the owner the Slack setup command, then their own Slack connect", () => {
    const fixture = preparedStatusFixture();
    {
      const setup = fixture.run("resume", {
        ECHO_FAKE_SETUP_STATUS: '{"next_step":"connect_slack_in_app"}',
      });
      expect(setup.status, setup.stderr).toBe(0);
      expect(setup.stdout).toContain('resume --existing-slack-app <app-id>');
      expect(setup.stdout).not.toContain('person tools setup --tool slack,');
      expect(setup.stdout).toContain('status_json={"next_step":"connect_slack_in_app"}');
      const calls = readFileSync(fixture.calls, "utf8");
      expect(calls).toContain(" up -d --no-build --wait --wait-timeout 90");
      expect(calls).not.toMatch(/ (bootstrap|resume|finalize|credentials-install) /);

      const connect = fixture.run("resume", {
        ECHO_FAKE_SETUP_STATUS: '{"next_step":"complete_founder_slack_link"}',
      });
      expect(connect.status, connect.stderr).toBe(0);
      expect(connect.stdout).toContain(
        'ACTION: On the initial-owner machine, run "$HOME/Library/Application Support/ECHO/cli/bin/echo-brain" person tools connect --tool slack and finish the Slack sign-in it opens. Without a browser: "$HOME/Library/Application Support/ECHO/cli/bin/echo-brain" person tools connect --tool slack --method dm-code --slack-user <U…>.\n',
      );
      expect(connect.stdout).not.toContain("slack-link");
    }
  });

  it('emits the designated existing Slack app, with app creation requiring an explicit choice', () => {
    const fixture = preparedStatusFixture();
    const status = { ECHO_FAKE_SETUP_STATUS: '{"next_step":"connect_slack_in_app"}' };
    const reused = fixture.run('resume', status, ['--existing-slack-app', 'A0TEST12345']);
    expect(reused.status, reused.stderr).toBe(0);
    expect(reused.stdout).toContain('person tools setup --tool slack --existing-app A0TEST12345');
    expect(reused.stdout).toContain('four hidden prompts');
    expect(reused.stdout).not.toContain('person tools setup --tool slack,');
    const created = fixture.run('resume', status, ['--create-slack-app']);
    expect(created.status, created.stderr).toBe(0);
    expect(created.stdout).toContain('person tools setup --tool slack,');
    // Explicit creation applies only to that invocation; later handoffs require a choice again.
    const resumed = fixture.run('resume', status);
    expect(resumed.stdout).toContain('resume --existing-slack-app <app-id>');
    expect(resumed.stdout).not.toContain('person tools setup --tool slack,');
  });

  it('rejects ambiguous or invalid Slack setup choices before running host actions', () => {
    for (const args of [['--existing-slack-app'], ['--existing-slack-app', 'bad-id'],
      ['--existing-slack-app', 'A0TEST12345', '--create-slack-app'], ['--create-slack-app', '--create-slack-app']]) {
      const fixture = preparedStatusFixture();
      const result = fixture.run('resume', {}, args);
      expect(result.status).toBe(2);
      expect(existsSync(fixture.calls)).toBe(false);
    }
  });

  it("separates human Slack approval from delegated kit-installed client checks", () => {
    const fixture = preparedStatusFixture();
    {
      const result = fixture.run("resume", {
        ECHO_FAKE_SETUP_STATUS: '{"next_step":"ready_to_start"}',
      });

      expect(result.status).toBe(0);
      expect(result.stdout).toContain(
        "HOST ACTION: On the exact staging host, run ./update-clean-v1.sh canary.\n",
      );
      expect(result.stdout).toContain(
        "FOUNDER ACTION: Approve the canary meeting on the desktop (or in Slack, if linked).\n",
      );
      expect(result.stdout).toContain(
        'OPERATOR ACTION: After the founder approves, on the initial-owner machine verify the installed client matches the accepted release, then run "$HOME/Library/Application Support/ECHO/cli/bin/echo-brain" person records --limit 20',
      );
      expect(result.stdout).not.toMatch(
        /^FOUNDER ACTION:.*person records/m,
      );
      expect(result.stdout).toContain(
        "HOST ACTION: On the exact staging host, rerun ./onboard-clean-v1.sh resume, then ./onboard-clean-v1.sh status.",
      );
      expect(result.stdout).toContain(
        '"$HOME/Library/Application Support/ECHO/cli/bin/echo-brain" person records --query "SYNTHETIC STAGING CANARY"',
      );
      expect(result.stdout).not.toContain(
        "run echo-brain person records --limit 20",
      );
      expect(result.stdout).not.toContain(
        'and echo-brain person records --query "SYNTHETIC STAGING CANARY"',
      );
      expect(result.stdout).not.toMatch(
        /HOST ACTION:[^\n]*Library\/Application Support\/ECHO\/bin\/echo-brain/,
      );
    }
  });

  it.each([false, true])("finalizes and hands off the prepared source (synthetic=%s)", (synthetic) => {
    const fixture = preparedStatusFixture();
    {
      if (synthetic) {
        const setup = join(fixture.privateDir, "onboard-clean-v1.conf");
        writeFileSync(setup, readFileSync(setup, "utf8") +
          "authority_host=authority-staging.echobrain.org\nstaging_synthetic_meetings_dir=/echo-clean/meetings\n");
        const environment = join(fixture.deploy, ".env.clean-v1");
        const bytes = readFileSync(environment, "utf8") +
          "ECHO_STAGING_SYNTHETIC_MEETINGS_DIR=/echo-clean/meetings\n";
        writeFileSync(environment, bytes);
        writeFileSync(join(fixture.releaseDir, "runtime-environments/clean-v1-status-test.env"), bytes);
        mkdirSync(join(fixture.deploy, "clean-data/meetings"), { mode: 0o700 });
      }
      const waiting = fixture.run("resume", {
        ECHO_FAKE_SETUP_STATUS: '{"next_step":"run_finalize"}',
        ECHO_FAKE_SETUP_STATUS_AFTER_FINALIZE: '{"next_step":"ready_to_start"}',
      });
      expect(waiting.status, waiting.stderr).toBe(0);
      const finalizations = readFileSync(fixture.calls, "utf8").split("\n")
        .filter((line) => line.includes("clean-founder-main.js finalize"));
      expect(finalizations).toHaveLength(1);
      expect(finalizations[0]).toContain("finalize --state-dir /echo-clean/state");
      expect(finalizations[0]?.includes("--staging-synthetic-meetings-dir /echo-clean/meetings"))
        .toBe(synthetic);
      if (synthetic) {
        expect(waiting.stdout).toContain("Approve the four synthetic meetings on the desktop");
        expect(waiting.stdout).not.toContain("./update-clean-v1.sh canary");
      } else {
        expect(waiting.stdout).toContain("./update-clean-v1.sh canary");
      }
      // A selector present on only one side must fail before any source runs.
      const setup = join(fixture.privateDir, "onboard-clean-v1.conf");
      writeFileSync(setup, synthetic
        ? readFileSync(setup, "utf8").replace("staging_synthetic_meetings_dir=/echo-clean/meetings\n", "")
        : readFileSync(setup, "utf8") + "staging_synthetic_meetings_dir=/echo-clean/meetings\n");
      writeFileSync(fixture.calls, "");
      const mismatch = fixture.run("resume");
      expect(mismatch.status).not.toBe(0);
      expect(mismatch.stderr).toContain("synthetic meeting input differs");
      expect(readFileSync(fixture.calls, "utf8")).not.toMatch(/compose .* (up|run)/);
    }
  });

  it("reports a complete canary safely when the Authority is stopped or drifted", () => {
    const fixture = preparedStatusFixture();
    {
      const stopped = fixture.run("status", { ECHO_FAKE_RUNNING: "false" });
      expect(stopped.status).toBe(0);
      expect(stopped.stdout).toContain("authority_running=false");
      expect(stopped.stdout).toContain("terminal_green=false");
      expect(readFileSync(fixture.calls, "utf8")).toContain("--pull never");
      expect(readFileSync(fixture.calls, "utf8")).not.toMatch(/compose .* pull/);

      const digestDrift = fixture.run("status", {
        ECHO_FAKE_REPO_DIGEST:
          "123456789012.dkr.ecr.us-west-2.amazonaws.com/echo-brain/authority@sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
      });
      expect(digestDrift.status).toBe(0);
      expect(digestDrift.stdout).toContain("authority_exact_accepted_image=false");
      expect(digestDrift.stdout).toContain("terminal_green=false");

      const sourceDrift = fixture.run("status", {
        ECHO_FAKE_SOURCE: "d".repeat(40),
      });
      expect(sourceDrift.status).toBe(0);
      expect(sourceDrift.stdout).toContain("authority_exact_accepted_image=false");
      expect(sourceDrift.stdout).toContain("terminal_green=false");
    }
  });

  it("hands a staged candidate to the update command without running it as accepted onboarding", () => {
    const fixture = preparedStatusFixture();
    {
      writeFileSync(
        join(fixture.releaseDir, "candidate.clean-v1.json"),
        readFileSync(join(fixture.releaseDir, "current.clean-v1.json")),
      );
      const status = fixture.run("status");
      expect(status.status).toBe(0);
      expect(status.stdout).toContain("release_state=staged_candidate");
      expect(status.stdout).toContain("terminal_green=false");
      expect(status.stdout).toContain("update-clean-v1.sh status");
      expect(readFileSync(fixture.calls, "utf8")).not.toContain(" run ");
      expect(readFileSync(fixture.calls, "utf8")).not.toContain(" pull ");

      const resume = fixture.run("resume");
      expect(resume.status).toBe(1);
      expect(resume.stderr).toContain("a candidate release is staged");
      expect(readFileSync(fixture.calls, "utf8")).not.toContain(" up ");

      const activation = fixture.run(
        "activate-provider-credentials",
        {},
        ["--input-dir", join(fixture.root, "unused-provider-credentials")],
      );
      expect(activation.status).toBe(1);
      expect(activation.stderr).toContain("a candidate release is staged");
      expect(readFileSync(fixture.calls, "utf8")).not.toMatch(/ down\n/);
      expect(readFileSync(fixture.durableSentinel, "utf8")).toBe(
        "durable-work-must-survive",
      );
    }
  });

  it("continues only the bounded initial-onboarding steps on the exact staged candidate", () => {
    const prepareCandidate = (fixture: ReturnType<typeof preparedStatusFixture>) => {
      const accepted = join(fixture.releaseDir, "current.clean-v1.json");
      const candidate = join(fixture.releaseDir, "candidate.clean-v1.json");
      writeFileSync(
        join(fixture.privateDir, "onboard-clean-v1.conf"),
        readFileSync(join(fixture.privateDir, "onboard-clean-v1.conf"), "utf8") +
          "authority_host=authority-staging.echobrain.org\n",
        { mode: 0o600 },
      );
      copyFileSync(accepted, candidate);
      const digest = createHash("sha256").update(readFileSync(accepted)).digest("hex");
      const setupReadiness = join(fixture.releaseDir, "setup-readiness");
      mkdirSync(setupReadiness, { mode: 0o700 });
      writeFileSync(
        join(setupReadiness, `${fixture.releaseId}.json`),
        `${canonicalJson({
          accepted_sha256: digest,
          candidate_sha256: digest,
          setup_class: "initial_onboarding",
        })}\n`,
        { mode: 0o600 },
      );
      return { accepted, candidate, setupReadiness };
    };

    {
      const fixture = preparedStatusFixture();
      const { accepted } = prepareCandidate(fixture);
      const acceptedBefore = readFileSync(accepted);
      const result = fixture.run("continue-staged-initial-onboarding", {
        ECHO_FAKE_SETUP_STATUS: '{"next_step":"install_provider_credentials"}',
        ECHO_FAKE_SETUP_STATUS_AFTER_CREDENTIALS: '{"next_step":"run_finalize"}',
        ECHO_FAKE_SETUP_STATUS_AFTER_FINALIZE: '{"next_step":"ready_to_start"}',
      });
      expect(result.status, result.stderr).toBe(0);
      const calls = readFileSync(fixture.calls, "utf8");
      expect(calls).toContain("credentials-install");
      expect(calls).toContain("clean-founder-main.js finalize");
      expect(calls).toContain("up -d --no-build --wait --wait-timeout 90");
      expect(calls).not.toContain(" bootstrap ");
      expect(calls).not.toContain(" clean-founder-main.js resume ");
      expect(readFileSync(accepted)).toEqual(acceptedBefore);
      expect(result.stdout).toContain("candidate_initial_onboarding_ready=true");
      expect(result.stdout).toContain("terminal_green=false");
      expect(result.stdout).toContain("update-clean-v1.sh canary");
    }

    {
      const fixture = preparedStatusFixture();
      const { candidate } = prepareCandidate(fixture);
      const acceptedPath = join(fixture.releaseDir, "current.clean-v1.json");
      const acceptedBytes = readFileSync(acceptedPath);
      const interrupted = fixture.run("continue-staged-initial-onboarding", {
        ECHO_FAKE_FAIL_FIRST_UP: "true",
        ECHO_FAKE_SETUP_STATUS: '{"next_step":"run_finalize"}',
        ECHO_FAKE_SETUP_STATUS_AFTER_FINALIZE: '{"next_step":"ready_to_start"}',
      });
      expect(interrupted.status).toBe(1);
      expect(existsSync(fixture.runtimeStoppedMarker)).toBe(true);
      expect(existsSync(candidate)).toBe(true);
      expect(readFileSync(fixture.calls, "utf8")).toContain(
        "clean-founder-main.js finalize",
      );

      const retry = fixture.run("continue-staged-initial-onboarding", {
        ECHO_FAKE_SETUP_STATUS: '{"next_step":"run_finalize"}',
        ECHO_FAKE_SETUP_STATUS_AFTER_FINALIZE: '{"next_step":"ready_to_start"}',
      });
      expect(retry.status, retry.stderr).toBe(0);
      const finalizations = readFileSync(fixture.calls, "utf8")
        .split("\n")
        .filter((line) => line.includes("clean-founder-main.js finalize"));
      expect(finalizations).toHaveLength(1);
      expect(retry.stdout).toContain("candidate_initial_onboarding_ready=true");
      expect(readFileSync(acceptedPath)).toEqual(acceptedBytes);
      expect(existsSync(candidate)).toBe(true);

      const stillStopped = fixture.run("continue-staged-initial-onboarding", {
        ECHO_FAKE_RUNNING: "false",
        ECHO_FAKE_SETUP_STATUS_AFTER_FINALIZE: '{"next_step":"ready_to_start"}',
      });
      expect(stillStopped.status).toBe(1);
      expect(stillStopped.stdout).not.toContain("candidate_initial_onboarding_ready=true");
    }

    {
      const fixture = preparedStatusFixture();
      prepareCandidate(fixture);
      writeFileSync(fixture.runtimeStoppedMarker, "stopped");
      const result = fixture.run("continue-staged-initial-onboarding", {
        ECHO_FAKE_SETUP_STATUS: '{"next_step":"enable_personal_claude"}',
      });
      expect(result.status, result.stderr).toBe(0);
      expect(existsSync(fixture.runtimeStoppedMarker)).toBe(false);
      expect(result.stdout).toContain("personal-claude login");
      expect(result.stdout).not.toContain("candidate_initial_onboarding_ready=true");
    }

    for (const fault of ["missing_marker", "marker_mismatch", "runtime_drift", "unexpected_step"]) {
      const fixture = preparedStatusFixture();
      const { candidate, setupReadiness } = prepareCandidate(fixture);
      if (fault === "missing_marker") unlinkSync(join(setupReadiness, `${fixture.releaseId}.json`));
      if (fault === "marker_mismatch") {
        writeFileSync(
          join(setupReadiness, `${fixture.releaseId}.json`),
          `${canonicalJson({
            accepted_sha256: "a".repeat(64),
            candidate_sha256: "b".repeat(64),
            setup_class: "initial_onboarding",
          })}\n`,
          { mode: 0o600 },
        );
      }
      if (fault === "runtime_drift") {
        writeFileSync(join(fixture.deploy, ".env.clean-v1"), "runtime-drift\n");
      }
      if (fault === "unexpected_step") writeFileSync(fixture.runtimeStoppedMarker, "stopped");
      const result = fixture.run("continue-staged-initial-onboarding", {
        ECHO_FAKE_SETUP_STATUS: fault === "unexpected_step"
          ? '{"next_step":"connect_slack_in_app"}'
          : '{"next_step":"install_provider_credentials"}',
      });
      expect(result.status).toBe(1);
      expect(readFileSync(fixture.calls, "utf8")).not.toMatch(
        / (bootstrap|resume|finalize|credentials-install) /,
      );
      expect(readFileSync(fixture.calls, "utf8")).not.toMatch(/ (up -d|down) /);
      expect(existsSync(candidate)).toBe(true);
    }
  });

  it("restarts the accepted runtime when rehearsal archival fails after shutdown", () => {
    const fixture = preparedStatusFixture();
    {
      const environment = readFileSync(join(fixture.deploy, ".env.clean-v1"), "utf8");
      const sentinel = join(fixture.deploy, "clean-data", "rehearsal-sentinel");
      writeFileSync(sentinel, "live-data-must-survive");

      const result = fixture.run(
        "replace-rehearsal",
        { ECHO_FAKE_FAIL_REHEARSAL_ARCHIVE: "true" },
        ["--confirm-no-live-users"],
      );

      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        "live data and environment were restored and the prior runtime was restarted",
      );
      expect(readFileSync(sentinel, "utf8")).toBe("live-data-must-survive");
      expect(readFileSync(join(fixture.deploy, ".env.clean-v1"), "utf8")).toBe(
        environment,
      );
      expect(existsSync(join(fixture.deploy, "retired-rehearsals"))).toBe(true);
      expect(readdirSync(join(fixture.deploy, "retired-rehearsals"))).toHaveLength(0);

      const calls = readFileSync(fixture.calls, "utf8");
      const down = calls.indexOf(" down --remove-orphans");
      const restarted = calls.indexOf(" up -d --no-build --wait --wait-timeout 90");
      expect(down).toBeGreaterThanOrEqual(0);
      expect(restarted).toBeGreaterThan(down);
    }
  });

  // Each provider-reuse refusal below leaves the staged deployment as it found
  // it (the diagnosed cases check it byte for byte), and a case that changes
  // it undoes that change, so one staging serves every case. Its root outlives afterEach.
  const reuseOperation = "onboarding-rehearsal-refusals";
  const providerSentinel = "provider-fixture-must-not-appear-in-output";
  let staged: { fixture: ReturnType<typeof preparedStatusFixture>; stage: string } | undefined;
  const stagedRehearsal = () => {
    if (staged) return staged;
    const fixture = preparedStatusFixture();
    const { stage } = stageRehearsalInputs(fixture, reuseOperation);
    configureReusableProviderInputs(fixture);
    writeFileSync(join(fixture.privateDir, "llm-credential-source"), providerSentinel);
    fixtureRoots.splice(fixtureRoots.indexOf(fixture.root), 1);
    return (staged = { fixture, stage });
  };
  afterAll(() => {
    if (staged) rmSync(staged.fixture.root, { force: true, recursive: true });
  });

  it.each<{
    name: string;
    environment?: Record<string, string>;
    evidence?: Record<string, boolean>;
    step?: string;
    missing: string[];
    action?: string;
  }>([
    { name: "stopped runtime", environment: { ECHO_FAKE_RUNNING: "false" }, missing: ["authority_running"] },
    { name: "unhealthy runtime", environment: { ECHO_FAKE_HEALTH: "unhealthy" }, missing: ["authority_healthy"] },
    { name: "wrong image", environment: { ECHO_FAKE_REPO_DIGEST: "wrong-image" }, missing: ["authority_exact_accepted_image"] },
    { name: "wrong profile", environment: { ECHO_FAKE_RUNTIME_PROFILE_SHA256: "wrong-profile" }, missing: ["runtime_exact_accepted_profile"] },
    {
      name: "all runtime checks",
      environment: { ECHO_FAKE_RUNNING: "false", ECHO_FAKE_HEALTH: "unhealthy", ECHO_FAKE_REPO_DIGEST: "wrong-image", ECHO_FAKE_RUNTIME_PROFILE_SHA256: "wrong-profile" },
      missing: ["authority_running", "authority_healthy", "authority_exact_accepted_image", "runtime_exact_accepted_profile"],
    },
    { name: "owner Layer 1", evidence: { owner_layer1_read_after_head: false }, missing: ["onboarding_complete", "owner_layer1_read_after_head"], action: "Complete any remaining private approvals before the designated owner Mac uses the release-installed authenticated owner client to list approved records after the current head" },
    { name: "owner Layer 2", evidence: { owner_layer2_read_after_generation: false }, missing: ["onboarding_complete", "owner_layer2_read_after_generation"], action: "Complete any remaining private approvals before the designated owner Mac uses the release-installed authenticated owner client to search approved records after the current generation" },
    {
      name: "both owner reads",
      evidence: { owner_layer1_read_after_head: false, owner_layer2_read_after_generation: false },
      missing: ["onboarding_complete", "owner_layer1_read_after_head", "owner_layer2_read_after_generation"],
      action: "Complete any remaining private approvals before the designated owner Mac uses the release-installed authenticated owner client to list approved records after the current head; search approved records after the current generation",
    },
    { name: "approved record", evidence: { approved_record_present: false }, missing: ["onboarding_complete", "approved_record_present"] },
    { name: "current generation", evidence: { active_generation_current: false }, missing: ["onboarding_complete", "active_generation_current"] },
    { name: "remaining source or fixture approval evidence", evidence: { source_progress_observed: false, synthetic_staging_canary_observed: false }, missing: ["onboarding_complete"] },
    {
      name: "owner reads without inferring source prerequisites",
      evidence: { source_progress_observed: false, synthetic_staging_canary_observed: false, owner_layer1_read_after_head: false, owner_layer2_read_after_generation: false },
      missing: ["onboarding_complete", "owner_layer1_read_after_head", "owner_layer2_read_after_generation"],
    },
    { name: "earlier onboarding", step: "complete_founder_browser_login", missing: ["onboarding_complete"] },
    {
      name: "runtime and owner reads",
      environment: { ECHO_FAKE_HEALTH: "unhealthy" },
      evidence: { owner_layer1_read_after_head: false, owner_layer2_read_after_generation: false },
      missing: ["authority_healthy", "onboarding_complete", "owner_layer1_read_after_head", "owner_layer2_read_after_generation"],
    },
  ])("diagnoses provider-reuse refusal before reset side effects: $name", ({ environment, evidence, step, missing, action }) => {
    const { fixture, stage } = stagedRehearsal();
    const contentSentinel = "private-status-content-must-not-be-printed";
    {
      const deployBefore = directorySnapshot(fixture.deploy);
      const stageBefore = readFileSync(join(stage, "stage.json"));
      const environmentBefore = readFileSync(join(fixture.deploy, ".env.clean-v1"));
      const result = fixture.run("replace-rehearsal", {
        ...environment,
        ECHO_FAKE_SETUP_STATUS: JSON.stringify({
          next_step: step ?? (evidence ? "ready_to_start" : "complete"),
          source_progress_observed: true,
          synthetic_staging_canary_observed: false,
          approved_record_present: true,
          active_generation_current: true,
          owner_layer1_read_after_head: true,
          owner_layer2_read_after_generation: true,
          ...evidence,
          organization_id: contentSentinel,
          invitation: contentSentinel,
          meeting: contentSentinel.repeat(1000),
        }),
      }, ["--confirm-no-live-users", "--reuse-provider-inputs", reuseOperation]);

      expect(result.status).toBe(1);
      expect(readFileSync(fixture.durableSentinel, "utf8")).toBe("durable-work-must-survive");
      expect(readFileSync(join(fixture.deploy, ".env.clean-v1"))).toEqual(environmentBefore);
      expect(readFileSync(join(stage, "stage.json"))).toEqual(stageBefore);
      expect(existsSync(join(stage, "input"))).toBe(false);
      expect(existsSync(join(fixture.deploy, "retired-rehearsals"))).toBe(false);
      expect(readFileSync(fixture.calls, "utf8")).not.toMatch(/ down | credentials-install | up /);
      expect(readFileSync(fixture.calls, "utf8")).not.toContain(`${stage}/input`);
      const output = result.stdout + result.stderr;
      expect(output).not.toContain(contentSentinel);
      expect(output).not.toContain(fixture.root);
      expect(output).not.toContain(NANGO_SECRET_KEY);
      expect(output.length).toBeLessThan(1600);
      expect(result.stderr).toContain(`unmet_preconditions=${missing.join(",")}\n`);
      expect(result.stderr).toContain("next_action=");
      expect(result.stderr).toContain(action ?? "Human host operator");
      expect(directorySnapshot(fixture.deploy)).toEqual(deployBefore);
    }
  });

  it.each([
    { guard: "candidate", message: "a candidate release is staged" },
    { guard: "lock", message: "another Authority activation or release operation is already in progress" },
    { guard: "volume", message: "not the retained data mount" },
    { guard: "input", message: "staged rehearsal inputs are invalid or incomplete" },
  ])("keeps provider-reuse $guard refusal bounded and before capture", ({ guard, message }) => {
    const { fixture, stage } = stagedRehearsal();
    const candidate = join(fixture.releaseDir, "candidate.clean-v1.json");
    const lock = join(fixture.deploy, "clean-data", ".authority-operation-lock");
    const mountpoint = join(fixture.root, "bin", "mountpoint");
    const manifest = join(stage, "nonsecret", "onboarding.clean-v1.json");
    const heldManifest = join(fixture.root, "held-onboarding.clean-v1.json");
    if (guard === "candidate") copyFileSync(join(fixture.releaseDir, "current.clean-v1.json"), candidate);
    if (guard === "lock") {
      mkdirSync(lock, { mode: 0o700 });
      writeFileSync(join(lock, "owner-pid"), `${process.pid}\n`, { mode: 0o600 });
    }
    if (guard === "volume") writeFileSync(mountpoint, "#!/usr/bin/env bash\nexit 1\n");
    if (guard === "input") renameSync(manifest, heldManifest);
    try {
      const markerBefore = readFileSync(join(stage, "stage.json"));
      const environmentBefore = readFileSync(join(fixture.deploy, ".env.clean-v1"));
      const result = fixture.run("replace-rehearsal", {}, ["--confirm-no-live-users", "--reuse-provider-inputs", reuseOperation]);

      expect(result.status).toBe(1);
      expect(result.stderr).toContain(message);
      expect((result.stdout + result.stderr).length).toBeLessThan(1600);
      expect(result.stdout + result.stderr).not.toContain(providerSentinel);
      expect(result.stdout + result.stderr).not.toContain(fixture.root);
      expect(readFileSync(fixture.durableSentinel, "utf8")).toBe("durable-work-must-survive");
      expect(readFileSync(join(fixture.deploy, ".env.clean-v1"))).toEqual(environmentBefore);
      expect(readFileSync(join(stage, "stage.json"))).toEqual(markerBefore);
      expect(existsSync(join(stage, "input"))).toBe(false);
      expect(existsSync(join(fixture.deploy, "retired-rehearsals"))).toBe(false);
      expect(readFileSync(fixture.calls, "utf8")).not.toContain(" down --remove-orphans");
      expect(readFileSync(fixture.calls, "utf8")).not.toContain(`${stage}/input`);
    } finally {
      // Undo the guard for the next case on this staging.
      if (guard === "candidate") unlinkSync(candidate);
      if (guard === "lock") rmSync(lock, { recursive: true });
      if (guard === "volume") writeFileSync(mountpoint, "#!/usr/bin/env bash\nexit 0\n");
      if (guard === "input") renameSync(heldManifest, manifest);
    }
  });

  it("reuses provider inputs for connector staging with the ordinary canary and no fixture source", () => {
    const fixture = preparedStatusFixture();
    const operationId = "onboarding-connector-reuse";
    configureReusableProviderInputs(fixture);
    writeFileSync(join(fixture.privateDir, "llm-credential-source"), providerSentinel);
    const { nonsecret, stage } = rehearsalInputs(fixture, operationId, true);
    const stageArgs = [
      "--operation-id", operationId, "--artifact-sha256", "b".repeat(64),
      "--input-dir", nonsecret, "--staging-connector-rehearsal",
    ];
    const first = fixture.run("stage-rehearsal-inputs", {}, stageArgs);
    expect(first.status, first.stderr).toBe(0);
    expect(first.stdout).toContain("rehearsal_inputs_staged=true");
    expect(readdirSync(stage).sort()).toEqual(["nonsecret", "stage.json"]);
    expect(statSync(stage).mode & 0o777).toBe(0o700);
    const markerPath = join(stage, "stage.json");
    const marker = JSON.parse(readFileSync(markerPath, "utf8"));
    expect(marker.staging_connector_rehearsal).toBe(true);
    expect(Object.keys(marker.file_sha256).sort()).toEqual([
      "nonsecret/onboarding.clean-v1.json",
      "nonsecret/release.json",
      "nonsecret/runtime-profile.json",
    ]);

    const restaged = fixture.run("stage-rehearsal-inputs", {}, stageArgs);
    expect(restaged.status, restaged.stderr).toBe(0);
    const replaceArgs = ["--confirm-no-live-users", "--reuse-provider-inputs", operationId];
    const interrupted = fixture.run("replace-rehearsal", { ECHO_FAKE_FAIL_REHEARSAL_ARCHIVE: "true" }, replaceArgs);
    expect(interrupted.status).toBe(1);
    expect(interrupted.stderr).toContain("the prior runtime was restarted");
    expect(JSON.parse(readFileSync(markerPath, "utf8"))).toEqual(marker);
    expect(existsSync(join(stage, "input"))).toBe(false);
    expect(readFileSync(fixture.durableSentinel, "utf8")).toBe("durable-work-must-survive");

    const replace = fixture.run("replace-rehearsal", {}, replaceArgs);
    expect(replace.status, replace.stderr).toBe(0);
    expect(JSON.parse(readFileSync(markerPath, "utf8"))).toEqual({ ...marker, state: "reset" });
    expect(readFileSync(join(stage, "input", "nango-secret-key"), "utf8")).toBe(NANGO_SECRET_KEY);

    const prepareArgs = ["--operation-id", operationId];
    const capturedManifestPath = join(stage, "input", "onboarding.clean-v1.json");
    const capturedManifest = readFileSync(capturedManifestPath, "utf8");
    writeFileSync(capturedManifestPath, capturedManifest.replace("ECHO_CORE", "OTHER_CORE"));
    const drifted = fixture.run("prepare-rehearsal", {}, prepareArgs);
    expect(drifted.status).toBe(1);
    expect(drifted.stderr).toContain("captured rehearsal non-secret inputs no longer match");
    expect(readFileSync(join(stage, "input", "nango-secret-key"), "utf8")).toBe(NANGO_SECRET_KEY);
    writeFileSync(capturedManifestPath, capturedManifest);
    const prepared = fixture.run("prepare-rehearsal", {}, prepareArgs);
    expect(prepared.status, prepared.stderr).toBe(0);
    expect(JSON.parse(readFileSync(markerPath, "utf8"))).toEqual({ ...marker, state: "completed" });
    expect(existsSync(join(stage, "input"))).toBe(false);
    expect(existsSync(join(fixture.deploy, "clean-data", "meetings"))).toBe(false);
    expect(readFileSync(join(fixture.privateDir, "nango-secret-key"), "utf8")).toBe(NANGO_SECRET_KEY);
    expect(readFileSync(join(fixture.privateDir, "llm-credential-source"), "utf8")).toBe(providerSentinel);
    const installedProfile = join(fixture.privateDir, "staging-connector-rehearsal.json");
    const expectedProfile = canonicalJson(STAGING_CONNECTOR_PROFILE);
    expect(readFileSync(installedProfile, "utf8")).toBe(`${expectedProfile}\n`);
    const environment = readFileSync(join(fixture.deploy, ".env.clean-v1"), "utf8");
    expect(environment).toContain("ECHO_STAGING_CONNECTOR_REHEARSAL_PROFILE_FILE=/echo-clean/private/staging-connector-rehearsal.json");
    expect(environment).not.toContain("ECHO_STAGING_SYNTHETIC_MEETINGS_DIR");
    const leftover = join(stage, "input", "nango-secret-key");
    mkdirSync(join(stage, "input"), { mode: 0o700 });
    writeFileSync(leftover, NANGO_SECRET_KEY, { mode: 0o600 });
    const setup = join(fixture.privateDir, "onboard-clean-v1.conf");
    const originalSetup = readFileSync(setup, "utf8");
    const changedProfile = expectedProfile.replace("ECHO_CORE", "OTHER_CORE");
    const changedDigest = createHash("sha256").update(changedProfile).digest("hex");
    writeFileSync(installedProfile, `${changedProfile}\n`);
    writeFileSync(setup, originalSetup.replace(/staging_connector_rehearsal_profile_sha256=sha256:[a-f0-9]{64}/, `staging_connector_rehearsal_profile_sha256=sha256:${changedDigest}`));
    const driftedInstalled = fixture.run("prepare-rehearsal", {}, prepareArgs);
    expect(driftedInstalled.status).toBe(1);
    expect(driftedInstalled.stderr).toContain("completed rehearsal material does not match the prepared Authority");
    expect(existsSync(leftover)).toBe(true);
    writeFileSync(installedProfile, `${expectedProfile}\n`);
    writeFileSync(setup, originalSetup);
    chmodSync(leftover, 0o644);
    const unsafeCleanup = fixture.run("prepare-rehearsal", {}, prepareArgs);
    expect(unsafeCleanup.status).toBe(1);
    expect(unsafeCleanup.stderr).toContain("completed rehearsal still has unsafe captured provider inputs");
    expect(existsSync(leftover)).toBe(true);
    chmodSync(leftover, 0o600);
    const retry = fixture.run("prepare-rehearsal", {}, prepareArgs);
    expect(retry.status, retry.stderr).toBe(0);
    expect(retry.stdout).toContain("rehearsal_prepared=true");
    expect(existsSync(leftover)).toBe(false);
    mkdirSync(join(stage, "input"), { mode: 0o700 });
    const emptyCleanup = fixture.run("prepare-rehearsal", {}, prepareArgs);
    expect(emptyCleanup.status, emptyCleanup.stderr).toBe(0);
    expect(existsSync(join(stage, "input"))).toBe(false);
    const resumed = fixture.run("resume", { ECHO_FAKE_SETUP_STATUS: '{"next_step":"ready_to_start"}' });
    expect(resumed.status, resumed.stderr).toBe(0);
    expect(resumed.stdout).toContain("./update-clean-v1.sh canary");
    expect(resumed.stdout).not.toContain("Approve the four synthetic meetings");
    for (const result of [first, restaged, interrupted, replace, drifted, prepared, driftedInstalled, unsafeCleanup, retry, emptyCleanup, resumed]) {
      expect(result.stdout + result.stderr).not.toContain(NANGO_SECRET_KEY);
      expect(result.stdout + result.stderr).not.toContain(providerSentinel);
    }
    expect(readFileSync(fixture.calls, "utf8")).not.toContain(NANGO_SECRET_KEY);
    expect(readFileSync(fixture.calls, "utf8")).not.toContain(providerSentinel);
  });

  it("requires explicit and compatible connector staging inputs", () => {
    const fixture = preparedStatusFixture();
    const operationId = "onboarding-connector-refusals";
    const { nonsecret, meetings, stage } = rehearsalInputs(fixture, operationId, true);
    const manifest = join(nonsecret, "onboarding.clean-v1.json");
    const enabled = JSON.parse(readFileSync(manifest, "utf8"));
    const stageArgs = ["--operation-id", operationId, "--artifact-sha256", "b".repeat(64), "--input-dir", nonsecret];
    const connectorArgs = [...stageArgs, "--staging-connector-rehearsal"];
    const meetingsArgs = [...stageArgs, "--staging-synthetic-meetings-dir", meetings];
    expect(fixture.run("stage-rehearsal-inputs", {}, stageArgs).status).toBe(2);
    expect(fixture.run("stage-rehearsal-inputs", {}, [...meetingsArgs, "--staging-connector-rehearsal"]).status).toBe(2);
    expect(fixture.run("stage-rehearsal-inputs", {}, meetingsArgs).status).toBe(1);
    writeFileSync(manifest, JSON.stringify({ ...enabled, staging_connector_rehearsal: undefined }));
    expect(fixture.run("stage-rehearsal-inputs", {}, connectorArgs).status).toBe(1);
    writeFileSync(manifest, JSON.stringify({ ...enabled, authority_host: "authority.example.com" }));
    expect(fixture.run("stage-rehearsal-inputs", {}, connectorArgs).status).toBe(1);
    writeFileSync(manifest, JSON.stringify(enabled));
    const release = JSON.parse(readFileSync(join(nonsecret, "release.json"), "utf8"));
    const files = deployRuntimeProfileFiles();
    const compose = files["compose.clean-v1.yaml"];
    files["compose.clean-v1.yaml"] = compose.split("\n").filter((line) => !line.includes("ECHO_STAGING_CONNECTOR_REHEARSAL_PROFILE_FILE:")).join("\n");
    const incompatible = cleanRuntimeProfile(release.source_sha, files);
    release.runtime_profile.artifact_sha256 = incompatible.digest;
    writeFileSync(join(nonsecret, "release.json"), `${canonicalJson(release)}\n`);
    writeFileSync(join(nonsecret, "runtime-profile.json"), incompatible.bytes);
    expect(fixture.run("stage-rehearsal-inputs", {}, connectorArgs).status).toBe(1);
    expect(existsSync(stage)).toBe(false);
  });

  it("refuses connector stage drift before capture or shutdown", () => {
    const fixture = preparedStatusFixture();
    const operationId = "onboarding-connector-tamper";
    configureReusableProviderInputs(fixture);
    const { nonsecret, meetings, stage } = rehearsalInputs(fixture, operationId, true);
    const stageArgs = ["--operation-id", operationId, "--artifact-sha256", "b".repeat(64), "--input-dir", nonsecret];
    const staged = fixture.run("stage-rehearsal-inputs", {}, [...stageArgs, "--staging-connector-rehearsal"]);
    expect(staged.status, staged.stderr).toBe(0);
    const args = ["--confirm-no-live-users", "--reuse-provider-inputs", operationId];
    const markerPath = join(stage, "stage.json");
    const originalMarker = readFileSync(markerPath, "utf8");
    const stagedManifest = join(stage, "nonsecret", "onboarding.clean-v1.json");
    const originalManifest = readFileSync(stagedManifest, "utf8");
    const refuse = () => {
      const rejected = fixture.run("replace-rehearsal", {}, args);
      expect(rejected.status).toBe(1);
      expect(rejected.stdout + rejected.stderr).not.toContain(NANGO_SECRET_KEY);
      expect(existsSync(join(stage, "input"))).toBe(false);
    };

    writeFileSync(join(nonsecret, "onboarding.clean-v1.json"), JSON.stringify({
      ...JSON.parse(originalManifest), staging_connector_rehearsal: undefined,
    }));
    const legacyRetry = fixture.run("stage-rehearsal-inputs", {}, [...stageArgs, "--staging-synthetic-meetings-dir", meetings]);
    expect(legacyRetry.status).toBe(1);
    expect(legacyRetry.stderr).toContain("different source selection");

    writeFileSync(markerPath, JSON.stringify({ ...JSON.parse(originalMarker), staging_connector_rehearsal: undefined }));
    refuse();
    writeFileSync(markerPath, originalMarker);
    writeFileSync(stagedManifest, originalManifest.replace("ECHO_CORE", "OTHER_CORE"));
    refuse();
    writeFileSync(stagedManifest, originalManifest);
    symlinkSync(meetings, join(stage, "meetings"));
    refuse();
    unlinkSync(join(stage, "meetings"));
    chmodSync(join(fixture.privateDir, "nango-secret-key"), 0o644);
    refuse();
    expect(readFileSync(markerPath, "utf8")).toBe(originalMarker);
    expect(existsSync(join(fixture.deploy, "retired-rehearsals"))).toBe(false);
    expect(readFileSync(fixture.calls, "utf8")).not.toContain(" down --remove-orphans");
    expect(readFileSync(fixture.durableSentinel, "utf8")).toBe("durable-work-must-survive");
  });

  it("stages non-secret rehearsal inputs and removes captured credentials only after prepare", () => {
    const fixture = preparedStatusFixture();
    const operationId = "onboarding-rehearsal-20260908";
    const providerSentinel = "provider-secret-must-never-appear-in-output";
    {
      const { nonsecret, meetings, stage } = rehearsalInputs(fixture, operationId);
      writeFileSync(join(fixture.privateDir, "llm-credential-source"), providerSentinel, { mode: 0o600 });
      writeFileSync(
        join(fixture.privateDir, "onboard-clean-v1.conf"),
        readFileSync(join(fixture.privateDir, "onboard-clean-v1.conf"), "utf8") +
          "owner_email=founder@example.com\nauthority_host=authority-staging.echobrain.org\naws_region=us-west-2\nnango_integration_key=slack\n",
        { mode: 0o600 },
      );

      const staged = fixture.run("stage-rehearsal-inputs", {}, [
        "--operation-id", operationId,
        "--artifact-sha256", "b".repeat(64),
        "--input-dir", nonsecret,
        "--staging-synthetic-meetings-dir", meetings,
      ]);
      expect(staged.status).toBe(0);
      expect(staged.stdout).toContain("rehearsal_inputs_staged=true");
      expect(staged.stdout).not.toContain(providerSentinel);
      expect(statSync(stage).mode & 0o777).toBe(0o700);

      const rejected = fixture.run("replace-rehearsal", {}, [
        "--confirm-no-live-users", "--reuse-provider-inputs", operationId,
      ]);
      expect(rejected.status).toBe(1);
      expect(rejected.stderr).toContain("could not securely capture the current provider inputs");
      expect(readFileSync(fixture.durableSentinel, "utf8")).toBe("durable-work-must-survive");
      expect(existsSync(join(stage, "input"))).toBe(false);
      expect(readFileSync(fixture.calls, "utf8")).not.toContain(" down --remove-orphans");
      writeFileSync(join(fixture.privateDir, "oidc-config.json"), `${JSON.stringify({ redirect_uri: "https://authority-staging.echobrain.org/v2/session/oidc/callback" })}\n`, { mode: 0o600 });

      const replaced = fixture.run("replace-rehearsal", {}, [
        "--confirm-no-live-users", "--reuse-provider-inputs", operationId,
      ]);
      expect(replaced.status, replaced.stderr).toBe(0);
      expect(replaced.stdout).toContain("rehearsal_replaced=true");
      expect(replaced.stdout).not.toContain(providerSentinel);
      expect(existsSync(join(stage, "input", "llm-credential"))).toBe(true);
      expect(readFileSync(join(stage, "stage.json"), "utf8")).not.toContain("content_telemetry");
      const archive = readdirSync(join(fixture.deploy, "retired-rehearsals"))[0]!;
      expect(existsSync(join(fixture.deploy, "retired-rehearsals", archive, "clean-data", "private", "llm-credential-source"))).toBe(true);

      const prepared = fixture.run("prepare-rehearsal", {}, ["--operation-id", operationId]);
      expect(prepared.status).toBe(0);
      expect(prepared.stdout).toContain("rehearsal_prepared=true");
      expect(prepared.stdout).not.toContain(providerSentinel);
      expect(existsSync(join(stage, "input"))).toBe(false);
      expect(readFileSync(join(stage, "stage.json"), "utf8")).toContain('"state":"completed"');
      expect(readFileSync(join(fixture.deploy, ".env.clean-v1"), "utf8")).not.toContain("ECHO_STAGING_JOURNEY_CONTENT_TELEMETRY_V1");
      const retry = fixture.run("prepare-rehearsal", {}, ["--operation-id", operationId]);
      expect(retry.status).toBe(0);
      expect(retry.stdout).toContain("rehearsal_prepared=true");
    }
  });

  it.each(["four-meeting", "connector"] as const)("refuses a changed %s receipt identity before preparation", (mode) => {
    const fixture = preparedStatusFixture();
    const operationId = "onboarding-rehearsal-receipt-identity";
    const { nonsecret, meetings, stage } = rehearsalInputs(fixture, operationId, mode === "connector");
    configureReusableProviderInputs(fixture);
    const sourceArgs = mode === "connector" ? ["--staging-connector-rehearsal"] : ["--staging-synthetic-meetings-dir", meetings];
    const staged = fixture.run("stage-rehearsal-inputs", {}, [
      "--operation-id", operationId, "--artifact-sha256", "b".repeat(64), "--input-dir", nonsecret, ...sourceArgs,
    ]);
    expect(staged.status, staged.stderr).toBe(0);
    const replaced = fixture.run("replace-rehearsal", {}, ["--confirm-no-live-users", "--reuse-provider-inputs", operationId]);
    expect(replaced.status, replaced.stderr).toBe(0);

    const receipt = join(stage, "stage.json");
    const original = readFileSync(receipt, "utf8");
    const marker = JSON.parse(original);
    const prepareArgs = ["--operation-id", operationId];
    for (const [key, value] of Object.entries({
      owner_email: "other@example.com",
      runtime_user: "other_runtime",
      authority_host: "authority.example.com",
      aws_region: "us-east-2",
      nango_integration_key: "other-provider",
    })) {
      writeFileSync(receipt, JSON.stringify({ ...marker, [key]: value }));
      const before = directorySnapshot(fixture.deploy);
      const rejected = fixture.run("prepare-rehearsal", {}, prepareArgs);
      expect(rejected.status, key).toBe(1);
      expect(rejected.stderr).toContain("staged rehearsal inputs no longer match the transfer receipt");
      expect(directorySnapshot(fixture.deploy)).toEqual(before);
      expect(existsSync(join(stage, "input", "llm-credential"))).toBe(true);
    }

    writeFileSync(receipt, original);
    const prepared = fixture.run("prepare-rehearsal", {}, prepareArgs);
    expect(prepared.status, prepared.stderr).toBe(0);
    const retried = fixture.run("prepare-rehearsal", {}, prepareArgs);
    expect(retried.status, retried.stderr).toBe(0);
  });

  it("binds all staged rehearsal material through reset and retains it for a safe retry", () => {
    const fixture = preparedStatusFixture();
    const operationId = "onboarding-rehearsal-tamper";
    {
      const { stage } = stageRehearsalInputs(fixture, operationId);
      configureReusableProviderInputs(fixture);
      expect(fixture.run("replace-rehearsal", {}, [
        "--confirm-no-live-users", "--reuse-provider-inputs", operationId,
      ]).status).toBe(0);

      const marker = JSON.parse(readFileSync(join(stage, "stage.json"), "utf8")) as {
        file_sha256: Record<string, string>;
      };
      expect(Object.keys(marker.file_sha256).sort()).toEqual([
        ...REHEARSAL_MEETING_FILES.map((name) => `meetings/${name}`),
        "nonsecret/onboarding.clean-v1.json",
        "nonsecret/release.json",
        "nonsecret/runtime-profile.json",
      ]);

      const meeting = join(stage, "meetings", REHEARSAL_MEETING_FILES[0]);
      const meetingBytes = readFileSync(meeting);
      writeFileSync(meeting, Buffer.concat([meetingBytes, Buffer.from("\n")]), { mode: 0o600 });
      const changedMeeting = fixture.run("prepare-rehearsal", {}, ["--operation-id", operationId]);
      expect(changedMeeting.status).toBe(1);
      expect(changedMeeting.stderr).toContain("staged rehearsal inputs no longer match the transfer receipt");
      expect(existsSync(join(stage, "input", "llm-credential"))).toBe(true);
      writeFileSync(meeting, meetingBytes, { mode: 0o600 });

      const capturedManifest = join(stage, "input", "onboarding.clean-v1.json");
      const capturedManifestBytes = readFileSync(capturedManifest);
      writeFileSync(capturedManifest, Buffer.concat([capturedManifestBytes, Buffer.from("\n")]), { mode: 0o600 });
      const changedCaptured = fixture.run("prepare-rehearsal", {}, ["--operation-id", operationId]);
      expect(changedCaptured.status).toBe(1);
      expect(changedCaptured.stderr).toContain("captured rehearsal non-secret inputs no longer match the staged transfer material");
      expect(existsSync(join(stage, "input", "llm-credential"))).toBe(true);
      writeFileSync(capturedManifest, capturedManifestBytes, { mode: 0o600 });

      const stagedRelease = join(stage, "nonsecret", "release.json");
      const capturedRelease = join(stage, "input", "release.json");
      const releaseBytes = readFileSync(stagedRelease);
      const changedRelease = Buffer.concat([releaseBytes, Buffer.from("\n")]);
      writeFileSync(stagedRelease, changedRelease, { mode: 0o600 });
      writeFileSync(capturedRelease, changedRelease, { mode: 0o600 });
      const changedBoth = fixture.run("prepare-rehearsal", {}, ["--operation-id", operationId]);
      expect(changedBoth.status).toBe(1);
      expect(changedBoth.stderr).toContain("staged rehearsal inputs no longer match the transfer receipt");
      writeFileSync(stagedRelease, releaseBytes, { mode: 0o600 });
      writeFileSync(capturedRelease, releaseBytes, { mode: 0o600 });

      // A stage receipt with a field it never carries is refused, and the captured inputs are kept.
      const receipt = join(stage, "stage.json");
      const receiptBytes = readFileSync(receipt, "utf8");
      expect(receiptBytes).toContain('"nango_integration_key":"slack"');
      writeFileSync(receipt, receiptBytes.replace('"nango_integration_key":"slack"', '"nango_integration_key":"slack","unexpected_field":"x"'));
      const invalidReceipt = fixture.run("prepare-rehearsal", {}, ["--operation-id", operationId]);
      expect(invalidReceipt.status).toBe(1);
      expect(invalidReceipt.stderr).toContain("rehearsal stage receipt is invalid");
      expect(existsSync(join(stage, "input", "llm-credential"))).toBe(true);
      writeFileSync(receipt, receiptBytes);

      const retry = fixture.run("prepare-rehearsal", {}, ["--operation-id", operationId]);
      expect(retry.status, retry.stderr).toBe(0);
      expect(retry.stdout).toContain("rehearsal_prepared=true");
      const currentMeeting = join(fixture.deploy, "clean-data", "meetings", REHEARSAL_MEETING_FILES[0]);
      const currentMeetingBytes = readFileSync(currentMeeting);
      writeFileSync(currentMeeting, Buffer.concat([currentMeetingBytes, Buffer.from("\n")]), { mode: 0o600 });
      const staleCompleted = fixture.run("prepare-rehearsal", {}, ["--operation-id", operationId]);
      expect(staleCompleted.status).toBe(1);
      expect(staleCompleted.stderr).toContain("completed rehearsal material does not match the prepared Authority");
    }
  });

  it.each(["llm-credential-source", "nango-secret-key"])("rejects an unsafe local %s before rehearsal shutdown", (name) => {
    // Each refusal leaves the stage untouched and the source is restored, so
    // the shared staging serves every kind.
    const { fixture, stage } = stagedRehearsal();
    const source = join(fixture.privateDir, name);
    const original = readFileSync(source);
    const stageBefore = readFileSync(join(stage, "stage.json"));
    for (const kind of ["missing", "mode", "symlink", "hard-link", "owner"] as const) {
      if (kind === "missing") rmSync(source);
      if (kind === "mode") chmodSync(source, 0o644);
      if (kind === "symlink") {
        const target = join(fixture.root, "external-credential");
        copyFileSync(source, target);
        unlinkSync(source);
        symlinkSync(target, source);
      }
      if (kind === "hard-link") linkSync(source, join(fixture.root, "credential-link"));

      const result = fixture.run("replace-rehearsal", {
        ECHO_FAKE_UNSAFE_SOURCE_OWNER: kind === "owner" ? name : "",
      }, [
        "--confirm-no-live-users", "--reuse-provider-inputs", reuseOperation,
      ]);
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/(fixed private input|existing provider input)/);
      expect(readFileSync(fixture.durableSentinel, "utf8")).toBe("durable-work-must-survive");
      expect(readFileSync(fixture.calls, "utf8")).not.toContain(" down --remove-orphans");
      expect(readFileSync(join(stage, "stage.json"))).toEqual(stageBefore);
      expect(existsSync(join(stage, "input"))).toBe(false);
      expect(existsSync(join(fixture.deploy, "retired-rehearsals"))).toBe(false);

      rmSync(join(fixture.root, "external-credential"), { force: true });
      rmSync(join(fixture.root, "credential-link"), { force: true });
      rmSync(source, { force: true });
      writeFileSync(source, original, { mode: 0o600 });
      const restored = lstatSync(source);
      expect(restored.isFile()).toBe(true);
      expect(restored.mode & 0o777).toBe(0o600);
      expect(restored.nlink).toBe(1);
      expect(restored.uid).toBe(process.getuid!());
      expect(readFileSync(source)).toEqual(original);
    }
  });

  it("fails closed for a held lock without discarding a staged operation", () => {
    const fixture = preparedStatusFixture();
    const operationId = "onboarding-rehearsal-held-lock";
    {
      const { stage } = stageRehearsalInputs(fixture, operationId);
      configureReusableProviderInputs(fixture);
      const replacement = fixture.run("replace-rehearsal", {}, [
        "--confirm-no-live-users", "--reuse-provider-inputs", operationId,
      ]);
      expect(replacement.status, replacement.stderr).toBe(0);
      const lock = join(fixture.deploy, "clean-data", ".authority-operation-lock");
      mkdirSync(lock, { mode: 0o700 });
      writeFileSync(join(lock, "owner-pid"), `${process.pid}\n`, { mode: 0o600 });
      const held = fixture.run("prepare-rehearsal", {}, ["--operation-id", operationId]);
      expect(held.status).toBe(1);
      expect(held.stderr).toContain("another Authority activation or release operation is already in progress");
      expect(existsSync(join(stage, "input", "llm-credential"))).toBe(true);
      rmSync(lock, { recursive: true });

      const prepared = fixture.run("prepare-rehearsal", {}, ["--operation-id", operationId]);
      expect(prepared.status, prepared.stderr).toBe(0);
      expect(readFileSync(join(stage, "stage.json"), "utf8")).toContain('"state":"completed"');
    }
  });

  it("refuses the retired telemetry option and restores the staged receipt after an interrupted provider-reuse replacement", () => {
    const fixture = preparedStatusFixture();
    const operationId = "onboarding-rehearsal-interrupted";
    {
      const { stage } = stageRehearsalInputs(fixture, operationId);
      configureReusableProviderInputs(fixture);

      const retired = fixture.run("replace-rehearsal", {}, [
        "--confirm-no-live-users", "--reuse-provider-inputs", operationId,
        "--content-telemetry", "true",
      ]);
      expect(retired.status).toBe(2);
      expect(readFileSync(fixture.calls, "utf8")).not.toContain(" down --remove-orphans");
      expect(readFileSync(join(stage, "stage.json"), "utf8")).toContain('"state":"staged"');

      const interrupted = fixture.run("replace-rehearsal", {
        ECHO_FAKE_FAIL_REHEARSAL_ARCHIVE: "true",
      }, [
        "--confirm-no-live-users", "--reuse-provider-inputs", operationId,
      ]);
      expect(interrupted.status).toBe(1);
      expect(readFileSync(join(stage, "stage.json"), "utf8")).toContain('"state":"staged"');
      expect(existsSync(join(stage, "input"))).toBe(false);

      // A receipt from an older wrapper still carries the retired setting.
      const marker = join(stage, "stage.json");
      writeFileSync(marker, JSON.stringify({ ...JSON.parse(readFileSync(marker, "utf8")), content_telemetry: true }));
      const replacement = fixture.run("replace-rehearsal", {}, [
        "--confirm-no-live-users", "--reuse-provider-inputs", operationId,
      ]);
      expect(replacement.status, replacement.stderr).toBe(0);
      const retry = fixture.run("prepare-rehearsal", {}, ["--operation-id", operationId]);
      expect(retry.status, retry.stderr).toBe(0);
      expect(readFileSync(marker, "utf8")).toContain('"state":"completed"');
      expect(readFileSync(marker, "utf8")).not.toContain("content_telemetry");
    }
  });

  it("keeps a dead-owner operation lock fail-closed for deliberate recovery", () => {
    const fixture = preparedStatusFixture();
    {
      const lock = join(
        fixture.deploy,
        "clean-data",
        ".authority-operation-lock",
      );
      mkdirSync(lock, { mode: 0o700 });
      writeFileSync(join(lock, "owner-pid"), "99999999\n", {
        mode: 0o600,
      });

      const activation = fixture.run(
        "activate-provider-credentials",
        {},
        ["--input-dir", join(fixture.root, "unused-provider-credentials")],
      );

      expect(activation.status).toBe(1);
      expect(activation.stderr).toContain(
        "another Authority activation or release operation is already in progress",
      );
      expect(activation.stderr).toContain("README operation-lock recovery");
      expect(existsSync(lock)).toBe(true);
      expect(readFileSync(fixture.calls, "utf8")).not.toMatch(/ down\n/);
    }
  });

  it("activates validated provider credentials through one healthy accepted-image restart", () => {
    const fixture = preparedStatusFixture();
    {
      const nextLlm = "l".repeat(43);
      const { inputDir } = providerCredentialInput(fixture, nextLlm);

      expect(
        readFileSync(join(fixture.stateCredentialDir, "llm-credential"), "utf8"),
      ).not.toBe(nextLlm);

      chmodSync(join(inputDir, "llm-credential"), 0o644);
      const rejected = fixture.run(
        "activate-provider-credentials",
        {},
        ["--input-dir", inputDir],
      );
      expect(rejected.status).toBe(1);
      expect(rejected.stderr).toContain("provider activation input");
      expect(rejected.stdout).not.toContain("provider_credentials_activated");
      expect(rejected.stderr).not.toContain(nextLlm);
      expect(readFileSync(fixture.calls, "utf8")).not.toMatch(/ down\n/);
      expect(
        readFileSync(join(fixture.stateCredentialDir, "llm-credential"), "utf8"),
      ).not.toBe(nextLlm);
      chmodSync(join(inputDir, "llm-credential"), 0o600);

      const activated = fixture.run(
        "activate-provider-credentials",
        {},
        ["--input-dir", inputDir],
      );
      expect(activated.status).toBe(0);
      expect(activated.stdout).toContain("provider_credentials_activated=true");
      expect(activated.stdout).toContain("authority_healthy=true");
      expect(activated.stdout).toContain(
        "authority_exact_accepted_image=true",
      );
      expect(activated.stdout).toContain("public_descriptor_healthy=true");
      expect(activated.stdout).not.toContain(inputDir);
      expect(activated.stdout).not.toContain(nextLlm);
      expect(activated.stderr).not.toContain(nextLlm);
      expect(
        readFileSync(join(fixture.stateCredentialDir, "llm-credential"), "utf8"),
      ).toBe(nextLlm);
      const calls = readFileSync(fixture.calls, "utf8");
      expect(calls).toMatch(/ down\n/);
      expect(calls).toContain(" up -d --no-build --wait --wait-timeout 90");
      expect(calls).toContain(" credentials-install ");
      expect(calls).toContain(" exec -T authority node ");
      expect(calls).not.toMatch(/ (bootstrap|finalize|resume) /);
      expect(calls).not.toContain(nextLlm);
      expect(readFileSync(fixture.durableSentinel, "utf8")).toBe(
        "durable-work-must-survive",
      );
    }
  });

  it("restores and verifies the previous LLM credential source and active copy when replacement startup fails", () => {
    const fixture = preparedStatusFixture();
    {
      const nextLlm = "q".repeat(43);
      const { inputDir, expectRestored } = providerCredentialInput(fixture, nextLlm);

      const failed = fixture.run(
        "activate-provider-credentials",
        { ECHO_FAKE_FAIL_FIRST_UP: "true" },
        ["--input-dir", inputDir],
      );

      expect(failed.status).toBe(1);
      expect(failed.stderr).toContain(
        "previous credentials were restored and verified",
      );
      expect(failed.stdout).not.toContain("provider_credentials_activated");
      expect(failed.stdout).not.toContain(inputDir);
      expect(failed.stdout).not.toContain(nextLlm);
      expect(failed.stderr).not.toContain(inputDir);
      expect(failed.stderr).not.toContain(nextLlm);
      expectRestored();
      const calls = readFileSync(fixture.calls, "utf8");
      expect(calls.match(/ down\n/g)).toHaveLength(2);
      expect(
        calls.match(/ up -d --no-build --wait --wait-timeout 90\n/g),
      ).toHaveLength(2);
      expect(calls.match(/ credentials-install /g)).toHaveLength(1);
      expect(calls).not.toMatch(/ (bootstrap|finalize|resume) /);
    }
  });

  it("restores the previous provider credentials and runtime when activation is interrupted", async () => {
    const fixture = preparedStatusFixture();
    {
      const nextLlm = "j".repeat(43);
      const { inputDir, expectRestored } = providerCredentialInput(fixture, nextLlm);

      const activation = fixture.spawnRun(
        "activate-provider-credentials",
        { ECHO_FAKE_WAIT_DURING_INSTALL: "true" },
        ["--input-dir", inputDir],
      );
      let stdout = "";
      let stderr = "";
      activation.stdout.on("data", (chunk) => (stdout += chunk.toString()));
      activation.stderr.on("data", (chunk) => (stderr += chunk.toString()));
      const completion = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
        (resolveCompletion, rejectCompletion) => {
          activation.once("error", rejectCompletion);
          activation.once("close", (code, signal) =>
            resolveCompletion({ code, signal }),
          );
        },
      );
      try {
        await waitForFile(fixture.installWaitMarker);
        expect(Number(readFileSync(fixture.installWaitMarker, "utf8"))).toBe(
          activation.pid,
        );
        process.kill(activation.pid!, "SIGTERM");
        const interruptedAt = Date.now();
        const interrupted = await completion;

        expect(interrupted).toEqual({ code: 143, signal: null });
        expect(Date.now() - interruptedAt).toBeLessThan(4_000);
        expect(stdout).not.toContain("provider_credentials_activated");
        expect(stdout).not.toContain(nextLlm);
        expect(stderr).not.toContain(nextLlm);
        expectRestored();
        const calls = readFileSync(fixture.calls, "utf8");
        expect(calls.match(/ down\n/g)).toHaveLength(2);
        expect(calls.match(/ credentials-install /g)).toHaveLength(1);
        expect(calls.match(/ up -d --no-build --wait --wait-timeout 90\n/g)).toHaveLength(1);
        expect(stderr).toContain(
          "activation was interrupted; previous credentials were restored and verified",
        );
      } finally {
        if (activation.exitCode === null && activation.signalCode === null) activation.kill("SIGTERM");
        await completion;
      }
    }
  }, 10_000);

  it("prepares offline without pulling and persists the fixed clean inputs", () => {
    const root = mkdtempSync(join(tmpdir(), "echo-clean-onboard-"));
    try {
      const deploy = copyDeployment(root);
      const bin = join(root, "bin");
      mkdirSync(bin, { recursive: true });
      const calls = join(root, "docker-calls");
      const fakeDocker = join(bin, "docker");
      writeFileSync(
        fakeDocker,
        `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(calls)}\nif [ "$1 $2" = "compose version" ]; then exit 0; fi\nif [ "$1" = compose ]; then exit 0; fi\nexit 1\n`,
      );
      chmodSync(fakeDocker, 0o755);
      writeFileSync(
        join(bin, "systemctl"),
        "#!/bin/sh\n[ \"${ECHO_FAKE_TUNNEL:-active}\" = active ]\n",
      );
      chmodSync(join(bin, "systemctl"), 0o755);
      writeFileSync(join(bin, "mountpoint"), "#!/bin/sh\nexit 0\n");
      chmodSync(join(bin, "mountpoint"), 0o755);
      const image = "123456789012.dkr.ecr.us-west-2.amazonaws.com/echo-brain/authority@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
      const inputDir = join(root, "onboarding-input");
      mkdirSync(inputDir);
      chmodSync(inputDir, 0o700);
      const releasePath = join(inputDir, "release.json");
      const source = "c".repeat(40);
      const profile = runtimeProfile(source);
      writeFileSync(join(inputDir, "runtime-profile.json"), profile.bytes);
      writeFileSync(
        releasePath,
        releaseRecord({
          image,
          profile,
          releaseId: "clean-v1-onboarding-test",
          source,
        }),
      );
      const onboardingManifest = `${JSON.stringify({
        authority_host: "authority.example.com",
        aws_region: "us-west-2",
        kind: "echo-clean-v1-onboarding-input-v1",
        organization_name: "Test Org",
        owner_display_name: "Founder",
        owner_email: "founder@example.com",
        runtime_user: execFileSync("id", ["-un"]).toString().trim(),
        schema_version: 1,
        nango_integration_key: "slack",
      })}\n`;
      const validOidcConfig = `${JSON.stringify({
        client_authentication: "client_secret_post",
        client_id: "founder-client",
        id_token_algorithms: ["RS256"],
        issuer: "https://issuer.example",
        redirect_uri: "https://authority.example.com/v2/session/oidc/callback",
        tenant: { kind: "issuer" },
      })}\n`;
      writeFileSync(join(inputDir, "onboarding.clean-v1.json"), onboardingManifest);
      writeFileSync(join(inputDir, "oidc-config.json"), validOidcConfig);
      for (const name of [
        "oidc-client-secret",
        "llm-credential",
      ]) {
        writeFileSync(join(inputDir, name), `${name}-value`);
      }
      writeFileSync(join(inputDir, "nango-secret-key"), NANGO_SECRET_KEY);
      for (const name of readdirSync(inputDir)) chmodSync(join(inputDir, name), 0o600);
      const prepareArguments = [
        join(deploy, "onboard-clean-v1.sh"),
        "prepare",
        "--input-dir", inputDir,
      ];
      const commandEnvironment = {
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          ECHO_FAKE_TUNNEL: "active",
        },
      };
      symlinkSync("/usr/bin/dirname", join(bin, "dirname"));
      const noPython = spawnSync(
        "/bin/bash",
        [join(deploy, "onboard-clean-v1.sh"), "doctor", "--input-dir", inputDir],
        { encoding: "utf8", env: { PATH: bin } },
      );
      expect(noPython.status).toBe(0);
      expect(JSON.parse(noPython.stdout)).toEqual({
        ok: false,
        code: "python3_missing",
        next_action: "Install python3, then rerun doctor.",
      });
      const inactiveTunnel = execFileSync(
        "bash",
        [join(deploy, "onboard-clean-v1.sh"), "doctor", "--input-dir", inputDir],
        {
          env: {
            ...commandEnvironment.env,
            ECHO_FAKE_TUNNEL: "inactive",
          },
        },
      ).toString();
      expect(JSON.parse(inactiveTunnel)).toEqual({
        ok: false,
        code: "cloudflared_inactive",
        next_action: "Start cloudflared-echo-authority.service, then rerun doctor.",
      });
      const doctorResult = () => execFileSync(
        "bash",
        [join(deploy, "onboard-clean-v1.sh"), "doctor", "--input-dir", inputDir],
        commandEnvironment,
      ).toString();
      const doctor = doctorResult();
      expect(doctor.split("\n").filter(Boolean)).toHaveLength(1);
      expect(JSON.parse(doctor)).toEqual({
        ok: true,
        code: "ready",
        next_action: "Run prepare with the same input directory.",
      });
      const filesInvalid = {
        ok: false,
        code: "input_files_invalid",
        next_action:
          "Use exactly the documented current-executor-owned regular files with mode 0600.",
      };
      writeFileSync(join(inputDir, "slack-bot-token"), "xoxb-leftover", { mode: 0o600 });
      expect(JSON.parse(doctorResult())).toEqual(filesInvalid);
      rmSync(join(inputDir, "slack-bot-token"));
      const nangoKey = join(inputDir, "nango-secret-key");
      rmSync(nangoKey);
      expect(JSON.parse(doctorResult())).toEqual(filesInvalid);
      writeFileSync(join(root, "outside-nango-key"), NANGO_SECRET_KEY, { mode: 0o600 });
      symlinkSync(join(root, "outside-nango-key"), nangoKey);
      expect(JSON.parse(doctorResult())).toEqual(filesInvalid);
      rmSync(nangoKey);
      writeFileSync(nangoKey, NANGO_SECRET_KEY, { mode: 0o644 });
      chmodSync(nangoKey, 0o644);
      expect(JSON.parse(doctorResult())).toEqual(filesInvalid);
      for (const invalid of [`${NANGO_SECRET_KEY}\n`, "short-nango-key"]) {
        writeFileSync(nangoKey, invalid);
        chmodSync(nangoKey, 0o600);
        const result = doctorResult();
        expect(JSON.parse(result)).toEqual({
          ok: false,
          code: "nango_secret_key_invalid",
          next_action:
            "Write the Nango secret key as 32 to 4096 visible ASCII characters with no trailing newline.",
        });
        expect(result).not.toContain(NANGO_SECRET_KEY);
      }
      writeFileSync(nangoKey, NANGO_SECRET_KEY);
      const manifest = join(inputDir, "onboarding.clean-v1.json");
      for (const [from, to] of [
        ['"aws_region":"us-west-2"', '"aws_region":"not-a-region"'],
        ['"nango_integration_key":"slack"', '"nango_integration_key":"Slack Prod"'],
        ['"nango_integration_key":"slack"', '"nango_integration_key":"slack","slack_approval_channel_id":"C0123456789"'],
      ] as const) {
        const valid = readFileSync(manifest, "utf8");
        writeFileSync(manifest, valid.replace(from, to));
        expect(JSON.parse(doctorResult())).toEqual({
          ok: false,
          code: "input_manifest_invalid",
          next_action:
            "Use the exact manifest schema and safe ordinary values from the committed example.",
        });
        writeFileSync(manifest, valid);
      }
      const oidcConfig = join(inputDir, "oidc-config.json");
      writeFileSync(oidcConfig, '{"redirect_uri":"https://wrong.example/v2/session/oidc/callback"}\n');
      chmodSync(oidcConfig, 0o600);
      const invalidCallbackDoctor = doctorResult();
      expect(invalidCallbackDoctor.split("\n").filter(Boolean)).toHaveLength(1);
      expect(JSON.parse(invalidCallbackDoctor)).toEqual({
        ok: false,
        code: "oidc_callback_invalid",
        next_action: "Set oidc-config.json redirect_uri to the exact Authority callback URL.",
      });
      writeFileSync(oidcConfig, validOidcConfig);
      chmodSync(oidcConfig, 0o600);
      const output = execFileSync(
        "bash",
        prepareArguments,
        commandEnvironment,
      ).toString();
      expect(output).toContain("prepared=true");
      expect(output).not.toContain(NANGO_SECRET_KEY);
      expect(readFileSync(calls, "utf8")).toContain("compose");
      expect(readFileSync(calls, "utf8")).not.toContain(NANGO_SECRET_KEY);
      expect(readFileSync(join(deploy, "clean-data/private/nango-secret-key"), "utf8")).toBe(NANGO_SECRET_KEY);
      expect(readFileSync(join(deploy, "clean-data/private/onboard-clean-v1.conf"), "utf8")).toContain(
        "\nnango_integration_key=slack\n",
      );
      const preparedEnvironment = readFileSync(join(deploy, ".env.clean-v1"), "utf8");
      for (const expected of [
        "\nECHO_CLEAN_NANGO_INTEGRATION=slack\n",
        "ECHO_STAGING_CONNECTOR_REHEARSAL_PROFILE_FILE=",
        image,
        `ECHO_CLEAN_AUTHORITY_UID=${statSync(inputDir).uid}`,
        `ECHO_CLEAN_AUTHORITY_GID=${statSync(inputDir).gid}`,
        "ECHO_CLEAN_AWS_REGION=us-west-2",
        "ECHO_CLEAN_AUTHORITY_LOG_GROUP=/echo-brain/authority/authority.example.com",
        `ECHO_CLEAN_RUNTIME_PROFILE_SHA256=${profile.digest}`,
        "ECHO_CLEAN_RUNTIME_PROFILE_VERSION=clean-v1-profile-1",
      ]) {
        expect(preparedEnvironment).toContain(expected);
      }
      expect(preparedEnvironment).not.toContain("SLACK");
      expect(readFileSync(calls, "utf8")).not.toContain("pull");
      expect(
        readFileSync(
          join(
            deploy,
            "clean-data/release/runtime-profiles/clean-v1-onboarding-test.profile",
          ),
          "utf8",
        ),
      ).toBe(profile.bytes);
      expect(
        readFileSync(
          join(deploy, "clean-data/release/runtime-profile.active"),
          "utf8",
        ),
      ).toBe(profile.bytes);
      expect(
        readFileSync(
          join(
            deploy,
            "clean-data/release/runtime-environments/clean-v1-onboarding-test.env",
          ),
          "utf8",
        ),
      ).toBe(readFileSync(join(deploy, ".env.clean-v1"), "utf8"));
      expect(statSync(join(deploy, "clean-data")).uid).toBe(
        statSync(inputDir).uid,
      );
      expect(statSync(join(deploy, "clean-data/private")).mode & 0o777).toBe(
        0o700,
      );
      for (const fixedPrivate of [
        "onboard-clean-v1.conf",
        "oidc-config.json",
        "oidc-client-secret",
        "nango-secret-key",
        "llm-credential-source",
      ]) {
        const metadata = statSync(join(deploy, "clean-data/private", fixedPrivate));
        expect(metadata.uid).toBe(statSync(inputDir).uid);
        expect(metadata.gid).toBe(statSync(inputDir).gid);
        expect(metadata.mode & 0o777).toBe(0o600);
      }
      writeFileSync(manifest, readFileSync(manifest, "utf8").replace(`"runtime_user":"${execFileSync("id", ["-un"]).toString().trim()}"`, '"runtime_user":"root"'));
      expect(() =>
        execFileSync("bash", prepareArguments, commandEnvironment),
      ).toThrow(/doctor did not report this input directory ready/);
      writeFileSync(manifest, onboardingManifest);
      chmodSync(manifest, 0o600);
      writeFileSync(
        join(deploy, "clean-data", "rehearsal-sentinel"),
        "rehearsal-data-must-survive",
      );
      const cleanDataInode = statSync(join(deploy, "clean-data")).ino;
      rmSync(join(deploy, "clean-data/private/onboard-clean-v1.conf"));
      const retired = execFileSync(
        "bash",
        [
          join(deploy, "onboard-clean-v1.sh"),
          "replace-rehearsal",
          "--confirm-no-live-users",
        ],
        { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } },
      ).toString();
      expect(retired).toContain("rehearsal_replaced=true");
      expect(existsSync(join(deploy, "clean-data"))).toBe(true);
      expect(statSync(join(deploy, "clean-data")).ino).toBe(cleanDataInode);
      expect(readdirSync(join(deploy, "clean-data"))).toHaveLength(0);
      expect(existsSync(join(deploy, ".env.clean-v1"))).toBe(false);
      const archives = readdirSync(join(deploy, "retired-rehearsals"));
      expect(archives).toHaveLength(1);
      expect(
        existsSync(join(deploy, "retired-rehearsals", archives[0]!, "clean-data")),
      ).toBe(true);
      expect(
        existsSync(
          join(deploy, "retired-rehearsals", archives[0]!, ".env.clean-v1"),
        ),
      ).toBe(true);
      expect(
        readFileSync(
          join(
            deploy,
            "retired-rehearsals",
            archives[0]!,
            "clean-data/rehearsal-sentinel",
          ),
          "utf8",
        ),
      ).toBe("rehearsal-data-must-survive");

      // The same stopped-state wrapper can prepare the four notes without
      // creating a second Compose/runtime lane or forwarding its evaluator.
      const meetings = join(root, "meetings");
      mkdirSync(meetings, { mode: 0o700 });
      for (const name of REHEARSAL_MEETING_FILES) {
        const contents = readFileSync(join(REPO, "demo/meetings", name), "utf8")
          .replaceAll("owner@example.test", "founder@example.com");
        writeFileSync(join(meetings, name), contents, { mode: 0o600 });
      }
      const syntheticArguments = [
        ...prepareArguments,
        "--staging-synthetic-meetings-dir", meetings,
      ];
      const syntheticDoctor = () => spawnSync("bash", [
        join(deploy, "onboard-clean-v1.sh"), "doctor", "--input-dir", inputDir,
        "--staging-synthetic-meetings-dir", meetings,
      ], { ...commandEnvironment, encoding: "utf8" });
      expect(JSON.parse(syntheticDoctor().stdout).code).toBe("staging_meetings_invalid");
      for (const path of [manifest, oidcConfig]) {
        writeFileSync(path, readFileSync(path, "utf8")
          .replaceAll("authority.example.com", "authority-staging.echobrain.org"));
      }
      writeFileSync(join(meetings, "expectations.json"), "{}", { mode: 0o600 });
      expect(JSON.parse(syntheticDoctor().stdout).code).toBe("staging_meetings_invalid");
      rmSync(join(meetings, "expectations.json"));
      expect(JSON.parse(syntheticDoctor().stdout).ok).toBe(true);
      expect(execFileSync("bash", syntheticArguments, commandEnvironment).toString())
        .toContain("prepared=true");
      const fixtureEnvironment = readFileSync(join(deploy, ".env.clean-v1"), "utf8");
      expect(fixtureEnvironment).toContain("ECHO_STAGING_SYNTHETIC_MEETINGS_DIR=/echo-clean/meetings");
      expect(fixtureEnvironment).toContain("ECHO_CLEAN_AUTHORITY_LOG_GROUP=/echo-brain/authority/authority-staging.echobrain.org");
      expect(readFileSync(join(deploy, "clean-data/release/runtime-environments/clean-v1-onboarding-test.env"), "utf8"))
        .toBe(fixtureEnvironment);
      expect(readdirSync(join(deploy, "clean-data/meetings")).sort())
        .toEqual(readdirSync(meetings).sort());
      expect(execFileSync("bash", syntheticArguments, commandEnvironment).toString())
        .toContain("prepared=true");
      const firstMeeting = readdirSync(meetings).sort()[0]!;
      const admittedCopy = readFileSync(join(deploy, "clean-data/meetings", firstMeeting), "utf8");
      writeFileSync(join(meetings, firstMeeting), admittedCopy + "\n");
      const changed = spawnSync("bash", syntheticArguments, { ...commandEnvironment, encoding: "utf8" });
      expect(changed.status).toBe(1);
      expect(changed.stderr).toContain("staging meeting conflicts");
      expect(readFileSync(join(deploy, "clean-data/meetings", firstMeeting), "utf8"))
        .toBe(admittedCopy);

      // The same seven-file input carries a closed staging-only profile without
      // putting its Nango configuration in the runtime profile or command line.
      expect(execFileSync("bash", [
        join(deploy, "onboard-clean-v1.sh"), "replace-rehearsal", "--confirm-no-live-users",
      ], commandEnvironment).toString()).toContain("rehearsal_replaced=true");
      const stagingProfile = STAGING_CONNECTOR_PROFILE;
      const enabledManifest = {
        ...JSON.parse(readFileSync(manifest, "utf8")),
        staging_connector_rehearsal: stagingProfile,
      };
      writeFileSync(manifest, `${JSON.stringify(enabledManifest)}\n`, { mode: 0o600 });
      expect(execFileSync("bash", prepareArguments, commandEnvironment).toString())
        .toContain("prepared=true");
      const persistedProfile = join(deploy, "clean-data/private/staging-connector-rehearsal.json");
      expect(readFileSync(persistedProfile, "utf8")).toBe(`${canonicalJson(stagingProfile)}\n`);
      expect(statSync(persistedProfile).mode & 0o777).toBe(0o600);
      const enabledEnvironment = readFileSync(join(deploy, ".env.clean-v1"), "utf8");
      expect(enabledEnvironment.match(/^ECHO_STAGING_CONNECTOR_REHEARSAL_PROFILE_FILE=/gm)).toHaveLength(1);
      expect(enabledEnvironment).toContain(
        "ECHO_STAGING_CONNECTOR_REHEARSAL_PROFILE_FILE=/echo-clean/private/staging-connector-rehearsal.json",
      );
      expect(readFileSync(join(deploy, "clean-data/private/onboard-clean-v1.conf"), "utf8"))
        .toContain(`staging_connector_rehearsal_profile_sha256=sha256:${createHash("sha256").update(canonicalJson(stagingProfile), "utf8").digest("hex")}`);
      writeFileSync(manifest, `${JSON.stringify({ ...enabledManifest, authority_host: "authority.example.com" })}\n`, { mode: 0o600 });
      expect(JSON.parse(doctorResult()).code).toBe("input_manifest_invalid");
      writeFileSync(manifest, `${JSON.stringify({ ...enabledManifest, staging_connector_rehearsal: { ...stagingProfile, predecessor_profile_sha256: `sha256:${"0".repeat(64)}` } })}\n`, { mode: 0o600 });
      expect(JSON.parse(doctorResult()).code).toBe("input_manifest_invalid");
      writeFileSync(manifest, `${JSON.stringify(enabledManifest)}\n`, { mode: 0o600 });
      expect(JSON.parse(syntheticDoctor().stdout).code).toBe("input_manifest_invalid");

      rmSync(join(deploy, "clean-data"), { recursive: true });
      symlinkSync(inputDir, join(deploy, "clean-data"), "dir");
      expect(() =>
        execFileSync("bash", prepareArguments, commandEnvironment),
      ).toThrow(/doctor did not report this input directory ready/);
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  it("selects the dedicated clean live entrypoint and a fresh clean state mount", () => {
    const compose = deploymentFile("compose.clean-v1.yaml");

    expect(compose).toContain("name: echo-organization-authority-clean-v1");
    expect(compose).toContain(
      "services/organization-authority/dist/clean-live-main.js",
    );
    expect(compose).toContain("./clean-data:/echo-clean");
    expect(compose).toContain("/echo-clean/state");
    expect(compose).toContain("/v1/authority-descriptor");
    expect(compose).not.toContain("dist/main.js");
  });

  it("proxies clean ingress to the Authority with the client address", () => {
    const localCaddyfile = deploymentFile("Caddyfile.clean-v1");
    const ec2Caddyfile = deploymentFile("Caddyfile.clean-v1.ec2");
    for (const caddyfile of [localCaddyfile, ec2Caddyfile]) {
      expect(caddyfile).toContain("reverse_proxy 127.0.0.1:39479");
    }
    expect(localCaddyfile).toContain(
      "header_up X-Echo-Client-IP {remote_host}",
    );
    expect(ec2Caddyfile).toContain(
      "header_up X-Echo-Client-IP {http.request.header.CF-Connecting-IP}",
    );
    expect(ec2Caddyfile).not.toContain(
      "header_up X-Echo-Client-IP {remote_host}",
    );
  });

  it("offers a loopback-only HTTP origin for the EC2 tunnel", () => {
    const compose = deploymentFile("compose.clean-v1.ec2.yaml");
    const baseCompose = deploymentFile("compose.clean-v1.yaml");
    const caddyfile = deploymentFile("Caddyfile.clean-v1.ec2");

    expect(compose).toContain("build: !reset null");
    expect(compose).toContain("host_ip: 127.0.0.1");
    expect(compose).toContain("published: \"80\"");
    expect(compose).not.toContain('published: "443"');
    expect(compose).toContain(
      "./Caddyfile.clean-v1.ec2:/etc/caddy/Caddyfile:ro",
    );
    expect(compose).toContain("driver: awslogs");
    expect(compose).toContain("ECHO_CLEAN_AWS_REGION");
    expect(compose).toContain("ECHO_CLEAN_AUTHORITY_LOG_GROUP");
    expect(compose).toContain('awslogs-stream: "authority"');
    expect(baseCompose).not.toContain("driver: awslogs");
    expect(caddyfile).toContain(
      "http://{$ECHO_CLEAN_AUTHORITY_HOST:localhost}",
    );
  });

  it("passes the local document review switch to the Authority", () => {
    expect(deploymentFile("compose.clean-v1.yaml")).toContain('ECHO_DOCUMENT_REVIEWS: "${ECHO_DOCUMENT_REVIEWS:-}"');
  });

  it.each([
    { mode: "ordinary", meetings: "", connector: "", reviews: "", atlassian: "" },
    { mode: "four-meeting", meetings: "/echo-clean/meetings", connector: "", reviews: "1", atlassian: "" },
    { mode: "connector", meetings: "", connector: "/echo-clean/private/staging-connector-rehearsal.json", reviews: "1", atlassian: "true" },
  ])("selects document reviews and Atlassian sources for the $mode EC2 profile", ({ meetings, connector, reviews, atlassian }) => {
    const env: Record<string, string> = {
      ECHO_STAGING_SYNTHETIC_MEETINGS_DIR: meetings,
      ECHO_STAGING_CONNECTOR_REHEARSAL_PROFILE_FILE: connector,
    };
    const overlay = deploymentFile("compose.clean-v1.ec2.yaml");
    const interpolatedSetting = (name: string) => overlay.match(new RegExp(`^ +${name}: "([^"]*)"$`, "m"))?.[1]
      .replace(/\$\{(\w+):\+(\w+)\}/g, (_, key: string, value: string) => env[key] ? value : "");
    expect(interpolatedSetting("ECHO_DOCUMENT_REVIEWS")).toBe(reviews);
    expect(interpolatedSetting("ECHO_STAGING_JIRA_ASK_V1")).toBe(atlassian);
    expect(interpolatedSetting("ECHO_STAGING_CONFLUENCE_ASK_V1")).toBe(atlassian);
  });

  it("does not override immutable image identity in the Compose profiles", () => {
    const composeProfiles = [
      deploymentFile("compose.clean-v1.yaml"),
      deploymentFile("compose.clean-v1.ec2.yaml"),
    ];

    for (const compose of composeProfiles) {
      expect(compose).not.toContain("ECHO_SOURCE_SHA");
      expect(compose).not.toContain("ECHO_BUILD_NUMBER");
      expect(compose).not.toContain("ECHO_STAGING_JOURNEY_TELEMETRY_V1");
    }
  });
});
