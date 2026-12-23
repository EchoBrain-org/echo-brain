---
schema_version: 1
id: ADR-0060
kind: decision
title: Review a private document change from a note
component_ids:
  - CMP-ORGANIZATION-AUTHORITY
  - CMP-PERSON-CLIENT
  - CMP-DESKTOP-APP
created_at: 2026-12-21
reviewed_at: 2026-12-21
reviewed_ref: 9cd87bb76c8166d620d5ae0da616911f99591a98
status: proposed
supersedes: []
superseded_by: []
updates: []
---

# ADR-0060: Review a private document change from a note

## Context and options

A person who records a change in a note has to find the matching line in a
document and copy the change by hand. Asking a model to edit a file directly
would give it control over both the target and the write. The pilot separates
those decisions. The person chooses the file and approves the exact change.
Echo edits only the private copy it holds. Whether that copy should become
the official document remains open.

## Decision and consequences

1. Start with an **Only me** note and one unfiled private Markdown upload.
   **Prepare draft** sends the note and the entire file to Echo's hosted
   model. The document task uses the existing research engine. It can read
   only those two inputs. An incomplete read stops the proposal.
2. Show each changed place with the lines it removes and the lines it adds.
   A correction gives the reviewer's own lines for a change. It creates a new
   draft and invalidates the old approval token. Discard leaves the file
   unchanged.
3. On approval, Authority checks the owner, note, draft, and current document
   revision in one transaction. It stores a new immutable upload and a
   receipt. Repeating the same request returns the recorded result. A reader
   can verify the saved text even after another version becomes current.
4. Undo writes the previous bytes as another version. It requires storage
   quota and a current, unfiled revision. Restoring identical bytes never
   revives an old approval. Search and lists show the current version.
5. A finished review can be closed to start another on the same note.
   Closing ends Undo for that save and keeps the saved version.
6. Research in a new Ask reads only the current version. An earlier Ask
   answer still reads the exact version it cited, which stays its owner's.
   Updating a document therefore does not hide that answer.
7. Preparing a draft waits on a model. Once the model is asked, the reply
   starts at once and carries a comment every 10 seconds, then the reply
   itself. A proxy that drops a silent response after 100 seconds
   ([ADR-0022](ADR-0022-agentic-ask-only.md)) cannot lose the draft.
8. If a save or Undo ends without a confirmed outcome, the desktop asks
   Authority what stands and shows it. It does not send the change again.

A review sets no limit of its own on how much changes or on the file's size
([ADR-0055](ADR-0055-a-limit-needs-a-reason.md)). The first pilot allowed one
changed line in a file up to 16 KiB; neither came from something Echo cannot
do, so both are gone. A draft lists changed places. At each one, some of the
file's lines give way to new lines, and either side may be empty, so lines
can be changed, added or removed. The model returns exact edits. Each names
text that occurs once in the file, and Echo turns the edits into whole-line
changes. A new line takes the line ending of the lines it replaces or
follows. A file may hold any character a Markdown upload accepts.

Two limits remain, and both are things Echo cannot do. The model must be
able to read the note and the whole file. One reply must carry the file with
its changed lines, within 4 MiB; Authority checks this before it asks the
model.
Test whether reviewing representative changes saves time over editing by hand.

## Migration, rollback, and evidence

Authority V19 requires fresh state even when the pilot is off. Keep existing
V18 data with its matching release. Neither version opens the other's state.
Use a separate fresh instance for trials. Turning off
`ECHO_DOCUMENT_REVIEWS` on Authority and desktop stops further reviews and
preserves saved versions. It does not revert the schema. The base Compose
profile passes the operator's own `ECHO_DOCUMENT_REVIEWS` to Authority, which
serves the local lane. The staging overlay enables reviews for either the
connector rehearsal or the four synthetic meetings. The desktop reads the
switch from its own environment.

The [Authority tests](../../services/organization-authority/test/person-document-reviews-v1.test.ts)
exercise SQLite, access checks, stale approvals, and retry after restart.
The [desktop tests](../../product/echo-desktop/test/e2e/document-review.spec.ts)
drive Electron with a simulated Authority. These checks use synthetic data.
Hosted model quality and live release qualification remain open.
