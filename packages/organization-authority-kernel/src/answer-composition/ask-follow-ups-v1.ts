import { canonicalSha256 } from "@echo-brain/federation-protocol";

/** Research stays read only: nothing here is a research tool, and nothing is saved for an answer that was not released. */

/** The kinds an open item's live read can open. The Authority baseline's insert trigger names the same kinds. */
export const ASK_FOLLOW_UP_ABOUT_KINDS_V1: readonly string[] = Object.freeze(["ticket", "page", "approved_record", "source_revision"]);

export interface AskFollowUpDraftV1 {
  /** Fixed by the request and the draft's place, so saving it twice writes it once. */
  readonly item_id: string;
  /** Holds no title of an item read from outside ECHO. */
  readonly task: string;
  /** The follow-up goes to the one active member with that name, else it stays unowned with the asker. */
  readonly owner_name?: string;
  readonly due_on?: string;
  /** Without one the follow-up stands alone, on a `chat_action` pointer of its own. */
  readonly about?: Readonly<Record<string, unknown>>;
}

export interface AskFollowUpSinkV1 {
  /** One transaction. A draft whose id already exists is left as it is. */
  save(drafts: readonly AskFollowUpDraftV1[]): void;
}

export function askFollowUpItemIdV1(requestId: string, ordinal: number): string {
  if (requestId.length === 0 || !Number.isSafeInteger(ordinal) || ordinal < 0) throw new TypeError("An Ask follow-up id needs its request and its place");
  return `itm_${canonicalSha256(["ask_follow_up", requestId, ordinal]).slice("sha256:".length, "sha256:".length + 32)}`;
}

export function askFollowUpPointerV1(itemId: string): Readonly<Record<string, unknown>> {
  return Object.freeze({ kind: "chat_action", id: itemId });
}
