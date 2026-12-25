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
