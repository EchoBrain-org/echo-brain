import type { PersonAnswerStatementV4 } from './person-answer-v4.js';
import type { PersonAnswerCitationV8, PersonAnswerEvidenceCitationV8 } from './person-answer-v8.js';

/** Privacy: never stored, never evidence. Before a model sees it, the Authority drops sentences whose citations the asker lost. */

export type PersonAnswerPreviousPurposeV1 = 'follow_up' | 'ask_again';

export interface PersonAnswerPreviousStatementV1 {
  readonly text: string;
  readonly citation_indexes: readonly number[];
}

export interface PersonAnswerPreviousV1 {
  readonly purpose: PersonAnswerPreviousPurposeV1;
  /** The asker did not select this context. */
  readonly candidate?: true;
  readonly question: string;
  readonly asked_at: string;
  readonly statements: readonly PersonAnswerPreviousStatementV1[];
  readonly citations: readonly PersonAnswerCitationV8[];
  /** Oldest first. */
  readonly earlier?: readonly PersonAnswerEarlierTurnV1[];
  /** The asker's own typed messages. */
  readonly messages?: readonly string[];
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

/** Keeps a label to one line of a "Which one?" button. */
export const PERSON_ANSWER_LABEL_MAX_CHARS_V1 = 80;

/** The two joiners, U+200C and U+200D, shape words in Persian and the Indic scripts. */
const WORD = String.raw`\p{L}\p{M}\p{N}‌‍`;
const HIDDEN = String.raw`(?![${WORD}])\p{Default_Ignorable_Code_Point}`;
const EVERY_HIDDEN = new RegExp(HIDDEN, 'gu');
const EVERY_WORD = new RegExp(`[${WORD}]+`, 'gu');
const WORDS_AND_BETWEEN = new RegExp(String.raw`[${WORD}\p{Zs}\p{P}]+`, 'gu');
const NOT_IN_A_LABEL = new RegExp(String.raw`[\p{Cc}\p{Zl}\p{Zp}￹-￻]|${HIDDEN}`, 'u');

export function personAnswerLabelWordsV1(text: string): string[] {
  return (text.normalize('NFC').replace(EVERY_HIDDEN, '').match(EVERY_WORD) ?? []).map(word => word.toLowerCase());
}

function symbolsOf(text: string): string[] {
  return [...text.normalize('NFC').replace(WORDS_AND_BETWEEN, '')];
}

/** Refuses hidden characters: one could show two typed words as a word, or an order, that nobody typed. */
export function isPersonAnswerLabelV1(value: unknown): value is string {
  return typeof value === 'string' && value.trim() === value && value === value.normalize('NFC') && !NOT_IN_A_LABEL.test(value)
    && [...value].length <= PERSON_ANSWER_LABEL_MAX_CHARS_V1 && /[\p{L}\p{M}\p{N}]/u.test(value);
}

export function personAnswerLabelFitsV1(label: string, questions: readonly string[]): boolean {
  const typed = new Set(questions.flatMap(personAnswerLabelWordsV1));
  const symbols = new Set(questions.flatMap(symbolsOf));
  return personAnswerLabelWordsV1(label).every(word => typed.has(word)) && symbolsOf(label).every(symbol => symbols.has(symbol));
}

/** Several `other` indexes mean the question could belong to any of them. */
export type PersonAnswerThreadPlacementV1 =
  | { readonly kind: 'new' }
  | { readonly kind: 'other'; readonly threads: readonly number[] };

/** Reopen the source before using its label. */
export interface PersonAnswerResearchSubjectV1 {
  readonly label: string;
  readonly citation: PersonAnswerEvidenceCitationV8;
}

export interface PersonAnswerChoiceV1 {
  readonly label: string;
  readonly question: string;
  readonly citation?: PersonAnswerEvidenceCitationV8;
}

/** No statements means nothing material changed; an answer that could not compare carries no `since`. */
export interface PersonAnswerSinceV1 {
  readonly statements: readonly PersonAnswerStatementV4[];
}
