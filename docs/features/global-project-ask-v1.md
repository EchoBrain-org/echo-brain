# Global and project Ask

Status: source-tested. Deployment, live qualification and release are separate
claims, and no [qualification record](../qualification/README.md) covers this
feature yet. The accepted direction is
[ADR-0015](../decisions/ADR-0015-global-and-project-scoped-person-ask.md),
whose project rule for Ask
[ADR-0058](../decisions/ADR-0058-a-project-page-is-where-ask-starts.md)
replaces.

## User behavior

Ask reads all context the signed-in person can access: personal material,
organization-shared material, joined-project material, and approved records.
Asked on a project's page, it reads the same; the project is where the question
starts, not a fence
([ADR-0058](../decisions/ADR-0058-a-project-page-is-where-ask-starts.md)).
Research is told the asker is on that page, so a question that names nothing
else is most likely about that project, and live tools (Jira, Confluence) keep
the project's mappings. The bar carries no project tag; on a project page its
hint says "Ask about <project>", and the conversation stays on that page. There
is no "Ask across everything" any more: there is nothing wider to ask. Access
never widens: other people's private material stays out.
Each cited meeting record, note or document says which of the person's
projects it is filed in (`projects` on the V8 citation, only projects they
belong to, sent only to a client that asks with `places: true`), and the line
under an answer names those places, with Only me for what is the person's
alone: "4 sources · Apollo and Beacon · 20s".

Ask has no **Mine** scope any more
([ADR-0024](../decisions/ADR-0024-person-list-open-and-mine-scope.md) added
it). The desktop dropped it first
([ADR-0049](../decisions/ADR-0049-only-me-is-a-lock.md)), and the CLI and the
Authority have retired it too: the sidebar's **Only me** row opens every item
only the person can read, filed in a project or not (`person list --only-me`),
and Ask from Home covers it. "My" in a question is only a search hint.

The separate Find saved context entry is removed. File browsing is not a
prerequisite for asking. Owner administration is **People & invites**, under
Organization in the desktop app's sidebar and its menu bar icon's menu, and
shown to owners only. Project leads can browse
and search a paginated organization directory inside the project people picker;
rows show names only. Add preserves the role of anyone already in the project.
Any active member can search the same names with no project through
`person directory` (`POST /v1/person/directory`), so people can be picked while
a project is being created; see
[ADR-0016](../decisions/ADR-0016-organization-people-directory.md). Adding them
still needs the project's lead grant.

A valid Ask submission displays the submitted question and clears the input.
Invalid input remains editable. A second submission must not silently replace
a running request. The desktop keeps every question and answer in a
device-only timeline that says when an old answer's sources changed, and a
question can follow from the answer before it
([ADR-0047](../decisions/ADR-0047-ask-timeline.md)). Ask shows one
conversation at a time, with the threads underneath it kept on the device
([ADR-0056](../decisions/ADR-0056-ask-threads.md),
[ADR-0057](../decisions/ADR-0057-ask-memory.md)).

In the desktop app, Escape steps back one level: a sheet, then Capture, then
the answer with the source beside it, then the reader, then the project, Only
me or People & invites, then Home. The reader names where its Back goes. Back from
an item or an answer returns to the place the project page or Only me was
scrolled to. Escape or Close puts an unsent note or attached file away until
Capture opens again, and a save in flight cannot be dismissed. See the desktop
app's [known gaps](../product/2026-09-24-electron-desktop-known-gaps.md).

Capture, and a file dropped on the window, a project row or the Capture sheet,
use one sheet: a note or one file, where it goes (one or more projects, **No
project** or **Organization**) and an **Only me** lock that keeps a project's
item to the person while it stays filed there
([ADR-0049](../decisions/ADR-0049-only-me-is-a-lock.md)). Opened on a project
page, or by a file dropped on a project's row, it starts on that project,
unlocked; elsewhere on No project, which is always only the person. **Save**
commits the original and its project links once. See
[Upload projects and sharing](upload-projects-and-sharing.md) for the full contract.

## Evidence and permission boundaries

Supported originals include saved editor text and usable extracted text from
the existing text/Markdown, PDF, and DOCX upload path, and a person's imported
meeting notes. Imported notes carry the `imported_meeting` kind and an
unapproved label. Only their importer reads them, in global scope and their
Only me list, never in project scope: a project suggested for the meeting
grants its members nothing
([ADR-0046](../decisions/ADR-0046-private-meetings-and-item-routing.md), which
reverses
[ADR-0030](../decisions/ADR-0030-personal-meeting-custody-and-review.md)'s
project read). Imported meeting transcripts are reserved for extraction and
are excluded from Person reads; no approval shares a transcript. The original upload and
extraction limits remain in [Project documents V1](project-documents-v1.md).
Encrypted, scanned/no-text, failed, or still-extracting files do not acquire
invented textual evidence. Partial extraction remains partial evidence.

Approved-record citations and source-revision citations are distinct. Source
citations bind the original/revision and derived representation actually used.
Opening cited evidence uses current authorization and exact immutable
coordinates. It must not substitute the latest revision silently. Source
statements do not become approved decisions by appearing in an answer.
Document evidence uses the original filename verified against source admission;
its display label is bounded without changing the full evidence or anchor.
The client rechecks its current local session before returning either an Ask
answer or cited evidence, so an account change cannot release an older session's
response.

Global scope does not widen permissions. Only-me material remains private even
when associated with a project. Association, audience, and project membership
are independent checks. The server checks access before sending source material
to the answer model and again before returning the answer, including uncited
model context. Shared context survives its contributor's departure; removed
readers lose access, while newly authorized project members can access history.

[Archiving a project](project-settings-v1.md) preserves this read and Ask
authorization. Leaving a project revokes that caller's project grant, and cited
evidence still requires current access when opened.

## Current limits

- An approved record is associated with a project only when its owner sent
  its items to that project
  ([ADR-0017](../decisions/ADR-0017-project-meeting-approval-v1.md),
  [ADR-0046](../decisions/ADR-0046-private-meetings-and-item-routing.md)):
  each destination of a meeting is its own record. Trigger research for a
  project includes those records while their audience still admits the
  reader, and a record its approver kept private inside the project, for that
  approver alone ([ADR-0049](../decisions/ADR-0049-only-me-is-a-lock.md));
  plain Only me and older records are outside it. A project name appearing in
  an approved record is not sufficient to include it. Ask, from Home or a
  project page, reads all of them that the reader may read.
- Raw meeting snapshots, meeting transcripts, and pending/rejected approvals
  are not exposed merely because they exist in the shared source tables.
- Original-context search computes query-local corpus statistics over every
  readable packet of the selected source kinds. This is sized for the current
  retained-original and approved-meeting volumes, not for a large archive.
- Ask is the agentic loop of
  [ADR-0022](../decisions/ADR-0022-agentic-ask-only.md): at most 10 research
  steps and 24 model calls within 90 s. Live model answer quality and latency
  remain separate checks.
- Original search matches whole Unicode terms, omitting a closed English
  function-word list while preserving uppercase acronyms, and ranks stable
  citable packets with Okapi BM25 (`k1 = 1.2`, `b = 0.75`). Statistics include
  only the complete current readable scope and selected source kinds. Positive
  scores tie-break by recency, source, extraction ordinal and packet ordinal.
  The diversity cap is three ranked packets per document; packet-level counting
  is necessary because distinct relevant windows can come from one long
  extracted passage. This remains lexical matching: synonyms and conceptual
  paraphrases can still miss evidence.
- BM25 is migration-free and scans eligible note, extracted-document and
  imported-meeting text at query time. Packet text is analyzed once per query;
  lightweight document scan rows avoid retaining repeated immutable
  representations, but runtime and transient memory still scale linearly with
  readable packets and their text. The synthetic production-path proof uses
  106 extracted passages (beyond the former 100-candidate window), verifies the
  late rare packet is returned and citable, and completes as part of the focused
  test suite. This is correctness evidence, not a large-archive capacity claim;
  a future index would need reader/scope-safe statistics and invalidation rather
  than silently imposing a scan cap. No index or migration is added here.
  A development run measured the search call alone for the existing
  640-passage, approximately 1.97 MiB document: 171.3 ms and an observed heap
  increase of approximately 4.1 MB. Upload and extraction were excluded.
  This single-run observation is neither a peak-memory measurement nor a
  capacity or service-level guarantee; tests assert correctness and bounded
  SQL result bytes rather than wall-time thresholds.
- Ask does not request decision/action extraction or publish approvals. The
  requested-only analysis policy remains unchanged.
- Professional role/title/team metadata and Undo of completed uploads or
  approvals are outside this round.
- The upload project picker pages independently of Home and accepts at most
  20 selected projects per original.
- Live tools on a project page read only that project's mappings, even when a
  question names another project's tickets or pages; such a question is asked
  from Home or from that project
  ([ADR-0058](../decisions/ADR-0058-a-project-page-is-where-ask-starts.md)).

## Compatibility and validation

This version shipped as `POST /v2/person/ask` (request schema 2, response
schema 3), beside the approved-record-only `/v1/person/ask`. Both were retired
by [ADR-0022](../decisions/ADR-0022-agentic-ask-only.md). Every Ask, the
CLI's and the desktop's, asks
`POST /v7/person/ask`, the only Ask route since
[ADR-0047](../decisions/ADR-0047-ask-timeline.md) retired the ones before it,
and the scope rules here apply to it. The CLI accepts
`person ask --question <text> [--project <project-id>] [--progress [--expected-membership-id <id> --expected-authority <origin>]] [--previous <json>] [--threads <json>] [--labels] [--meeting <note-id>] [--places] [--research-clarification] [--research-subjects <json>]`.
`--research-clarification` permits research to ask which subject the person means, including on the first question. A client can continue with the original question and the selected labels and citations in `--research-subjects`. [Clarification during research](../product/2026-11-24-ask-memory-v1.md#milestone-2-clarification-during-research)
A follow-up's `--previous` can include `messages`, the person's earlier wording from this conversation. The answer's `recalled` indexes point back into that list. A follow-up after a quote can include the corresponding indexes in `previous.recalled`. Current facts still need readable source evidence.
`--labels` asks for the label of the conversation a follow-up continues, and a
thread or a follow-up's previous turn may carry its `label`
([ADR-0057](../decisions/ADR-0057-ask-memory.md)).
The client does not silently downgrade a project request to global Ask.

The
[Person client architecture](../architecture/person-client-architecture.md#account-and-answer-sources)
owns the route, refs and `--progress` stream.
Ask may cite ECHO's shared follow-ups
([ADR-0040](../decisions/ADR-0040-follow-ups-as-ask-evidence.md)), the asker's
workspace ([ADR-0042](../decisions/ADR-0042-research-tool-contract.md)), and
Jira tickets and Confluence pages read under the asker's own connections.
Asked from Home, live tools read what those connections can access; asked on a
project page, they read only its lead-configured
[Jira mapping](project-settings-v1.md#jira-project-mapping) and
[Confluence spaces](project-settings-v1.md#confluence-space-mapping), and an
unmapped project excludes live tools; its Jira projects and Confluence spaces
are only the mapped ones too. Follow-ups and the workspace's projects, people
and tools are everything the asker can read on either
([ADR-0058](../decisions/ADR-0058-a-project-page-is-where-ask-starts.md)).
Trigger research (an impact check) keeps the project's own boundary. The desktop shows every question's
progress.
Permission failures never fall back, and the receipt counts every item
research looked through
([ADR-0043](../decisions/ADR-0043-ask-receipt-counts-what-research-looked-through.md)).

Cited original evidence is read through `POST /v2/person/ask/source` or
`person ask-source`, with exact source, revision,
representation, and anchor coordinates. The desktop reads every cited passage
across everything the person can read, since an answer asked on a project page
may cite material filed elsewhere; `--project` still limits a read to one
project. The response is a bounded evidence excerpt, not a new browsing
interface.

Directory browsing and role-preserving Add use the existing authenticated
project capability and durable mutation receipts. New source retrieval uses
existing immutable custody; no staging reset is required by this feature.

Focused proof and complete repository checks belong to the PR head. Live
qualification must exercise separate people, exact installed artifacts,
project/private isolation, document citations, and revocation before calling
the candidate accepted.

## Temporal research

Ask gives the LLM a captured client instant and time zone. The model resolves
absolute and relative expressions, including "yesterday" and event-relative
phrases, into structured inclusive `since`/`until` calendar dates. It must find
a referenced event before resolving a date relative to that event. Code
validates and executes the selected bounds; it does not parse the person's
natural-language question.

Both keyword `search` and keyword-free `list` carry date bounds. An explicit
`date_field` selects the meaning and requires a source for keyword search:

Each source declares its date fields in its capabilities
([ADR-0042 sources](../decisions/ADR-0042-research-tool-contract.md#sources)).
For Ask, a window with no field matches any of an item's dates, and a field a
source does not declare is refused;
[ADR-0042](../decisions/ADR-0042-research-tool-contract.md#dates) says how
items without the asked date are counted. Other research uses a source's own
default: `occurred` for meetings, `received` for notes and documents, `created`
for projects and Jira tickets, `updated` for Confluence pages, and any date for
follow-ups.

Timestamps are compared in the request's time zone; date-only deadlines and
all-day events retain their stated date. The evidence carries named source
timestamps separately from display dates. Unknown dates do not become capture
dates. Date filters narrow reader-admitted records before result caps; original
note/document inventories filter capture dates before SQL limits. Provider
queries use coarse date bounds to accommodate the provider account's zone,
then filter the current permission-checked values exactly in the client's
zone. Empty filtered provider pages may still have a continuation.

A meeting inventory includes readable imported notes as well as approved
records. Every metadata release remains audited and fenced.

A list read to its end answers which items exist, and research may finish on
it without opening its items;
[ADR-0041](../decisions/ADR-0041-complete-lists-as-ask-evidence.md) owns how
the answer counts and names them, "at least N" for a list not read to its end,
and the notice for a filter the source cannot apply.

An upload date is not an event date inside a document, a due date is not a
completion date, and the current revision's update timestamp is not a complete
change history. The model may search a date quoted in content as a keyword
when that is what the question asks. Unsupported date fields are refused;
missing dates and truncated inventories limit what an empty result proves.
Live natural-language qualification remains part of staging, separate from
scripted-model transport and retrieval tests.

A dated read counts the reader-visible items that lack the asked date as
`unchecked` (ADR-0042, "Dates"); research and the writer see the count, and an
answer that uses the list says how many were not checked, even for an empty
list. A meeting on a different day cannot answer the requested day or
establish that nothing happened then.
Synthetic staging submissions accept optional `started_at`, `ended_at` and
`time_zone` fields; the source preserves them as meeting time. Existing undated
submissions stay undated, and capture/approval times never substitute for them.

If the approved record log advances during Ask, a valid old snapshot is
classified as unavailable rather than failed authentication. Ask
restarts once with a new desk and research state, within the original 90-second
work deadline. Cooperative timeout auditing finishes before the response returns;
cleanup has a separate one-second bound if a connector does not settle after cancellation.
The old evidence never enters the new attempt. Revoked access,
changed grants, corrupt or foreign pointers and unknown failures are not
retried. Each attempt is its own observed research run, and so its own staging
LangSmith trace. A still-building index can produce an explicit partial answer
from other sources under the existing originals-only policy.
