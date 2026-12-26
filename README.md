# ECHO Brain

ECHO Brain is now a server-owned meeting intelligence system with a thin
Person client.

The organization Authority owns identity, policy, meeting processing,
records, retrieval, and integrations. A person's machine owns only a private
login session and sends authenticated requests to that Authority.

## Minimum V1 boundary

### Person machine

Two kinds of client ship from one release, both carrying the same Person
client, `@echo-brain/person-client` in `src/product/person-client`: the
command-line kits for macOS arm64 and Linux x64, and the Electron desktop app
in `product/echo-desktop` for the same platforms, which runs that client in
process and keeps no other session (see
[Person client architecture](docs/architecture/person-client-architecture.md)).
The native Swift app is retired.

It can:

- begin Google OIDC login and install or refresh a Person session;
- connect the person's own Granola, Jira and Confluence accounts, link their
  Slack identity, read tool link status, and let an owner set up the
  organization's Slack app;
- bring meetings in from the person's own Granola (one at a time, or by
  watching their meetings or one folder), then review each meeting privately:
  route every decision and action to Only me, to one to twenty of their projects
  (optionally kept for them alone), or nowhere, and confirm action owners
  ([ADR-0046](docs/decisions/ADR-0046-private-meetings-and-item-routing.md));
- ask cited questions across approved records, authorized notes and
  documents, follow-ups, their projects, people and tools, and their live Jira
  and Confluence sources, globally or within one project (the CLI also over
  only what they added), and ask a follow-up to the answer before;
- list the notes, documents and meetings they can read, newest first (all of
  them, one project's, only what they added, or everything only they can
  read), and open any of them by its ref;
- list and search approved records;
- work the follow-ups of approved meetings: read each approval's impact check,
  send its follow-ups to their owners, reassign them and set their state
  ([ADR-0033](docs/decisions/ADR-0033-shared-open-items.md));
- create projects and manage their members, settings and associated context;
- upload text notes and documents with a chosen audience, then read or
  download them;
- find people in the organization directory;
- let an owner list, invite, reissue or revoke employees; and
- install signed updates from a configured feed: the CLI with
  `echo-brain update`, and the desktop app from its sidebar row
  ([ADR-0035](docs/decisions/ADR-0035-desktop-updates-from-the-signed-feed.md)).

The desktop app also checks for changes and shows system notifications,
checks in after each change check so the Authority starts the signed-in
person's queued impact checks under their own session
([ADR-0032](docs/decisions/ADR-0032-stored-trigger-runs.md)), and keeps a
device-only Ask timeline
([ADR-0047](docs/decisions/ADR-0047-ask-timeline.md)).

It does not run meeting processing, hold provider OAuth or Slack service
credentials, keep a local product database, or receive fleet update
directives.

Person session state is stored below
`~/.local/share/echo-brain/person/` with a `0700` directory and `0600` files.
Tokens are never printed by successful commands.

### Organization server

`@echo-brain/organization-authority` is the deployable service. It composes:

- external OIDC Person identity and rotating sessions;
- organization authorization and audit;
- each person's own meeting sources (Granola and an internal staging-only
  synthetic source), decision processing, and Slack presentation
  and identity adapters, plus the per-person live Jira and Confluence readers;
- one approval core for every meeting proposal, decided from a Person client
  or on the optional Slack DM copy;
- the append-only organization record;
- impact checks and shared follow-ups for approved records, and the change
  check the desktop polls; and
- deterministic, permission-aware record reads and cited answers.

The server starts only from six byte-pinned baseline schemas, one per state
role ([current baselines](services/organization-authority/README.md#state-and-baselines)).
Startup refuses older state instead of migrating it.

Ask is the agentic research loop of
[ADR-0019](docs/decisions/ADR-0019-agentic-ask-v1.md) as updated by
[ADR-0022](docs/decisions/ADR-0022-agentic-ask-only.md): a bounded number of
research rounds over read-only search, open and list tools, the asker's
follow-ups ([ADR-0040](docs/decisions/ADR-0040-follow-ups-as-ask-evidence.md))
and their projects, people and tools
([ADR-0042](docs/decisions/ADR-0042-research-tool-contract.md)), plus the
asker's request-local live Jira and Confluence sources when they are
configured, then a final answer call. A question may carry the asker's
previous turn ([ADR-0047](docs/decisions/ADR-0047-ask-timeline.md)), and impact
checks run the same loop in the background with a larger budget.
Citations are limited to evidence that request released and audited, and the
loop has no direct record or store access. The evidence
desk owns Person authorization and release audits; Person list and open read
originals outside the answer-model gate.

## Repository layout

```text
packages/                               Linked reusable modules and shared contracts
packages/federation-protocol/           Canonical JSON, digests and signature primitives
packages/organization-protocol/         Authority pin, approval policy and signed-record contracts
packages/organization-api/              Versioned Authority HTTP contracts and validators
packages/organization-authority-kernel/ Authority baselines, persistence, state lineage, research loop, answer composition and live-evidence boundary
packages/organization-processing/       Provider-neutral meeting processing
packages/organization-control-plane/    Linked Authority control-plane module
packages/organization-record/           Linked Authority record module
packages/organization-retrieval/        Linked Authority retrieval module
providers/                              Granola, Slack, Jira, Confluence, OpenRouter model, synthetic and shared provider adapters
services/organization-authority/        Deployable Authority and processing service
src/product/person-client/              Standalone Person CLI package
product/echo-desktop/                   Electron desktop app over the Person client
deploy/organization-authority/          Container and EC2 deployment assets
deploy/release/                         Release-record validation, Person kit builders and the release procedure
deploy/client-updates/                  Signed client update feed hosting
tools/                                  Build, check, staging, release, feed and evaluation tools
demo/                                   Synthetic customer-value demo and its evaluator
tests/                                  Cross-workspace architecture and Person tests
```

## Development

The supported toolchain is Node `22.22.1` and npm `10.9.4`.

```bash
npm ci
npm run check
```

Choose the smallest check that covers the change while iterating:

| When | Command | What it checks |
| --- | --- | --- |
| Editing the runtime | `npm run test:authority` | Authority service tests |
| Editing one workspace | `npm run test:person`, `test:protocols`, `test:record`, or `test:control-plane` | That client or package's tests |
| Editing deterministic meeting processing | `npm run build:workspaces`, then `npx vitest run --config vitest.config.ts packages/organization-processing/test` | Core and durable meeting-processing tests |
| Editing workspace dependencies or deployment tooling | `npm run test:architecture` | Cross-workspace and tooling behavior |
| Checking dependency boundaries quickly | `npm run check:architecture-boundaries` | Forbidden imports and package boundaries |
| Editing docs and evidence references | `npm run check:docs` | Documentation structure and Git proof references |
| Editing the core evaluation harness | `npm run test:capacity` | Corpus, oracle, ranking and core component tests in `tools/evals/authority-core` |
| Editing the research-loop evaluator | `npm run test:research-loop-eval` | `node --test` suites in `tools/evals/research-loop` |
| Editing the follow-up or thread resolution evaluator | `npm run test:ask-follow-up-eval` | `node --test` suites in `tools/evals/ask-follow-up` |
| Editing the Ask writer gate | `npm run test:ask-blocks-eval` | `node --test` suites in `tools/evals/ask-blocks` |
| Editing the desktop app | `cd product/echo-desktop && npm run typecheck && npm test` | Desktop typecheck, unit and Electron end-to-end tests (see `product/echo-desktop/README.md`) |
| Measuring one runtime round | `npm run capacity:checkpoint` | Deterministic, provider-independent functional checkpoint; about one minute, not an org-capacity result |

To lint and typecheck while iterating on a test, pass its path after `--`.

```bash
npm run check:focus -- tests/architecture/ci-retry.test.ts
```

`check:focus` builds the workspaces, runs cached ESLint and incremental
TypeScript checks, then runs the matching Vitest tests. Only Vitest uses the
path filter. Without a filter, it runs the full root suite. The command skips
the clean build, boundary checks and docs checks.

After moving or deleting workspace sources, run `npm run build` once to remove
old outputs. The caches stay in this worktree. Running `npm ci` resets the
lint and root typecheck caches.

For one test file without linting or the root typecheck, run
`npm run build:workspaces` followed by
`npx vitest run --config vitest.config.ts path/to/file.test.ts`.
Workspace builds reuse TypeScript's existing outputs. `npm test` and
`npm run build` retain clean builds so deleted modules cannot survive in outputs.
`npm run build -- --help` describes build options without running a build.

Use the focused command that covers the change during the inner loop. Before
submitting the final reviewable tree, run `npm run check`: boundary and
documentation checks, TypeScript checking, linting, and the complete root
Vitest suite. It does not run the desktop app's tests or the `node --test`
evaluator suites; when a change touches them, also run their commands from
the table above or the [test map](tests/README.md).
CI also runs both core evaluation commands above, the research-loop and
follow-up resolution evaluator tests, the Ask writer gate's tests, and the
desktop app in its own job. Locally the root suite uses at most
two isolated test workers (CI's Vitest leg uses three); mutable Git and
packaging fixtures use temporary checkouts.

For operational tools, start with the
[Authority operator playbook](docs/operations/PB-OPERATIONS-001-authority-operator-lane.md).

## Person client artifact

Build all workspaces:

```bash
npm run build
```

Create the standalone offline-installable Person tarball from a clean commit:

```bash
mkdir -p /absolute/path/to/artifacts
npm run pack:person-client -- /absolute/path/to/artifacts
```

The packer includes only the Person client and the six workspace dependencies
listed in `bundleDependencies` of `src/product/person-client/package.json`:
the federation, organization protocol and organization API contracts and the
Slack, Jira and Confluence client fragments. CI installs that exact tarball
offline on macOS arm64 and checks version, help, and absent-session behavior.

Installed CLI shape:

```text
echo-brain person <command> [options]
```

## Authority deployment

Build the production container from `deploy/organization-authority/Dockerfile`.
The current `clean-v1` compatibility profile uses `compose.clean-v1.yaml`
locally and `compose.clean-v1.ec2.yaml` for the EC2 host shape. The accepted
release and update workflows are documented under `deploy/release/`.

### Local Authority exercise

For a disposable, local-only Authority exercise, use the committed harness. It
creates synthetic state outside the checkout, uses a distinct Compose project,
and binds two high loopback ports. It does not read deployment state or a
release record. Its only credential input is the Nango secret-key file you
name, which it mounts read-only into the container.

`up` and `reset` refuse to start until two variables are set (`down` and
`ca-path` need neither):

- `ECHO_LOCAL_NANGO_SECRET_KEY_FILE`: an absolute, normalized path to a
  regular file you own with mode `0600`, holding 32 to 4096 visible ASCII
  characters and no trailing newline.
- `ECHO_LOCAL_NANGO_INTEGRATION`: the Nango Slack integration key, for example
  `slack`.

No Nango call happens before Slack setup, so a random placeholder key, as CI
uses, is enough unless you exercise Slack setup, which needs a key from your
own development Nango environment. Never use the staging or production Nango
environment key here.

```bash
export ECHO_LOCAL_NANGO_INTEGRATION=slack
export ECHO_LOCAL_NANGO_SECRET_KEY_FILE="$HOME/.echo-local-nango-secret-key"
(umask 077 && node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("base64url"))' > "$ECHO_LOCAL_NANGO_SECRET_KEY_FILE")
```

```bash
npm run authority:local -- up
npm run authority:local -- reset
npm run authority:local -- down
```

`up` prints the local HTTPS origin and the path to Caddy's generated local root
certificate. It verifies that origin with the built `PersonAuthorityClient`,
using Caddy's local root certificate through `NODE_EXTRA_CA_CERTS`. `up` is
repeatable with complete tool-owned synthetic state.
`reset` is the only destructive command: it stops that one project and replaces
only its synthetic state. `down` removes that project's containers, network,
and generated Docker volumes but retains its synthetic bind-mounted state.

Choose a different owned state directory or high loopback ports before the
first run when needed:

```bash
ECHO_LOCAL_AUTHORITY_HTTP_PORT=45678 \
ECHO_LOCAL_AUTHORITY_HTTPS_PORT=45679 \
npm run authority:local -- up --state-dir /absolute/path/outside/this/repository
```

The packaged Person client requires HTTPS. Do not treat `curl --insecure` as a
client trust test. Use the local Caddy CA printed by `up`, for example:

```bash
export NODE_EXTRA_CA_CERTS="$(npm run --silent authority:local -- ca-path)"
# Run the built or packaged Person client against the HTTPS origin printed by up.
```

The harness uses the base Compose profile plus a generated local overlay. It
never uses `compose.clean-v1.ec2.yaml`, and it never changes the byte-bound
deployment profile or its 80/443 bindings.

The state directory is a same-user local development boundary, not a defense
against another process running as your account. The harness checks ownership,
modes, regular-file types, and symlink-free generated/state paths immediately
before destructive or Docker lifecycle actions. Do not run it concurrently
with another process that can alter the same state directory.

The public descriptor health endpoint is:

```text
GET /v1/authority-descriptor
```

Ordinary deployments admit no organization meeting source; meetings enter
only through a person's own connected source. Identity/session testing does
not enable meeting ingestion by itself.

### AWS staging slot

Coding agents select the lane from
[PB-OPERATIONS-001](docs/operations/PB-OPERATIONS-001-authority-operator-lane.md)
before any staging, onboarding, or deploy command.

An existing accepted staging host is updated through the reviewed
[`authority:staging-release` lane](deploy/release/README.md#automated-current-host-staging-lane),
not through this slot controller.

The staging controller holds one fixed Cloudflare edge and retained EBS data
volume around a disposable EC2 host. Its initial host onboarding and three
retained-state host-replacement cycles have passed qualification; this does not
claim a snapshot restore, GAP-01/#20 closure, or GAP-04 closure. The
[staging sprint specification](docs/product/2026-08-26-disposable-authority-staging-sprint-v1.md)
owns the recovery and safety boundaries. Its Phase 4 check that the host
bundle's `source_commit` equals the accepted release's source SHA is not
enforced by the host or the controller; the retained-volume `up` steps below
say what the operator checks instead. The [assertion
matrix](docs/qualification/authority-staging-host-replacement-v1-matrix.md) and
[qualification report](docs/qualification/QUAL-20260827-174106-001-authority-staging-host-replacement-v1.md)
own the passed assertions and exact-run evidence.

| Command     | Purpose                                                                                                                                                                            |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `slot-init` | Creates or repairs the retained AWS boundary, then creates or verifies its Cloudflare tunnel, ingress, DNS record, and connector-token deposit.                                    |
| `up`        | Creates a disposable host and attaches the retained data volume. `--require-authority` binds a retained restart to resume the accepted Authority before CloudFormation signals ready, then gates it on the independently pinned public descriptor. |
| `down`      | Stops the host safely and removes only disposable host resources. The edge and retained volume remain. Refuses before stopping anything while a staged release candidate, an operation lock or the staging release guard is present, because a retained `up` cannot clear them. |
| `status`    | Reads AWS, host, and public-descriptor observations separately. An edge observation alone is never proof that the host or Authority is ready.                                      |
| `backup`    | Plans or executes the sibling AWS Backup stack for the retained data volume, after proving the volume's identity and encryption from EC2 and KMS. Selects that one volume, keeps daily points for 35 days, and alarms after 30 hours without a completed job. Never removes or replaces a backup resource; [RB-OPERATIONS-004](docs/operations/RB-OPERATIONS-004-authority-staging-data-volume-backup.md) owns the review and the restore rehearsal. |

Prerequisites: an `echo-prod` IAM Identity Center session, `asm-exec`, the
exact ARM64 Ubuntu AMI ID, and the ECR repository. Use neither `aws login` nor
an AWS account-root session. Never SSH or open an interactive root shell on a
staging host: the controller uses bounded SSM Run Command operations only.

Copy the committed input outside the checkout and replace each placeholder
with the reviewed staging values. The hostname must be in the selected
Cloudflare zone. A single `operationId` identifies one reviewed plan and its
execute: do not change it between those two commands. Set a new `operationId`
before each later `slot-init`, `up`, `down`, or `backup` plan.

```bash
install -d -m 0700 /absolute/private/authority-staging
cp deploy/organization-authority/authority-staging-v1.example.json \
  /absolute/private/authority-staging/input.json
chmod 0600 /absolute/private/authority-staging/input.json

aws sso login --profile echo-prod
```

Create the restricted Cloudflare management token once with Tunnel Edit for the
staging account and DNS Edit for the staging zone, and store it in the reviewed
JSON secret shape `{"cloudflare_api_token":"<entered out of band>"}`. Never
paste its value into a command or repository file.
Export only its dynamic reference: the controller re-executes under `asm-exec`
and does not accept raw tokens. It pins AWS and `asm-exec` subprocesses to
`echo-prod` and removes ambient static credential overrides.

```bash
# Plan first. This does not resolve the Cloudflare management token.
npm run authority:staging -- slot-init \
  --input /absolute/private/authority-staging/input.json

export ECHO_CLOUDFLARE_API_TOKEN='{{resolve:secretsmanager:EXACT_SECRET_ARN:SecretString:cloudflare_api_token}}'

# Review this plan, then execute it with the unchanged operationId and
# `edge_coordinates`. The slot-init change-set description binds the account,
# zone, hostname, and stable slot ID; a changed coordinate is refused before
# CloudFormation execution.
npm run authority:staging -- slot-init \
  --input /absolute/private/authority-staging/input.json --execute
```

After `slot-init` is ready, set a new `operationId`, build the immutable host
bundle from the clean commit, and add the resulting `hostSetup` object to the
private input using the digest from its generated manifest:

```json
"hostSetup": {
  "path": "/absolute/private/authority-staging/host-setup.tar.gz",
  "key": "authority-staging/host-setup.tar.gz",
  "sha256": "<64-character manifest archive_sha256>"
}
```

```bash
npm run bundle:authority-staging-host -- \
  --source-root "$PWD" \
  --output /absolute/private/authority-staging/host-setup.tar.gz
```

```bash
# First host only: review, then execute the visible blank-volume initialization.
npm run authority:staging -- up \
  --input /absolute/private/authority-staging/input.json \
  --initialize-blank-data-volume
npm run authority:staging -- up \
  --input /absolute/private/authority-staging/input.json \
  --initialize-blank-data-volume --execute

# Set a new operationId before this separate plan and execute.
npm run authority:staging -- down \
  --input /absolute/private/authority-staging/input.json
npm run authority:staging -- down \
  --input /absolute/private/authority-staging/input.json --execute

# After down, set another new operationId. Later up omits initialization.
npm run authority:staging -- up \
  --input /absolute/private/authority-staging/input.json \
  --require-authority
npm run authority:staging -- up \
  --input /absolute/private/authority-staging/input.json \
  --require-authority --execute

# Read only. In healthy state, this also checks the Cloudflare edge.
npm run authority:staging -- status \
  --input /absolute/private/authority-staging/input.json

# Back up the retained data volume. Needs `backup.alertTopicArn`: the staging
# observability stack's AlertTopicArn output. Review the named change set,
# then execute it with the unchanged operationId.
npm run authority:staging -- backup \
  --input /absolute/private/authority-staging/input.json
npm run authority:staging -- backup \
  --input /absolute/private/authority-staging/input.json --execute
```

A retained-volume `up` starts from a new root disk: only `clean-data/` is
retained, and the six host tools under `/srv/echo-authority-clean-v1` are the
copies in the `hostSetup` bundle, not the ones the release lane last installed.
Nothing compares the bundle's source with the installed tooling or the accepted
release. Before that `up`, rebuild the bundle with
`npm run bundle:authority-staging-host` from a clean checkout of the
`tooling_source` in the last succeeded release-lane `install` receipt, writing
to a new output path, and update `hostSetup`'s `path` and `sha256` from its
manifest. If an older bundle was used, the next lane `install` must pass that
bundle's commit as `--previous-tooling-source`.

The first `up` intentionally omits `--require-authority`: a fresh volume has
not been onboarded yet. After the first accepted release reaches terminal green,
a human must copy the independently trusted Authority `authority_pin_sha256`
(the accepted bootstrap evidence names the same `sha256:` digest
`authority_descriptor_sha256`) into the private lifecycle input:

```json
"authorityPinSha256": "sha256:<64-lowercase-hex-characters>"
```

Do not obtain that pin from the public endpoint being checked. With the pin in
place, use `--require-authority` for every retained-volume restart. It refuses
before AWS work if the pin is absent and treats a structurally valid descriptor
with a different pin as a failure. `status` exposes `authority_serving` and
`authority_accepted` separately; it is green only when the descriptor matches
the pin. Its `authority_unpinned` and `authority_pin_mismatch` states are not
green. Pass `--require-authority` on both the reviewed plan and its unchanged
operation-ID execute: it makes CloudFormation run
`restore-clean-v1-host.sh resume` after materialization and before its ready
signal. An ordinary `up` remains materialize-only so an operator can inspect
or replace a rehearsal without starting it. If a required execute returns a
failed machine-readable verification receipt, preserve the operation ID and repeat the same
`up --execute --require-authority` command. While `StagingHostReady=true`, that
retry is probe-only (`verification_only: true`): it does not upload a bundle,
create or execute CloudFormation work, issue SSM work, or change the edge. Use
`status` to distinguish `host_enabled`, `host_ready`, and `authority_serving`;
none substitutes for the other.

When `status` finds `StagingHostReady=false`, it returns `host_down` with
`edge_checked: false` before resolving a Cloudflare token or querying the edge:
edge readiness is unknown in that receipt because it cannot make a stopped host
or Authority ready.

Until the first `up` reaches ready, every reviewed retry must use a new
`operationId` and retain `--initialize-blank-data-volume`. That flag permits
the marker-bound completion of an interrupted blank-volume initialization; it
does not permit reformatting a volume that already has a filesystem. Omit the
flag only after the first host has reached ready.

The [playbook's actor table](docs/operations/PB-OPERATIONS-001-authority-operator-lane.md#human-decisions-and-operator-work)
says who acts at each step. V1 is single-operator: never run overlapping lifecycle commands for this
slot from different terminals or machines. For failed-create, rollback, mount,
and recovery procedures, follow the full staging specification rather than
deleting or renaming the stack.

### Initial host onboarding input transfer

Do not SSH, copy credentials into a terminal, or open a root shell. In the
ordinary seven-file onboarding mode, the input moves through one short-lived, KMS-encrypted and
versioned transfer bucket. The host receives permission for only the exact
object version during one bounded SSM command, with a 30-minute IAM expiry as
a backstop that starts when the plan is made. Execute refuses a grant with less
than eight minutes left for CloudFormation plus the 300-second Run Command
plugin timeout. The controller polls for a terminal SSM result for up to six
minutes, cancels on local timeout, and waits up to two more minutes for terminal
cancellation before it permits any cleanup. It verifies the archive digest,
accepts exactly the seven established regular input files, including
`nango-secret-key`, runs `doctor` and
`prepare` without exposing their output, then revokes the host permission and
permanently deletes that exact S3 version. The private local archive and receipt
are removed only after both remote cleanup steps are proved.

If the original provider input folder is unavailable, you can
[reuse the provider credentials on EC2](deploy/organization-authority/README.md#reuse-provider-credentials-for-a-fresh-staging-rehearsal).
For a connector rehearsal, the controller stages only the onboarding
manifest, release record and runtime profile. For a four-meeting rehearsal,
it also stages the four fixture files. Both paths preserve a nonsecret
receipt. A human replaces the rehearsal and prepares the new organization.

Before it sends the SSM command, the controller atomically records an
`ssm_submitting` receipt; immediately after SSM returns an exact command ID it
atomically advances it to `ssm_submitted`. A receipt with a command ID always
reconciles that exact invocation before cleanup: only the fixed success marker
advances it to `remote_prepared`; a proved terminal non-success may be cleaned
as an unproved onboarding outcome. Never retry by creating a second SSM command
for the same receipt.

If SSM accepted the send but the command-ID receipt write is lost, the retained
`ssm_submitting` receipt has no ID to reconcile. Cleanup is deliberately
quarantined until `max(access_expires_at, submission_started_at + 10 minutes) + 2 minutes`:
the IAM grant has expired, the 300-second SendCommand delivery
window and 300-second RunShellScript limit have both elapsed from the actual
pre-send timestamp, and the extra two minutes cover clock skew and final
propagation. Before that exact time, cleanup refuses to revoke or delete. After
quarantine cleanup, the outcome is still unproved: inspect retained Authority
state before deciding whether a fresh operation is safe; it never reports
`prepared`.

Create a private controller input outside the checkout. Its `privateInputDir`
must contain exactly the seven mode-`0600` files accepted by
`onboard-clean-v1.sh`; `archiveDir` must be an existing mode-`0700` directory
outside the checkout. No secret values belong in this controller JSON.

Before a transfer `plan`, run the read-only local preflight. It reads metadata
only, makes no AWS call, and exits `2` until every required file is a private
non-empty regular file, the aggregate is within the 40 MiB limit, and no extra
leaves are present. It reports an unexpected-file count rather than filenames
and the exact bytes over the aggregate limit when one applies.
The controller then pins AWS calls to the `echo-prod` SSO profile and removes
inherited credential, endpoint, proxy, and CA overrides before archive upload.

```json
{
  "region": "us-west-2",
  "operationId": "onboarding-<new-unique-operation-id>",
  "stackName": "<existing-staging-stack-name>",
  "privateInputDir": "/absolute/private/staging-onboarding-input",
  "archiveDir": "/absolute/private/staging-onboarding-transfer"
}
```

```bash
# Do this before an AWS transfer call or archive creation.
npm run authority:staging-onboarding-transfer -- preflight \
  --input /absolute/private/staging-onboarding-transfer/input.json

# Builds and verifies the deterministic private archive, uploads one exact
# object version, and creates a reviewable IAM-grant-only change set.
npm run authority:staging-onboarding-transfer -- plan \
  --input /absolute/private/staging-onboarding-transfer/input.json

# Review the change set named in the private receipt, then execute exactly it.
# This runs only a bounded SSM command, never an interactive root session.
npm run authority:staging-onboarding-transfer -- execute \
  --receipt /absolute/private/staging-onboarding-transfer/onboarding-transfer-<operation-id>.json
```

If `execute` exits nonzero with `onboarding_transfer_failed_cleaned`, the
transfer outcome was not proved and all temporary material was removed: inspect
the retained Authority state before deciding whether a fresh operation is safe.
If it reports `cleanup_required`, do not create
another input archive. Preserve the private receipt and archive and retry only
the bounded cleanup after the stack is again stable:

```bash
npm run authority:staging-onboarding-transfer -- cleanup \
  --receipt /absolute/private/staging-onboarding-transfer/onboarding-transfer-<operation-id>.json
```

Cleanup first proves that the temporary policy is absent, then proves that the
exact object key has no versions, delete markers, or multipart uploads. It
removes local recovery material only after those proofs succeed.
If a successful `doctor` and `prepare` reached the host before cleanup stalled,
the private receipt is marked `remote_prepared`; its later `cleanup` returns
`prepared_cleaned`. Do not run transfer again: continue with the established
`onboard-clean-v1.sh resume` flow.

An uncertain `PutObject` is also a `cleanup_required` condition. In that case
the private receipt is deliberately retained in `uploading` state without a
trusted object version. Run only the same `cleanup` command: it first proves
the temporary grant is absent, then adopts a sole version only if its SHA-256
metadata and KMS key exactly match the private receipt. Only that proved-owned
version is deleted and absence is rechecked. A different, multiple, marked, or
multipart object is a collision: it is never deleted by this controller.
Do not reuse the operation ID until cleanup has proved absence.

## Design records

The system overview starts at
[docs/architecture/overview.md](docs/architecture/overview.md). The
[documentation index](docs/README.md) routes to the architecture maps,
components and records, and the [decision index](docs/decisions/README.md)
lists every ADR with its status.

Typed ADR, RFC, invariant, and qualification evidence remains as design and
verification history. Historical executable migrations are intentionally not
part of the current product.
