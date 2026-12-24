import type { PersonAnswerStatementV4 } from './person-answer-v4.js';
import type { PersonAnswerCitationV8, PersonAnswerEvidenceCitationV8 } from './person-answer-v8.js';

/**
 * The previous turn is the asker's own context, never evidence, and the Authority never stores it. The Authority checks
 * every citation in it for the asker and removes a sentence that rests on one they can no longer read before any model
 * sees it; the question always stays.
 */

export type PersonAnswerPreviousPurposeV1 = 'follow_up' | 'ask_again';

export interface PersonAnswerPreviousStatementV1 {
  readonly text: string;
  readonly citation_indexes: readonly number[];
}

export interface PersonAnswerPreviousV1 {
  readonly purpose: PersonAnswerPreviousPurposeV1;
  /** An implicit older match. A bare reference needs confirmation before research. */
  readonly candidate?: true;
  readonly question: string;
  readonly asked_at: string;
  readonly statements: readonly PersonAnswerPreviousStatementV1[];
  readonly citations: readonly PersonAnswerCitationV8[];
  /** The thread's older turns, oldest first. */
  readonly earlier?: readonly PersonAnswerEarlierTurnV1[];
  /** User-authored messages offered for wording recall. */
  readonly messages?: readonly string[];
  /** Indexes of the `messages` the preceding answer quoted. */
  readonly recalled?: readonly number[];
  readonly label?: string;
}

export type PersonAnswerEarlierTurnV1 = Omit<PersonAnswerPreviousV1, 'purpose' | 'earlier' | 'label' | 'candidate' | 'messages' | 'recalled'>;

/** The asker's own typed questions, oldest first; never stored. */
export interface PersonAnswerThreadV1 {
  readonly questions: readonly string[];
  readonly asked_at: string;
  readonly label?: string;
}

/** Product choice: 80 characters keeps a label to one line of a "Which one?" button. */
export const PERSON_ANSWER_LABEL_MAX_CHARS_V1 = 80;

/** A word's characters: letters, marks and digits, and a joiner (U+200C, U+200D), which shapes how the word it sits in reads (Persian, the Indic scripts). */
const WORD = String.raw`\p{L}\p{M}\p{N}‌‍`;
/** A character that shows as nothing and is no part of a word: a soft hyphen, a zero-width space, a mark that sets the direction of text. */
const HIDDEN = String.raw`(?![${WORD}])\p{Default_Ignorable_Code_Point}`;
const EVERY_HIDDEN = new RegExp(HIDDEN, 'gu');
const EVERY_WORD = new RegExp(`[${WORD}]+`, 'gu');
const WORDS_AND_BETWEEN = new RegExp(String.raw`[${WORD}\p{Zs}\p{P}]+`, 'gu');
/** What no label holds: a control or a line break, or a character that shows as nothing outside a word. */
const NOT_IN_A_LABEL = new RegExp(String.raw`[\p{Cc}\p{Zl}\p{Zp}￹-￻]|${HIDDEN}`, 'u');

/** A character that shows as nothing splits no word: "in", a soft hyphen, "active" is "inactive". */
export function personAnswerLabelWordsV1(text: string): string[] {
  return (text.normalize('NFC').replace(EVERY_HIDDEN, '').match(EVERY_WORD) ?? []).map(word => word.toLowerCase());
}

function symbolsOf(text: string): string[] {
  return [...text.normalize('NFC').replace(WORDS_AND_BETWEEN, '')];
}

/**
 * A label holds no character that shows as nothing outside a word: one between two typed words shows them as one word, or
 * their letters in another order, which nobody typed.
 */
export function isPersonAnswerLabelV1(value: unknown): value is string {
  return typeof value === 'string' && value.trim() === value && value === value.normalize('NFC') && !NOT_IN_A_LABEL.test(value)
    && [...value].length <= PERSON_ANSWER_LABEL_MAX_CHARS_V1 && /[\p{L}\p{M}\p{N}]/u.test(value);
}

/** Every word and symbol of `label` is one of the questions' own, as typed ("owns" does not allow "owner"). */
export function personAnswerLabelFitsV1(label: string, questions: readonly string[]): boolean {
  const typed = new Set(questions.flatMap(personAnswerLabelWordsV1));
  const symbols = new Set(questions.flatMap(symbolsOf));
  return personAnswerLabelWordsV1(label).every(word => typed.has(word)) && symbolsOf(label).every(symbol => symbols.has(symbol));
}

/** Several `other` indexes mean the question could belong to any of them. */
export type PersonAnswerThreadPlacementV1 =
  | { readonly kind: 'new' }
  | { readonly kind: 'other'; readonly threads: readonly number[] };

/** An explicit choice from this Ask's research. Reopen the source before using its label. */
export interface PersonAnswerResearchSubjectV1 {
  readonly label: string;
  readonly citation: PersonAnswerEvidenceCitationV8;
}

/** `citation` is the evidence that supplied a research choice's label. */
export interface PersonAnswerChoiceV1 {
  readonly label: string;
  readonly question: string;
  readonly citation?: PersonAnswerEvidenceCitationV8;
}

/** No statements means nothing material changed; an answer that could not compare carries no `since`. */
export interface PersonAnswerSinceV1 {
  readonly statements: readonly PersonAnswerStatementV4[];
}
