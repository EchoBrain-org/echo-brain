# Person client architecture

**Status:** Current

The machine-installed Person client authenticates one human to one
Organization Authority, keeps that session private, and sends bounded
authenticated requests. Meeting processing and organization data live on the
server. Other machine-installed interfaces may invoke this client, but they
are separate components with their own lifecycle and packaging boundaries.

## Composition

```text
echo-brain person <command>
  -> private Person session store
  -> pinned Authority descriptor
  -> public organization API request
  -> server-side identity and authorization
```

The client has no background runtime, adapter registry, local processor,
approval store, delivery outbox, database, installation key, access lease, or
service manager.
The desktop app keeps its Ask timeline in one owner-only file per account
([ADR-0047](../decisions/ADR-0047-ask-timeline.md)); the client itself keeps
none.

The opt-in [client updater](../features/client-updates-v1.md) runs a bounded
release check before command dispatch. Its public publisher trust and local
release checkpoint are separate from Person authorization state. macOS arm64
and Linux x64 CLI-kit activation reuse their platform installers. The desktop
app runs the same updater with its own installation adapter (see
[Desktop updates](#desktop-updates)). This adds no background runtime or
automatic Person-request replay.

## Desktop app

The Electron app in `product/echo-desktop` is the graphical interface, packaged
for macOS arm64 and Linux x64. Its person
host, an Electron utility process, loads this client's `composition.js` and
runs the same commands in process, as the terminal CLI would. The host is the
only process that reads the session or holds a token. It sends the app window
token-free view models and failure codes, never a sign-in URL, grant, or
provider body. Each account-scoped call runs once, pinned: the host passes the
page's account with the command, and the client sends nothing for another
account, or none, and withholds a result if the account changed while it ran.
A write refused before it went out was not submitted; one refused after it
went out has an unknown outcome. Before a network call, the host refreshes the
sign-in when less than that call's own timeout plus one minute remains, so a
long upload never starts on a token that lapses mid-call. Home loads asked for
while one is running join it, with at most one follow-up load. A release
package carries the release's exact Person-client tarball; other packages carry
one packed from `HEAD` by `tools/pack-person-client.mjs`.

The sidebar's **Only me** row
([ADR-0049](../decisions/ADR-0049-only-me-is-a-lock.md)) opens a page that
reads `person list --only-me`: everything only the person can read, filed in a
project or not (their only-me notes and uploads, the meetings they imported,
and approved meetings kept for them alone), newest first, one flat row each (a
shape for its kind, its title, a tile for each project it is filed in, named
on hover, and how long ago it was added), no row with a lock, and More for the
next page. A project page reads `person list --project`. The reader opens a
note, a document or an imported meeting with `person open --ref`, and an
approved meeting with the read Ask's sources use (under Ask below): the whole
record at once, each item by its atom id, with no transcript quotes and no
More. The bar only asks: it runs no search as the person types.
Only me's bar is Home's (all context); its ⊕, and a file dropped on it, start
Capture in no project, and a "Saved for you" toast opens it. The desktop has no
Mine page or Mine scope any more, and the CLI's `--mine`
([ADR-0024](../decisions/ADR-0024-person-list-open-and-mine-scope.md)) is
retired too. A 401 on a project's list means the person is no longer a member:
the page says "This is no longer available to you." and status and projects
are read again once per visit, without signing out. Signing out leaves Only me
and clears it.

### Desktop updates

Under [ADR-0035](../decisions/ADR-0035-desktop-updates-from-the-signed-feed.md)
the Electron main process loads the updater from the embedded, release-bound
Person client, the same way the host loads the client. A release package's
identity file, outside `app.asar`, binds the app to its release and carries
its update bootstrap; without it the updater is off. Updater state is per user
and apart from the CLI root. A `restart` installation stages the verified
update. After the normal host drain and quit, a detached helper swaps in the
new `ECHO.app` on macOS. On Linux a `pkexec` root helper re-verifies the feed
before `apt-get` reinstalls the package. The running release is the identity
read at launch.
[Client updates](../features/client-updates-v1.md#desktop-app) has the
conditions, checks and activation steps.

## Local state authority

The machine's authorization state is the signed-in Person session below
`~/.local/share/echo-brain/person/`. The directory is `0700`; session files are
`0600`. Refresh is single-claim: once a refresh credential is taken for a
request it cannot be replayed after an ambiguous transport outcome. Logout
removes local session authority even if the remote outcome is unknown.

The document client also retains bounded, account-scoped immutable retry
snapshots for explicitly selected uploads. These are local recovery material,
not source custody or permission authority. They cannot make a user readable on
the server, run background processing or redirect a request to another account.
The 2026-09-23 extension below defines their explicit cleanup/retry lifecycle.

Slack service and model-provider credentials are server-owned. They
must not enter the Person session, CLI output, or package artifact.

## Identity

External OIDC establishes the human identity. The Authority binds the verified
OIDC subject and approved email to an organization principal and membership,
then issues a rotating Person session family. Each request re-resolves current
membership/session state on the server. No installation client or
installation identity mode ships in the product.

## Owner People interface

The same desktop app serves owners and employees. When the Person client's
current status identifies an owner, the app shows **People & invites** under
Organization, in its sidebar and in the menu bar icon's menu. The page lists
employee membership and invitation status, creates employee invitations,
replaces pending or expired invitations, and revokes employee access. The
employee roster does not list owner memberships.

The desktop host runs the existing `person employee` commands with literal
arguments. It adds no browser service, alternate session store, role
assignment endpoint, or server polling loop. Opening the page and **Refresh**
fetch current data. The owner chooses where an invitation is saved; the app
creates a new private folder there and the client writes the invitation into
it, to be handed to the employee separately. The page never renders invitation
contents.

Local role information controls presentation only. Every list, invite, reissue,
and revoke request reaches the existing `/v1/person/employees` API, where the
Authority resolves the current session and active membership and requires an
owner. Modifying the app or claiming an owner role in a request does not grant
that permission. Failed authorization, unavailable reads, and identity changes
clear the roster. A confirmed input rejection can retain the previously fetched
roster and explain how to correct the input. Local identity is checked again
before displaying results. Mutations are never automatically retried after an
uncertain outcome. A confirmed invitation issuance followed by a local save
failure is reported separately, so the owner can refresh and reissue it.

The invitation state **Onboarded** means the invitation was redeemed. It does
not claim that the employee is currently online or has a live device session.

## Account and answer Sources

Ask uses the agentic route ([ADR-0022](../decisions/ADR-0022-agentic-ask-only.md));
every Ask route before `/v7` is retired
([ADR-0047](../decisions/ADR-0047-ask-timeline.md)). Every Ask, the CLI's
`person ask` and the desktop's, uses
`/v7/person/ask` with V8 answers so the person's connected Jira and Confluence
accounts can contribute live evidence when the Authority configures those
sources, with ECHO's shared follow-ups
([ADR-0040](../decisions/ADR-0040-follow-ups-as-ask-evidence.md)) and the
person's workspace: their projects, the people in their organization, their
tools, and their connected tools' Jira projects and Confluence spaces
([ADR-0042](../decisions/ADR-0042-research-tool-contract.md)). The client asks
no other route, and a 404 from it is the Authority's own `not_found`, as from
any other read. A cited follow-up opens its item page, a project its project page and a
tool the Tools screen; a person opens nothing. Ticket and page citations, and
cited Jira projects and Confluence spaces, open directly in Jira or
Confluence; they are not retained originals. Project leads configure one Jira project from the project settings menu;
the server validates it and bounds each project Ask to that stable Jira project ID
under the asker’s own connection. Unmapped projects never fall back to global Jira.
Ask keeps the
[global/project Ask](../features/global-project-ask-v1.md) scope rules: global
scope includes authorized originals and approved records; explicit project
scope is restricted to readable associated context. Uploaded sources remain
unapproved evidence. The source-card behavior below describes approved
records; original evidence uses its exact source/revision/representation
coordinates and a fresh authorized read.

`person ask --progress` prints the progress `/v7/person/ask` streams
([ADR-0039](../decisions/ADR-0039-ask-progress-names-after-the-access-check.md)) in progress V3; every Ask streams, with or without `--progress`.

- **Reading the stream.** The client reads the server-sent events with the
  shared progress V3 decoder in `@echo-brain/organization-api`.
- **Output.** It prints each stage, searched or read event as its own
  `{"ok": true, "progress": …}` line, valid as V3; a read may name a
  follow-up, a project, a person, a tool or a tool container. The final line
  keeps the plain Ask's `{"ok": true, "result": …}` and adds the answer's
  `receipt`.
- **Errors.** An error after the stream started becomes the same client
  error the JSON error response would have produced.
- **No stream.** An Authority that answers with JSON gets the plain Ask's one
  final line, with no receipt.
- **Flag rules.** Without `--progress`, the output is the plain Ask's.
  `--live` and `--tickets` are retired: the client refuses them as unknown
  options.
- **Pinned account.** Every command but `login`, `status`, `session-refresh`
  and `logout` takes paired `--expected-membership-id` and
  `--expected-authority`, the account it is for, as the desktop sends them;
  Ask takes them only with `--progress`. Signed out or signed in as another,
  the client sends nothing and prints no step; if the account changes while
  it runs, its output is not for that account. Either way it fails with
  `account_changed`, `signed_out`, `reauthentication_required` or
  `sign_in_required`, and `sent` says whether its request went out.

`person ask --help` gives the exact form of these options:

- `--project <project-id>` names the project page the question is asked on. The
  client never turns a project request into an Ask from Home.
- `--previous <json>` carries the previous turn. It can hold the person's
  earlier wording from this conversation as `messages`. The answer's `recalled`
  gives indexes into that list, and a follow-up to a quote can send them back
  in `previous.recalled`. Current facts still need readable evidence.
- `--threads <json>` carries the person's other threads, and `--labels` asks for
  the label of the conversation that a follow-up continues
  ([ADR-0057](../decisions/ADR-0057-ask-memory.md)).
- `--meeting <note-id>` names the meeting page the question is asked from.
- `--places` asks for the projects that each cited record, note or document is
  filed in.
- `--research-clarification` lets research ask which subject the person means,
  even on the first question. To continue, send the original question again with
  the selected labels and citations in `--research-subjects <json>`
  ([clarification during research](../product/2026-11-24-ask-memory-v1.md#milestone-2-clarification-during-research)).

The desktop runs this command, as `person ask --progress`, for every
Ask. Its host forwards
the progress lines to the renderer as it already forwards sign-in phases, and
drops lines that belong to an earlier Ask or another account.

Each Ask sends optional `x-echo-client-now` (a canonical UTC instant) and
`x-echo-time-zone` (the client's IANA time zone) headers. The shared Person
client supplies them for both desktop and CLI. Authority validates the pair
and gives the research model and answer writer one request-local `now`,
`today`, and `time_zone`. The model interprets natural-language dates; there
is no parser of the user's question. Server deadlines, session expiry and
audits continue to use server clocks. Older clients receive an explicit UTC
server-time reference. Older Authorities ignore the optional headers, so this
addition preserves the client-first transition in the release guide.

Ask has no Mine scope any more. The desktop dropped it first
([ADR-0049](../decisions/ADR-0049-only-me-is-a-lock.md)): its bar asks all
context or one project. `person ask` now refuses `--mine` as an unknown
option, and the Authority refuses a request that names it.

The desktop app's **Account** menu uses the same Person client and session
store. An existing member can sign in through Google without another
invitation; a new member chooses the private invitation file. Sign-out and
switching accounts are explicit actions that the app asks to confirm. The app
does not store another copy of credentials. A local status response alone is
not proof of organization access; every account-scoped read is authorized by
the Authority.

Account changes clear account-scoped pages, answers and sources. A save,
project change or People change that is still running, or whose outcome is
unknown, holds sign-out until it settles.

Ask distinguishes invalid generated output (`invalid_output`, HTTP 502) from
availability failures (`unavailable`, HTTP 503). Both use the existing sanitized
error envelope. The CLI preserves code/status and exits nonzero; the desktop app
receives only the failure code and shows a fixed message for invalid output. It
never displays model or provider bodies. A valid model `answer: null` remains a
successful canonical insufficient-evidence response. Malformed output is never
converted to null or retried automatically.

Ask retains validated citations, groups them by record digest, and loads source
cards through `person records --record-sha256 <digest> --brief`, which prints
the record as Ask cites it (organization-api's `person-cited-record-v1.ts`),
while the app is shown.
Each readable card appears as its read completes; a failed or missing read does
not discard other readable cards. Citations also carry a `ref` for
`person open`, but the source cards read `person records`, and since
2026-11-08 the reader opens an approved meeting through the same read (the
brief lists every item, with no cap of 32 per section and no `more`, and says
when the record was approved). The source list shows meeting titles
as their reads complete. Selecting a meeting in the list opens its approved
record below the answer.

Cards show decisions, actions, rationale, and approved evidence excerpts beside
the statement each excerpt supports. A record shared with a project carries no
evidence excerpts (ADR-0046 ruling 22, #362); only a record its approver alone
reads keeps them. Meeting dates, excerpt timestamps,
participant display names, and the record approver's display name are optional;
absent metadata is omitted. Participants are source observations, not confirmed
attendance. No email or opaque participant ID substitutes for a missing name.
An ECHO record approval does not establish who authorized its business decision.

The record list never releases the signed envelope or a log position
([ADR-0020](../decisions/ADR-0020-minimized-person-layer-1-record-projection.md)).
For each readable record the Authority builds the record as Ask cites it, and
adds its approval id and which of the reader's own projects it is shared with
and filed in. `cited.approved_by` is resolved from the approval
core's recorded approver (the record approver projector): its exact
organization, principal, and membership tuple. The lookup
uses the current directory display name, including historical revoked tenures
when they remain available; it supplies no job title, email, or authorization.
Participants come from the approved brief, by name only. A record whose
approver has no such name is listed without one.

Current membership and record visibility are checked again before releasing
the response, whose digest is included in the existing read audit.
Missing and inaccessible records both produce an empty result. Source details,
including meeting titles in the sources, are cleared when the app loses focus or the conversation
changes and reloaded on return. Runtime processing and telemetry are unchanged.

## Connected tools

The desktop app's **Tools** page (the sidebar's Tools row, or **Account →
Connected tools…**) lists every tool the Authority returns from `person tools`,
grouped by the signed-in person's connection: needs attention (revoked),
connected, available, and not turned on. The list names no tool itself, so a
tool the Authority adds appears without desktop changes.
Granola's Manage sheet adds its meeting watch: Off, My meetings (the meetings
the person recorded in the last 30 days) or One folder (a filter), with an
optional suggested project that only pre-ticks a review's destinations
([ADR-0046](../decisions/ADR-0046-private-meetings-and-item-routing.md)).
The staging synthetic provider stays internal and is not listed. Slack's provider-owned label identifies approval notifications;
it is not an Ask data source. Home and the decision page read reviews through
`person reviews --request <JSON>`, without requiring a connected meeting tool.
Connect, Reconnect and Disconnect run the same Person CLI tools verbs as the
terminal:
`person tools connect --tool <id> --no-wait` opens the tool's page and returns
the attempt, the window reads it with `person tools status --tool <id>
--attempt-id …` every 2 seconds until it settles (a status read is what
completes a Slack link), Cancel or Escape runs `person tools cancel`, and
Manage → Disconnect runs `person tools disconnect --tool <id>`. A failed
attempt's reason code (`account_mismatch`, `identity_conflict`, …) is shown in
the app's own words. On a machine without a browser,
`person tools connect --tool slack --method dm-code --slack-user U…` runs the
DM-code challenge from the terminal. Organization setup stays in the CLI: an
owner sets up the organization's Slack connection with
`person tools setup --tool slack`
([identity and onboarding](identity-and-onboarding.md)).

`person tools disconnect --tool slack` removes only the current person's Slack
identity link. It keeps the organization's Slack installation, Person
membership, and approved records. Ask and Sources continue to use the Person
session. The server resolves the caller rather than accepting a target
membership, revokes the current link, and invalidates pending linking attempts
so they cannot restore it later. Connecting again requires a new sign-in.

## Agents

Claude Code, Codex and other agents use the Person CLI with the session of the
person who runs them; an agent has no membership of its own
([INV-PERMISSIONS-015](../invariants/INV-PERMISSIONS-015-layer-3-person-release-boundary.md)).
`person --help` starts with the same order:

- `person status` says who is signed in, from local state only.
- `person list` is the map: the newest notes, documents and approved meetings
  the person can read now in one scope, 25 per page, with no text and no
  counts; each row carries a ref, title, time, who can read it and the person's
  projects it is filed in. It needs exactly one scope:
  `--project <project-id>`, one joined project, whose first page names that
  project, or `--only-me`, everything only the person can read, filed in a
  project or not.
  A list or open request is validated before any session or network use
  ([`person-list-cli.test.ts`](../../tests/person-client/person-list-cli.test.ts)).
- Pass `next_cursor` back as `--cursor` with the same scope; `null` is the end.
- `notice: "meetings_unavailable"` means meetings are still being indexed and
  come on a later page. A first page with no items and that notice is not the
  end: follow its cursor later. A later page that could only wait answers 503
  `unavailable`; retry the same cursor later.
- `person open --ref <ref>` reads one row or one Ask citation's `ref`,
  except an approved meeting's `meeting:sha256:<digest>`, which
  `person records --record-sha256 sha256:<digest> --brief` reads (open of a
  meeting was retired on 2026-11-11), a follow-up's `follow_up:<item_id>`,
  which `person runs` reads with
  operation `item` and that `item_id`
  ([ADR-0040](../decisions/ADR-0040-follow-ups-as-ask-evidence.md)), a
  project's `project:<project-id>`, which `person projects read-v2` reads,
  and a tool's `tool:<tool>`, which `person tools` lists. A person and a tool
  container carry no ref
  ([ADR-0042](../decisions/ADR-0042-research-tool-contract.md)).
  Documents and imported meetings page with `--cursor` and the same ref. Anything the person cannot read is `not_found`.
- `person ask --question <text>` answers with citations from everything the
  person can read, or with `--project` from one joined project; `--only-me` is
  a `list` scope only.
- With a valid session, a 401 on `--project` means the person is not a member
  or the project does not exist.

## Artifact boundary

`tools/pack-person-client.mjs` builds the Person client and only its protocol
and provider-client dependency closure. The Slack, Jira and Confluence client
fragments own their wire contracts and commands without acquiring server code. The tarball contains no
Authority service, processing runtime, server provider, native SQLite, LaunchAgent
code, JSONL outbox, or root product package.

CI installs the exact tarball offline on macOS arm64 and checks version, help,
and absent-session behavior. Server deployment is a separate Authority
container workflow.

## Deployment boundary

This repository produces these independently operated artifacts:

- the single-organization Authority container image, whose hosting and
  custody model is defined by
  [ADR-0008](../decisions/ADR-0008-echo-hosted-authority-by-default.md), and
  the staging host bundle (`npm run bundle:authority-staging-host`) that
  carries the host's bootstrap, onboarding, update, backup and restore tools;
- the thin Person CLI tarball;
- the macOS arm64 and Linux x64 Person command-line kits, each with a pinned
  Node runtime and that tarball; and
- the desktop app's macOS arm64 `ECHO.app` ZIP and Linux x64 `.deb`, built
  from the same release record and tarball.

The signed client feed carries the two kits and the two desktop packages
together. The [release procedure](../../deploy/release/README.md) builds and
publishes them.

The repository root is workspace orchestration only. It is private and has no
runtime export or executable.

The neutral client uses `/v4/person/tools`, a bounded generic status contract
that adds `organization_setup` for owners; the v3 route and Slack's
`GET /v2/person/tools` are retired
([ADR-0048](../decisions/ADR-0048-retire-older-person-routes.md)). Each tool
registers its own verbs (`setup`, `connect`, `disconnect`, `status`, `cancel`)
as a `PersonToolProviderV1` at an explicit entrypoint; `person tools`
dispatches to them by `--tool`. Slack's disconnect reply still carries its V2
tool shape, which the disconnect command decodes in the Slack provider.

## Deliberate context uploads

`person updates submit-v3`, which the desktop app also uses, saves one
explicitly selected UTF-8 file unchanged, with
`--audience only-me|team|project|projects` (default Only me; `project` requires
`--audience-project-id`, `projects` requires `--audience-project-ids-json`) and
an independent `--association-project-ids-json` set that does not change the
audience. `status-v3` returns the durable receipt, whose search metadata is
always `ready`: no per-note search hints are made since 2026-11-08.
`person list` finds saved notes and `person open --ref note:<context-id>`
reads one, under current membership and stored audience, without approval or
a model dependency; the note searches (`search` on 2026-11-08, `search-v3` and
`projects search-v2` on 2026-11-11) left the CLI. Content
releases revalidate the session and audit before returning. Unknown submissions
require the same request ID and exact file, title, audience, and project
coordinates on retry; no local queue or automatic upload exists. The V2
`submit`, `status` and `read` commands and `read-v3` left the CLI on
2026-09-30.

The current bounded text carrier does not decide the context taxonomy. Uploads
never become approved decision records; `person records` reads approved
records only. The
Ask routes behind `person ask` also retrieve authorized uploads
and usable document extraction as unapproved original evidence, filtered by
stored audience. An Ask asked on a project page reads the same as one from
Home ([ADR-0058](../decisions/ADR-0058-a-project-page-is-where-ask-starts.md));
project association still bounds trigger research and `person ask-source
--project`
([ADR-0015](../decisions/ADR-0015-global-and-project-scoped-person-ask.md)).
Generic source admission alone grants no access to raw meeting snapshots or
pending approvals. See the
[historical upload scope](../product/2026-09-21-person-update-inbox-v1.md).

`person list --only-me` lists the uploads only the person can read from
custody as soon as they are saved, in every extraction state, before Ask can
find them, so they appear in the desktop's Only me at once. It is bound to the
uploading membership: after a person is provisioned again, earlier uploads stay
readable wherever their audience allows but no longer appear in it.

In the desktop app, **Capture** wraps these commands through the Person
client. Owners and employees write a note or choose a file, choose where it
goes (projects, no project or the organization) and, for projects, whether only
they can read it (the Only me lock), and explicitly save it. Search results
open through a fresh permission-aware read. The document extension below adds
persistent, bounded original snapshots and recovery commands. Neither path
silently uploads files or runs a background uploader.

Each operation runs once, pinned to the page's account. Account changes clear
fetched content. A save that is still running, or
whose outcome is unknown, holds sign-out until it settles. Provider diagnostics
and credentials never reach the app window.

## 2026-09-23 document recovery extension

The desktop app's project pages and Capture invoke the Person client's
`person documents` commands for text/Markdown, PDF and Word `.docx` files up to
25 MiB. Audience and project association are selected independently. Choosing
several files is a bounded foreground interaction, not a durable background
processing service. Authority retains accepted originals and performs
extraction through the shared Person source adapter.

Before a document submission, the CLI retains an immutable private copy with
the exact request metadata, scoped to the captured Authority and membership.
The copy survives restart so `documents retry --request-id` does not depend on
the original source pathname. `documents pending` lists local retained requests
without a network call or revealing paths. A matching full or minimal saved
receipt resolves the local attempt. A minimal receipt confirms admission after
project access is lost without returning document content or access coordinates.
A snapshot an older client kept from a V1 upload cannot be resent, because the
V1 routes are retired
([ADR-0048](../decisions/ADR-0048-retire-older-person-routes.md)):
`documents pending` lists it as unreadable, and `abandon` removes it.

`documents abandon --request-id` explicitly removes only local retry material.
It cannot cancel or delete a possibly completed Authority upload. The desktop
app offers retry and explicit abandonment of a retained upload. A user must
check status/search before creating a replacement request if the earlier outcome
remains unknown. Known input/quota/snapshot rejections are presented as known
non-submissions, not uncertain saves.

Document linking and unlinking keep their exact account-bound request ID, so an
uncertain change is retried as the same request. Dismissing the local reminder
does not cancel a server mutation. `person open` returns a document's metadata
and text page from one server read, and the client withholds it if the session
changed meanwhile. No fetched search corpus, decision
model or approval state is made authoritative on the client. See
[project documents](../features/project-documents-v1.md) and
[ADR-0014](../decisions/ADR-0014-unified-source-ingestion-and-document-custody.md).
