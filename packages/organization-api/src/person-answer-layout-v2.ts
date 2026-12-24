import { layoutIndexes, layoutLine, layoutTable } from './person-answer-layout-checks.js';
import { assertExactKeys, asEnumerableRecord as object, fail, isCalendarDay } from './validation.js';

/** Layout groups a part's cited statements into blocks. It never adds a claim or a citation. */

/** The answer block is the conclusion: one or two statements. */
export const PERSON_ANSWER_BLOCKS_ANSWER_MAX_STATEMENTS_V2 = 2;
export const PERSON_ANSWER_BLOCK_KINDS_V2 = Object.freeze(['answer', 'text', 'points', 'table', 'timeline', 'card', 'quote'] as const) satisfies readonly PersonAnswerBlockV2['kind'][];
/** Card kinds a client draws with their own word and icon. Any other kind word is accepted too, and drawn plainly. */
export const PERSON_ANSWER_CARD_ENTITIES_V2 = Object.freeze(['person', 'project', 'ticket', 'decision'] as const);
export type PersonAnswerCardEntityV2 = (typeof PERSON_ANSWER_CARD_ENTITIES_V2)[number] | (string & {});
export const PERSON_ANSWER_CARD_ENTITY_PATTERN_V2 = /^[a-z][a-z_]{0,39}$/u;

export interface PersonAnswerEventV2 {
  readonly date: string;
  readonly text: string;
  readonly who?: string;
}

export interface PersonAnswerFactV2 {
  readonly label: string;
  readonly value: string;
}

export interface PersonAnswerTableRowV1 {
  /** One per column; an empty cell is a fact the row does not record. */
  readonly cells: readonly string[];
  readonly citation_indexes: readonly number[];
}

/** `statements` index the part's statements; a point, an event or a fact is the statement in the same place. */
export type PersonAnswerBlockV2 =
  | { readonly kind: 'answer'; readonly statements: readonly number[] }
  | { readonly kind: 'text'; readonly title?: string; readonly statements: readonly number[] }
  | { readonly kind: 'points'; readonly title?: string; readonly ordered: boolean; readonly statements: readonly number[] }
  | {
    readonly kind: 'table'; readonly title?: string; readonly statements: readonly number[]; readonly columns: readonly string[];
    readonly rows: readonly PersonAnswerTableRowV1[]; readonly caption?: string;
  }
  | { readonly kind: 'timeline'; readonly title?: string; readonly statements: readonly number[]; readonly events: readonly PersonAnswerEventV2[] }
  | {
    readonly kind: 'card'; readonly title: string; readonly entity: PersonAnswerCardEntityV2; readonly statements: readonly number[];
    readonly facts: readonly PersonAnswerFactV2[];
  }
  | { readonly kind: 'quote'; readonly statements: readonly number[]; readonly text: string; readonly from?: string };

function calendarDay(value: unknown, label: string): string {
  if (!isCalendarDay(value)) fail(`${label} is invalid`);
  return value;
}

/** Every statement is in exactly one block, in the statements' order. `citationCount` is the whole answer's. */
export function validatePersonAnswerBlocksV2(
  value: unknown,
  statements: readonly { readonly citation_indexes: readonly number[] }[],
  citationCount: number,
): readonly PersonAnswerBlockV2[] {
  if (!Array.isArray(value) || value.length === 0) fail('Ask answer blocks are invalid');
  let next = 0;
  const result = (value as unknown[]).map((raw, place): PersonAnswerBlockV2 => {
    const input = object(raw, 'Ask answer block');
    const label = `Ask answer ${String(input.kind)} block`;
    const keys = (own: readonly string[], optional: readonly string[] = []) => assertExactKeys(input, ['kind', 'statements', ...own, ...optional.filter(key => Object.hasOwn(input, key))], label);
    const shown = (minimum: number, maximum: number) => {
      const own = layoutIndexes(input.statements, `${label} statements`, statements.length, minimum, maximum);
      for (const index of own) {
        if (index !== next) fail('Ask answer blocks are out of order');
        next += 1;
      }
      return own;
    };
    const title = () => Object.hasOwn(input, 'title') ? { title: layoutLine(input.title, `${label} title`) } : {};
    const all = statements.length;
    switch (input.kind) {
      case 'answer':
        keys([]);
        if (place !== 0) fail('Ask answer block is misplaced');
        return Object.freeze({ kind: 'answer', statements: shown(1, PERSON_ANSWER_BLOCKS_ANSWER_MAX_STATEMENTS_V2) });
      case 'text':
        keys([], ['title']);
        return Object.freeze({ kind: 'text', ...title(), statements: shown(1, all) });
      case 'points':
        keys(['ordered'], ['title']);
        if (typeof input.ordered !== 'boolean') fail(`${label} ordered is invalid`);
        return Object.freeze({ kind: 'points', ...title(), ordered: input.ordered as boolean, statements: shown(1, all) });
      case 'table': {
        keys(['columns', 'rows'], ['title', 'caption']);
        const titled = title();
        const own = shown(1, all);
        return Object.freeze({ kind: 'table', ...titled, statements: own, ...layoutTable(input, own, statements, citationCount, label, 1) });
      }
      case 'timeline': {
        keys(['events'], ['title']);
        const titled = title();
        const own = shown(1, all);
        if (!Array.isArray(input.events) || input.events.length !== own.length) fail(`${label} events is invalid`);
        const events = Object.freeze((input.events as unknown[]).map((rawEvent): PersonAnswerEventV2 => {
          const event = object(rawEvent, `${label} event`);
          assertExactKeys(event, ['date', 'text', ...(Object.hasOwn(event, 'who') ? ['who'] : [])], `${label} event`);
          return Object.freeze({
            date: calendarDay(event.date, `${label} event date`), text: layoutLine(event.text, `${label} event text`),
            ...(Object.hasOwn(event, 'who') ? { who: layoutLine(event.who, `${label} event who`) } : {}),
          });
        }));
        const forward = events.every((event, at) => at === 0 || event.date >= events[at - 1]!.date);
        const backward = events.every((event, at) => at === 0 || event.date <= events[at - 1]!.date);
        if (!forward && !backward) fail(`${label} events are out of date order`);
        return Object.freeze({ kind: 'timeline', ...titled, statements: own, events });
      }
      case 'card': {
        keys(['title', 'entity', 'facts']);
        const titled = { title: layoutLine(input.title, `${label} title`) };
        if (typeof input.entity !== 'string' || !PERSON_ANSWER_CARD_ENTITY_PATTERN_V2.test(input.entity)) fail(`${label} entity is invalid`);
        const own = shown(1, all);
        if (!Array.isArray(input.facts) || input.facts.length !== own.length) fail(`${label} facts is invalid`);
        const facts = Object.freeze((input.facts as unknown[]).map((rawFact): PersonAnswerFactV2 => {
          const fact = object(rawFact, `${label} fact`);
          assertExactKeys(fact, ['label', 'value'], `${label} fact`);
          return Object.freeze({ label: layoutLine(fact.label, `${label} fact label`), value: layoutLine(fact.value, `${label} fact value`) });
        }));
        return Object.freeze({ kind: 'card', ...titled, entity: input.entity as PersonAnswerCardEntityV2, statements: own, facts });
      }
      case 'quote':
        keys(['text'], ['from']);
        return Object.freeze({
          kind: 'quote', statements: shown(1, 1), text: layoutLine(input.text, `${label} text`),
          ...(Object.hasOwn(input, 'from') ? { from: layoutLine(input.from, `${label} from`) } : {}),
        });
      default:
        return fail('Ask answer block kind is invalid');
    }
  });
  if (next !== statements.length) fail('Ask answer blocks leave a statement out');
  return Object.freeze(result);
}
