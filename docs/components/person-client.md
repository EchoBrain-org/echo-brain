---
schema_version: 1
id: CMP-PERSON-CLIENT
kind: component
title: Person client
owners:
  - unassigned
component_ids:
  - CMP-PERSON-CLIENT
created_at: 2026-08-13
reviewed_at: 2026-09-27
reviewed_ref: 83c8eb63aed78ba760678294ecf7fef863743e06
decision_ids:
  - ADR-0060
  - ADR-0059
  - ADR-0058
  - ADR-0057
  - ADR-0056
  - ADR-0053
  - ADR-0052
  - ADR-0051
  - ADR-0048
  - ADR-0049
  - ADR-0050
  - ADR-0047
  - ADR-0046
  - ADR-0043
  - ADR-0045
  - ADR-0042
  - ADR-0040
  - ADR-0039
  - ADR-0036
  - ADR-0035
  - ADR-0032
  - ADR-0033
  - ADR-0031
  - ADR-0034
  - ADR-0026
  - ADR-0001
  - ADR-0002
  - ADR-0013
  - ADR-0014
  - ADR-0015
  - ADR-0016
  - ADR-0017
  - ADR-0018
  - ADR-0019
  - ADR-0020
  - ADR-0021
  - ADR-0022
  - ADR-0023
  - ADR-0024
  - ADR-0025
  - ADR-0027
invariant_ids:
  - INV-ADAPTERS-002
  - INV-RUNTIME-001
  - INV-PERMISSIONS-013
failure_pattern_ids:
  - FP-ADAPTERS-002
  - FP-RUNTIME-001
  - FP-PERMISSIONS-001
qualification_ids:
  - QMAT-ADAPTERS-001
---

# Person client

## Responsibility

`src/product/person-client/` owns the machine-installed Person CLI and API
client plus its private rotating session store. It dispatches Person commands
and sends Authority HTTP requests. It has no daemon, local processing core,
provider adapter, product database, installation key, access lease, or
background update runner. The opt-in foreground
[client updater](../features/client-updates-v1.md) owns bounded release discovery
and availability notices before Person command dispatch. Only an explicit
`echo-brain update` installs an available release; an ordinary Person command
runs once with the installed client. Other machine-installed surfaces may wrap
this client without becoming part of its responsibility; the Electron desktop
app in `product/echo-desktop` is one. It runs this client in process without
the CLI's pre-command check hook. Under
[ADR-0035](../decisions/ADR-0035-desktop-updates-from-the-signed-feed.md) it
loads the same updater from its embedded client with a desktop installation
adapter, which stages a verified release (`staged`) for the app to activate
after it quits. The updater keeps one set of pinning, signature, freshness,
checkpoint, lock and download rules for both installations.

## Data authority

For [private document reviews](../decisions/ADR-0060-private-document-reviews.md),
`person document-review` reads a single JSON request from standard input.
Retry an unconfirmed approval or Undo with the same request ID and body.
A `prepare` reply may arrive as a kept-alive stream; the client reads either
form.

The Person client's authorization state is its private Person session and the
Authority descriptor verified while installing that session. Bounded,
account-scoped immutable document snapshots support explicit local retry and
abandonment; they grant no access and are not server source custody. The server owns source
custody, processing state, pending approvals, organization membership,
integration policy, and the organization record.

## Current references

- [Person client architecture](../architecture/person-client-architecture.md)
- [Identity and onboarding](../architecture/identity-and-onboarding.md)
- [Project context V1 contract](../decisions/ADR-0013-project-context-v1-contract.md)
- Source: [`src/product/person-client/`](../../src/product/person-client)
- Tests: [`tests/person-client/`](../../tests/person-client)

Client status and failed requests must not create session state, print tokens,
or imply that server-side provider processing is ready. `status` reads only
the local session: it makes no Authority request, prints no token or private
path, and reports a session written by an older release as signed out
([`person-client.test.ts`](../../tests/person-client/person-client.test.ts)).
Signed in, it also prints `hard_reauthentication_at`, the weekly sign-in, so an
app can say ahead of time when the person must sign in again (the desktop
stopped saying so on 2026-11-08: it shows only that the sign-in ended). A
refresh that ends the session prints why as its `code`:
`reauthentication_required` when the weekly sign-in has passed (no refresh is
sent), or `sign_in_required` when the Authority refused it. The client also
keeps that reason and the organization, token-free, in `session.v1.ended.json`
beside the session until the next sign-in or sign-out, and signed-out `status`
prints it as `session_ended`, so an app restarted meanwhile still knows why.
`INV-PERMISSIONS-013` does not govern this output. The Person client holds no
pending approval work, and that invariant's diagnostic clause has no current
enforcement point.

The `person updates` commands submit and inspect original text uploads, and
`person open --ref note:<context-id>` reads one.
`submit-v3 --audience only-me|team|project|projects` selects access at upload
(`project` requires `--audience-project-id`, `projects` requires
`--audience-project-ids-json`); `status-v3` reports only that the note is stored. Only me
is the default. No Slack approval, provider code, background upload, or local
queue is required. Exact reads return only authorized originals;
submit-v3/status-v3 remain content-free. The V2 `updates search` and the
per-note search hints were retired on 2026-11-08, and `updates search-v3` and
`projects search-v2` on 2026-11-11. The carrier does not settle the final context shape. See the
[Person upload scope](../product/2026-09-21-person-update-inbox-v1.md).

The ADRs that specify Ask, and how the Authority composes it, are in
[CMP-ORGANIZATION-AUTHORITY](organization-authority.md).

`person list` and `person open --ref` read the Authority's
[ADR-0024](../decisions/ADR-0024-person-list-open-and-mine-scope.md) routes
and print one JSON line; their command contract is under
[Agents](../architecture/person-client-architecture.md#agents), and their
enforcement in the [served-path table](permissions.md#served-paths).

`person changes` takes no options but the
[account pin](../architecture/person-client-architecture.md#account-and-answer-sources)
and reads the Authority's change check
([ADR-0036](../decisions/ADR-0036-person-change-check.md)) under the signed-in
session. It prints `echo-person-changes-v1` (one fingerprint each for
`projects`, `follow_ups` and `reviews`, and `check_again_after_seconds`) as
its last stdout line, exactly as the API validator accepts it. Every Authority
serves the check, so a failure keeps the code the Authority sent, a 404's
`not_found` included
([ADR-0048](../decisions/ADR-0048-retire-older-person-routes.md),
[`project-context-cli.test.ts`](../../tests/person-client/project-context-cli.test.ts)).

`person project-activity` takes no options but the account pin and reads the
Authority's project
activity ([Ask timeline v1](../product/2026-10-25-ask-timeline-v1.md) C2) under
the signed-in session. It prints `echo-person-project-activity-v1` (for each
active project, when something new last arrived from someone else that the
caller can read, or null) as its last stdout line, exactly as the API validator
accepts it. As with the change check, a failure keeps the code the Authority
sent
([`project-context-cli.test.ts`](../../tests/person-client/project-context-cli.test.ts)).

The shared `person tools <verb> --tool <id>` dispatcher selects client-only
provider fragments at composition. Slack and the Jira and Confluence flows (Jira
under accepted [ADR-0026](../decisions/ADR-0026-jira-person-live-evidence-nango.md))
use the same connect/status/cancel/disconnect vocabulary. Jira and Confluence
open consent and wait, while `--no-wait` exposes an attempt ID for later
status/cancel commands. Consent URLs and Nango locators are not printed. Their
routes remain unavailable without the matching optional live runtime; shipping
the command fragments does not enable either reader or capture tickets or
pages. See [the Jira flow](../../providers/jira/README.md).

Historical Granola search and project-folder mappings are independent of
opt-in extraction and review; see
[ADR-0052](../decisions/ADR-0052-external-meeting-search.md) for the custody,
permission, pagination and compatibility boundaries.
