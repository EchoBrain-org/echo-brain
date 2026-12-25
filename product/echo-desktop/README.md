# ECHO desktop

The app shares its TypeScript client, host, renderer and Electron main process
across macOS and Linux. Packages currently target macOS arm64 and Linux x64.
Windows packaging is not implemented.

The window follows the system's light or dark appearance: one theme, Signal,
in `src/renderer/styles.css`, whose single signal colour marks only what needs
you. Its type, Geist and Geist Mono (SIL Open Font License 1.1), comes from npm
and the build copies it into `build/renderer/fonts`.

## Where each part is described

[Desktop app](../../docs/architecture/desktop-app.md) maps the app's four
processes, its screens, its background work and what it keeps on the computer.
These pages hold the rules for each part:

| Part | Rules |
| --- | --- |
| Home | [Home you can zoom](../../docs/product/2026-10-29-home-altitude-v1.md) and [One place to look](../../docs/product/2026-10-30-one-place-home-v1.md) |
| Follow-ups | [Open items and Home](../../docs/product/2026-10-08-open-items-and-home-v1.md), [ADR-0033](../../docs/decisions/ADR-0033-shared-open-items.md) and, for drafts from an answer, [ADR-0053](../../docs/decisions/ADR-0053-chat-answers-may-carry-cards.md) |
| Meeting review, Capture and Only me | [ADR-0046](../../docs/decisions/ADR-0046-private-meetings-and-item-routing.md) and [ADR-0049](../../docs/decisions/ADR-0049-only-me-is-a-lock.md) |
| Ask | [Ask memory](../../docs/product/2026-11-24-ask-memory-v1.md), [ADR-0047](../../docs/decisions/ADR-0047-ask-timeline.md) for the saved conversation and [ADR-0051](../../docs/decisions/ADR-0051-ask-answer-layout-v2.md) for the answer's blocks |
| Refresh and notifications | [Desktop refresh and notifications](../../docs/product/2026-10-15-desktop-refresh-and-notifications-v1.md) and [ADR-0036](../../docs/decisions/ADR-0036-person-change-check.md) |
| A project's Tools | [Project settings](../../docs/features/project-settings-v1.md) |
| Not built yet | [Known gaps](../../docs/product/2026-09-24-electron-desktop-known-gaps.md) |

The sections from here to **Develop** describe behavior that no other page
covers.

## Private sources in an answer

Private content carries a visible label in an Ask answer, even when the
sources are closed: **Only me**, **Approver only** or **Private**, beside each
statement and table row that uses it. Live Jira and Confluence items carry no
label. **Copy** keeps the labels and puts the sources at the end of the
Markdown, so the text reads without citation numbers.

The navigation sidebar starts collapsed in Ask. Use the sidebar button to show
it. Leaving Ask restores your choice for the other pages.

## Dots for new notes

After the first activity check, a new note from your iPhone or another device
puts a dot beside its destination in the sidebar. Open **Only me** or the
project to clear the dot. If the destination is open, its list refreshes in
place. Saving a note on this desktop stays quiet. A note alone doesn't
increase the Home task count.

ECHO checks at sign-in, on return to the app, and on wake. Regular refreshes
share one activity check every two minutes. The first check sets a baseline
for each destination. ECHO tracks the newest readable note time per
destination, so multiple arrivals share a dot. A newer desktop save can cover
an earlier arrival between checks.

The Person client asks for these times with
`project-activity --include-own-notes`. With an older client or Authority, the
usual project dots still work for other people's notes, documents, approved
records and follow-up changes you can read. Live Jira and Confluence edits are
excluded. Rows added since your previous project visit say **New** for that
visit.

ECHO keeps visit times per account in the window's storage. Signing out or
switching accounts clears them. A failed check leaves existing dots in place.

## Change several follow-ups at once

When an Ask answer or a recorded meeting has several follow-ups you can
dismiss, choose **Select follow-ups** to review them together. In any
follow-ups list, **Select all shown** selects the loaded follow-ups you can
dismiss under the current owner filter. A meeting's list preselects drafts that
are ready to send. **Send N** counts only selected drafts ready to send.
**Dismiss N** also includes selected open tasks and drafts without owners.

ECHO stops the batch at the first failure and reports what changed. **Reopen
N** restores previously open tasks if ECHO confirmed the dismissal and the
owner and state still match. Dismissing a draft from Ask or a recorded meeting
is final. You can open **Dismissed** and send a draft from an approved record
later.

Bulk changes to open tasks need a Person client and an Authority that support
the selection check. ECHO sends the selected state, the owner and their
timestamps with each change. If either has changed, refresh the list and
select the tasks again.

Global Ask includes live Jira and Confluence reads through the person's
connected accounts, with citations that open directly in Jira or Confluence.
Project Ask includes them only through the project's saved Jira project and
Confluence spaces.

While an Ask works (ADR-0039), one line says what it is
doing (Searching, Reading, Checking access, Writing) beside its timer and
Cancel. Under it, at most three rows say what it searched ("Searched meetings,
follow-ups and Jira · 22 found", source kinds, never the words searched) and what it read
("Read Tuesday sync ×3, ECHO-48 +2": a place once, with how many of its items,
and "+N" more items), each item named only after ECHO checked you may open it. The first three seconds look as they always did, and an Authority
that sends no steps keeps "Thinking…". When the answer comes, the line goes:
the quiet line under the answer says how many sources and how long it took
("3 sources · 48s", ADR-0049), and opens onto its sources, then "Looked
through 14 items" and the rows the Authority audited. Cancel, a timeout or a
refused answer removes them all.

Select the source count below an answer to check its evidence. Long lists
group sources by type. Select a source to expand its details in place.

- A meeting highlights the cited decisions, actions and rationale. A note,
  document or imported meeting shows the cited passages.
- A follow-up shows the task, owner and status (ADR-0040). For a chat task
  linked to a note, Ask uses the requested action as its title when available.
- A person, project or tool shows its name. A Jira ticket or project and a
  Confluence page or space offer a link to the original in the provider.

After Ask finishes, **Open** takes you to the item's page when ECHO has one.
The reader highlights the same meeting items as the preview. Every Ask uses
`/v7` and the [V8 answer](../../docs/architecture/person-client-architecture.md#account-and-answer-sources).

Ask keeps to an 864px column, short enough to read, and each question is its
turn's heading (ADR-0049). Every answer, in the writer's blocks (answer
layout v2, ADR-0051), reads as a short document, in the desktop's own type and
the answer's one size: the answer first, then each block under its title as a
section heading: text, points as bullets or numbered steps, a table for items
that share owners, dates or statuses, a timeline with each event's day down
the side and who under it, a card headed by its kind's icon with its facts as
label and value rows, and a quote set apart by a rule with its source under
it. A table shows its caption only when it opens the answer. Tables use short
dates such as "Oct 14" and scroll within the answer on narrow windows.

Ask keeps the source links for each statement and table row. Private content
carries a visible label even when the sources are closed. **Copy** puts the
sources at the end of the Markdown so the text reads without citation numbers.

The navigation sidebar starts collapsed in Ask. Use the sidebar button to
show it. Leaving Ask restores your navigation preference for the other pages.

Ask shows one chronological conversation at Home and one in each project.
Each question appears when you submit it, including repeats. The latest
answer and answers received while Ask is open appear in full. Older answers
show their opening message, which you can expand in place. A timestamp marks
the first turn, the start of a day and a gap of an hour or more. Choosing a
previous question from the bar's suggestions opens its answer. Click the
**Ask** title or press the up arrow in the empty bar to find a conversation
or choose **New question**.

The desktop saves your question before research begins. Its answer, a retry
or a clarification updates the same turn. If Ask closes while you are
waiting, the question stays in the transcript so you can resume it. All
scopes share one owner-only file per account in `ask-timeline-v1` beside the
Person session. Turns stay until the file reaches the size the desktop can
read back. A file the desktop cannot read shows as an empty Ask, and your next
question keeps it beside the new file as `<account>.unread.json`, the newest
one only, so it is never erased. Signing out or switching accounts here clears
the old account's file and the kept one. An expired session keeps them.
[Ask timeline](../../docs/decisions/ADR-0047-ask-timeline.md)

Topics stay underneath the conversation. Opening an earlier answer gives your
next question a subject. Otherwise ECHO uses completed turns from the same
scope. Naming an older subject can continue it directly. When a reference
such as “did it ship?” leaves the subject unclear and the choice would
change the research, ECHO asks what you mean in the transcript. You can pick
a suggestion or type a clarification. [Ask memory milestone](../../docs/product/2026-11-24-ask-memory-v1.md#november-27-milestone)

Opening Ask checks the sources of saved answers in the current scope. Opening
an older answer prioritizes its check. A result from `person ask-check`
stays fresh for five minutes. The expanded answer marks a sentence whose
source changed and hides sentences whose sources you can no longer read.
If every sentence is hidden, the answer tells you why. **Ask again** runs
the question in the same scope and adds the new answer at the end, with
cited changes when research finds any. The earlier answer keeps its place.
[Quieter Ask](../../docs/decisions/ADR-0049-only-me-is-a-lock.md)

An answer may draft follow-ups (ADR-0053): when you ask for a task to be
handed to someone, the answer carries a card that already waits, not sent, in
your own follow-ups. ECHO never asks in words whether you want it: the draft is
the question. Under the answer each draft is a follow-ups row (its one line,
its owner or **Pick owner**, "From this chat · No owner yet · Due Nov 20"), with
**Send to Mina**, **Edit** (its line and due date) and **Dismiss**; it cannot
be sent until someone owns it. The turn keeps only the draft's id, and the
card is read again each time the turn shows, so it says what it is now (sent,
done, dismissed, or that you no longer see it). Copy answer writes each
draft's line. Home lists your drafts as Send rows ("From a chat · For Mina ·
Due Nov 20"), each opening its page, and a follow-up with no meeting behind it
says "From a chat" wherever a meeting's title would be. `npm start --
ask-follow-ups` answers every Ask with one such draft.

When an Ask answer or a recorded meeting has several follow-ups you can
dismiss, choose **Select follow-ups** to review them together. Dismissed
cards fold into **Dismissed** under the answer or meeting. Expand it to
see the history.

After the first activity check, a new note from your iPhone or another
device puts a dot beside its destination in the sidebar. Open **Only me**
or the project to clear the dot. If the destination is open, its list
refreshes in place. Saving a note on this desktop stays quiet. A note alone
doesn't increase the Home task count.

ECHO checks at sign-in, on return to the app, and on wake. Regular refreshes
share one activity check every two minutes. The first check establishes a
baseline for each destination. ECHO tracks the newest readable note time
per destination, so multiple arrivals share a dot. A newer desktop save
can cover an earlier arrival between checks.

The Person client asks for these times with `project-activity --include-own-notes`.
With an older client or Authority, the usual project dots still work for
other people's notes, documents, approved records, and follow-up changes you
can read. Live Jira and Confluence edits are excluded. Rows added since
your previous project visit say **New** for that visit.

ECHO keeps visit times per account in the window's storage. Signing out or
switching accounts clears them. A failed check leaves existing dots in place.

Home zooms ([Home altitude v1](../../docs/product/2026-10-29-home-altitude-v1.md),
[One place to look v1](../../docs/product/2026-10-30-one-place-home-v1.md)).
Its stops, **My projects · a project · a person**, sit in the title row in
place of a title; the project and person stops wait until you have zoomed into
one. All of them use data the Authority already sends, and nothing is typed in
by hand.

- **My projects**, Home's top, shows **Needs you** (below), then each of your
  projects on one row, off track first, then at risk, then on track:
  - a mark only when it is not on track: a solid orange dot off track, an
    orange ring at risk (a faint ring while it is unread, or its read failed);
  - its tile and name, then, faintly, the follow-up that has needed attention
    longest and whose it is ("no owner" for one with none);
  - a grey bar of how many of its follow-ups are done (none with no
    follow-ups);
  - how long its oldest waiting follow-up has waited ("9d").

  A follow-up needs attention when it hasn't been sent for over a day, has
  been open for over three, or has no owner. Off track means one has waited
  over seven days, or three or more need attention.
- **A project** lists its decisions, then its follow-ups grouped by owner,
  those needing attention first.
- **A person** lists their follow-ups in your projects, project by project.

Click a row or a group to zoom in. Escape zooms out from a project or a
person, after it has cleared the bar or closed what is open. A trackpad
pinch also zooms. My projects only reads rows, never live. A project reads
its waiting follow-ups live once, as its follow-ups list does. A person reads
at most 20 of theirs live. Home does not remember how far it was zoomed: every
start, the sidebar's Home row and another account open its top.

**Needs you** shows only what waits on you, by what it asks of you: Approve,
Retry, Send, Update (with Review), then Checking. A kind with one row shows
that row; with two or more, one line gives its verb and count, the newest
row's name, "and N more" and how long ago the newest came, and opens that
kind's list: Home zoomed into it, its rows newest first. Back, Escape or the
sidebar's Home go back to Home's top, and so does the list by itself once its
last row is dealt with. Checking with two or more is one faint line that
opens nothing. Its count is the sidebar's Home badge, and with nothing waiting
it says "Nothing needs you". Each row is one of:

- **Approve**: a meeting waiting for your decision. Its card shows what was
  decided, numbered (a decision still proposed or unresolved says so), and
  what is to be done, with a due date when the meeting set one (the day in the
  meeting's own time zone, in the words its follow-up says it) and an owner
  you can retype where ECHO proposed one; the reasons given open on demand,
  and **See the notes** in the card's head opens what was said in the
  meeting behind every item, each quote once, with who said it and when above
  the words. Under each decision and action sit, as on Capture (ADR-0049), a
  place button and the **Only me** lock beside it, then who can read it in
  words. The place menu holds places only: one or more of your projects, No
  project, or Don't keep. It starts on the projects the meeting suggests that
  you are still in, and on No project when there are none. The lock files the
  item in its projects for you alone and stays pressed while projects stay
  ticked; with no project it stays on, for there is no one to share it with;
  not kept, it is gone. A meeting names at most 20 projects in all; there, a
  place menu offers only the projects it already names ("Up to 20
  projects."). On the right sit **All items** (one place for every kept item,
  "Mixed" when their places differ, where a project only some have is
  part-ticked and a tick adds or removes that project on every kept item, each
  keeping its others and its own lock; a project ticked from No project is
  shared, as on one item's place; its lock is pressed when you alone read
  every kept item, reads "1 of 3" when you alone read only some, and turns
  every item filed in a project at once), a line saying where Approve sends
  them, one count per destination
  ("2 to Thermostat redesign · 1 to Thermostat redesign, only me · 1 not
  kept"), **Approve** (off while nothing
  is kept) and **Reject**, and who was in the meeting. No transcript is ever
  shared (ADR-0046), so the card has no transcript choice. The card reads each
  item, quote and reason as
  its own field of the review the Authority sends, so the meeting's own words
  never read as another item.
- **Checking**: a meeting you approved, while its records publish (one per
  destination) and their impact checks run. It has no action and is not
  counted.
- **Check failed** (verb **Retry**): "Approved · the check did not finish",
  when any destination's check failed. It opens the decision, where each
  destination has its own check: a failed one gives the reason and **Try
  again**; a finished one shows that destination's follow-ups in one line
  ("Follow-ups · 4 not sent"), the whole line opening their list. Below them,
  every item shows where it went.
- **Send**: a meeting you approved has follow-ups not sent yet ("Launch the
  pilot next week — 4 follow-ups to send"). It opens that meeting's
  follow-ups.
- **Update**: a follow-up that waits on you as its owner: sent to you, or left
  to you because the people ahead of you have left. **Review**: one someone
  else owns that ECHO saw change since you sent it, and that still doesn't
  match. Each row has up to three lines: the title ("ECHO-12 · Pilot launch";
  a meeting's action is its own words), for a document what it says now and
  what the meeting needs ("Due Oct 30 → decision needs: launch next week"),
  and, muted, what it is, its meeting and whose it is ("Jira ticket · Pilot
  planning meeting, approved Oct 6 · Mina's to update"). The whole row opens
  the follow-up's page; nothing on Home closes an item.

Home shows each part as soon as it is read, so quick rows never wait for slow
ones: the tools are read beside everything else (only the meeting reviews wait
on them), and what waits on you is read first from ECHO's own fields alone,
which shows its rows at once, and then, only while Home itself shows (not
under a follow-ups list or page), with each document opened live in its tool;
back on Home after a change, only the rows new to it are read live. Until a
row's live read answers, a document's title says what it is and its meeting,
faintly ("Jira ticket · Pilot planning"); then its title and what it says now
fill in. A live read that fails shows no error: those rows say "A Jira ticket
ECHO couldn't read just now".

A follow-up is an action the approved meeting decided (a **Meeting action**)
or an existing document its impact check found the meeting affects. Each has
one status: **Not sent**, **Open**, **Done** or **Dismissed**, and every count
is by status ("1 open · 4 not sent · 2 done", whatever ECHO's last check
found). "Open" is one status only: a total of not sent and open together is
"4 follow-ups".

A **follow-ups list** is a meeting's (from its Send row, its line in the
reader, its decision page, or a follow-up's page), a project's (from the line
above its feed), or **Follow-ups**: everything you sent, own or last handed
on, in every status, from the sidebar. When that list is already open
under what shows, its links go back to it, ticks and place kept, instead of
opening it again. Rows are grouped Not sent, Open, Done and Dismissed, each
group counted over the whole list, the meeting's actions first; each row
shows its title, one faint line (what it is, its meeting when the list spans
meetings, "matches now" when ECHO's last check found it so) and its owner.
Current work (Not sent and Open) shows first, a page at a time with its own
**More**, so it is never behind closed rows; Done and Dismissed show once it
is read to its end, each with a **More** of its own. A meeting's list opens
with every group open and reads them all together; Follow-ups and a project's
list start Done and Dismissed closed ("Done · 12"), and a group's rows are
read only once it opens. Each page shows at once from ECHO's own fields, and
then that page is read live, its documents faintly named ("Jira ticket ·
Pilot planning") until the read answers; live reads wait while another app is
in front. A read of rows that fails says so, and **Try again** repeats that
read; a live read that fails only leaves its rows saying ECHO couldn't read
them just now. A meeting's list says when it was approved:
"Approved Oct 6", a faint link to its decision page (the whole meeting, each
destination with its own check; over the list, so Back returns to it, and that
destination's follow-ups line goes back to the list) when you approved it. A
meeting sent to several destinations has a record, and so a list, for each.

Choose **Select all shown** to select the loaded follow-ups you can dismiss
under the current owner filter. You can also select individual rows or
choose **Clear selection**. A meeting list preselects drafts that are ready
to send. **Send N** counts only selected drafts ready to send. **Dismiss N**
also includes selected open tasks and drafts without owners.

ECHO stops the batch at the first failure and reports what changed.
**Reopen N** restores previously open tasks if ECHO confirmed the dismissal
and the owner and state still match. Dismissing a draft from Ask or a
recorded meeting is final. For a draft from an approved record, you can
open **Dismissed** and send it later.

Bulk changes to open tasks require a Person client and Authority that
support the selection check. ECHO sends the selected state, owner, and
their timestamps with each change. If either has changed, refresh the list
and select the tasks again.
After a change, the Home badge and affected project and person views
refresh without switching pages.

The owner chip changes the owner at once, before or after sending, from a people picker
that offers you first ("You"); a dashed **Pick owner** means ECHO found no one
(faint words when you may not pick). The list stays where it is: after a
change to one row, that row and the list's counts are read again from ECHO's
own fields only, and the row moves to its group in place; after **Send N** or
**Dismiss N**, the list's rows are. Each row keeps what it last said, so a
change opens nothing in its tool, and a foot that stays at the bottom while
anything is ticked or said says what happened ("Sent to Mina", "Owner
changed to Rafael", "Sent 2 · 1 not sent, try again"), taking the focus when
the button that had it went; a picker that closes hands the focus back to its
owner chip. A send whose reply was lost is settled by that read: one that
went says so, one that did not replays the same send on Send again. A
meeting's or a project's list has a faint **Check now** while something is
open: it re-checks their open items, shows "Checking…" until the check ends
and reads the list again ("Check failed · Try again" when it fails); any
other read of the list clears what it said.

A row opens the **follow-up's page**: its title and status, what it is and
the meeting it came from ("Meeting action · from Pilot planning, Oct 6",
which opens or goes back to that meeting's list; "Sent by Mina" when you
cannot read the meeting), for a document why it is here (what it says now,
with the tool's status, due date and assignee in one faint line, beside what
the meeting decided, and **Open in Jira** when ECHO opened it for you), its
history (found; sent to its owner or dismissed at Send; its owner set; done,
dismissed, reopened, or sent later for one Send dismissed; and by whom),
ECHO's last check in one faint line, its owner, and one next step: **Send to
Mina** (or **Keep it myself**) and **Dismiss** while it is not sent, **Mark
done** and **Dismiss** while it is open, **Reopen** once closed (**Send to
Mina** for one Send dismissed and nothing reopened since). The page shows
its row at once (the row it was opened from, with what that list or Home read
live of it, or the row the change check read for a notification), then reads it
again from ECHO's own fields, and live only while nothing says yet what it
says now (never a meeting's action). After a change the page stays and says
what happened ("Done · Undo"), showing what the Authority answered at once,
then the item read again from ECHO's own fields only, keeping what it says
now; a change whose reply was lost is settled by that read. Giving an item away so you no longer see it says so,
with Back. A page whose read fails offers **Try again**, including when its row
already shows and a temporary outage prevented reading its details. Back returns to where it was opened, read again when something
changed, at the same place, with the row it was opened from in focus; Ask
and another app in front keep that place too. The window's title names the
list (Follow-ups, the meeting or the project) or the item shown.

While you are signed in, ECHO asks the Authority what moved in your own
view (the change check, ADR-0036): one fingerprint each for your projects,
the follow-ups you are involved in, and the meetings waiting for your review,
never any content. It checks at sign-in (which only learns), at the pace the
Authority sets (a minute today, 15 s to an hour, up to five minutes apart
after failures), whenever you come back (the window on screen and in front
again: from another app, the tray or the shortcut, minimized, or covered by
other windows), when you open a page (at most once in 10 s), and when the
machine wakes. At sign-in every page of your projects is read, which fills
the sidebar and is what the first check learns from. Projects moved: every
page is read again, so a project you were added to is told however far past
the sidebar's pages it sorts; the sidebar shows as many pages of that read as
it showed, the open project's header follows its row, and a project you can
no longer open goes Home, saying so. Follow-ups moved: every page of the open
follow-ups you sent, own or last handed on, and of those closed since the
newest change seen, is read again side by side, rows only; each open one is
compared with the last read, one that left them is settled by the closed
read or else read by its id, and one sent and closed between two checks is
told. Then whatever shows of them (Home, Follow-ups, an item page, a
project's or a meeting's line) is read again quietly. Reviews moved: Home
and the decision page. Coming back reads the page on screen again once, with
what its check found moved (and the sidebar, when its last read failed or
the check could not say whether projects moved), keeping what it shows. While the window is hidden, minimized or covered, or
another app is in front, checks go on, and what shows is read once it can be
seen.

What someone else did to a follow-up you are involved in (handed to you, done,
not relevant, reopened, or handed on, for one you sent or last handed on) and
being added to a project come as one system notification per check ("Mina
handed you Pricing page", "3 follow-ups changed", "You were added to
Comet"). Your own changes from any device, checks, meetings and reviews,
removals and role changes never notify, and neither does an item whose page
is open while you look at it (its page is read again instead). Clicking a
notification brings the window forward and opens that item's page, a list of
exactly the follow-ups a summary counted (at most 100, each read again by its
id, one you can no longer read left out), or the project; only what this
account was told of opens, and a sheet or Capture that is up stays.
desktop.log records `lifecycle conceal|resume|shown|wake` and `changes moved
<areas>` (by area name only).

The sidebar's **Follow-ups** row counts, in grey, the items you sent that wait
on others (nothing at none), and that list says faintly at its end when ECHO
last checked ("ECHO checked 2 h ago"). **Only me**, under it, lists everything
only you can read. An approved meeting and a project each show a follow-ups
line counted by status ("Follow-ups · 1
open · 4 not sent"), which opens that list and keeps what it last said while
it is read again; a meeting's row in a project's feed says how many of its
follow-ups are not closed ("4 follow-ups"). Projects and archived projects
live in the sidebar.

A project's **Tools** (in its title bar, the line above its feed, or the
project menu) is one sheet for every tool a project can read: a Jira project
key and up to 20 Confluence spaces. Each row shows your own connection; a tool
you have not connected has **Connect** in its row, which waits on the browser
and then shows the pick, without leaving the sheet. A project lead's **Save**
writes every changed setting and closes the sheet; a member sees what the
project reads and can connect their own account. Project Ask uses the saved
settings for live reads and citations, under each asker's own connection; a
project with none includes no Jira or Confluence evidence. The settings retain
only project coordinates.

**Create** in New project opens the project at once. The people picked are
added and the files saved behind it, with a toast saying how far it got; the
sheet comes back only for one whose outcome needs you (Try again, Check status,
Skip…), and otherwise closes by itself. Toasts that confirm something go after
a few seconds; warnings stay until the next page.

Tools → Granola turns on automatic import (your meetings or one folder) and adds
single meetings; both stay private until you approve their items. Home and
decision content is covered while another app is in front, and is read again,
unfinished checks included, when ECHO returns.

## Update a document from a note

The [private document pilot](../../docs/decisions/ADR-0060-private-document-reviews.md)
is off by default. Use a fresh V19 Authority instance and set
`ECHO_DOCUMENT_REVIEWS=1` in both Authority and desktop. For a local
Authority, export it before `npm run authority:local`. On staging, the
Authority enables reviews for both the connector rehearsal and the four
synthetic meetings. Keep older databases on their matching release.

Start by opening a note in **Only me**, then choose **Update document**.
The note's audience determines whether you can start a review. A project note stays shared with its
members. A private note stays eligible even when you file it in a project.

### Change the original file in a connected folder

Use a local ADMS installation that supports ECHO note review. Connect and
map the folder in ADMS first. Check your model and data permissions before
mapping. The pilot's standard mapping sends the folder tree, Markdown
contents, and CSV samples to Claude, even if drafting uses a local model.
The default draft model is also hosted. Run ADMS on the same computer as ECHO.
Set `ADMS_ECHO_CLI` for ADMS to the installed `echo-brain` executable if
it is missing from your path. Sign in to the same ECHO account in both
clients. ADMS listens on `127.0.0.1:8847` by default. If you change the
port, set `DRIFT_PORT` to the same port for both desktop apps.

1. Choose **Connected folder**. ECHO opens the ADMS review in your browser.
   If ADMS is unavailable, start it and try again.
2. Choose the folder. Check the model shown in ADMS before selecting
   **Prepare draft**. That model receives the note and relevant file
   contents.
3. Review the file paths and changes. Choose **Approve and save** to edit
   the original files in place. If a file changed during review, check
   the new contents and prepare a fresh draft.

The browser link carries a note reference and an account fingerprint in
its fragment. ADMS reads the note through the signed-in client. ECHO
does not upload the connected file or sync it with an earlier upload.
Keep the review tab open until you verify the save. ADMS offers **Undo
this save** for a single verified file while the saved contents still match.

### Change an existing ECHO upload

1. Choose **ECHO upload**. Select a private Markdown file that you have
   not filed in a project. For identical names, match the last
   eight characters of the file ID to those in the document reader.
   Choose **Load more files** to see older uploads.
2. Choose **Prepare draft** to send the note and the full file to ECHO's
   hosted model.
3. Review the proposed changes. Choose **Edit change** to correct them or
   **Discard draft** to leave the file unchanged.
4. Choose **Approve & save** to update the private copy in ECHO. The original
   file on your computer stays unchanged. If confirmation fails, choose
   **Check save** to see the saved version or recover the draft.

Unfinished drafts and unconfirmed saves or restores appear in **Needs you**
on Home so you can resume or verify them, including after restarting ECHO.

Reopen the review from the note to read the verified text. To work on
an original file while keeping this receipt, choose **Done**, then
**Update document** and **Connected folder**. **Undo** restores
the previous contents as a new version while your saved version is current
and unfiled. Filing it in a project keeps the receipt and disables **Undo**.
Choose **Start another update** to use the same note again. That ends
**Undo** for the earlier save.

## Transcribe a meeting on Mac

On an Apple silicon Mac running macOS 26 or later, a small ECHO sidebar appears at the upper-right of your screen when a supported call app or browser uses the microphone. It names the app. Choose **Start meeting** to transcribe, or dismiss it. For an ad hoc meeting, choose **Start meeting…** in the ECHO menu bar. Let participants know before starting. Allow microphone and Screen & System Audio Recording access when macOS asks. First use may download Apple's speech model for the Mac's current language.

During transcription the sidebar shows elapsed time and **End meeting**. Collapse it to a small timer and click the timer to reopen the controls. If the call app releases its mic for two consecutive checks, ECHO brings the end control forward. Choose **End meeting** to save a private summary in **Only me**. Closing the sidebar during summarization is fine. You can reopen the meeting from **Only me** to read its summary. Putting the Mac to sleep also ends capture. ECHO keeps finalized text on the Mac until the Authority acknowledges it. Retry a failed submission from the sidebar or menu bar. Remote voices share the label **Call audio**. Headphones keep the two inputs distinct. Meeting capture builds with the macOS 26 SDK or newer.

Choose **Draft tasks** in the summary sidebar or the saved meeting. Review the suggested cards, edit the task, owner, optional due date or note, and choose **Send** for each one you want. A card's line holds the task and, when more was said about it, one sentence of that context. Sending a card shares only the card: its line, owner and due date. The summary and transcript stay yours. Only me shows how many drafts and sent tasks belong to the meeting, or **No tasks found** after an empty extraction. If ECHO couldn't draft tasks, nothing is recorded: choose **Draft tasks** again. Filing a meeting in a project keeps it private. Use **Share summary copy** to make its summary readable there. Open the saved meeting to read its recap and review follow-ups below it. Each card shows the task, any supporting context, its status, and its owner.

## Develop

Use the repository's pinned Node and npm versions. The app loads the Person
client built in this checkout, so build it at the root first. From the
repository root:

```sh
npm ci
node tools/build.mjs --person-client
cd product/echo-desktop
npm ci
npm start
```

`npm start` builds the app and runs it against the test fixture Authority in a
throwaway home and app-data directory, deleted on exit; it never reads or
writes your real ECHO session. `npm start -- <mode>` selects one of the
fixture's test modes in `test/fixtures/authority.ts`: `npm start -- ask-blocks`,
for one, answers every Ask with a THERM answer in all seven blocks of answer
layout v2 (ADR-0051).

`npm run typecheck` checks the app's TypeScript. `npm test` builds the app,
then runs the unit tests (`test/unit`, Vitest) and the Electron end-to-end
tests (`test/e2e`, Playwright). The root `npm run check` runs none of these.

## Build

Use the repository's pinned Node and npm versions. From the repository root:

```sh
npm ci
cd product/echo-desktop
npm ci
npm run package:linux
```

The Linux build host needs `binutils` (the `ar` command), `tar` and `xz-utils`;
install these through the system package manager before packaging. Running the
app or its tests also requires a graphical session and Electron's system libraries.

Packaging requires a clean committed checkout. It builds and embeds the same
provenance-bound Person-client tarball as macOS and compiles out test fixtures.
It never publishes a release. `npm run package` defaults to the build machine's
OS; `npm run package -- --mac` explicitly selects macOS arm64.

Only a release package updates itself: one built with `--release`,
`--artifact` and `--update-config` as the
[release guide](../../deploy/release/README.md#desktop-release-packages)
describes.

Linux outputs are in `dist-app/`:

- `ECHO-<version>-linux-amd64.deb`: Debian/Ubuntu installer with the Electron
  runtime, dependencies, desktop launcher, sandbox integration and the update
  helper. It depends on `python3` and `openssl` and recommends `pkexec`;
  without `/usr/bin/pkexec` the updater stays off. What runs as root, or
  grants root, must equal reviewed source in `linux/`: `postinst`, `postrm`,
  the AppArmor profile, the update helper and `deb-relationships.json`.
  `postinst` never makes `chrome-sandbox` setuid, so the system must allow
  unprivileged user namespaces; Ubuntu 24.04 does through the AppArmor
  profile. `scripts/check-deb.mjs PACKAGE.deb` checks a built deb against
  `HEAD`, including
  [the rest of the deb gate](../../docs/features/client-updates-v1.md#preparing-an-approved-feed),
  such as what may sit outside `/opt/ECHO`.
- `ECHO-<version>-linux-x64.tar.gz`: the app directory for manual distribution;
  the receiving system must supply Electron's system libraries and permit its
  sandbox. It updates itself only when placed as
  [the updater requires](../../docs/features/client-updates-v1.md#desktop-app).
  Prefer the deb on Ubuntu, where the installer supplies an AppArmor profile.
- `linux-unpacked/echo-desktop`: the executable used by the package smoke test.

The macOS output is a ZIP of `ECHO.app` in `dist-app/`.

Build Linux packages on Linux for a reproducible native test environment.
Building an archive on macOS does not validate Linux execution.

## Install and verify on Linux

On an x64 Debian/Ubuntu desktop, install the deb with the system package manager:

```sh
sudo apt install ./ECHO-0.1.0-linux-amd64.deb
echo-desktop
```

The package version stays `0.1.0` across releases, so every release's deb has
the same file name and version. When a seat already has ECHO installed, apt can
report "already the newest version" and leave the old app, including its
embedded Person client, in place. Once installed, a release package updates
itself (see [Updates](#updates)). When you install by hand over an existing
ECHO, the first time or after a failed update, first quit ECHO from its tray
(Quit ECHO) in every seat signed in on the machine, then use `--reinstall`.
The deb installs ECHO for the whole machine, so one reinstall covers every
seat on it:

```sh
sudo apt install --reinstall ./ECHO-0.1.0-linux-amd64.deb
```

Then prove the installed build rather than its version string: run
`npm run smoke -- /opt/ECHO/echo-desktop` (described below) from the release's
clean build checkout, or check that the tray menu's `Build <sha7>` (also on the
Account menu's version line, `ECHO 0.1.0-internal.1 · 038f099`) matches the
release's source SHA.

The application appears as **ECHO** in the desktop launcher. The executable is
`echo-desktop`, so it does not replace the system's `echo` command. The installed
desktop filename matches `desktopName` in `package.json`, which provides the
identity used by Wayland's shortcut portal.

From a build checkout on Linux, `npm run smoke` verifies the packaged executable's
release fuses, isolated startup, client identity, clean source commit, and refusal
of remote debugging. `npm run smoke -- /opt/ECHO/echo-desktop` checks the installed
deb. These checks use temporary app state and never sign in to an Authority.
For a headless Linux runner, prefix the smoke command with
`xvfb-run -a dbus-run-session --`.

## Install on macOS

Unzip the release's ZIP and move `ECHO.app` to `~/Applications`, the
Applications folder inside your home folder; create it if it is missing. That
folder is yours to write, so ECHO can replace itself there when it updates.
In a folder it cannot write, on another volume than its settings, or when macOS
runs it from a read-only copy (translocation), ECHO still checks. When it finds
a release it shows **Move ECHO to Applications to update** right away, instead
of updating. Check that the tray menu's `Build <sha7>` matches the release's
source SHA.

## Updates

A release package updates itself from the signed client feed
([ADR-0035](../../docs/decisions/ADR-0035-desktop-updates-from-the-signed-feed.md)).
It asks every ten minutes, but contacts the feed at most once an hour after its
last completed check, even across relaunches. Relaunching does not force a
check, so a new release can take up to about 70 minutes to show. It only tells
you; nothing installs until you choose to.

One row above your account in the sidebar shows where things stand:

| State | Row |
| --- | --- |
| A release is available, or newer files are already installed | **New version · Restart** |
| Downloading, verifying, waiting for the password | **Updating** with the busy dots |
| The install failed | **Couldn't update · Try again** |
| A release is available, but the macOS app is translocated, in a folder it cannot write, or on another volume | **Move ECHO to Applications to update** |
| The updater can't start, for example because this ECHO came from another update feed than the one it first used | **Updates are off** |

**Updates are off** can't be clicked, and ECHO keeps working on its current
version.

Select **New version · Restart** to install. ECHO won't install while it still
has unfinished work, just as it won't sign out then. It checks the update, quits
and reopens on the new version. On macOS it replaces its own `ECHO.app` without
asking for a password. On Linux the system asks for an administrator password;
a helper running as root then checks the update again before reinstalling the
package. If another person on the same Linux machine already updated ECHO, the
row also reads **New version · Restart**, and restarting uses the new version.
If you cancel the quit when ECHO asks about unfinished work, ECHO stays open.
When newer files were already installed, a later quit does not reopen it. When
ECHO had downloaded an update, the update gives up after two minutes and the
row shows **Couldn't update · Try again**.

An update fails safely:

- If you cancel the password prompt, ECHO keeps running the version you had.
- A failed background check shows nothing, and the current version keeps
  running.
- If the install fails, ECHO keeps or reopens the old version and shows
  **Couldn't update · Try again**. On Linux, a rare failure after the new files
  are unpacked reopens the new version instead.
- On macOS, a failed swap puts the previous app back. macOS App Management may
  block the swap; that keeps the old app too.
- ECHO refuses a feed older than the last one it verified, within the
  [limits ADR-0035 records](../../docs/decisions/ADR-0035-desktop-updates-from-the-signed-feed.md#consequences).
  Undoing an update takes a newer release.

After an update on macOS, you may have to grant ECHO's macOS privacy
permissions again, because each build has a new code identity.

If updating keeps failing, install the release by hand: on Linux with
`--reinstall` as in [Install and verify on Linux](#install-and-verify-on-linux),
and on macOS by quitting ECHO and replacing `~/Applications/ECHO.app` with the
release's app. A desktop installed before this change also needs this once,
with a release package, before it can update itself. Development runs
(`npm start`) and test builds never update.

## Compatibility evidence and remaining desktop checks

The `desktop-app` job in [`ci.yml`](../../.github/workflows/ci.yml) runs on
macOS 26 arm64 and Ubuntu 24.04 x64, when
[`tools/ci-select-jobs.mjs`](../../tools/ci-select-jobs.mjs) selects it; both
runs are then required. Each typechecks, runs the unit and Electron end-to-end
tests, packages, and smokes the packaged app. Linux also checks, installs and
reinstalls the deb under its AppArmor profile; macOS verifies the code
signature.

Xvfb exercises X11, not a complete GNOME/KDE desktop. Before claiming support
for a particular Wayland desktop, check portal consent, global capture shortcuts,
tray visibility, window focus, native file dialogs, drag-and-drop and browser
sign-in on that desktop. Reopen ECHO through the desktop launcher if its tray or
global shortcut is unavailable. Linux ARM64 is outside this package target.

CI cannot show a polkit password prompt or a real macOS app swap, so the
[desktop update check](../../deploy/client-updates/README.md#verify-the-desktop-update)
still needs native macOS arm64 and Ubuntu 24.04 x64 seats.
