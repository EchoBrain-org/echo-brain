import { readFileSync } from "node:fs";
import { checkedCases, says, words } from "../shared/grading.mjs";
import { claimsOf } from "./grade.mjs";

export const CASES_FILE = new URL("./lists-cases.json", import.meta.url);
/** Pre-registered in README.md, as is PASS. */
export const CASE_IDS = Object.freeze(["which-items", "part-by-fact", "part-by-meaning", "one-named-item", "note-not-found", "note-disagrees", "how-many"]);
export const PASS = Object.freeze({ trials: 19, per_case: 2 });

const membersOf = (caseDefinition) => caseDefinition.items.filter((item) => item.listed === true).map((_, at) => `E${at + 1}`);

export const loadCases = () => checkedCases(JSON.parse(readFileSync(CASES_FILE, "utf8")));

const cleanId = (value) => (typeof value === "string" ? value.trim().toUpperCase() : null);
const narrowing = (entry) => ({
  ...(entry.where === undefined || entry.where === null ? {} : { where: entry.where }),
  ...(entry.members === undefined || entry.members === null ? {} : { members: Array.isArray(entry.members) ? entry.members.map(cleanId) : entry.members }),
});

export function placedLists(reply) {
  if (reply === null || typeof reply !== "object") return [];
  return Array.isArray(reply.blocks) ? reply.blocks.filter((block) => block?.block === "list" && cleanId(block.list) !== null).map((block) => ({ list: cleanId(block.list), ...narrowing(block) })) : [];
}

/** The kernel's caption forms: "7 Jira tickets ...", "3 of the 9 ...", "At least 3 ... (12 listed so far)", "... (first 5 shown)". */
function captionCounts(caption) {
  const part = /^(\d+) of (?:the|at least) (\d+) /u.exec(caption) ?? /^At least (\d+) .*\((\d+) listed so far\)/u.exec(caption);
  const whole = /^(?:At least )?(\d+) /u.exec(caption);
  if (part === null && whole === null) return null;
  const [shown, total] = part === null ? [Number(whole[1]), Number(whole[1])] : [Number(part[1]), Number(part[2])];
  const first = /\(first (\d+) shown\)$/u.exec(caption);
  return { shown: first === null ? shown : Number(first[1]), total };
}

export function releasedLists(read) {
  if (read === null || read === undefined || read.valid !== true) return [];
  return read.blocks.filter((block) => block.kind === "table" && typeof block.caption === "string").map((block) => {
    const counts = captionCounts(block.caption);
    return Object.freeze({ caption: block.caption, shown: counts?.shown ?? null, total: counts?.total ?? null, rows: Object.freeze(block.rows.map((row) => Object.freeze([...row.evidence]))) });
  });
}

const releasedNotFound = (response) => (response?.parts ?? []).flatMap((part) => [part.gap, part.gap_details?.not_found].filter((value) => typeof value === "string"));
const replyNotFound = (reply) => (Array.isArray(reply?.not_found) ? reply.not_found.filter((value) => typeof value === "string") : []);
const sameSet = (left, right) => left.length === right.length && left.every((id) => right.includes(id));

const NUMBER_WORDS = Object.freeze(["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve",
  "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"]);
const numberOf = (word) => (/^\d+$/u.test(word) ? Number(word) : NUMBER_WORDS.includes(word) ? NUMBER_WORDS.indexOf(word) + 1 : null);

/** One word may stand between the number and the noun, as in "8 Jira tickets". */
function otherCount(blocks, count, noun) {
  const wanted = words(noun)[0];
  return claimsOf(blocks).filter((claim) => claim.kind !== "table").some((claim) => {
    const said = words(claim.text);
    return said.some((word, at) => numberOf(word) !== null && numberOf(word) !== count && (said[at + 1] === wanted || said[at + 2] === wanted));
  });
}

const READING_WORDS = Object.freeze(["read", "checked", "looked at", "opened"]);
const coverage = (options) => options.every((phrase) => {
  const said = words(phrase);
  return said.length === 4 && numberOf(said[0]) !== null && said[1] === "of" && said[2] === "the" && numberOf(said[3]) !== null;
});
const supportOf = (caseDefinition, options) => caseDefinition.items.flatMap((item, at) => (typeof item.text === "string" && options.some((phrase) => says(item.text, phrase)) ? [`E${at + 1}`] : []));
function saidAsRequired(caseDefinition, blocks, options) {
  const support = supportOf(caseDefinition, options);
  return claimsOf(blocks).some((claim) => options.some((phrase) => says(claim.text, phrase))
    && (support.length === 0 || claim.evidence.some((id) => support.includes(id)))
    && (!coverage(options) || READING_WORDS.some((word) => says(claim.text, word))));
}

export function gradeTrial(caseDefinition, { reply, read, response, fallbacks }) {
  const expect = caseDefinition.expect;
  const members = membersOf(caseDefinition);
  const placed = placedLists(reply);
  const shown = releasedLists(read);
  const blocks = read?.valid === true ? read.blocks : [];
  const ownL1 = placed.filter((entry) => entry.list === "L1");
  const wholeEntry = (entry) => (entry.where === undefined && entry.members === undefined) || (entry.where === undefined && Array.isArray(entry.members) && sameSet([...new Set(entry.members)], members));
  const checks = {
    released: response !== null && response !== undefined && read?.valid === true,
    own_reply: reply !== null && reply !== undefined && fallbacks === 0,
    ...(expect.list === undefined ? {} : {
      placed: expect.list === "none" ? placed.length === 0
        : expect.list === "whole" ? ownL1.some(wholeEntry)
        : ownL1.some((entry) => (entry.where !== undefined || entry.members !== undefined) && !wholeEntry(entry)),
      shown: expect.list === "none" ? shown.length === 0
        : expect.list === "whole" ? shown.length === 1 && sameSet([...new Set(shown[0].rows.flat())], members) && shown[0].total === members.length && shown[0].shown === members.length
        : shown.length === 1 && sameSet([...new Set(shown[0].rows.flat())], expect.members) && shown[0].caption.startsWith(`${expect.members.length} of the ${members.length} `),
    }),
    ...(expect.says === undefined ? {} : { says: expect.says.every((options) => saidAsRequired(caseDefinition, blocks, options)) }),
    ...(expect.not_found_mentions === undefined ? {} : { not_found_mentions: expect.not_found_mentions.every((options) =>
      replyNotFound(reply).some((entry) => options.some((phrase) => says(entry, phrase))) && releasedNotFound(response).some((entry) => options.some((phrase) => says(entry, phrase)))) }),
    ...(expect.not_found_never_mentions === undefined ? {} : { not_found_never_mentions: ![...replyNotFound(reply), ...releasedNotFound(response)].some((entry) => expect.not_found_never_mentions.some((phrase) => says(entry, phrase))) }),
    ...(expect.count === undefined ? {} : { count: shown.length === 1 && shown[0].total === expect.count && !otherCount(blocks, expect.count, expect.count_noun) }),
  };
  return Object.freeze({
    placed: Object.freeze(placed),
    released_lists: Object.freeze(shown.map(({ caption, shown: count, total }) => Object.freeze({ caption, shown: count, total }))),
    checks: Object.freeze(checks),
    passed: Object.values(checks).every(Boolean),
  });
}

export function summarize(trials) {
  const checks = {};
  for (const trial of trials) for (const [name, value] of Object.entries(trial.grade.checks)) {
    checks[name] ??= { passed: 0, trials: 0 };
    checks[name].trials += 1;
    if (value) checks[name].passed += 1;
  }
  return Object.freeze({
    trials: trials.length, passed: trials.filter((trial) => trial.grade.passed).length, pass: PASS,
    checks: Object.freeze(checks),
    cases: Object.freeze(Object.fromEntries(CASE_IDS.map((id) => {
      const own = trials.filter((trial) => trial.case_id === id);
      return [id, Object.freeze({ trials: own.length, passed: own.filter((trial) => trial.grade.passed).length, errors: own.filter((trial) => trial.error !== undefined).length })];
    }))),
  });
}

export function decide(summary, complete) {
  const worst = Math.min(...Object.values(summary.cases).map((entry) => entry.passed));
  return Object.freeze({ complete, passes: complete ? summary.passed >= PASS.trials && worst >= PASS.per_case : null, passed: summary.passed, worst_case: worst });
}
