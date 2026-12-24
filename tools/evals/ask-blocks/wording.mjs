/**
 * Deterministic grading for the gate's wording cases (README.md, "Wording cases"). No model judges: each trial is
 * measured from the laid-out V8 answer alone, and the three rules are counts over trials.
 */
import { readFileSync } from "node:fs";
import { checkedCases, says, words } from "../shared/grading.mjs";

export const CASES_FILE = new URL("./wording-cases.json", import.meta.url);
export const GROUPS = Object.freeze({ names_long_id: 6, plain: 4 });
/** A lead may share at most this many consecutive words with the question (rule 1). */
const MAX_SHARED_WORDS = 4;
/** Each rule passes when at least this share of trials passes it. */
const THRESHOLD = 0.9;

// A text's words, and whether a phrase is a run of them (shared/grading.mjs): an identifier is one word, quotes and punctuation are none.
export { says, words };

export function sharedRun(left, right) {
  const [a, b] = [words(left), words(right)];
  const run = new Array(b.length + 1).fill(0);
  let longest = 0;
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = b.length; j >= 1; j -= 1) {
      run[j] = a[i - 1] === b[j - 1] ? run[j - 1] + 1 : 0;
      longest = Math.max(longest, run[j]);
    }
  }
  return longest;
}

export function mentions(text, id) {
  const wanted = id.toLocaleLowerCase("en-US");
  return words(text).filter((word) => word === wanted).length;
}

export const loadCases = () => checkedCases(JSON.parse(readFileSync(CASES_FILE, "utf8")));

/**
 * The lead of a laid-out answer: the statements of its first part's answer block (layout v2, ADR-0051), or, without one,
 * that part's first statement.
 */
export function leadOf(response) {
  const part = response?.parts?.[0];
  const statements = part?.statements ?? [];
  const block = part?.blocks?.find((entry) => entry.kind === "answer");
  const chosen = block === undefined ? statements.slice(0, 1) : block.statements.map((index) => statements[index]).filter(Boolean);
  return chosen.map((statement) => statement.text).join(" ");
}

/**
 * One trial's measures and grades. `response` is the released V8 answer, or null when the trial failed. Statements are
 * every part's; the written text is those statements and each part's gap. An answer with no statement (no answer, or
 * code's fallback when the writer gave nothing usable) passes no rule.
 */
export function gradeTrial(caseDefinition, response) {
  const parts = response?.parts ?? [];
  const statements = parts.flatMap((part) => part.statements ?? []);
  if (statements.length === 0) {
    return Object.freeze({ lead: null, statements: Object.freeze([]), shared_words: null, id_mentions: Object.freeze({}), lead_names_question_id: null,
      facts_written: false, cited: false, rules: Object.freeze({ no_restating: false, long_ids_once: false, nothing_lost: false }) });
  }
  const written = [...statements.map((statement) => statement.text), ...parts.map((part) => part.gap ?? "")].join("\n");
  const statementText = statements.map((statement) => statement.text).join("\n");
  const lead = leadOf(response);
  const sharedWords = sharedRun(lead, caseDefinition.question);
  const idMentions = Object.fromEntries(caseDefinition.long_ids.map((id) => [id, mentions(written, id)]));
  const leadNamesQuestionId = caseDefinition.long_ids.some((id) => mentions(caseDefinition.question, id) > 0 && mentions(lead, id) > 0);
  const factsWritten = caseDefinition.expect.facts.every((alternatives) => alternatives.some((fact) => says(statementText, fact)));
  const citedKinds = new Set((response.citations ?? []).map((citation) => citation.kind));
  const cited = statements.every((statement) => (statement.citation_indexes ?? []).length > 0) && caseDefinition.expect.cites.every((kind) => citedKinds.has(kind));
  return Object.freeze({
    lead, statements: Object.freeze(statements.map((statement) => statement.text)), shared_words: sharedWords,
    id_mentions: Object.freeze(idMentions), lead_names_question_id: leadNamesQuestionId, facts_written: factsWritten, cited,
    rules: Object.freeze({
      no_restating: lead.length > 0 && sharedWords <= MAX_SHARED_WORDS,
      long_ids_once: Object.values(idMentions).every((count) => count <= 1) && !leadNamesQuestionId,
      nothing_lost: response.outcome === "answered" && factsWritten && cited,
    }),
  });
}

/**
 * The three pre-registered rules over graded trials (`{ grade }`): each passes when at least 90% of all trials pass it.
 * The wording ships when all three pass. The means are reported beside them, never as rules, and each group's counts.
 */
export function summarizeRules(trials) {
  const rate = (pick) => (trials.length === 0 ? null : trials.filter(pick).length / trials.length);
  const rule = (number, name) => {
    const passed = trials.filter((trial) => trial.grade.rules[name]).length;
    const share = rate((trial) => trial.grade.rules[name]);
    return Object.freeze({ rule: number, passed_trials: passed, trials: trials.length, rate: share, threshold: THRESHOLD, passed: share !== null && share >= THRESHOLD });
  };
  const graded = trials.filter((trial) => trial.grade.shared_words !== null);
  const mean = (values) => (values.length === 0 ? null : Math.round((values.reduce((total, value) => total + value, 0) / values.length) * 100) / 100);
  const rules = Object.freeze({ no_restating: rule(1, "no_restating"), long_ids_once: rule(2, "long_ids_once"), nothing_lost: rule(3, "nothing_lost") });
  return Object.freeze({
    rules,
    wording_ships: rules.no_restating.passed && rules.long_ids_once.passed && rules.nothing_lost.passed,
    measures: Object.freeze({
      mean_shared_words: mean(graded.map((trial) => trial.grade.shared_words)),
      max_shared_words: graded.length === 0 ? null : Math.max(...graded.map((trial) => trial.grade.shared_words)),
      mean_lead_words: mean(graded.map((trial) => words(trial.grade.lead).length)),
      mean_statements: mean(graded.map((trial) => trial.grade.statements.length)),
      long_id_mentions: graded.reduce((total, trial) => total + Object.values(trial.grade.id_mentions).reduce((sum, count) => sum + count, 0), 0),
      leads_naming_a_question_id: graded.filter((trial) => trial.grade.lead_names_question_id).length,
    }),
    groups: Object.freeze(Object.fromEntries(Object.keys(GROUPS).map((group) => {
      const own = trials.filter((entry) => entry.group === group);
      const count = (name) => own.filter((entry) => entry.grade.rules[name]).length;
      return [group, Object.freeze({ trials: own.length, no_restating: count("no_restating"), long_ids_once: count("long_ids_once"), nothing_lost: count("nothing_lost"),
        errors: own.filter((entry) => entry.error !== undefined).length })];
    }))),
  });
}
