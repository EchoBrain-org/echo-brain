---
schema_version: 1
id: ADR-0061
kind: decision
title: Authority V20 accepts only fresh state and drops storage no code reads
component_ids:
  - CMP-ORGANIZATION-AUTHORITY
  - CMP-PERSON-CLIENT
  - CMP-DESKTOP-APP
created_at: 2026-12-25
reviewed_at: 2026-12-25
reviewed_ref: 4e23da4a08ffb149fbeab9ff9e4028a8f9fdbe4e
status: proposed
supersedes: []
superseded_by: []
updates:
  - ADR-0002
  - ADR-0006
  - ADR-0011
  - ADR-0013
  - ADR-0016
  - ADR-0018
  - ADR-0023
  - ADR-0024
  - ADR-0026
  - ADR-0033
  - ADR-0038
  - ADR-0039
  - ADR-0042
  - ADR-0043
  - ADR-0044
  - ADR-0046
  - ADR-0047
  - ADR-0048
  - ADR-0049
  - ADR-0052
  - ADR-0055
  - ADR-0056
  - ADR-0057
  - ADR-0058
---

# ADR-0061: Authority V20 accepts only fresh state and drops storage no code reads

## Context and options

A baseline applies only to an empty database, and no migration reaches one.
Even so, the baselines still carried tables, columns and triggers for code
that was gone. Earlier records promised to remove them at "the V17 reset".
V17, V18 and V19 all passed without it. Unread storage has a cost: triggers
compare it, and tests fill it by hand to prove that nothing reads it.

On 2026-12-25 the founder agreed to one more staging reset, with the
Authority and the apps released together. The options were to keep the unread
storage, to write a migration, or to start fresh and remove it. This record
takes the last one.

## Decision and consequences

1. Authority baseline V20, record log V7 and search facts V4 accept only fresh
   state. Start-up refuses a database with another version or digest. The
   control plane stays at V4, and search content and lexical stay at V2.
2. A change that removes code also removes the tables, columns and triggers
   that only that code used. A baseline no longer keeps them for a later
   reset.
3. The storage of retired sweeps is gone: the `sweep` run kind, its scope
   columns, and the last check on a follow-up
   ([ADR-0033](ADR-0033-shared-open-items.md) kept them, unread).
4. The V1 note table and both note work tables are gone. Their routes and
   worker were retired by
   [ADR-0048](ADR-0048-retire-older-person-routes.md) and before it.
5. The related-atom table is gone from the search facts
   ([ADR-0044](ADR-0044-search-rebuilds-make-no-model-call.md) kept it, empty,
   so that stored generations still opened).
6. The record log no longer has a table for organization-wide readers, and it
   no longer admits the `rejected` kind. Only an approval writes a record.
7. The organization-wide authorization revision that
   [ADR-0013](ADR-0013-project-context-v1-contract.md) names is gone. It was
   compared with itself inside one transaction, where nothing could move it. A
   release still checks the session again and reads the caller's project
   grants again, in the same transaction as its audit row.
   [ADR-0038](ADR-0038-incremental-access-check-before-model-calls.md) still
   describes how that revision moved.
8. The record log's `receipt_issued_at` is now `approved_at`. The value and
   its binding to the signed receipt are the same.
   [ADR-0024](ADR-0024-person-list-open-and-mine-scope.md) names the old
   column.
9. A stored note or document no longer carries a request version or a single
   project column, and the quarantine names a note by its organization and
   note id.
10. Jira's connection file is bound to its Authority lineage, cloud ID and
    integration, by the same code that binds Confluence's, and the Authority
    does not start with a file that belongs to another.
11. The store for meetings recorded in the desktop app makes its tables in an
    empty file, and no longer repairs files left by older releases.
12. The decision table keeps its reviewer, audience, immutable and delete
    triggers. The staged, routes, unpublished and receipt triggers are gone.
    `decide()` checks the routes and the staged proposal in the same
    synchronous call that writes the decision, and the publisher checks each
    receipt in the transaction that writes it. The database still allows one
    decision per proposal.
    [ADR-0046](ADR-0046-private-meetings-and-item-routing.md) names the routes
    trigger as evidence; `approval-core-v1.test.ts` now holds that rule.
13. A record envelope no longer carries `source_provenance_sha256` and
    `processor_provenance_sha256`. The objects they hashed are in the same
    signed body. The envelope is still version 4 under the same kind, so that
    label now names two sets of fields.
14. An approved snapshot holds its version, kind, approval id and payload, and
    the payload holds the brief and its source. The payload's `reviewed_at`,
    `alternatives`, `links` and `surface` are gone, and so are the snapshot's
    `payload_contract_id` and its two content digests. The snapshot is still
    version 2 under the same kind. Items 13 and 14 depart from the
    [rule for agents in `organization-record`](../../packages/organization-record/AGENTS.md),
    which asks for a new `schema_version` when a record's fields change. No
    store that a V20 Authority opens holds the older shapes. Accepting this
    record accepts that departure.

    `final_content_sha256` was the digest of the payload. The digest of the
    whole snapshot, which records already carried, covers the payload and
    takes its place. The freeze stores that digest beside the snapshot, and a
    trigger refuses to change either. `decide()`, the publisher and the append
    each refuse a decision or a record that names another digest.

    `staged_content_sha256` was the digest of the whole meeting document and
    the whole model output. Nothing compared it and nothing replaces it, so no
    signed record commits to the full extraction now. Through
    `proposal_snapshot_sha256`, a record still binds the whole frozen brief:
    the meeting's title, time and participants, and every item, reason, quote
    and block id. It also carries the meeting's revision string, in the signed
    `source_provenance`. A record does not bind:

    - The rest of the meeting document, above all its text, except through
      that revision string. Granola and desktop captures make the string by
      hashing what they read. No check compares it with the stored text.
    - The owners the model proposed, which are cleared before the freeze. An
      owner the approver confirms is in the record.

    `candidate_sha256` covers only the admission, the external id and the
    revision. The candidate row still keeps the meeting and the model output,
    and triggers refuse to change or delete it, but no signature covers it.

    The record codec no longer refuses a snapshot that is not labelled
    `echo-approval-core`. Any snapshot could carry that label. What proves
    where a snapshot came from is the witness, which the publisher builds from
    the committed decision and the frozen snapshot. The append refuses a record
    unless its `proposal_snapshot_sha256` is both the digest the decision names
    and the digest of the frozen snapshot. The witness itself is never stored.
    Only `approval-core-v1.ts` builds a snapshot from a meeting, and
    `approvalDecisionSubsetSnapshotV2` cuts it down to one destination's items.

    The codec accepts exactly the fields this item lists, and an Authority
    reads one codec. Putting a commitment to the full extraction back after V20
    ships therefore needs another reset, or new code that reads both shapes.
15. The signer answers without a wait, and an append reads the head, signs the
    record and writes it in one transaction. The receipt is still signed after
    that transaction commits.
16. The two byte pins from before private routes are gone with the records they
    protected. They proved the sentence in
    [ADR-0049](ADR-0049-only-me-is-a-lock.md) that every other route, record id
    and decision digest keeps its bytes.
17. The one retry after a wrong Google account is a column on the sign-in
    attempt, `wrong_account_retry_used`, 0 or 1, and never lowered;
    [ADR-0002](ADR-0002-external-oidc-person-sessions.md) kept it in the
    redemption claim id and said it creates no schema field. The attempt still
    ends after ten minutes.
18. The database no longer repeats the four sign-in lifetimes; in code, only
    `person-session-rules.ts` states them, at the lengths ADR-0002 and
    [ADR-0062](ADR-0062-sign-in-again-after-a-year.md) set. The trigger on new
    credentials now holds only that a credential belongs to a live session and
    does not outlive it, and that a refresh credential ends with it.
19. An impact check has no lease; start-up queues again every check left
    running and counts no attempt for it.
    [ADR-0055](ADR-0055-a-limit-needs-a-reason.md) says the lease renews on
    progress.
20. The Ask audit store copies named fields and no longer checks an entry or a
    release again, which [ADR-0042](ADR-0042-research-tool-contract.md) says
    it does; it still refuses a live release for another organization, person
    or membership. A cancelled or timed-out Ask stores null hashes, where it
    stored made-up ones before and
    [ADR-0006](ADR-0006-permission-aware-clean-v1-completion.md) asks for both
    on every answer row. Every other answer row must hold both.
21. The desktop's Ask timeline file is version 2 (kind
    `echo-desktop-ask-timeline-v2`). An account's file of another version shows
    an empty Ask and is kept aside unread at that account's next question. The
    reset makes every account new, so there the older file is deleted instead
    (see the saved Ask history below). A turn the page cannot show stays in the
    file. This updates [ADR-0047](ADR-0047-ask-timeline.md),
    [ADR-0056](ADR-0056-ask-threads.md) and
    [ADR-0057](ADR-0057-ask-memory.md). The desktop no longer saves a
    quote-only answer, or an answer on a selected subject, in a wrapper for
    older desktops, and no longer filters out turns they saved.
22. Every saved Ask turn must carry `authored`, `typed`, `follows`, `thread`
    and `carried`, so the desktop no longer guesses a turn's thread or whether
    its question was typed.
23. A saved clarification is now a list of the replies the person sent, in
    place of one joined text with a second field of offsets.
24. The mark `citations_complete` is gone from saved turns, because every turn
    the desktop writes had it.
25. The saved action `everywhere` and its rules are gone, because nothing has
    started an Ask everywhere since a project page became where Ask starts and
    only a version 1 file could still hold one.
26. Ten extraction failure codes that no code path can produce are gone from
    the held-extraction CHECK and the TypeScript list (`evidence_duplicate`,
    `evidence_quote`, `due_before_meeting`, `decided_question_only`,
    `rationale_supports`, `schema_due_at`, `schema_confidence`,
    `schema_supports`, `schema_evidence_item` and `schema_owner`).
    A failed extraction carries its code in the `stage` field of its error,
    where it was text at the end of the message.
27. An answer no longer has a `direct` statement, and the audit's answer hash
    no longer covers one. The desktop puts no heading over an answer's part,
    and an untyped gap now never shows.
    [ADR-0047](ADR-0047-ask-timeline.md) says that older complete not-found
    answers can show their gap.
28. The desktop splits a meeting summary only at its own blank lines. The
    splitter for captures made before the prompt asked for short paragraphs is
    gone.
29. A stored meeting holds its id, title, time, participants, content and
    provenance. The fields nothing read are gone: governance, context, capture,
    lifecycle, description, artifacts, extensions, and a participant's
    attendance, response status, organization, external mark and metadata. A
    meeting that carries one is refused.
30. A candidate no longer stores a review policy. Every candidate held the same
    four values, and the approver picks the policy when they decide.
31. An approval proposal no longer has a stage command id, which only tests
    read.
32. The Only me policy text and its digests exist only in
    `organization-protocol`. The control plane's copy is gone, and
    `organization-processing` no longer depends on the control-plane package.
33. A Granola watch hashes a meeting one way, and a stored consent attempt must
    name its status. The readers of rows saved before 2026-11-17 and
    2026-10-01 are gone.
34. The search facts baseline allows only the reviewer and project segments and
    their policies. The retired Team policy,
    `organization-member-readable-person-v2`, is gone from it.
    [ADR-0006](ADR-0006-permission-aware-clean-v1-completion.md) names that
    policy, and [ADR-0011](ADR-0011-bm25-lexical-scoring-v1.md) names its
    segment. The content and lexical baselines keep their version, so they
    still list both.
35. The project ledger no longer allows the operation `upload_submit`, which
    [ADR-0048](ADR-0048-retire-older-person-routes.md) kept for notes stored
    as V2.
36. An Ask request no longer says which reply fields its client can read. A
    cited record or passage always names the asker's own projects it is filed
    in, and the answer to a follow-up, never to an Ask again, may carry its
    conversation's label. [ADR-0057](ADR-0057-ask-memory.md) and
    [ADR-0058](ADR-0058-a-project-page-is-where-ask-starts.md) send these only
    when the request asks with `labels` or `places`. `participants_more`, which
    [ADR-0024](ADR-0024-person-list-open-and-mine-scope.md) lists, is gone,
    because every participant is named.
37. The terminal command `person ask` no longer has `--labels` and `--places`.
    It always prints what they asked for.
38. The client reads an Ask's stream with the shared decoder alone. The decoder
    leaves out a progress step it cannot read. An answer block of a kind the
    contract does not name fails the Ask.
39. The desktop no longer turns a block of an unknown kind into text, because
    the desktop and the contract that names the kinds ship together.
40. A saved Ask turn with a block of an unknown kind is refused, like any other
    turn the page could not draw.
41. The code that let an Ask client and an Authority of different releases talk
    to each other is gone. Nothing was added that makes a server refuse a
    client of another release by its version. The shapes of your projects, a
    project's members, the two people searches, reviews, follow-ups, a note's
    status and what a project reads from a tool changed too, so one side
    refuses what the other sends. When a desktop from before V20 sends an Ask
    to a V20 Authority, the person sees "That cannot be sent." When a V20
    desktop sends one to an older Authority, the whole Ask runs, and then the
    person sees "ECHO sent back something this app could not read. Try again,
    or update the app."
42. An answer's receipt is one count, `looked_through`. The searches and names
    it repeated, and the time taken, are gone. No client read them, and the
    progress events already sent the names. This changes the receipt in
    [ADR-0039](ADR-0039-ask-progress-names-after-the-access-check.md), and in
    [ADR-0043](ADR-0043-ask-receipt-counts-what-research-looked-through.md)
    the check of the count against the names and what
    `person ask --progress` prints.
43. The header `x-echo-meeting-sources` is gone. An open item filed from a
    meeting always carries `meeting_origin`: the link for its creator, and null
    for any other reader. Any other open item leaves the field out.
44. `owner_match` no longer names a tool. An owner ECHO matched, by a ticket's
    connected account or by a unique name, is stored and sent as `matched`.
45. A note's status has one form, the saved proof without audience or projects,
    whether or not the uploader still belongs to every project the note names.
    [ADR-0023](ADR-0023-reader-scoped-upload-releases.md) gives the full form
    while they do.
46. Your projects, a project's members and the two people searches each come
    whole within the 1 MiB response bound, with no limit and no cursor. A list
    past that bound fails as `unavailable`, and trying again does not help.
    [ADR-0016](ADR-0016-organization-people-directory.md) sets ten rows, a
    limit, a cursor and its binding, and
    [ADR-0018](ADR-0018-project-settings-v1.md) keeps the cursors of active and
    archived lists apart.
47. A display name over 200 bytes no longer makes the list of people or members
    fail, because no name is written into a cursor.
48. A page of a reviewer's list holds at most 100 rows. Its `next_cursor` is
    always there, and null at the end, and no title is cut. This narrows
    [ADR-0055](ADR-0055-a-limit-needs-a-reason.md) for this one list, because a
    page whose 100 rows pass 1 MiB is refused whole.
49. What a project reads from Jira, Confluence or Granola is one setting with
    one contract: a revision, the tool's scope, and its containers. Every tool
    serves it at `/v1/person/tools/<tool>/project/read` and `/set`, and
    Confluence and Granola list what a lead can pick at `/choices`. The older
    shapes and the `spaces/list` and `folders/list` routes are refused.
    The Jira fields that
    [ADR-0026](ADR-0026-jira-person-live-evidence-nango.md) names and the
    `cloud_id` that [ADR-0052](ADR-0052-external-meeting-search.md) names are
    now `scope_id` and `containers`.
50. The Jira, Confluence and Granola providers no longer write their own
    mapping contract or HTTP application. Each supplies the form of its
    container ids and a check that the lead's own connection can see each one.
51. The Granola folder mapping contract is gone, and so are the separate
    meeting-folder commands that ADR-0052 describes. Granola folders use the
    shared contract and the shared command, `person tools project`. It takes
    `--containers` for every tool, in place of `--jira-project`, `--space-ids`
    and `--folder-ids`. For Confluence and Granola it takes `--choices` and
    `--choices-cursor`, in place of `--spaces`, `--folders` and their cursors.
    `--mapping-request` is gone.
52. The desktop host has three methods for a project's tools,
    `projects.toolRead`, `projects.toolSet` and `projects.toolChoices`, in
    place of eight named after vendors.
53. The desktop keeps one shape for a project's tool setting, and a typed Jira
    key is a pick like a space or a folder.
54. Saving what a project reads carries no request id, and the store keeps no
    command digest. Only the expected revision decides, so the same save sent
    twice conflicts. The sentence in ADR-0026 that writes "retain only the
    latest command digest for exact retry" is no longer true.

### How the release stands against the rule for deleting proofs

[INV-IDENTITY-005](../invariants/INV-IDENTITY-005-adapter-to-echo-identity-chain.md)
limits deletions in two texts. The first lets tables, fields, ports and proofs
go "only after the replacement chain is complete, every surviving row is on the
new lineage or intentionally discarded, and no negative test loses its
enforcement point". The second asks for a contract update and new qualification
when "a tuple member, stage boundary, or inheritance rule" changes, and lets a
join or field go only when the same tie "is derived from the trusted server
context and remains covered by these cases". The release does not meet all of
this. Every place found where it does not is named here.

Neither text names a trigger. This section counts one as a proof. The release
was built and reviewed in waves 0 to 4 and then closed. A "recorded break" means
that one of these steps broke the check on purpose and a test failed.
"Measured" means that the input was run against the release for this section.
Neither record is in this repository.

**What goes**, counted from the baselines and contracts before and after:

- 36 triggers: four on approval decisions, 17 that moved the authorization
  revision and two that guarded it, six on V1 notes and note work, one on a
  follow-up's last check, three on organization-wide reader facts and three on
  related atoms.
- Six tables, four named indexes, and 18 columns of tables that stay, with the
  keys and checks that named them. Three rules on what stays are looser: the
  four sign-in lengths, the hashes of a cancelled or timed-out Ask, and the
  values of `owner_match`.
- Two fields of the signed envelope, seven of the approved snapshot, 12 of a
  stored meeting, the command digest of a tool setting, and two port methods.
  One is `verify` of the record append. The other is
  `reserveOidcLoginAttemptBootstrapEmailMismatchRetry` of the session store,
  which reserved the one retry after a wrong Google account. The marks in a
  claim id that told a retry apart went with it. The column of item 17 replaces
  that method and those marks (recorded breaks in wave 1 and at the close).
- 13 wire fields and one header (items 27, 36, 42, 43, 45, 46 and 54).
- Not in these counts: the routes, provider HTTP applications, desktop host
  methods, and terminal commands and options that items 37 and 49 to 52 drop or
  rename, and the saved Ask fields of items 23 to 25.

**The replacement chain and the negative tests.** Fifteen triggers guarded a
table or column that is itself gone. A second check of the reader's own session
and grants stands in for the 17 that moved the revision (item 7, recorded
breaks in wave 0 and at the close). What else those covered, such as a rename
or a new note, is not checked again. The digests of the whole body and the
whole snapshot replace the envelope's two hashes and `final_content_sha256`
(recorded breaks in wave 1).
Tests that refused only a retired thing, such as a sweep, a V2 note, a list
cursor or a review policy, went with it. Byte pins, which state the exact bytes
or digest of a thing, went too. The pins of the envelope's two hashes went with
those fields. Four others went, and no new pin replaces them. Two are the pins
of item 16, on a decision request and on the record ids of a decision's
destinations. Two are the digests that `record-envelope-v4.test.ts` stated for a
record and `organization-record-receipt-v2.test.ts` stated for a receipt. Both
tests now work out the digest as they run.
`approved-decision-snapshot-v2.test.ts` pins a snapshot again, in its new form.
The first and third conditions are not met in these places:

1. `staged_content_sha256` has no replacement (item 14).
2. Nothing checks that a decision starts unpublished. The database accepts one
   inserted with a receipt (measured), and the publisher would skip it. The
   database then also accepts an impact check for that record, which was never
   appended (measured). The rule rests on the one INSERT, in
   `approval-core-v1.ts`, which names no receipt column. A closing review made
   it write one, and 70 tests failed. `approval-decision-schema.test.ts` lost
   the case that refused it.
3. Nothing refuses to store a receipt whose record id lacks the `apr_` prefix,
   whose projects are text, or whose records share an id (measured). Item 12's
   "checks each receipt" means only that there is a record and that each receipt
   names its own. The rest holds by how the publisher builds a receipt, with
   recorded breaks at the close for the prefix and the shared id, and none for
   the projects. The same test file lost all eleven of its cases of a malformed
   receipt, these three among them. The database now stores all eleven
   (measured). The publisher's builder still refuses the other eight (measured).
   One case in `approval-publisher-v1.test.ts` holds one of them, a receipt that
   names another record. The same comparison refuses three more that have no
   case of their own: a receipt with no body digest, a receipt that is not an
   object, and one bad record among good ones. For the other four no test was
   found: a record digest that is not text, a record that is not an object, and
   a record with no approval id or no projects. The last two are refused only as
   a side effect of how the builder copies a record. With the builder's checks
   that the digest is text and that the receipt is an object removed, the four
   approval test files (core, publisher, projection and schema) passed. The
   whole suite was not run.
4. A supersession that lands inside `decide()`, after it has read the
   proposal's state, no longer stops the decision (measured). Wave 1's review
   found no caller that does this. If one did, the publisher would then append a
   record from the superseded proposal (measured). `approval-core-v1.test.ts`,
   which the invariant names, lost the case "rolls back to stale when a
   supersession lands inside the decision".
5. The Ask audit store now checks only whose live release it is given (item
   20). It accepts an answered row whose `response_sha256` is null or not a
   digest, and an item named by its title (measured). That rows hold only ids
   and digests now rests on the callers (recorded breaks in wave 1).
   `person-agentic-ask-audit.test.ts` lost its refusals of a wrong role, an
   unknown trigger, outcome or budget, a negative count, more rounds than
   calls, a repeated receipt, and named citations that are not distinct
   digests. `person-workspace-evidence-v1.test.ts` lost its refusal of anything
   but workspace items by their ids.
6. A document read and a new review version no longer refuse when the
   document's project links change before they finish (measured). Only the
   second check of the reader's own session and grants runs at that point.
   `person-documents-v1.test.ts` and `person-document-history-v1.test.ts` now
   change a grant or a session instead. The audit digest of a project read no
   longer covers the revision.
7. In a running Authority nothing takes over an impact check whose last write
   failed. It waits for the next start (item 19). The store also accepts a
   finish from an earlier attempt at the same check (measured), though no code
   path was found that sends one. `trigger-runs-v1.test.ts` and
   `person-trigger-runs-v1.test.ts` lost their cases of an expired or lost
   lease.
8. `owner_match` no longer says whether an account or a name made someone the
   owner (item 44). The test of the Authority baseline lost its refusal of a
   ticket's account on a follow-up from a chat.
9. An Ask progress step of an unknown kind is left out on purpose, where
   `person-ask-progress-v3.test.ts` used to refuse it (item 38).
10. Nothing refuses a record whose snapshot does not carry the approval core's
    label, because the label is gone (item 14).
    `approval-decision-record-input-v2.test.ts` lost the case that refused
    another label, and nothing new replaces it. The witness check, which was
    there before this release, still refuses a record whose snapshot is not the
    frozen one. No recorded break of it was found. With its whole comparison of
    the snapshot off, six cases failed in
    `approval-decision-projection-v1.test.ts`, which the invariant names for
    another case. With only its two comparisons of the frozen snapshot's digest
    off, the four approval test files passed. With the publisher's own
    comparison of that digest off too, one case failed.

Four proofs now hold only in the code that writes. The storage would not stop a
second writer, and the schema test lost its cases for the first two:

- A decision's staged proposal, snapshot digest and routes (item 12):
  `approval-core-v1.test.ts`, recorded breaks in wave 1 and at the close. The
  audience trigger that stays reads a destination only when it is a list. The
  database therefore accepts a text or object destination that names a project
  the reviewer cannot read, and the publisher builds no record from it
  (measured).
- That a receipt names its record: `approval-publisher-v1.test.ts`, the same.
- The four sign-in lengths (item 18): `person-session-limit-origin.test.ts` and
  `organization-authority-api-runtime.test.ts`, the same.
- A record's form and signature before the append commits it (item 15), which
  its one production builder checks: `record-envelope-v4.test.ts`, recorded
  breaks in wave 1.

**The rows.** Once the reset has run, this condition is met for the Authority's
own state. It is not met for what the reset leaves behind. No row moves to the
new lineage. The reset copies every row of the Authority's own state to an
archive on the host and then deletes them all, on purpose. That archive stays
until someone deletes it or replaces the host. The tool connections in Nango
stay, with their tokens, until a human deletes them in Nango's dashboard. The
Ask file saved on each computer stays until the first desktop sign-in there, or
an earlier sign-out, deletes it. Recovery points of the staging data volume in
AWS Backup also outlive the reset, if any exist. Whether that volume is enrolled
was not checked. Start-up is a weaker second guard than items 1 and 10 suggest:

- It refuses an older Authority database or record log (recorded breaks in wave
  0). The same code refuses older search files, but no test was found that
  holds this. With that check off, the nine nearest test files passed. The
  whole suite was not run.
- It accepts a connection file that carries no binding, and binds it (measured).
  Jira's file carried none before this release. These files also carry no schema
  version, so start-up does not refuse a table of an older shape, and reading a
  stored tool setting from one fails (measured at the close). The reset deletes
  these files, so both matter only if someone clears the state by hand.

**The second text.** As this record reads it, the release changes no tuple
member, stage boundary or inheritance rule. Four changes come close, and a
stricter reading could count them:

- A proposal's ID covers the meeting's revision string. When two participants
  of a Granola meeting share a name, that string no longer also hashes their
  ids (item 33). It still hashes the participants as Granola reports them. The
  normalizer version, which the admission digest covers, stayed `2.4.0`.
- The last check of a project or document read still compares the same reader,
  as the page asks, but not the rest of the organization's projects (place 6).
- The Ask audit store does not insist on a response digest (place 5). The audit
  of record reads is unchanged.
- A new revision of a meeting gets no new proposal when its review digest equals
  the last one's. That digest no longer covers the review policy (item 30),
  which was the same four values for every candidate.
  `sqlite-authority-meeting-processing-state-v1.test.ts`, which the invariant
  names, lost the case that refused another policy.

No qualification matrix or report was made for this release, and the tests and
breaks named here are not one. The invariant page was not changed for any of the
four. The release's one edit to that page adds `approval-publisher-v1.test.ts`
to its tests. Two cuts that would replace a rule on that page were left out: the
signed append receipt, and the processor fixed when a source is first used.

Where a removed join or wire field stood for a tie, the Authority still derives
the tie from its own state, and each test here has a recorded break. The
invariant page names only the file of the first, a decision to its staged
proposal (`approval-core-v1.test.ts`), and none of the cases it lists for that
file is this one. The others tie a release or a list to its reader
(`person-documents-v1.test.ts`, `project-context-sqlite.test.ts`), an audience
to a real project (`authority-baseline-v20.test.ts`), a note's status to its
uploader (`project-context-application-adversarial-v1.test.ts`), a meeting link
to its creator (`chat-follow-ups-v1.test.ts`), and a tool setting to a project
lead (`person-project-mapping-v1.test.ts`).

The release does not fully meet this MUST rule. In ten numbered places a proof,
a check or a negative test went and nothing fully replaces it. Four byte pins
went without a new pin. Four more proofs hold only in the code that writes. The
reset leaves old state behind, and no new qualification was made. The reset also
locks part of this in. After it, a trigger, a column or a database rule that
went cannot come back to a V20 database without another reset or a migration,
and this code base has no migration. A signed field that went cannot come back
without another reset, or new code that reads both shapes (item 14). A missing
test, a check in code and the qualification can still be added after the reset.
Accepting this record accepts every departure named in this section: the
numbered places, the four byte pins, the four proofs that only the writing code
holds, what the reset leaves behind, the gaps at start-up, the changes that come
close to the second text, the missing qualification, and the ties whose tests
the invariant page does not name.

## Migration, rollback, and evidence

- **Migration:** none. Staging moves by the authorized reset in the
  [operator playbook](../operations/PB-OPERATIONS-001-authority-operator-lane.md).
  The reset empties the Authority's own state: accounts, records, notes,
  documents and its connection files. An archive of them stays on the host. The
  reset does not reach Nango. The tool connections there stay, with their
  tokens, until a human deletes them in Nango's dashboard
  ([deploy guide](../../deploy/organization-authority/README.md#replace-unreleased-rehearsal-state)).
  Each computer needs the V20 desktop before its first sign-in after the reset.
- **Saved Ask history:** the desktop keeps the Ask file of the signed-in
  account and deletes every other. After the reset every account is new, so the
  first desktop sign-in on a computer deletes the Ask history saved there.
  Nothing is set aside, and the app does not say so. To keep a copy of the
  files, copy `~/.local/share/echo-brain/person/ask-timeline-v1/` before the
  first desktop sign-in after the reset. A desktop sign-out also deletes that
  account's file, so copy it before any sign-out. The app cannot show that copy
  again.
- **Rollback:** neither release opens the other's state. Going back needs the
  older release with a backup of its own state, or a fresh start.
- **Evidence:** `state-lineage-preopen-guard.test.ts` and
  `organization-authority-source-free-service.test.ts` prove the refusals at
  start-up. `person-documents-v1.test.ts`, `project-context-sqlite.test.ts` and
  `person-document-associations-v1.test.ts` prove that a changed session or
  grant still refuses a release. Not deployed or qualified.
