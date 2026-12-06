---
schema_version: 1
id: ADR-0059
kind: decision
title: A task Ask drafts about a meeting is filed on that meeting, and the model decides which
component_ids:
  - CMP-ORGANIZATION-AUTHORITY
  - CMP-PERSON-CLIENT
created_at: 2026-12-03
reviewed_at: 2026-12-03
reviewed_ref: 6b5a3b42347edf90ffbdbb4e5863d36b96f359b6
status: proposed
supersedes: []
superseded_by: []
updates:
  - ADR-0053
---

# ADR-0059: A task Ask drafts about a meeting is filed on that meeting, and the model decides which

On 2026-12-03 the founder found the one gap left in meeting capture: when
ECHO misses a task, the owner cannot add it to the meeting. The owner can
edit, dismiss, assign and send the cards ECHO drafted, and Ask can draft a
task from plain English ("also ask Maya to send the slides"), but that card
lands in Follow-ups as "From this chat" and never on the meeting. A meeting
where ECHO found nothing says "No tasks found" even after the owner asked for
one.

A card's meeting decides only where it is listed: under the meeting, in the
meeting's count, and as "From this meeting" on the card. Sending, assigning,
editing and what its owner receives are the same either way.

Asked how the meeting should be chosen, the founder said the model should
decide: it can tell what the owner means, and ask when it cannot.

## Decision

1. **The model chooses the meeting with what it already gives.** Each task
   Ask drafts may name the one item it is about (ADR-0053, `about`). When
   that item is a meeting the asker captured, or a summary copy of it they
   shared with a project, the card is filed on that meeting. No new field,
   rule or keyword decides it; the model asks a clarifying question when two
   meetings fit, as research already may.
2. **Code checks one thing: the meeting is the asker's own capture.** A task
   about anything else stays where it is today, in Follow-ups.
3. **Ask on a meeting's page is told the page.** The desktop sends the
   meeting whose page the Ask was opened from, for every question in that
   Ask until the person leaves it, and research is told the asker is on that
   meeting's page, so "also ask Maya to send the slides" is about that
   meeting's slides and that meeting's Maya. Nothing is filed because of the
   page alone: the model still names what the task is about.
4. **A meeting lists every card filed on it**: the ones ECHO drafted, then
   the ones Ask added, in the order they came. A meeting where ECHO found
   nothing shows the cards Ask added.
5. **The meeting's page stays while Ask works there** (2026-12-05, after
   the founder found the jump to Ask "not smooth"). The bar says "Ask about
   <meeting>". What Ask is doing, and any question it asks with its
   choices, show just above the bar. When every task the answer drafted is
   filed on the meeting, the new card shows under the meeting's Follow-ups,
   marked "Added by ECHO · See answer", and Ask does not open. Anything else
   to read (an answer, an error, a task filed elsewhere, a question without
   choices) opens Ask. Leaving the page drops the Ask.

## Consequences

- No second box and no add button. The bar on a meeting's page is where the
  owner tells ECHO what it missed.
- Each card added this way takes as long as an Ask (9 to 16 seconds in the
  live tests of 2026-12-03).
- A card is filed on a meeting only when the model was shown that meeting
  while it researched. On the meeting's own page research is pointed at it;
  elsewhere the question has to name it.
- An instruction is added only if the model is seen filing wrongly.
- In a two-person rehearsal, Ask drafted a task to email the volunteer
  orientation slides but sometimes left it off the meeting. Meeting-page
  Ask now tells research where the summary is stored and how to cite it
  when the task belongs there.
- Seen live on 2026-12-03 (Claude Sonnet 5.5, synthetic notes): "also ask
  Maya to send the slides" was drafted as the asker's own task to ask her.
  One line in the follow-up instructions now says a request to ask, tell or
  have someone do something is that person's task; rerun, it gave Maya the
  task, Dana "tell Dana to…", and kept "remind me to…" the asker's.
- Release order: the Authority first, then the desktop and CLI that send
  `meeting`; an Authority without it refuses that request.
