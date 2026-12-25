# Organization control plane

**Status:** current organization-owned Slack onboarding through Nango and
Person Slack identity linking. The Slack approval DM copy is a plug-in on the
Authority's approval core, and the control plane stores no approval state.

The control plane is a library linked into the Organization Authority. It owns
no HTTP listener. The Authority composes neutral control contracts with the
Slack adapters under `providers/slack/server/src/`. Setup lives in
`organization-setup/` and browser sign-in in `adapters/oidc/`; the other Slack
paths below are relative to its `organization-control-plane/` folder:

| Entry point | Responsibility |
| --- | --- |
| Slack provider `organization-setup/slack-organization-setup-workflow-v1` | The owner's in-app Slack app setup and Nango-backed install ceremony (`person tools setup`/`connect --tool slack`) |
| Slack provider `adapters/slack/slack-app-manifest-provider-v1` | Builds the ECHO Slack app recipe and calls Slack's Manifest API |
| Slack provider `adapters/nango/nango-connection-client-v1` | Nango connect/reconnect sessions and bot-token reads |
| Slack provider `adapters/oidc/slack-browser-identity-provider` | The person's browser sign-in link, with the installed app's own client |
| Slack provider `adapters/slack/slack-web-identity-provider-v1` | Slack `auth.test` checks of an install and the DM-code person link |
| Slack provider `application/organization-tool-connection-contracts-v2` | External human-link and organization-tool connection contracts |
| `security/file-secret-store` | The private secret store for the organization's Slack app credential bundle: client ID/secret, signing secret, and Nango connection ID ([ADR-0025](../decisions/ADR-0025-nango-holds-slack-connection-credentials.md)) |
| Slack provider `slack-approval-integration-v1` | What the Slack approval plug-in uses: the active Slack connection read (`readActiveSlackConnectionV1`), and the Slack identity-link lookups that pick, recheck and click-match an approval card's target (`resolveSlackDmApprovalTargetV1`, `isCurrentSlackDmApprovalTargetV1`, `matchSlackApprovalClickActorV1`) |
| `organization-control-database-v1` | Opening the control database and applying the current V4 baseline |
| `record-visibility-policy-contracts-v1` | The restricted reviewer (Only me) policy identifier, consequence text and contract digests, and the Person approval policy and digest types |

## Current behaviors

1. A current Authority owner can make one organization-owned Slack connection
   active only after the Authority independently verifies its provider
   identity, scopes, and workspace through Nango. Nango holds the bot token.
2. A signed-in Person can prove ownership of one Slack human identity and link
   it to their current ECHO membership, review that link under Connected
   tools, and disconnect it. Linking creates no approval capability, role, or
   permission grant.
3. The Slack approval DM copy is a plug-in on the Authority's approval core.
   The control plane stores no approval state;
   meeting approval decisions are Authority state (see
   [Private DM approvals](#private-dm-approvals)).

## Ownership boundaries

| Boundary | Owner | Responsibility |
| --- | --- | --- |
| Organization Authority | Customer | Principal, membership, role, Person session, processing, and revocation truth |
| Organization control plane | Customer | Verified provider connection and Person provider identity links |
| Organization record | Customer | The append-only log of human-approved records, one per destination group of an approved meeting |
| Authority processing | Customer | Meetings, decisions, server processing, pending approval, and delivery evidence |
| Person client | Person | One private Authority session and bounded authenticated requests |
| Future ECHO entitlement | ECHO | Pseudonymous organization-wide deny/revoke only |

Decision ownership is split deliberately. Authority processing owns the
meeting and every decision before a record exists: pending proposals,
approvals and rejections are Authority approval state
(`authority_approval_decisions_v1`), and a rejection writes no record. The
organization record owns the org-wide act once a human approved it. The
control plane owns neither: it holds verified provider connections and
identity links only. No control-plane table exists for approvals or records.

The future ECHO entitlement cannot create a customer membership, grant an
adapter permission, resolve a customer secret, or read customer organization
state. The customer may operate the Authority and control plane internally
without exposing their provider accounts, employees, meetings, or decisions.

## Slack connection onboarding gate

The organization connection has one deliberately small state contract:

```text
no active organization Slack connection
        |
        v
Slack is inactive and unavailable for employee connection
        |
        v
owner runs person tools setup with a configuration token or existing-app input
        |
        v
ECHO creates or adopts the private Slack app and opens a Nango connect session
        |
        v
Authority verifies the app, workspace, bot, and the four required scopes
        |
        v
credential bundle (client ID/secret, signing secret, Nango connection ID) in the
private secret store + opaque handle and public metadata in SQLite
        |
        v
organization Slack connection is active
```

Onboarding is an owner-attributed ceremony run from the owner's Person client
(`person tools setup --tool slack`; the desktop app's Tools page connects
only each person's own tools), not a host credential ceremony. The owner
generates a Slack app configuration token from Slack's own "Your App
Configuration Tokens" page and pastes it once; ECHO creates its private Slack
app for that organization through Slack's Manifest API, then opens a Nango
connect session that carries that app's client ID and secret as a
per-connection override. Nango runs the OAuth install and returns the bot
token; the Authority never
asks the owner for it directly. The install requests exactly four bot
scopes: `chat:write`, `im:history`, `im:write`, and `users:read`. The bot only
delivers private DMs: the DM-code link challenge and approval cards. The bot reads
no public or private channel, and Ask reads no Slack. Bounded reads of its own
DMs verify an identity-link challenge and reconcile uncertain approval-card
delivery; these are not knowledge-source reads. The
stored connection contract names those four scopes as required. Install and
reconnect accept a granted superset, because a token installed before the
retired public-channel option keeps `channels:history` and `channels:read`
until the app is reinstalled from scratch; a rebind must reproduce the stored
scopes exactly ([ADR-0027](../decisions/ADR-0027-rebind-lost-nango-slack-connection.md)).
The public identity-link channel and `reactions:read` stay retired. The recipe also
declares the user scopes `openid` and `profile` for the person's browser
sign-in alone: the install never requests them and no connection contract
records them. Rerunning setup with a new configuration token updates an
existing app to the current recipe.

Before the organization has any active Slack connection, an owner may instead
run `person tools setup --tool slack --existing-app A0EXAMPLE`. This explicit
option accepts the chosen app's credentials and a configuration token through
four named hidden prompts (existing scripts may still send one stdin JSON
object); it cannot be combined with `--reconnect`. The
Authority updates that app to its current manifest, replaces any pending
credential bundle, and cancels stale pending install attempts before the new
install. It does not delete an earlier external Slack app. An active
organization connection blocks adoption even when the requested app ID matches;
this is not an active-connection migration or replacement path. Standard setup
and reconnect remain unchanged. The [owner instructions](../../deploy/organization-authority/README.md#use-an-existing-slack-app-before-the-first-connection)
define the exact input and the matching client/server release requirement.

Provider verification requires the Nango install to be for the
organization's own app (the credential bundle's app ID) and to grant the four
scopes, then calls Slack `auth.test` with the Nango-held bot token and requires
Slack's report and Nango's to name the same app, workspace, and bot user. The
bundle holds no workspace: verification compares Nango's and Slack's reports
with each other, and a reconnect also compares them against the active
connection. An install for a different app, workspace, or bot is refused and
ECHO writes nothing; a missing scope is refused the same way. A refused
reconnect has still changed Nango's connection, which now holds the other
workspace or bot, so the connection reads "needs reinstall" until the owner
reconnects to the original one. A failed, incomplete, or unavailable
verification leaves no active connection; absence therefore means inactive. A
reconnect of the same app reuses the same Nango connection ID and leaves every
identity link untouched. It completes only once that connection
reports the current attempt, organization and owner membership tags and fresh
Slack identity and permission checks pass; Nango's `updated_at` is not
completion evidence. When Nango no longer has that connection
(a 404 for it marks the connection "needs reinstall"), the owner's
`person tools setup --tool slack --reconnect` opens a new install and, once it
reproduces the stored verification evidence for the same app, workspace and
bot, rebinds the bundle's Nango connection ID under the same handle; the state
hash and the identity links stay unchanged
([ADR-0027](../decisions/ADR-0027-rebind-lost-nango-slack-connection.md)).

Existing-app adoption preserves these checks. Both newly created and adopted
apps supply the saved client ID, client secret, and bot scopes in Nango's
Connect-session `integrations_config_defaults` connection configuration, with
the public client ID also supplied in `authorization_params.client_id`. The
authorization request uses the latter; callback token exchange uses the saved
connection configuration. The owner opens Nango's native `/oauth/connect/…`
browser entry point using the short-lived session token. This avoids the hosted
Connect UI's duplicate credential fields while retaining Nango's OAuth state
cookie. ECHO implements no new OAuth callback or token exchange. Setup
does not write shared Nango integration credentials, and an owner does not
copy credentials into its dashboard for each setup. The returned connection
still has to identify the chosen app and pass the same verification before
activation. Failed or expired consent can reuse the saved credentials through
`--reconnect`. App, attempt, and provider identity mismatches have distinct
failure reasons; `workspace_mismatch` identifies an existing connection whose
workspace or bot identity changed.

This handoff follows Nango's [native frontend SDK authorization route](https://github.com/NangoHQ/nango/blob/aed783b43a2011963b068483386bfde4fe09a029/packages/frontend/lib/index.ts)
and [OAuth controller](https://github.com/NangoHQ/nango/blob/aed783b43a2011963b068483386bfde4fe09a029/packages/server/lib/controllers/oauth.controller.ts).
Connection defaults alone do not select the authorization client in that
implementation. The initial Nango integration still needs its baseline OAuth
configuration; its credentials need not be changed to match each ECHO app.
Source-contract and regression tests do not replace live consent verification.

The Slack bot token is never written to Authority state: Nango holds it, and
the Authority fetches it at use time and caches it in memory for at most five
minutes ([ADR-0025](../decisions/ADR-0025-nango-holds-slack-connection-credentials.md)).
The organization-scoped Authority private secret store instead holds one
credential bundle: the app's client ID and secret, its signing secret, and the
Nango connection ID. `integrations.sqlite` receives only an opaque handle to
that bundle plus the verified workspace, bot identity, app ID, granted scopes,
evidence digests, and activation audit. The database never receives the bot
token, the client secret, or the signing secret.

Authority startup reads no Slack bot token, so a Nango outage does not delay
Authority readiness. The owner's setup and install report "Slack setup is
unavailable right now". Unavailability and Nango's 401 or 403 never mark the
connection "needs reinstall".

An active Slack organization connection is accepted only while its opaque
credential reference resolves to a private readable secret during Authority
startup. The Slack app recipe sets the Interactivity Request URL
`/v2/integrations/slack/interactions`, so no operator saves it by hand. That
route verifies each click with the same bundle's signing secret and hands it to
the approval core.
Event Subscriptions and Socket Mode are not used.

## Person Slack identity link

A signed-in Person can link one Slack human identity in two ways: Slack's own
browser sign-in, the default, or a DM-code challenge for a machine without a
browser.

The browser link (`person tools connect --tool slack`): the Person client
opens a Slack sign-in page built from the organization app's client ID and
secret, using Slack's OpenID Connect flow with the recipe's `openid` and
`profile` user scopes, and completes into the external
identity link once Slack identifies the human who approved it. Nango is not
involved; the person link stays entirely Authority-owned.

The DM-code challenge
(`person tools connect --tool slack --method dm-code --slack-user U…`): the
Person client keeps a one-time code, the Authority opens a one-to-one DM with
the requested recipient through the organization bot (`conversations.open`
with `return_im=true`), verifies the recipient, and posts a code-free
challenge. Slack identifies the one human who replies with that code in the
exact thread. Completion verifies the exact bot-authored thread and one human
code reply, then rechecks the current session, connection, DM, and recipient
before it creates or reuses that membership's external identity link. No
shared-channel fallback is supported.

A DM-code proof belongs to the session that began it. With the challenge, the
Authority stores a digest of the principal, the membership, the sign-in binding
and the session family, and a digest of the active connection. A completion
under another session or member, or with another code, is refused as a conflict
and makes no link. A request ID that is sent again with other input is refused.
An exact repeat of a finished completion returns the same link while that link
is active, and does not read Slack again.

Both paths prove one exact Slack `U...` or Enterprise Grid `W...` human in the
exact workspace of the active connection. Provider issuer, tenant, subject,
and granted scopes are derived from the authenticated provider lookup, never
from email, display name, or caller-supplied IDs.

### Employee Connected tools

`GET /v4/person/tools` is a bearer-authenticated read of the current
organization connection and the current member's external identity link; owners
also see the organization setup state. The v3 route and Slack's v2 route are
retired ([ADR-0048](../decisions/ADR-0048-retire-older-person-routes.md)). No
configured tool returns an empty list; an unavailable connection returns an
unavailable row. An active Slack tool reports its workspace separately from
the member's unlinked, linked, or revoked status. Failed reads return an
error, never an inferred link status. The Authority checks the sign-in before
it reads any tool, and again after the tools answer. If the person, the
membership or the session changed in between, the read fails as
`unauthorized`. A list that names the same tool twice fails the read.
The desktop app's Account > Connected
tools page is bound to the signed-in membership and clears when it changes,
including between two employees with the same display name. Ask and Sources
retain their existing Authority permissions without a Slack link. The provider
labels this tool `Slack (approval notifications)` to distinguish its purpose
from personal data-source connections. The catalog status is the saved identity
link, not a current content-read or provider-health check.

Disconnect always targets the authenticated Person. It revokes that member's
current link and returns the updated tool list; it does not touch the
organization connection or any other member.

The core runtime observer records `person_tools_status`,
`person_tool_delivery`, and `person_tool_completion` with bounded failure
attribution. These events contain no provider identities, challenge codes,
credentials, or provider response bodies.

## Private DM approvals

Slack DM approvals are a plug-in on the Authority's approval core. The control
plane stores no approval state: control-plane baseline V4 removed the pending
contracts, signed and denied action receipts, and terminal evidence, together
with the Slack-bound policy resolutions. The Slack connection, the bot token
source, connection health and the identity-link lookup
(`resolveSlackDmApprovalTargetV1`) serve the plug-in
([unified meeting approval](../product/2026-10-07-unified-meeting-approval-v1.md),
sections 3 and 5). The Slack provider also owns the identity reads that pick,
recheck and click-match a card's target, and the ephemeral `response_url`
reply; the Authority composition root passes in only its own membership and
project rows. The presenter posts a copy of each proposal to a reviewer
who linked Slack and redraws it once the proposal is decided or replaced, and a
verified click is decided through the same approval core as the desktop. The
decision is Authority state, written once to the decision table
(`authority_approval_decisions_v1`), never to the control plane, and a click
counts only when the clicker's active identity link maps to the reviewer's
membership, read again inside that transaction. A click on a proposal that was
already decided or has changed writes nothing: the card is redrawn and the
clicker gets an ephemeral reply pointing to the ECHO desktop app.
[INV-IDENTITY-005](../invariants/INV-IDENTITY-005-adapter-to-echo-identity-chain.md)
governs the identity chain.

## Storage

Fresh state uses `baselines/organization-control-plane-baseline-v4.sql`,
containing only the 7 active tables below. Its applier requires an empty
database. Runtime and stopped-state setup require its exact digest and the
six-role V2 root manifest. Startup performs no schema migration, and no
migration reaches V4: existing state is reset.

Tables with a current reader or writer:

| Table | Behavior |
| --- | --- |
| `organization_control_plane_metadata` | Pins the organization, Authority, and Authority descriptor |
| `organization_tool_connection_contracts`, `organization_tool_connection_current_state` | The verified Slack connection and its current state |
| `organization_external_human_link_contracts`, `organization_external_human_link_current` | One canonical Slack human bound to one exact principal and membership |
| `organization_person_slack_link_challenges`, `organization_person_slack_link_commands` | Private-DM challenge coordinates and command replay evidence |

Authority `principal_id` and `membership_id` values are opaque references.
They are not foreign keys because the Authority remains the sole source of
those facts.

## Implemented safety

- Only a current Authority owner may activate the organization connection.
  Authority failure denies.
- Derive provider issuer, tenant, subject, and granted scopes from an
  authenticated provider lookup. Never trust email, display name, or
  caller-supplied provider IDs.
- Verify the bot, workspace, required scopes, and canonical non-null app
  identity before creating an active connection. The app ID embedded in a
  reviewed Slack message is never trusted as the connection identity.
- Normalize scopes and require the provider's granted scope set to contain
  every scope required by the selected flow.
- Store the app credential bundle (client ID and secret, signing secret, Nango
  connection ID) in a private mode-0600 file under organization-scoped
  Authority state; the bot token stays in Nango. SQLite stores only an opaque
  handle, never token bytes, authorization codes, or raw OAuth state, nonce, or
  PKCE material.
- Commit the link before publishing success.
- A stored Slack connection contract and a stored identity-link contract are
  written once. The database refuses an update or a delete of either. Revoking a
  link changes its current row, never its contract. Every read of the active
  connection, and the lookup that picks a reviewer's link for an approval card,
  parse the stored body, require canonical JSON, recompute the digest and
  compare it with the stored digest and the current row. A body that is not
  canonical, a digest that does not match its body, or a current row that
  disagrees with its contract stops these reads with an error. They read a
  current row with no matching stored contract as no connection or no link. For
  an approval card or a click, a connection contract that names another
  Authority, organization or state lineage also stops the read with an error,
  and a link contract that names another one is not used. A person's own link
  status checks the connection contract the same way and does not parse the link
  contract. A repeated DM-code proof also checks the connection contract the
  same way. It parses the link contract and checks neither its digest nor its
  lineage.
- Never reuse a provider event as authorization. A verified Slack click decides
  only when the clicker's active identity link maps to the reviewer's
  membership, read again inside the decision transaction.
- Meeting approvals are decided only through the Authority's approval core:
  by a Person client through `POST /v1/person/reviews` (`person reviews --request
  <JSON>`, recorded as surface `desktop`) or on the Slack DM copy. Native review
  does not require a connected meeting provider. The older `person tools
  meetings` review operations remain compatible.

The Authority and control plane run in one process. No positive authorization
result is cached.

## Explicitly deferred

The current schema does not persist:

- membership or principal mirrors;
- organization groups or inherited policy;
- quorum and candidate snapshots;
- projection streams or authorization receipts;
- non-Slack and general-purpose organization workload identities;
- Person-bound approval delegation and record-writer bindings;
- control-plane signing delegation or recovery epochs;
- offline authorization, multi-replica operation, HA, or witnessed backup
  rollback protection;
- explicit organization-tool disconnect and replacing the organization
  connection with a different app or workspace; only a reconnect of the same
  app, or a rebind of its lost Nango connection to the same app, workspace and
  bot, is supported in v1. Organization access is disabled through membership
  revocation; a Person's own link is disabled through the personal disconnect
  or membership revocation.

These are design possibilities, not scheduled schema. They may be added only
when an accepted milestone has an externally observable behavior that cannot
be implemented safely with the current model.

No Teams, Granola, project-management, or other non-Slack organization-tool
onboarding is implemented. The Person CLI dispatches Granola, Slack, Jira and
Confluence, plus the staging owner's synthetic meeting tool
([connector contracts](connector-contracts.md)); Granola, Jira and Confluence
are personal connections, not organization tools. The staging synthetic
meeting provider stays internal to release qualification and is omitted from
the public Connected tools list.

## Schema growth rule

The current schema is closed by default. A new table, column, enum branch, index, or
trigger must:

1. support a named externally observable milestone behavior;
2. arrive with a failing-then-passing test for that behavior;
3. update the executable exact-schema contract (the pinned baseline and schema
   digests in
   `packages/organization-control-plane/test/control-plane-baseline.test.ts`),
   and name the behavior the new object serves in the change description; and
4. explain why an existing table or non-persistent implementation is
   insufficient.

“Future-proofing,” “enterprise readiness,” and “we may need it later” are not
valid reasons to add persisted state.
