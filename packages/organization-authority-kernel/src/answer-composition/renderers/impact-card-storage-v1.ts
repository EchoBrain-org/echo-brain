import { canonicalJson, canonicalSha256, type Sha256Digest } from "@echo-brain/federation-protocol";
import {
  PERSON_IMPACT_CARD_PREVIEW_CHARS_V1,
  validatePersonImpactCardV1,
  type PersonAnswerCitationV6,
  type PersonImpactAffectedV1,
  type PersonImpactCardV1,
  type PersonImpactRelationV1,
} from "@echo-brain/organization-api";
import { cleanLine } from "../agentic-ask-v1-model-protocol.js";
import { detailsOfImpactItemV1, IMPACT_STOPPED_NOTE_V1, ownerOfImpactItemV1, statesImpactDateV1 } from "./impact-card-renderer-v1.js";

/** Privacy: a stored card never holds words read from outside ECHO; each view re-reads the cited items as its viewer. */

export interface StoredImpactCardV1 {
  readonly schema_version: 1;
  readonly status: PersonImpactCardV1["status"];
  readonly decided: PersonImpactCardV1["decided"];
  readonly affected: readonly { readonly citation_index: number; readonly relation?: PersonImpactRelationV1; readonly expected?: string;
    readonly date_at_risk?: { readonly date: string; readonly milestone: string }; readonly says_now?: string /* ECHO-local only */ }[];
  readonly unconfirmed: readonly string[];
  readonly citations: readonly unknown[];   // citation pointers only (PersonAnswerCitationV6['citation'])
}

/** Must match the notes impact-card-renderer-v1 writes: source kinds and counts, never an item's words. */
const SOURCE = "[a-z][a-z_-]{0,63}";
const UNCONFIRMED_NOTES: readonly RegExp[] = Object.freeze([
  new RegExp(`^${IMPACT_STOPPED_NOTE_V1.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`),
  new RegExp(`^The ${SOURCE} list was cut short at \\d{1,9} items\\.$`),
  /^\d{1,9} items? could not be read\.$/,
  new RegExp(`^The ${SOURCE} source could not be read\\.$`),
  new RegExp(`^A ${SOURCE} (?:search|list|open) result was cut short\\.$`),
  /^(?:A source representation notice|\d{1,9} source representation notices) limited this assessment\.$/,
]);

/** The only items whose text a stored card may keep. */
const isLocal = (citation: PersonAnswerCitationV6["citation"]): boolean => citation.kind === "approved_record" || citation.kind === "source_revision";

function positions(keep: readonly boolean[]): readonly number[] {
  let next = 0;
  return keep.map(kept => (kept ? next++ : -1));
}

const CITED_ITEM = "a cited item";
const LABEL_PREFIX_CHARS = 200;

export interface OutsideLabelScreenV1 {
  readonly names: (line: string) => boolean;
  readonly scrub: (line: string, maximum?: number) => string;
}

export function outsideLabelScreenV1(labels: readonly string[]): OutsideLabelScreenV1 {
  const parts = new Map<string, { readonly length: number; readonly needsTrailingBoundary: boolean }>();
  for (const raw of labels) {
    const label = raw.normalize("NFC").replace(/\s+/gu, " ").trim();
    if (label.length === 0) continue;
    const characters = [...label];
    const variants = characters.length > LABEL_PREFIX_CHARS
      ? [{ value: label, needsTrailingBoundary: true }, { value: characters.slice(0, LABEL_PREFIX_CHARS).join("").trim(), needsTrailingBoundary: false }]
      : [{ value: label, needsTrailingBoundary: true }];
    for (const variant of variants) {
      const pattern = variant.value.split(" ").map(word => word.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).join("\\s+");
      parts.set(`${variant.needsTrailingBoundary ? 'full:' : 'prefix:'}${pattern}`, { length: characters.length, needsTrailingBoundary: variant.needsTrailingBoundary });
    }
  }
  if (parts.size === 0) return { names: () => false, scrub: line => line };
  // A longer title is tried first, so a whole title wins over its own prefix.
  const source = [...parts].sort((left, right) => right[1].length - left[1].length).map(([key, variant]) => {
    const pattern = key.slice(key.indexOf(':') + 1);
    return `(?<![\\p{L}\\p{N}])${pattern}${variant.needsTrailingBoundary ? '(?![\\p{L}\\p{N}])' : ''}`;
  }).join("|");
  const find = new RegExp(source, "iu");
  const every = new RegExp(source, "giu");
  return {
    names: line => find.test(line.normalize("NFC")),
    scrub: (line, maximum = Number.POSITIVE_INFINITY) => {
      const text = line.normalize("NFC");
      return find.test(text) ? cleanLine(text.replace(every, CITED_ITEM), maximum) : line;
    },
  };
}

export function storableImpactCardV1(input: PersonImpactCardV1, outsideLabels: readonly string[]): StoredImpactCardV1 {
  const card = validatePersonImpactCardV1(input);
  const local = card.citations.map(entry => isLocal(entry.citation));
  const decided = card.decided.filter(entry => local[entry.citation_index] === true);
  const used = card.citations.map((_, at) => decided.some(entry => entry.citation_index === at) || card.affected.some(entry => entry.citation_index === at));
  const at = positions(used);

  const screen = outsideLabelScreenV1([...outsideLabels, ...card.citations.filter((_, index) => !local[index]).map(entry => entry.label)]);
  // Everyone who reads the record sees these stored notes, so none may hold a title only the approver can read.
  const unconfirmed = [...new Set(card.unconfirmed.filter(note => UNCONFIRMED_NOTES.some(shape => shape.test(note))))];

  return Object.freeze({
    schema_version: 1 as const,
    status: card.status,
    decided: Object.freeze(decided.map(entry => Object.freeze({ text: screen.scrub(entry.text), citation_index: at[entry.citation_index]! }))),
    affected: Object.freeze(card.affected.map(entry => Object.freeze({
      citation_index: at[entry.citation_index]!,
      ...(entry.relation === undefined ? {} : { relation: entry.relation }),
      ...(entry.expected === undefined ? {} : { expected: screen.scrub(entry.expected) }),
      ...(entry.date_at_risk === undefined || screen.names(entry.date_at_risk.milestone) ? {} : { date_at_risk: Object.freeze({ date: entry.date_at_risk.date, milestone: entry.date_at_risk.milestone }) }),
      ...(local[entry.citation_index] === true ? { says_now: screen.scrub(entry.says_now) } : {}),
    }))),
    unconfirmed: Object.freeze(unconfirmed),
    citations: Object.freeze(card.citations.filter((_, index) => used[index]).map(entry => entry.citation)),
  });
}

export interface FreshImpactItemV1 {
  readonly citation: PersonAnswerCitationV6;      // as released to this viewer now
  readonly text?: string; readonly label: string;
  readonly attributes?: { readonly owner?: string; readonly due_at?: string; readonly status?: string };
}

/** Saved item keys hash these fields. A section, version or text hash may change while the item stays the same. */
const PRIMARY_ID: Readonly<Record<string, readonly string[]>> = Object.freeze({
  ticket: ["tool_id", "external_scope_id", "ticket_id"],
  page: ["tool_id", "external_scope_id", "page_id"],
  approved_record: ["atom_id", "record_sha256"],
  source_revision: ["source_id", "revision_id"],
  meeting_action: ["record_sha256", "signal_id"],
  chat_action: ["id"],
});

function itemOf(citation: unknown): string | undefined {
  if (typeof citation !== "object" || citation === null) return undefined;
  const pointer = citation as Readonly<Record<string, unknown>>;
  const fields = typeof pointer.kind === "string" && Object.hasOwn(PRIMARY_ID, pointer.kind) ? PRIMARY_ID[pointer.kind]! : undefined;
  if (fields === undefined || fields.some(field => typeof pointer[field] !== "string")) return undefined;
  return JSON.stringify([pointer.kind, ...fields.map(field => pointer[field])]);
}

export function impactItemKeyV1(pointer: unknown): Sha256Digest | undefined {
  const item = itemOf(pointer);
  return item === undefined ? undefined : canonicalSha256(item);
}

export function impactCardLineV1(value: unknown, maximum = Number.POSITIVE_INFINITY): string {
  return cleanLine(value, maximum);
}

export function currentImpactLineV1(item: FreshImpactItemV1): string {
  const text = cleanLine(item.text, PERSON_IMPACT_CARD_PREVIEW_CHARS_V1);
  return text.length > 0 ? text : detailsOfImpactItemV1(item);
}

export function refreshImpactCardV1(stored: StoredImpactCardV1, fresh: readonly (FreshImpactItemV1 | null)[]): { readonly card: PersonImpactCardV1; readonly hidden: number } {
  if (fresh.length !== stored.citations.length) throw new Error("refreshing an impact card needs one entry per stored citation");
  for (const entry of [...stored.decided, ...stored.affected]) {
    if (!Number.isSafeInteger(entry.citation_index) || entry.citation_index < 0 || entry.citation_index >= fresh.length) throw new Error("a stored impact card row points at no stored citation");
  }
  const shown = new Set<string>();
  const opened = fresh.map((item, index) => {
    if (item === null) return false;
    const named = itemOf(stored.citations[index]);
    if (named === undefined || named !== itemOf(item.citation.citation)) return false;
    const pointer = canonicalJson(item.citation.citation as never);
    if (shown.has(pointer)) return false;
    shown.add(pointer);
    return true;
  });
  const at = positions(opened);
  const item = (index: number): FreshImpactItemV1 => fresh[index]!;

  const decided = stored.decided.filter(entry => opened[entry.citation_index]).map(entry => ({ text: entry.text, citation_index: at[entry.citation_index]! }));
  const affected = stored.affected.filter(entry => opened[entry.citation_index]).map((entry): PersonImpactAffectedV1 => {
    const current = item(entry.citation_index);
    const owner = ownerOfImpactItemV1(current);
    return {
      citation_index: at[entry.citation_index]!,
      says_now: isLocal(current.citation.citation) && entry.says_now !== undefined ? entry.says_now : currentImpactLineV1(current),
      ...(entry.relation === undefined ? {} : { relation: entry.relation }),
      ...(owner === undefined ? {} : { owner }),
      ...(entry.date_at_risk !== undefined && statesImpactDateV1(current, entry.date_at_risk.date) ? { date_at_risk: entry.date_at_risk } : {}),
    };
  });
  const people = new Map<string, number[]>();
  for (const row of affected) if (row.owner !== undefined) people.set(row.owner, [...(people.get(row.owner) ?? []), row.citation_index]);

  const card = validatePersonImpactCardV1({
    decided, affected, unconfirmed: stored.unconfirmed, people: [...people].map(([name, owned]) => ({ name, items: owned })),
    status: stored.status, citations: fresh.flatMap((current, index) => (opened[index] ? [current!.citation] : [])),
  });
  return Object.freeze({ card, hidden: opened.filter(kept => !kept).length });
}
