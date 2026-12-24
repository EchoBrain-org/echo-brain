import { canonicalJsonBytes, canonicalSha256, type Sha256Digest } from "@echo-brain/federation-protocol";
import { PERSON_ANSWER_RESPONSE_MAX_BYTES_V4, type PersonAnswerResponseV8 } from "@echo-brain/organization-api";
import type { AskFollowUpDraftV1 } from "./ask-follow-ups-v1.js";

export function agenticAskResponseFitsV1(response: unknown): boolean {
  return canonicalJsonBytes(response).byteLength <= PERSON_ANSWER_RESPONSE_MAX_BYTES_V4;
}

/**
 * Ask's answer, as its audit binds it: the direct statement and parts, and, on an answer to a request that carried the
 * previous turn (ADR-0047), the question it answers, what is different since and the choices it offers. An answer that
 * drafted follow-ups (ADR-0053) binds them too: `drafts`, what is saved, when the caller has them, else their ids. An
 * answer to a request that carried threads (ADR-0056) binds `thread` and `merge`, and one that carries a label (ADR-0057)
 * binds it. With none of these, it hashes as before.
 */
export function agenticAskAnswerSha256V1(response: PersonAnswerResponseV8, drafts?: readonly AskFollowUpDraftV1[]): Sha256Digest {
  const previous = {
    ...(response.question === undefined ? {} : { question: response.question }), ...(response.since === undefined ? {} : { since: response.since }),
    ...(response.recalled === undefined ? {} : { recalled: response.recalled }),
    ...(response.choices === undefined ? {} : { choices: response.choices }),
  };
  const followUps = response.follow_ups === undefined ? {} : { follow_ups: drafts ?? response.follow_ups };
  // A label (ADR-0057) is covered only when present, so an answer without one hashes as before.
  const placed = { ...(response.thread === undefined ? {} : { thread: response.thread }), ...(response.merge === undefined ? {} : { merge: response.merge }), ...(response.label === undefined ? {} : { label: response.label }) };
  return canonicalSha256({ direct: response.direct ?? null, parts: response.parts, ...previous, ...followUps, ...placed });
}
