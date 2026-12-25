# Jira provider

This package connects one ECHO person to one Jira Cloud site and reads that
site for Ask. It has two parts:

- **The person's connection:** a Nango-managed OAuth grant behind the shared
  `person tools` commands.
- **The live reader:** `createJiraPersonLiveEvidenceReaderV1` reads tickets when
  a question is asked. `createJiraPersonLiveContainerReaderV1` does the same for
  Jira projects.

Ticket content is never captured, stored or indexed. ECHO keeps only the read
audit. [ADR-0026](../../docs/decisions/ADR-0026-jira-person-live-evidence-nango.md)
holds the decision, and
[connector contracts](../../docs/architecture/connector-contracts.md#live-evidence)
the rules every live reader follows.

## What is supported

- Jira Cloud's REST API v3 on a standard `https://<site>.atlassian.net` site,
  with a person's OAuth 2.0 (3LO) grant.
- One server-configured cloud ID. A token for several sites never lets a request
  choose another one.

Data Center, Server, custom domains, government cloud, API-token or basic auth,
service accounts, Forge and Connect apps, and anonymous reads are not supported.

## Scopes and checks

The connection asks for `offline_access read:jira-work read:jira-user`. Do not
add a write or admin scope. `read:jira-work` covers issues, search and projects.
`read:jira-user` covers the account check. `offline_access` lets Nango refresh
the token and grants no reads.

Before and after its reads, the adapter checks the connection with Atlassian.
The bound cloud ID must be among the token's accessible resources with both read
scopes. The site URL must not have changed. `/myself` must be the bound, active
human account. A matching email, Nango's own metadata or a usable token is not
enough. Checks that are queued together share one verification. A check that
arrives after a verification starts gets a new one, so a check after a read
never reuses the result from before it.

Jira applies Browse Projects, issue security and app access policy as the
current user. Its search can lag, so the reader reads every hit again by its
numeric issue ID before it releases even a title. A hidden or deleted hit stops
the page. Released tickets are read again before later model calls and before
the final answer
([ADR-0038](../../docs/decisions/ADR-0038-incremental-access-check-before-model-calls.md)),
and a missing or moved one stops the release. That check covers visibility, not
whether the text is still the latest.

A ticket's display visibility is `only_me`. It does not describe who can read
the ticket in Jira, and it does not authorize sharing.

## What a read returns

- **Search** matches every keyword as literal text. The caller never writes JQL.
  An issue key among the keywords also matches that ticket exactly, ahead of the
  text matches. When nothing matches, the search tries once more with a looser
  match, and the result says that it matched only some of the words.
- **List** takes a Jira project key or ID, or no project for everything the
  person can see. It is a live walk, not a snapshot of Jira. If Jira returns the
  same page token or the same ticket a second time in one search or list, the
  read fails and releases nothing from that page.
- **Open** takes only a handle that this reader issued in this request. It
  returns the ticket's text in sections, and then its linked tickets as rows when
  the whole text fits. A linked ticket that is hidden, deleted or outside the
  project is left out, and the result says that it is truncated. If Jira refuses
  the connection (401 or 403), the open fails instead.

Search and list return a ticket's title, status, owner and dates, never its
text. A citation holds the ticket's numeric ID and links to `/browse/<key>`.

Dates can bound a search or a list by `created` (the default), `updated`, `due`
or `any`. JQL reads dates in the account's time zone, so the query is wide and
the reader filters exactly in the request's time zone, or UTC without one. A
page can therefore be empty and still have a next page.

Text is the key, the summary and the description. Headings, lists, tables,
panels, code, tasks and inline link URLs become plain text. Media, macros and
other embedded content are left out, and the result says so. A malformed field
fails the read. The reader never fetches a URL that it finds in a ticket or that
Jira returns. Comments, attachments, custom fields, email addresses and account IDs
are never released.

The transport allows only the endpoints it needs, refuses redirects, bounds each
response and each request's time, and never retries a request. Errors carry a code, never
Jira's response body.

## Jira projects

Ask can also read the Jira projects a person can browse, as the source
`jira_projects`
([ADR-0042](../../docs/decisions/ADR-0042-research-tool-contract.md)). Each
project cites its `/browse/<key>` link.

Global Ask reads what the asker's own connection can see. A project Ask reads
only the Jira project that a project lead saved, and an unmapped project reads
none. [Project settings](../../docs/features/project-settings-v1.md#jira-project-mapping)
describes the mapping.

## Connect and disconnect

Every command uses the signed-in ECHO session. No command takes an actor, a
grant, a site or a Nango connection.

1. `echo-brain person tools connect --tool jira` opens the consent page in the
   browser and waits up to 30 minutes. `--no-wait` returns the attempt ID
   instead.
2. After consent,
   `echo-brain person tools status --tool jira --attempt-id <id>` finds the
   connection by the tags that ECHO set, runs the checks above and completes the
   grant. `connect` does this by itself while it waits.
3. `echo-brain person tools cancel --tool jira --attempt-id <id>` ends the
   attempt in ECHO first, then removes the remote connection if it can. Late
   consent cannot complete a cancelled or expired attempt, but its Nango
   connection may need cleanup by hand.
4. `echo-brain person tools disconnect --tool jira` revokes the grant in ECHO
   first, then deletes the Nango connection. If the deletion fails, access stays
   revoked.

To reconnect, run `connect` again. It ends the old grant at once, asks for fresh
consent and needs the same Jira account as before. After a disconnect that
completed, any account can connect.

Nango stores and refreshes the tokens. ECHO reads the access token when a
request needs it, keeps it only in that request's memory for a few minutes at
most, and never asks for the refresh token.

The client package in `client/` holds the command fragment. The wire contracts
are the shared ones in `packages/organization-api`. Nango, SQLite and Authority
code stay in this server package.

## Configuration

The Authority selects Jira only when both `--jira-cloud-id` and
`--jira-nango-integration` are set, beside its Nango configuration. On staging,
the [connector profile](../../services/organization-authority/README.md#staging-connector-rehearsal)
sets them. Nango needs a Jira integration with the scopes above, the callback
and the allowed origin. ECHO's Nango key needs permission to create Connect
sessions and to list, read and delete connections.

Connections and project mappings live in `jira-person-connections.sqlite` in the
Authority state directory. The file holds no credential, consent URL, ticket
text or provider cursor. The Authority creates it with mode `0600` and does not
start while other users can read it. A file created before this check often has
mode `0644`. It stops the first start after the upgrade with only the
`echo-clean-live-startup-failed-v1` marker, which does not name the file. An
operator fixes it with `chmod 600`. The file is also bound to the Authority
lineage and to that cloud ID and integration, as Confluence's is. The Authority
does not start with a file that is bound to another of any of them.

The tests in `test/` use synthetic transports. They do not show that a live
account works. Before a release relies on Jira, qualify it with real consent, a
refreshed token, a reconnect, a disconnect, a hidden ticket, a wrong account and
a cancelled read. Follow the
[operator playbook](../../docs/operations/PB-OPERATIONS-001-authority-operator-lane.md).

## Provider documentation

- [OAuth 2.0 (3LO) consent, refresh and site access](https://developer.atlassian.com/cloud/jira/platform/oauth-2-3lo-apps/)
- [Search and issue security](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-search/#api-rest-api-3-search-jql-post)
- [Issue read](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/#api-rest-api-3-issue-issueidorkey-get)
  and [bulk issue read](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/#api-rest-api-3-issue-bulkfetch-post)
- [Issue links](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-links/)
- [Projects](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-projects/#api-rest-api-3-project-projectidorkey-get)
  and [current user](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-myself/#api-rest-api-3-myself-get)
- [Data Center OAuth](https://confluence.atlassian.com/adminjiraserver/jira-oauth-2-0-provider-api-1115659070.html),
  which this package does not support
- [Nango's Jira integration](https://nango.dev/docs/api-integrations/jira)
