/** What the Ask graders share: the words they read, and the check of a committed case set. Nothing here imports the code a grader grades. */
import { validatePersonQuestionText } from "@echo-brain/organization-api";

/**
 * A text's words, lower case: runs of letters and digits, joined across an inner hyphen, dot, underscore or apostrophe,
 * so an identifier ("clean-v1-20261026-ask-timeline-aa79d90"), a date and "it's" are one word each, and quotes and
 * punctuation are not words. Any other value is read as its string.
 */
export function words(text) {
  return String(text).normalize("NFC").toLocaleLowerCase("en-US").match(/[\p{L}\p{N}]+(?:['’._-][\p{L}\p{N}]+)*/gu) ?? [];
}
export function wordIndex(text, phrase) {
  const [haystack, needle] = [words(text), words(phrase)];
  if (needle.length === 0) return -1;
  return haystack.findIndex((_, at) => needle.every((word, offset) => haystack[at + offset] === word));
}
export const says = (text, phrase) => wordIndex(text, phrase) >= 0;

const itemText = (item) => [item.title, item.label, item.text, item.owner, item.status, item.due_at, item.key, item.priority, item.decision?.title, item.decision?.first_line]
  .filter((value) => typeof value === "string").join("\n");

/** Research lists a case's `listed` items first, as E1 to En, and the list grader counts its members so: they must come first in the case. */
export function checkedCases(document) {
  const ids = new Set();
  for (const { id, question, items = [], expect } of document.cases) {
    if (ids.has(id)) throw new Error(`case ${id}: the id is repeated`);
    ids.add(id);
    try { validatePersonQuestionText(question); } catch { throw new Error(`case ${id}: the question is not a valid Ask question`); }
    if (items.some((item, at) => at > 0 && item.listed === true && items[at - 1].listed !== true)) throw new Error(`case ${id}: the listed items must come first`);
    for (const alternatives of expect.facts ?? []) {
      if (!alternatives.some((fact) => items.some((item) => says(itemText(item), fact)))) throw new Error(`case ${id}: no item says ${alternatives[0]}`);
    }
  }
  return document;
}
