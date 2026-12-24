import { agenticNeedReadsListV1, parseAgenticListIdV1, type AgenticListIdV1 } from "./agentic-list-evidence-v1.js";
import type { AgenticResearchNeedKindV1 } from "./agentic-research-v1.js";

/** Request-local retrieval observations. No provider payload is stored here. */
export interface AskResearchObservationV1 {
  readonly operation: 'search' | 'list';
  readonly fingerprint: string;
  /** False for an error, availability notice, truncated search, search with untested (unchecked) items or unfinished list. */
  readonly complete: boolean;
  /** A completed search's source, or null for a search across the catalog. */
  readonly source?: string | null;
}

export interface AskResearchNeedV1 {
  readonly id?: string;
  readonly need: string;
  /** A need without one is content. */
  readonly kind?: AgenticResearchNeedKindV1;
  readonly status: 'open' | 'found' | 'not_found';
  readonly evidence: readonly string[];
  readonly observations_before: number;
}

/**
 * The model proposes a completion; only observed reads can support it. This checks that research happened, not semantic
 * relevance. A failed call or an unfinished list is never evidence of absence.
 */
export function askResearchCompletionProblemsV1(
  parts: readonly { readonly needs: readonly AskResearchNeedV1[] }[],
  observations: readonly AskResearchObservationV1[],
  citable: (id: string) => boolean,
  list = true,
): readonly string[] {
  return completionProblems(parts, observations, list, (need, label) =>
    need.status !== 'found' || need.evidence.some(citable) ? [] : [`${label} is found but cites no item whose full text you have read`]);
}

export interface AskResearchListV1 {
  readonly id: AgenticListIdV1;
  readonly ended: boolean;
  /** The list's normalized args: repeating list with them reads its next page. */
  readonly args: Readonly<Record<string, string>>;
  readonly members: readonly string[];
}

const CONTENT_HINT = ": a list shows which items exist and each member's title, dates, status and owner, never what an item says; open the items for what they say";

/**
 * The finish check for a question goal, from each need's declared kind alone. The ids of the lists that hold what a need
 * cites only word its refusal and never support it. A which_items need waits for its lists to end, but one that cannot be
 * read further is accepted, and the answer says "at least". A which_say need never waits.
 */
export function askQuestionCompletionProblemsV1(
  parts: readonly { readonly needs: readonly AskResearchNeedV1[] }[],
  observations: readonly AskResearchObservationV1[],
  lists: readonly AskResearchListV1[],
  citable: (id: string) => boolean,
  member_in: (list: AgenticListIdV1, id: string) => string | undefined,
): readonly string[] {
  return completionProblems(parts, observations, true, (need, label) => {
    const kind = need.kind ?? "content";
    const read = need.status !== "found" || kind === "which_items" || need.evidence.some(citable) ? [] : [`${label} is found but cites no item whose full text you have read${CONTENT_HINT}`];
    if (!agenticNeedReadsListV1(need)) return read;
    const cited = lists.filter(value => need.evidence.some(id => parseAgenticListIdV1(id) === value.id));
    const holders = cited.length > 0 ? [] : lists.filter(value => need.evidence.some(id => member_in(value.id, id) !== undefined));
    const unlisted = cited.length > 0 ? [] : [`${label} cites no list: cite the id of the list that holds its items${holders.length === 0 ? " (from lists), or list them first" : ` (${holders.map(value => value.id).join(" or ")})`}`];
    const unfinished = kind !== "which_items" ? [] : [...cited, ...holders].flatMap(value => value.ended ? [] : [`${label}: list ${value.id} is unfinished: keep reading the list (repeat list with ${JSON.stringify(value.args)})`]);
    return [...unlisted, ...unfinished, ...read];
  });
}

function completionProblems(
  parts: readonly { readonly needs: readonly AskResearchNeedV1[] }[],
  observations: readonly AskResearchObservationV1[],
  list: boolean,
  settled: (need: AskResearchNeedV1, label: string) => readonly string[],
): readonly string[] {
  if (parts.length === 0) return ['no parts were written'];
  const problems: string[] = [];
  for (const [index, part] of parts.entries()) {
    for (const need of part.needs) {
      const label = `part ${index + 1} need ${need.id === undefined ? "" : `${need.id} `}"${need.need}"`;
      if (need.status === 'open') { problems.push(`${label} is still open`); continue; }
      if (need.status === 'not_found') {
        // Absence needs one completed read. An error, an availability notice or an unfinished page never counts.
        const completed = observations.slice(need.observations_before).filter(value => value.complete);
        if (!completed.some(value => value.operation === 'search' || value.operation === 'list')) {
          problems.push(`${label} is not_found before any completed search${list ? " or list" : ""}`);
        }
      }
      problems.push(...settled(need, label));
    }
  }
  return problems;
}
