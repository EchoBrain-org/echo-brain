import { canonicalJsonBytes, canonicalSha256, type Sha256Digest } from "@echo-brain/federation-protocol";
import { PERSON_ANSWER_RESPONSE_MAX_BYTES_V4, type PersonAnswerResponseV8 } from "@echo-brain/organization-api";
import type { AskFollowUpDraftV1 } from "./ask-follow-ups-v1.js";

export function agenticAskResponseFitsV1(response: unknown): boolean {
  return canonicalJsonBytes(response).byteLength <= PERSON_ANSWER_RESPONSE_MAX_BYTES_V4;
}

/** The answer as its audit binds it. Fields a request does not use are left out. */
export function agenticAskAnswerSha256V1(response: PersonAnswerResponseV8, drafts?: readonly AskFollowUpDraftV1[]): Sha256Digest {
  const previous = {
    ...(response.question === undefined ? {} : { question: response.question }), ...(response.since === undefined ? {} : { since: response.since }),
    ...(response.recalled === undefined ? {} : { recalled: response.recalled }),
    ...(response.choices === undefined ? {} : { choices: response.choices }),
  };
  const followUps = response.follow_ups === undefined ? {} : { follow_ups: drafts ?? response.follow_ups };
  const document = response.document_update === undefined ? {} : { document_update: response.document_update };
  const placed = { ...(response.thread === undefined ? {} : { thread: response.thread }), ...(response.merge === undefined ? {} : { merge: response.merge }), ...(response.label === undefined ? {} : { label: response.label }) };
  return canonicalSha256({ parts: response.parts, ...previous, ...followUps, ...document, ...placed });
}
