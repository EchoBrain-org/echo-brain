---
schema_version: 1
id: ADR-0058
kind: decision
title: A project page is where Ask starts, not a fence
component_ids:
  - CMP-ORGANIZATION-AUTHORITY
  - CMP-PERSON-CLIENT
  - CMP-PERMISSIONS
created_at: 2026-12-03
reviewed_at: 2026-12-03
reviewed_ref: ed24b1c17353257855f59677962475713a4bbb22
status: proposed
supersedes: []
superseded_by: []
updates:
  - ADR-0015
---

# ADR-0058: A project page is where Ask starts, not a fence

## Context

ADR-0015 made a project Ask read only what is filed in that project: it
"never silently falls back to global context". On 2026-12-03 the founder said
he did not like the project tag in the Ask bar, that projects are often
connected and share context, and that his worry about reading more widely was
speed. He then decided: "so soft fence and no hard gate on the scope", and
accepted four defaults for building it (below).

Measured the same day on staging, one run each: eight questions about one
customer rollout whose answers lived in the staging project, in a related
meeting outside it, or in both. Limited to the project, Ask fully answered 3
of 8 and gave two confident wrong answers from the nearest thing it could
see. Reading everything the asker can read, it answered all 8, in 13.9
seconds on average against 12.4.

## Decision

1. **An Ask asked on a project page reads everything the asker can read in
   ECHO**: meetings, notes, documents, follow-ups and the workspace, as an
   Ask from Home does. Access is unchanged: nothing the asker cannot read is
   read.
2. **Live tools (Jira, Confluence) keep the project's saved mappings** on a
   project page, as before.
3. **The project is where the asker is.** The research model is told the
   asker is on that project's page, so a question with no other subject is
   most likely about it. It is not told to stay there.
4. **The bar has no project tag.** On a project page its hint says
   "Ask about <project>". Conversations stay where they were asked, as
   ADR-0056 keeps them: a project page shows the questions asked there, and
   Home those asked from Home. To ask from Home, go Home.
5. **"Ask across everything you can see" goes**: there is nothing wider to
   ask.
6. **`project_id` on an Ask request means the page it was asked on**, for the
   desktop and the command line alike. No strict mode remains for Ask.
   Trigger research (an impact check after approval) keeps its own project
   rule; this record does not change it.
7. **Each source an answer cites says where it is filed**: the asker's
   projects it belongs to, or Only me. The line under an answer names those
   places ("4 sources · Apollo and Beacon"). A citation carries `projects`
   only when the request asks for it with `places: true`, as ADR-0057 does
   for labels: an older client, whose validator refuses the key, never
   asks and is never sent it.

## Consequences

- A cross-project question asked on a project page is answered there; nobody
  has to know which project holds the answer.
- The desktop opens a cited passage across everything the person can read, not
  in the answer's project, so a source filed elsewhere still opens. Access is
  checked on every read.
- An answer on a project page may cite the asker's Only-me material and
  other projects they belong to. Answers stay on the asker's device; nothing
  is shared with the project.
- Reading more can cost time: about a second on staging's small data. If it
  grows with real data, the first fix is to search the project first and
  read wider only when that falls short.
- Not built here: live tools reaching beyond the project's saved mappings
  when a question names another project's tickets or pages. That needs a
  second binding of each tool; until then such a question is asked from Home
  or that project.
- Release order: the Authority first, then the desktop and CLI that send
  `places: true`; an Authority without it refuses that request.
- Rollback restores ADR-0015's scope rule in the evidence desk and the bar's
  tag; no stored data changes.
