import type { DecisionBrief } from "../contracts/delivery.js";

/** A proposal is never approved content: only an owner the approver confirms is recorded. */
export interface OwnerProposalV1 {
  readonly action_index: number;
  readonly action_text: string;
  readonly owner: string;
}

function isExactDisplayText(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value === value.trim() &&
    !/[\u0000-\u0008\u000B-\u001F\u007F]/.test(value)
  );
}

/**
 * Every result must satisfy isApprovalOwnerTextV1 in organization-protocol, which this package cannot import; a
 * services test pins that.
 */
export function canonicalProposedOwnerV1(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const owner = value.normalize("NFC").replace(/\s+/gu, " ").trim();
  if (owner.length === 0) return null;
  if (/[\p{Cc}\p{Cf}]/u.test(owner)) return null;
  return owner;
}

/** A brief with no proposals is returned as is, so its snapshot keeps its exact bytes. */
export function withoutProposedOwnersV1(brief: DecisionBrief): DecisionBrief {
  if (brief.actions.every((action) => action.owner === null)) return brief;
  return Object.freeze({
    ...brief,
    actions: Object.freeze(brief.actions.map((action) => action.owner === null ? action : Object.freeze({ ...action, owner: null }))),
  });
}

export function ownerProposalsV1(brief: DecisionBrief): readonly OwnerProposalV1[] {
  const proposals: OwnerProposalV1[] = [];
  for (const [action_index, action] of brief.actions.entries()) {
    if (action.owner === null || !isExactDisplayText(action.text)) continue;
    const owner = canonicalProposedOwnerV1(action.owner);
    if (owner !== null) proposals.push(Object.freeze({ action_index, action_text: action.text, owner }));
  }
  return Object.freeze(proposals);
}
