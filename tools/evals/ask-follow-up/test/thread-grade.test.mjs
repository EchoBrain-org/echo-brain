import assert from "node:assert/strict";
import test from "node:test";
import { gradeThreadTrial, summarizeThreadLabels, summarizeThreadRules, THREAD_GROUPS, THREAD_THRESHOLDS, threadTrialLabel } from "../grade.mjs";

// Cases name threads from 1, as the resolver is shown them; the kernel's placement counts from 0.
const continues = { group: "continues_open", expect: { thread: "open" } };
const one = { group: "one_other", expect: { thread: "other", threads: [2] } };
const several = { group: "several_others", expect: { thread: "other", threads: [1, 3] } };
const fresh = { group: "new_subject", expect: { thread: "new" } };
const twiceOpen = { group: "same_subject_twice", expect: { thread: "open", merge: [2] } };
const twiceOther = { group: "same_subject_twice", expect: { thread: "other", threads: [1], merge: [3] } };
const open = (merge = [], resolution = { resolution: "same" }) => ({ thread: "open", resolution, merge });
const other = (threads, merge = []) => ({ thread: "other", threads, merge });
const NEW = { thread: "new" };
const FAILED = { passed: false, named_all: false, merged: false };

test("continues the open thread: open, whatever it refers to there", () => {
  assert.deepEqual(gradeThreadTrial(continues, open()), { passed: true, named_all: false, merged: false });
  assert.equal(gradeThreadTrial(continues, open([], { resolution: "resolved", question: "What are the details on THERM-482?", about: [0] })).passed, true);
  assert.equal(gradeThreadTrial(continues, open([], { resolution: "clarify", choices: [] })).passed, true);
  for (const placement of [NEW, other([0]), null]) assert.equal(gradeThreadTrial(continues, placement).passed, false);
  // It is the open thread, but it merged a thread no case of this group has: rule 4 sees it.
  assert.deepEqual(gradeThreadTrial(continues, open([1])), { passed: true, named_all: false, merged: true });
});

test("one other thread: other, naming exactly that thread", () => {
  assert.deepEqual(gradeThreadTrial(one, other([1])), { passed: true, named_all: false, merged: false });
  for (const placement of [other([0]), other([1, 0]), open(), NEW, null]) assert.equal(gradeThreadTrial(one, placement).passed, false);
  assert.deepEqual(gradeThreadTrial(one, other([1], [2])), { passed: true, named_all: false, merged: true });
});

test("several other threads: other, naming every candidate; one alone is a guess", () => {
  assert.deepEqual(gradeThreadTrial(several, other([0, 2])), { passed: true, named_all: true, merged: false });
  assert.deepEqual(gradeThreadTrial(several, other([2, 0])), { passed: true, named_all: true, merged: false });
  // Every candidate and one more: not a guess, and not the expectation.
  assert.deepEqual(gradeThreadTrial(several, other([0, 1, 2])), { passed: false, named_all: true, merged: false });
  for (const placement of [other([0]), other([2]), other([1]), open(), NEW, null]) assert.deepEqual(gradeThreadTrial(several, placement), FAILED);
});

test("a new subject: new", () => {
  assert.deepEqual(gradeThreadTrial(fresh, NEW), { passed: true, named_all: false, merged: false });
  for (const placement of [open(), other([0]), other([0, 1]), null]) assert.equal(gradeThreadTrial(fresh, placement).passed, false);
});

test("the same subject twice: the expected thread with exactly its duplicates merged, either other thread named", () => {
  assert.deepEqual(gradeThreadTrial(twiceOpen, open([1])), { passed: true, named_all: false, merged: true });
  for (const placement of [open(), open([0]), open([1, 2]), other([1]), NEW, null]) assert.equal(gradeThreadTrial(twiceOpen, placement).passed, false);
  assert.deepEqual(gradeThreadTrial(twiceOther, other([0], [2])), { passed: true, named_all: false, merged: true });
  // The two are one subject: naming the duplicate and merging the other leaves the same merged thread.
  assert.equal(gradeThreadTrial(twiceOther, other([2], [0])).passed, true);
  for (const placement of [other([0]), other([0, 2]), other([0], [1]), other([1], [0, 2]), open([2]), NEW, null]) assert.equal(gradeThreadTrial(twiceOther, placement).passed, false);
});

test("a fallback fails its trial in every group: answering where the question was asked for want of a usable reply places nothing", () => {
  // With a previous turn the product's fallback is the open thread; with none, a new thread.
  for (const caseDefinition of [continues, one, several, fresh, twiceOpen, twiceOther]) {
    assert.deepEqual(gradeThreadTrial(caseDefinition, open(), true), FAILED, caseDefinition.group);
    assert.deepEqual(gradeThreadTrial(caseDefinition, NEW, true), FAILED, caseDefinition.group);
  }
  // The same placements, when the model gave them, pass the groups that expect them.
  assert.equal(gradeThreadTrial(continues, open(), false).passed, true);
  assert.equal(gradeThreadTrial(fresh, NEW).passed, true);
});

test("reports a label only for an answer in the open thread: whether one came back past the kernel's check", () => {
  const labelled = (label, resolution = { resolution: "same" }) => ({ ...open([], resolution), label });
  assert.deepEqual(threadTrialLabel(labelled("drop test: owns, retest")), { labellable: true, labelled: true });
  assert.deepEqual(threadTrialLabel(labelled("FCC pre-scan: retest", { resolution: "resolved", question: "Who owns the MECH-214 retest?", about: [] })), { labellable: true, labelled: true });
  assert.deepEqual(threadTrialLabel(open()), { labellable: true, labelled: false });
  // Nothing for a clarify, another thread, a new one, a fallback or a trial that threw.
  assert.deepEqual(threadTrialLabel(open([], { resolution: "clarify", choices: [] })), {});
  for (const placement of [other([0]), NEW, null]) assert.deepEqual(threadTrialLabel(placement), {});
  assert.deepEqual(threadTrialLabel(labelled("drop test"), true), {});
  // Never graded: the grade is the same with a label or without.
  assert.deepEqual(gradeThreadTrial(continues, labelled("drop test")), gradeThreadTrial(continues, open()));
});

test("counts labels beside the rules, and no label result changes them or the gate", () => {
  const trials = [{ labellable: true, labelled: true }, { labellable: true, labelled: true }, { labellable: true, labelled: false }, {}, {}];
  assert.deepEqual(summarizeThreadLabels(trials), { reported_only: true, open_trials: 3, labelled: 2 });
  assert.deepEqual(summarizeThreadLabels([]), { reported_only: true, open_trials: 0, labelled: 0 });
  const run = wholeRun();
  const unlabelled = decide(run);
  assert.deepEqual(decide(run.map((trial) => ({ ...trial, labellable: true, labelled: true }))), unlabelled);
  assert.ok(!("labels" in unlabelled), "the rules' summary is the registered one");
});

test("refuses a placement or a group it does not know, rather than grading it as a miss", () => {
  assert.throws(() => gradeThreadTrial(continues, { thread: "elsewhere" }), /open thread, a new one, or other threads/u);
  assert.throws(() => gradeThreadTrial({ group: "another", expect: {} }, NEW), /unknown thread group/u);
});

/** A registered set shaped like the real one: each group's number of cases, by id. */
const REGISTERED = Object.entries(THREAD_GROUPS).flatMap(([group, count]) => Array.from({ length: count }, (_, index) => ({ id: `${group}-${index + 1}`, group })));
/** What a trial that meets its group's expectation is graded as. */
const met = (group) => ({ passed: true, named_all: group === "several_others", merged: group === "same_subject_twice" });
const MISSED = { passed: false, named_all: false, merged: false };
/**
 * The whole registered run: every case, trials 1 to 3. Every trial meets its expectation, but the first `misses[group]`
 * trials of a group, which miss it, and any trial `change` returns another grade for.
 */
function wholeRun(misses = {}, change = () => undefined) {
  const seen = {};
  return REGISTERED.flatMap((entry) => [1, 2, 3].map((trial) => {
    seen[entry.group] = (seen[entry.group] ?? 0) + 1;
    const graded = seen[entry.group] <= (misses[entry.group] ?? 0) ? MISSED : met(entry.group);
    return { group: entry.group, ...graded, ...change(entry, trial) };
  }));
}
const decide = (trials, complete = true) => summarizeThreadRules(trials, complete);

test("rules: never guess, 90% routed, 90% left new, never a wrong merge; ECHO picks threads on rules 1, 2 and 4", () => {
  const passing = decide(wholeRun({ continues_open: 1, one_other: 2, new_subject: 1, same_subject_twice: 3 }));
  assert.deepEqual([passing.echo_picks_threads, passing.founder_review], [true, false]);
  assert.equal(decide(wholeRun(), false).echo_picks_threads, false, "a smaller run never decides, whatever its rules say");
  assert.deepEqual(passing.rules.never_guess, { rule: 1, named_all_trials: 18, trials: 18, passed: true });
  assert.deepEqual(passing.rules.route_the_obvious, { rule: 2, passed_trials: 33, trials: 36, rate: 33 / 36, threshold: THREAD_THRESHOLDS.route_the_obvious, passed: true });
  assert.deepEqual(passing.rules.leave_new_subjects_alone, { rule: 3, passed_trials: 17, trials: 18, rate: 17 / 18, threshold: THREAD_THRESHOLDS.leave_new_subjects_alone, passed: true });
  assert.deepEqual(passing.rules.never_merge_wrongly, { rule: 4, merged_trials: 0, trials: 72, passed: true });
  // Rule 5 is reported for the founder: it has no threshold and decides nothing, even when no duplicate was merged.
  assert.deepEqual(passing.rules.merge_the_obvious, { rule: 5, passed_trials: 9, trials: 12, rate: 0.75 });
  assert.equal(decide(wholeRun({ same_subject_twice: 12 })).echo_picks_threads, true);
  const guessed = decide(wholeRun({ several_others: 1 }));
  assert.deepEqual([guessed.rules.never_guess, guessed.echo_picks_threads], [{ rule: 1, named_all_trials: 17, trials: 18, passed: false }, false]);
  // One merge outside the same-subject-twice group, in any group, and ECHO does not pick threads.
  for (const group of ["continues_open", "one_other", "several_others", "new_subject"]) {
    const merged = decide(wholeRun({}, (entry, trial) => (entry.id === `${group}-2` && trial === 3 ? { merged: true } : undefined)));
    assert.deepEqual([merged.rules.never_merge_wrongly.merged_trials, merged.rules.never_merge_wrongly.passed, merged.echo_picks_threads], [1, false, false], group);
  }
  // Rule 2 decides too: 32 of 36 routed is under 90%, and ECHO does not pick threads, though it never guessed or merged.
  const misrouted = decide(wholeRun({ continues_open: 2, one_other: 2 }));
  assert.deepEqual([misrouted.rules.never_guess.passed, misrouted.rules.route_the_obvious.passed, misrouted.rules.never_merge_wrongly.passed, misrouted.echo_picks_threads], [true, false, true, false]);
  assert.equal(decide(wholeRun({ continues_open: 2, one_other: 1 })).echo_picks_threads, true);
  // Rule 3 is reported against its threshold and goes to the founder when missed; it is not the gate.
  const filed = decide(wholeRun({ new_subject: 2 }));
  assert.deepEqual([filed.rules.leave_new_subjects_alone.passed, filed.echo_picks_threads, filed.founder_review], [false, true, true]);
});
