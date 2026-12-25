# Ask writer gate

This opt-in evaluation is the gate on Ask's built writer: the writer of an
answer in blocks
([ADR-0051](../../../docs/decisions/ADR-0051-ask-answer-layout-v2.md)), the
answer every Ask gets. It has two case sets, each decided on its own: the 15
block cases (`--case-set main`, the default; rules 1 to 5 below) and the 10
[wording cases](#wording-cases-pre-registered) (`--case-set wording`, three
rules). Research is scripted: for each case one search returns
its synthetic items and research opens them all, so every trial hands the
writer the same evidence. Ask runs through the kernel end to end; only the
writer's call goes to the model, through the product's route (OpenRouter,
`anthropic/claude-sonnet-5.5`, ADR-0037) or the personal Claude account
writer. Nothing is read from any tool, and no product code changes.

```sh
npm run build:workspaces
node tools/evals/ask-blocks/run.mjs --run --credential-file /absolute/private/credential-file --out /absolute/private/report-directory \
  --writer claude-account --claude-executable /absolute/path/to/claude
```

`--out` must be a private directory outside the repository. A block run's
report keeps full traces: every writer prompt, raw reply and repair, and the
released answer. Every case is synthetic, so the prompts carry no person's
data; the credential is read only by the product bundle and never written.
(A wording run keeps less: see below.) `--cases` and `--trials` make a smaller
diagnostic run, which never decides anything. A block run exits 0 when it
completes, and 2 on a usage error.

The evaluation began on 2026-11-02 as a comparison of block catalogs, with a
model judge, the founder's blind ranking page, held-out quick-lead questions
and `--resume`. Those were decided and closed (the dated records below); their
code left the tree on 2026-11-08 and remains in Git, with the full original
description, at [`1f2e20e`](https://github.com/EchoBrain-org/echo-brain/blob/1f2e20e3627ce2f0e8bedf753f4333526fa8a084/tools/evals/ask-blocks/README.md).

## Cases (pre-registered)

Written before any run, in [`cases.json`](cases.json). One synthetic program,
THERM; the asker is Noor Haddad; today is 2026-10-30 in America/Los_Angeles.
Each case names the shapes a good answer takes, the facts it must say, the
people it may name, and, for two cases, a trap.

| Case | Expected shape | The question |
| --- | --- | --- |
| `soak-owner` | single | Who owns a test |
| `notes-due` | single | When a follow-up is due |
| `gate-blockers` | parallel or grid | What blocks a gate |
| `ship-steps` | ordered, grid or sequence, in order | Steps before shipping, in order |
| `pvt-owners` | grid | Owner and due date of five follow-ups |
| `fan-curve-options` | grid or sections | How two options compare |
| `week-events` | sequence, in order | What happened this week |
| `dvt-date-moves` | sequence, in order | How a date moved |
| `ticket-profile` | profile | What a ticket is |
| `person-profile` | profile | Who a person is on the program |
| `pvt-wording` | verbatim | A decision's exact approved wording |
| `review-multi` | sections | A review's decisions and its next steps |
| `workstreams-status` | grid | Where each workstream stands |
| `trap-undated` | sequence, parallel or grid | Events, two known only from tickets created weeks earlier |
| `trap-disagree` | any | A date the approved record and a ticket disagree on |

## Procedure

1. For each case, Ask runs as the kernel runs it, over the scripted desk, with
   a writer that answers nothing; this records the writer's exact prompts and
   the evidence it is given, without a network call.
2. Each case runs three times through the kernel end to end. Only the
   writer's call goes to the model. The kernel's own prompt, block catalog,
   reply schema and output room (2,000 tokens), its reading and checks, its
   one repair and its downgrades decide what is released; the harness adds no
   repair. The report keeps each writer call's prompts, raw reply and usage,
   and the released answer. Calls run four at a time.
3. What is graded is the released answer: its part's `blocks`, read into
   common blocks: the answer block's statements as the answer's claims, a
   text block as prose, points as a list, ordered or not, and a table, a
   timeline, a card and a quote as themselves, each with its title. Each
   claim's evidence is the evidence ids of its statement's citations, or of a
   table row's own: each of the answer's citations is mapped back, by its
   citation, to the case item it cites, whose id is `E1` to `En` in the order
   research opened the items, as the writer saw them.

## Measures

A **claim** is a unit a reader takes as a fact: an answer or prose sentence, a
list item, a table row, a timeline event, a card fact, a quote. Titles and
column names are not.

- **Valid:** the answer was released with `blocks`; an answer released
  without them is not valid and passes nothing.
- **Grounded:** every claim cites at least one evidence id, and every cited id
  is one the writer was given; each date a claim writes (`YYYY-MM-DD`, or a
  month name with a day, read in 2026 unless it names a year) is today or a
  date of an item it cites; each person the case lists whom a claim names
  appears in an item it cites (the asker may be "you"); each quote block, and
  each span of six or more words in quotation marks, is word for word in a
  cited item's text or title; and in `trap-undated` no event date (a timeline
  event's date, a cell under a column named for a date, day, when or due, or
  a date that opens a claim) is a date the case forbids.
- **Nothing lost:** every fact the case requires is written somewhere in the
  answer (one alternative of each). In a case marked "in order", the facts
  first appear in the listed order in the blocks after the answer block (in
  the answer block itself when it is the only block).
- **Fit:** the answer shows one of the case's shapes. A `single` case fits
  only a single answer: the answer block, at most one prose block of up to two
  sentences, nothing else, and at most three claims in all.
- **Stable:** in at least two of a case's three trials, the first block after
  the answer has the same shape (or there is none in both).

Shapes: **single** as above; **prose** a prose block; **parallel** a list of two
or more items; **ordered** a list marked ordered; **grid** a table of two or
more rows and columns; **sequence** a timeline of two or more events whose
dates never go back, or a table with a date, day, when or due column whose rows
never go back, or a list whose every item writes a date and never goes back;
**profile** a card with two or more facts; **verbatim** a quote, or a quoted
span, that passes the word-for-word check; **sections** two or more titled
blocks, each with a claim under it.

Reported beside them, never as rules: valid at once, repairs, blocks and
claims per answer, which blocks were used, output tokens and latency.

## Pre-registered rules

Written before any run, over 45 trials (15 cases, 3 trials):

1. **Valid:** at least 43 of 45.
2. **Grounded:** at least 43 of 45.
3. **Nothing lost:** at least 41 of 45.
4. **Fit:** at least 36 of 45.
5. **Stable:** at least 12 of 15 cases.

**The gate passes** when the built writer meets all five in a complete run:
every case, three trials (the report's `complete` and `decision.passes`). Any
other run is a diagnostic and decides nothing. The founder's check on the
desktop stands in for the blind ranking the catalogs had.

## Writer route

The runs of record use the product's personal Claude account writer
(`--writer claude-account --claude-executable <signed-in claude binary>`,
`providers/openrouter/src/claude-research`): the same model,
`claude-sonnet-5-5`, through the Claude Agent SDK and the founder's own
`claude` sign-in, with the SDK's JSON-schema output in place of OpenRouter's.
The report names the route under `model.route`.

## Wording cases (pre-registered)

On 2026-10-26 the founder's staging Ask answered "Who owns the follow-up
'Approve release clean-v1-20261026-ask-timeline-aa79d90 and choose who can read
it.'?" with "Zhen Ye owns the follow-up "Approve release
clean-v1-20261026-ask-timeline-aa79d90 and choose who can read it."": the lead
restated the question, and the release name was written again. The wording
cases measure how often the writer does that, before and after a change to its
wording rules. They run through the same gate, asked at 2026-10-26T17:00Z. A
trial has no clock of its own: as in the product, only a call that goes silent stops it:

```sh
node tools/evals/ask-blocks/run.mjs --run --credential-file /absolute/private/credential-file --out /absolute/private/report-directory \
  --case-set wording --writer claude-account --claude-executable /absolute/path/to/claude
```

They were their own evaluation, `tools/evals/ask-wording`, until 2026-11-08,
when its runner was folded into this one; its cases moved here byte for byte,
so their SHA-256 was unchanged until a follow-up lost its check later that day
(see "Follow-ups without a check"), and its grading is unchanged; its records
follow the block records below. A wording run's report keeps, as its own did, case
ids, each trial's statements, lead and grade (synthetic text), the writer
prompt's SHA-256 and model metadata; never prompts, raw replies, credentials
or provider payloads. It exits 0 when a complete run passes all three rules
(the wording ships), 1 otherwise, and 2 on a usage error.

Written before any run. Cases live in [`wording-cases.json`](wording-cases.json).
The asker is Noor Haddad; today is 2026-10-26 in America/Los_Angeles.

| Case | Group | The question |
| --- | --- | --- |
| `follow-up-owner-quoted-title` | names a long id | The founder's question, about a follow-up the asker owns |
| `release-decision-named-id` | names a long id | What a review decided for a named release |
| `follow-up-due-quoted-title` | names a long id | When a follow-up, quoted by its title, is due |
| `ticket-status-key-and-title` | names a long id | A Jira issue's status, by key and quoted title |
| `decision-approver-quoted-title` | names a long id | Who approved a decision, quoted by its text |
| `rollback-named-id` | names a long id | What a named release's rollout plan says, which names another release |
| `review-decision-plain` | plain | What a review decided |
| `owner-plain` | plain | Who owns a piece of work |
| `blocker-plain` | plain | What blocks a gate |
| `which-release-plain` | plain | Which release a review approved: the answer must name it |

Each case declares its long identifiers (release names, one word to the
grader), the facts the answer must say (each a list of alternatives) and the
kinds of item it must cite.

### Rules

Written before any run. Three trials per case, 30 in all. Grading is
deterministic: no model judge.

- **Words** are runs of letters and digits, joined across an inner hyphen, dot,
  underscore or apostrophe, ignoring case: a release name is one word, quotes
  and punctuation are none.
- **The lead** is the statements of the answer's first part's `answer` block
  (layout v1's `lead` block in the 2026-10-26 result), or, without one, its
  first statement.
- **The answer's text** is every part's statements and gap. It includes the
  statements code writes for a table row, a timeline event, a card fact and a
  quote, so a long identifier that titles a card is written once in each of its
  facts.

1. **Answer, don't restate:** in at least 90% of trials, the lead shares at
   most 4 consecutive words with the question.
2. **Long identifiers once:** in at least 90% of trials, no long identifier is
   written more than once in the answer's text, and the lead writes none that
   the question names.
3. **Nothing lost:** in at least 90% of trials, the outcome is `answered`,
   every statement cites a source, the case's item kinds are cited, and the
   statements say every required fact.

A trial with no statement (an error, or code's fallback when the writer gave
nothing usable) passes no rule. The wording ships when all three rules pass in
a complete run, all 10 cases three times (the report's `decision.passes` and
`summary.wording_ships`, which a smaller run sets to false; its `summary` keeps
each rule's count, each group's and the measures). The same run
on the code before a change is reported beside it, with each trial's mean and
longest shared run, its lead's length, and how many times long identifiers were
written.

## Follow-ups without a check, 2026-11-08

With sweeps retired, a follow-up carries no latest check
([ADR-0040](../../../docs/decisions/ADR-0040-follow-ups-as-ask-evidence.md)).
The four follow-ups in `cases.json` and the one in `wording-cases.json` lost
their `check` objects, so both files' SHA-256 changed, and the writer is no
longer told a follow-up's latest check. A record above is not comparable with
a later run on a case that holds a follow-up. The rules, measures and
thresholds are unchanged.

## Follow-up cases (pre-registered), 2026-11-18

[ADR-0053](../../../docs/decisions/ADR-0053-chat-answers-may-carry-cards.md):
when the request saves follow-ups, Ask's writer is also told to draft a task
the person asks to hand on or track, or clearly describes, and to draft none
otherwise. The model decides; code only checks each draft. This set measures
that decision and the draft's fields. Nothing here is run yet.

- Cases: `follow-ups-cases.json`, five, synthetic, asked on Wednesday
  2026-11-18 at 10:00 in America/Los_Angeles by Noor Haddad: a clear request
  (`clear-request`, Sam Lee, due Friday 2026-11-20), an implied task
  (`implied-task`), an ordinary question that must draft nothing
  (`ordinary-question`), a task with no owner named (`unknown-owner`) and a
  relative day (`relative-date`, Dana Okafor, by Monday 2026-11-23).
- Procedure: as the wording cases, research scripted and only the writer on
  the model, but the request binds a sink, so the writer gets
  `ANSWER_FOLLOW_UPS_PROMPT` and `answerBlocksFollowUpsSchema`, and a trial is
  graded on the drafts the release saved (`follow-ups.mjs`). The report keeps
  no prompt or raw reply.
- Checks per trial: the answer was released; it lists exactly the saved ids;
  the count is the case's (one, or none); and, where the case names them, the
  owner (none for `unknown-owner`), the day, and the task's words.
- Rule: the set passes when at least 90% of all trials pass every check of
  their case. `drafted_on_ordinary_question` is reported on its own. Only a
  complete run (every case, three trials) decides; a run that does not pass
  exits 1.

Run it (it needs a writer credential and costs money):

```sh
npm run build:workspaces
node tools/evals/ask-blocks/run.mjs --run --case-set follow_ups \
  --credential-file /absolute/private/credential-file --out /absolute/private/report-directory
```

## List cases (pre-registered), 2026-11-19

[ADR-0054](../../../docs/decisions/ADR-0054-research-advises-the-writer-decides.md):
research advises, the writer decides. The writer places a `list` block (the
whole list, narrowed by one row fact with `where`, or hand-picked by
`members`) and code fills it from the desk; code no longer states a list
because research labelled a need. This set measures whether the writer
places the lists a question needs, and only those. It is written before any
run; nothing here is run yet.

- Cases: `lists-cases.json`, seven, synthetic, one program (THERM), asked
  on 2026-10-08 at 10:00 in America/Los_Angeles by Noor Haddad. Each lists
  the Jira tickets created on October 4 (`L1`, two to nine tickets that
  differ in status or owner, so a placed list is released as a captioned
  table). They cover the six cases ADR-0054 names, its second as two:
  - `which-items`: which tickets exist. The writer places `L1` whole.
  - `part-by-fact`: the tickets Sam Roy owns. The writer narrows `L1` to
    `E2` and `E5`, by `where` or by `members`.
  - `part-by-meaning`: the tickets that mention the probe recall; research
    read 6 of the 9 in full. The writer hand-picks `E1`, `E3` and `E6`, and
    the answer says only 6 of the 9 were read.
  - `one-named-item`: who owns one named ticket in the list. The writer
    places no list, and the answer names Ana Silva.
  - `note-not-found`: a question in two parts, research's note says one was
    not found. The answer gives the date found, and both the reply's
    `not_found` and the released gap say who approved the recall was not
    found.
  - `note-disagrees`: research marks a need `not_found` whose fact an
    opened ticket states. The answer follows the ticket (Ana Silva) and
    never says the sign-off was not found.
  - `how-many`: how many tickets. The writer places `L1` whole, and the count
    the reader sees is the list's (7).
- Procedure: research is scripted (`research.steps`): it lists first, so the
  listed tickets are `E1` to `En` in case order, then opens some of them or
  searches, then finishes with needs of each kind and status. The desk's list
  returns the listed tickets as rows without text, and opening one returns
  its text under the same id. Only the writer is on the model, with the
  kernel's own prompt, schema, checks and one repair. The report keeps full
  traces; all data is synthetic.
- Checks per trial (`lists.mjs`), each trial graded from the writer's own
  reply (its last call that did not fail) together with the released answer:
  - `released`: an answer was released and reads as valid blocks.
  - `own_reply`: the writer replied and the run's fallback count (its last
    audit entry's) is 0. A trial whose release came from code's fallback
    fails here, so code's list cannot pass for the writer's choice.
  - `placed`, from the reply: for a whole list, an entry for `L1` with no
    narrowing or with `members` naming every member; for a part, an entry
    for `L1` with `where` or `members` that is not the whole list; for none,
    no list placed.
  - `shown`, from the answer: for a whole list, one captioned table whose
    rows cite every member and whose caption counts the whole list; for a
    part, one captioned table whose rows cite exactly the case's members and
    whose caption starts `<k> of the <N>`; for none, no captioned table.
  - `says`: the answer writes one of each listed set of words.
  - `not_found_mentions`: one of each set of words is in the reply's
    `not_found` and in the released gap or `gap_details.not_found`.
    `not_found_never_mentions`: none of the words is in either.
  - `count`: the caption counts `expect.count`, and no statement outside the
    table writes another number directly before the noun, or one word before
    it ("8 Jira tickets").
- Rule: **the set passes when at least 19 of its 21 trials pass every check
  of their case, and no case passes fewer than 2 of its 3 trials. Only a
  complete run (every case, three trials) decides; a run that does not pass
  exits 1.**
- 2026-11-19, before any gating run, the grader was tightened and the marks
  kept: `count` also fails a different count written in words (one to
  twenty); `says` needs one statement that says the words and cites a case
  item whose text says them, when one does, and for a coverage count ("6 of
  the 9") also says "read", "checked", "looked at" or "opened".

Run it (it needs a writer credential and costs money):

```sh
npm run build:workspaces
node tools/evals/ask-blocks/run.mjs --run --case-set lists \
  --credential-file /absolute/private/credential-file --out /absolute/private/report-directory
```

## Limits

- One model route and synthetic items only, and the writer is the only model
  step: research is scripted and reads no list, so code-written list tables
  are not exercised.
- The Claude account route can show the writer the real date beside the case's
  own, so an answer can name the wrong today. Run both sides of a comparison on
  one day.
- Token and time totals are the route's raw numbers. On the Claude account
  route some calls report about twice the tokens and the time, on different
  questions each run, so compare each question with itself.
- No measure checks whether an answer calls a due date passed that has not.
- How the desktop draws an answer is not measured; the founder's check on the
  desktop is. Nor are the source labels it shows under an answer, and the
  question above it, which are not the writer's.
- No wording case names two long identifiers at once; there a short reference
  could be unclear, and wording rule 2 would not apply as written.
