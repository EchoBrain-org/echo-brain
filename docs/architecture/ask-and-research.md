# Ask and research

**Status:** Current. Verified against `origin/main` at
`aa92138e4a7d8386b2ff51a95c7d2f82e86236be` (2026-10-30); updated 2026-11-08
for the lean-down (sweeps and per-note search hints retired) and 2026-11-23
for the removal of research budgets.

Ask answers a person's question from everything that person can read in ECHO
and in their own connected tools. The same research engine runs impact checks
in the background. It is the largest server subsystem: about two thirds of
`packages/organization-authority-kernel` is answer composition. This page maps
the route, the evidence a question can reach, the research loop and its
safeguards. Decisions behind each part are linked inline; the
[system overview](overview.md) shows where Ask sits in the whole system.

## Shape of one Ask

```mermaid
flowchart LR
  desktop["Desktop Ask page"] -- "person ask --progress" --> client["Person client"]
  client -- "POST /v7/person/ask" --> route["Ask route<br/>binds the asker"]
  route --> desk["Evidence desk<br/>records, notes, documents,<br/>follow-ups, workspace,<br/>own Jira, Confluence, Granola"]
  route --> loop["Research loop<br/>search, list, open"]
  loop -- "access check, then model call" --> model["Claude Sonnet via OpenRouter"]
  loop --> desk
  loop --> writer["Answer writer and release check"]
  writer -- "V8 answer or progress stream" --> client
```

## Route and contract

- **One route:** `POST /v7/person/ask`, answering the V8 answer shape. Older
  answer routes return 404
  ([ADR-0048](../decisions/ADR-0048-retire-older-person-routes.md)).
- **Streaming:** every Ask streams its progress as server-sent events
  ([ADR-0039](../decisions/ADR-0039-ask-progress-names-after-the-access-check.md));
  only a failure before the stream starts is JSON. The opt-in header and the
  plain JSON answer were retired on 2026-11-11.
- **Request headers:** `x-echo-client-now` and `x-echo-time-zone` anchor dates. Every answer is
  arranged by the writer from a catalog of seven blocks and released in them
  ([ADR-0051](../decisions/ADR-0051-ask-answer-layout-v2.md)); no header asks
  for it, and `x-echo-answer-layout`, which older clients send, is not read. A follow-up carries
  the previous turn ([ADR-0047](../decisions/ADR-0047-ask-timeline.md)). An Ask may also carry
  the list of the asker's other threads, which may be empty and asks for the question to be
  placed among them, and a follow-up the older turns of its thread
  ([ADR-0056](../decisions/ADR-0056-ask-threads.md)). The answer to a follow-up, never to
  an Ask again, may name the conversation's label: one line in the asker's own words
  ([ADR-0057](../decisions/ADR-0057-ask-memory.md)).
- **Scopes:** asked from Home, or from one project's page. Either way Ask
  reads everything the asker can read in ECHO; a project page is where the
  question starts, not a fence: research is told the project is the likely
  subject, and live tools keep that project's mappings
  ([ADR-0058](../decisions/ADR-0058-a-project-page-is-where-ask-starts.md)).
  An impact check keeps [its own boundary](#records-and-projects). The `mine`
  scope is retired; a request that names it is refused.
- **Contracts:** `packages/organization-api` (`person-answer-v8.ts` and the
  progress, receipt and layout contracts).

## Where the evidence comes from

The route (`composition/person-live-answer-route-v1.ts`, with scope rules in
`person-answer-v3-route.ts`) binds one evidence desk to the asker for the
length of the request
([ADR-0042](../decisions/ADR-0042-research-tool-contract.md)). Every source
declares what it can search, list and open; the loop reads each source by that
declaration.

| Source | Code | Notes |
| --- | --- | --- |
| Approved records | `composition/person-record-search-route.ts` on the pinned search generation | Only what the asker's policies admit |
| Notes, documents and originals | `person-evidence-desk-v1.ts`, original-context retrieval | The asker's own unapproved meetings included |
| Follow-ups | `person-follow-ups-evidence-v1.ts` | Exactly as Home shows them ([ADR-0040](../decisions/ADR-0040-follow-ups-as-ask-evidence.md)) |
| Workspace | `person-workspace-evidence-v1.ts` | The asker's projects, the people in their organization, and their tools |
| Jira and Confluence | `person-live-connector-registry-v1.ts` with the provider readers | Read live with the asker's own connection; bodies stay in request memory |
| Granola meetings | `granola-person-live-runtime-v1.ts` with the Granola reader | Read live the same way, historical notes and transcripts included; external evidence, not approved records ([ADR-0052](../decisions/ADR-0052-external-meeting-search.md)) |

A complete list is evidence of which items exist
([ADR-0041](../decisions/ADR-0041-complete-lists-as-ask-evidence.md)). Ask never
reads Slack.

## Evidence rules

### Records and projects

Each destination of an approved meeting is its own record
([ADR-0046](../decisions/ADR-0046-private-meetings-and-item-routing.md)). A
record belongs to a project only when its approver sent items to that project. A
project name in the record's text does not count. Ask reads every record that
the asker may read, from Home or from a project page.

An impact check reads as the approver. If its record belongs to one project,
the check reads what is filed in that project. If the record belongs to no
project or to several, the check is not limited to one project. A check never
reads the same meeting's other records or its unapproved notes. When the
record is shared, the check also leaves out everything that only the approver
may read, so a follow-up cannot carry private text to the record's readers.

### Uploaded originals

- **What counts as text.** Ask reads note text, the text extracted from
  documents, and the notes of the asker's own imported meetings. A partial
  extraction supplies the text it has. A file that is encrypted, has no text,
  failed or is still extracting supplies none. An imported meeting's transcript
  is used for extraction only, and no Person read returns it.
- **Ranking.** Search cuts each original into packets of at most 3,072 bytes
  and ranks them with Okapi BM25 (`k1 = 1.2`, `b = 0.75`,
  `original-context-bm25-v1.ts`). A tie goes to the newer original. Approved
  records have their own scoring
  ([ADR-0011](../decisions/ADR-0011-bm25-lexical-scoring-v1.md)).
- **Matching is lexical.** A term is a whole Unicode word, without case. Search
  drops a closed list of English function words, except one written in capitals,
  such as IT or CAN. Synonyms and paraphrases can miss evidence.
- **No index.** Each search reads all the text that the asker may read in the
  chosen kinds and dates, and computes its statistics from that text alone. Time
  and memory grow with the text. This suits today's volumes, not a large
  archive. A future index must keep statistics and invalidation safe for each
  reader and scope. Do not cap the scan silently instead.

### Citations

- An approved record (`approved_record`) and an uploaded original
  (`source_revision`) have different citations. A statement in an original does
  not become an approved decision because an answer quotes it.
- A source citation names the exact revision, the extracted text that was used,
  and the passage. Opening it checks current access and returns that passage. It
  never substitutes a newer revision.
- A document's citation label is its original filename, cut to 200 characters.
- A cited record, note or document says which of the asker's projects it is
  filed in (`projects`), and names only projects they belong to.
- `POST /v2/person/ask/source` and `person ask-source` return one cited passage,
  not the file. `--project` limits the read to material filed in that project.

### Dates

- The client sends the asker's current instant and time zone. The model turns
  words such as "yesterday" or "the week before launch" into inclusive `since`
  and `until` calendar dates. If it does not know the date of an event that the
  question names, it finds the event first. Code checks the dates and applies
  them. Code does not parse the question.
- `search` and `list` take the same window. `date_field` names the date to test,
  and a search that sets it must also name a source. A source refuses a field it
  does not declare
  ([ADR-0042](../decisions/ADR-0042-research-tool-contract.md#sources)).
- In Ask, a window without `date_field` matches any of an item's dates. In an
  impact check it tests the source's default: `occurred` for meetings,
  `received` for notes and documents, `created` for Jira tickets, projects and
  follow-ups, and `updated` for Confluence pages.
- Timestamps are compared in the asker's time zone. A date without a time, such
  as a deadline or an all-day event, keeps its stated day.
- Date filters apply before result limits. Jira and Confluence compare dates in
  the provider account's time zone, so their readers ask for a wider window and
  then filter the values exactly. A filtered page can be empty and still have a
  next page.
- An item without the tested date is counted as `unchecked`, not listed
  ([ADR-0042](../decisions/ADR-0042-research-tool-contract.md#dates)). A meeting
  on another day does not answer for the requested day, and an empty result does
  not prove that nothing happened.
- The date ECHO received something is not the date of what it describes. A due
  date is not a completion date. The last update is not a full history. A date
  inside a document's text is a search word, not a filter.
- A meeting without a recorded time stays undated. Its capture and approval times
  never stand in. A synthetic staging meeting can set its time with the optional
  fields `started_at`, `ended_at` and `time_zone`.

## The research loop

The engine lives in `packages/organization-authority-kernel/src/answer-composition/`:

| Module | Role |
| --- | --- |
| `agentic-ask-v1.ts` | Runs one Ask: research, writing, release, audit |
| `agentic-research-loop-v1.ts` | Rounds of search, list and open, steered by the model |
| `agentic-ask-v1-model-protocol.ts` | Prompts and JSON schemas for the model |
| `agentic-model-gate-v1.ts` | The access check before every model call |
| `agentic-follow-up-resolver-v1.ts` | One call before research: what a follow-up refers to, which thread the question belongs to, and the open thread's label |
| `agentic-list-evidence-v1.ts` | Complete lists as evidence |
| `renderers/ask-renderer-v1.ts`, `ask-layout-v2.ts` | The written answer and its blocks |
| `agentic-ask-progress-recorder-v1.ts` | Progress steps and the receipt of what was looked through ([ADR-0043](../decisions/ADR-0043-ask-receipt-counts-what-research-looked-through.md)) |
| `agentic-release-v1.ts` | The release step: final access check, audit, second check |

The research loop is the same for every trigger. It imports no renderer and no
trigger definition, and it never reads a trigger's name. A renderer writes the
result: the Ask answer, the impact card or a document update. A renderer searches
and opens nothing. Its only evidence is what research gathered for that request,
and it cites nothing else.

Research has no round, model-call or time budget
([ADR-0055](../decisions/ADR-0055-a-limit-needs-a-reason.md)). A run goes on
while it makes progress and stops only when something it waits on goes silent:

| What goes silent | Silence period | Where it is set |
| --- | --- | --- |
| An evidence read or access check | 120 s | `AGENTIC_READ_SILENCE_MS_V1` in `agentic-ask-v1.ts` |
| A model call; each piece of streamed output restarts it | 600 s | The OpenRouter generation profile's `timeout_ms` |

The profile in `agentic-research-v1.ts` is a label only: `live` for Ask, where
a person waits, and `background` for impact checks. The audit records it, and
it sets no limit.

## Safeguards

- **Access before every model call.** Every research or writer call passes
  the model gate. It revalidates the asker's access, re-reading only evidence
  that is new since the last check
  ([ADR-0038](../decisions/ADR-0038-incremental-access-check-before-model-calls.md)),
  stops a call that stays silent past its silence period, records the call for
  the audit, and allows one repair of a malformed reply. It counts no calls
  and keeps no clock.
- **Names after the check.** Progress names a source only after the access
  check passed for it.
- **Release step.** Before a result leaves, a final access check runs, one
  content-free audit record is written for the whole request, and access is
  checked once more after that write.
- **Content-free audits.** The audit keeps coordinates and digests, never
  content, in `authority_person_read_decision_audit_v2`.
- **One record snapshot per attempt.** The first desk read pins the search
  generation and the record head, and later reads use the same pair. If the
  record log advances during Ask, Ask restarts once with a new desk and new
  research state; no evidence from the first attempt enters the second. Revoked
  access, changed grants, a corrupt or foreign pointer and unknown failures are
  not retried. Each attempt is its own research run and staging LangSmith trace.
- **Originals-only mode.** Only a verified index lag at the start permits it: the
  record index is behind the log or not built yet. Searches and lists then
  return no approved record for the whole attempt, even if the index catches
  up. The other sources still answer, and the answer carries a notice.
- **No approvals.** Ask never publishes a record. It can save a follow-up card,
  as an unsent draft that only the asker sees
  ([ADR-0053](../decisions/ADR-0053-chat-answers-may-carry-cards.md)).
- **One model limiter.** `composition/model-call-limiter-v1.ts` allows six model
  calls at once, four of them background, and pauses after a rate-limit reply.

## Models

Ask and research call `anthropic/claude-sonnet-5.5` through OpenRouter
(`providers/openrouter`). Saving a note makes no model call: the per-note
search hints were retired on 2026-11-08. Meeting extraction uses
`anthropic/claude-sonnet-4.6`, whose configuration digest is committed when a
source is admitted, so changing it needs fresh state. On staging, the connector
profile can select the Claude Agent SDK research engine. A host operator can also
select one signed-in Claude account, which then does all model work for every
person on that Authority. That code lives in
`providers/openrouter/src/claude-research/`.

The native research finish contract distinguishes a finished investigation from
finding an answer. Closed Ask needs, including `not_found`, pass the existing
observed-read and coverage checks before research is considered complete, even
when the driver supplied `completed=false`. Open needs and interrupted reads
remain incomplete. For Ask requests to change data or send messages, the driver
can set `unsupported_action=true`: an action-only request has no factual parts
and needs no search; mixed requests still validate their factual needs normally.
Every Ask answer part with a typed gap, the research evaluation's included,
carries `gap_details` (the Authority no longer reads the old
`x-echo-ask-gap-details` opt-in). The renderer supplies them separately from the diagnostic `gap`:
unsupported action, unfinished research, and a bounded not-found explanation.
The desktop and Copy use only these actionable reasons; coverage and formatting
diagnostics stay hidden. The response stays partial for unsupported requests,
and internal researcher notes are never published. Background task goals do not
accept this Ask capability signal. Completion checks prove observed reads and
coverage, not query relevance or command intent; those remain model judgments
covered by negative evaluation cases and live rehearsal. A list selection
becomes actionable absence only after complete, verified coverage of the
selection facts; empty subsets of incomplete or unchecked lists do not qualify.

## Side routes

| Route | Purpose | Caller |
| --- | --- | --- |
| `POST /v1/person/ask/check` | Content-free check that an old turn's sources are still readable | Desktop, when an old turn opens |
| `POST /v2/person/ask/source` | Open one cited source | Desktop |
| `POST /v1/person/research-eval/start`, `/read` | Staging evaluation runs | `npm run eval:research-loop` |

## Evaluation

`tools/evals/research-loop` (`npm run eval:research-loop`) runs scripted
questions against a staging Authority; `ask-follow-up` and `ask-blocks` (the
Ask writer gate) under `tools/evals/` check the engine offline.
Their unit tests run in CI's tail leg.

A research run's exact prompts, replies and tool calls are read from its
[staging LangSmith trace](../../deploy/organization-authority/README.md#langsmith-staging-tracing).
The one-use diagnostic captures (`POST /v1/person/diagnostics`) and the
research-loop `trace` command that read them were retired on 2026-11-09; the
path answers 404 and stays reserved.

See also: [impact checks and open items](impact-checks-and-open-items.md),
[permissions](../components/permissions.md).
