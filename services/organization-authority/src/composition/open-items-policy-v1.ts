/**
 * Every open-items operation asks these functions; nothing else decides access. An outside item's words stay behind
 * `opens_item`.
 */
export interface OpenItemFactsV1 {
  readonly viewer: string;                     // membership ids throughout
  readonly approver: string;
  readonly owner: string;
  readonly approver_active: boolean;
  readonly owner_active: boolean;
  /**
   * `sent_at` alone does not answer this: Send also sets it on the items it dismisses. An item reopened since counts
   * as sent. A chat draft counts only when Send included it.
   */
  readonly sent_to_owner: boolean;
  readonly state: 'unsent' | 'open' | 'done' | 'not_relevant';
  /** By the exact record check, now. */
  readonly reads_decision: boolean;
  readonly leads_decision_project: boolean;
  /** Absent when no open was tried. */
  readonly opens_item?: boolean;
  /** `approver` is its creator. It has no project, so `reads_decision` and `leads_decision_project` are false. */
  readonly from_chat: boolean;
}
export interface OpenItemAccessV1 {
  readonly see_row: boolean;
  readonly see_decision: boolean;
  readonly see_outside: boolean;
  readonly set_state: boolean;
  readonly assign: boolean;
  readonly edit: boolean;
  readonly send: boolean;
  /** Final: nobody sets its state or hands it on. */
  readonly dismissed_draft: boolean;
  readonly waits_on: 'owner' | 'approver' | 'leads';
  readonly waits_on_viewer: boolean;
}
export function openItemAccessV1(facts: OpenItemFactsV1): OpenItemAccessV1 {
  const owner = facts.viewer === facts.owner;
  const approver = facts.viewer === facts.approver;
  const unsent = facts.state === 'unsent';
  const closed = facts.state === 'done' || facts.state === 'not_relevant';
  const waits_on = !unsent && facts.owner_active ? 'owner' as const : facts.approver_active ? 'approver' as const : 'leads' as const;
  const chat = facts.from_chat;
  const reads_decision = !chat && facts.reads_decision;
  const leads = !chat && facts.leads_decision_project;
  // `sent_to_owner` is exactly whether Send included it, so a draft its creator dismissed stays its creator's alone.
  const dismissed_draft = chat && !unsent && !facts.sent_to_owner;
  const see_row = reads_decision || (owner && facts.sent_to_owner) || (chat && approver);
  return Object.freeze({
    see_row,
    // An owner who cannot read the decision sees who sent the item, never the decision itself.
    see_decision: openItemDecisionAccessV1({ reads_decision }).see_decision,
    see_outside: see_row && facts.opens_item === true,
    set_state: see_row && !unsent && !dismissed_draft && (approver || owner),
    assign: see_row && !dismissed_draft && (unsent ? approver : approver || owner || leads),
    edit: chat && approver && !closed && !dismissed_draft,
    send: chat && approver && unsent,
    dismissed_draft,
    waits_on,
    waits_on_viewer: see_row && !closed && (waits_on === 'owner' ? owner : waits_on === 'approver' ? approver : leads),
  });
}

export function openItemDecisionAccessV1(facts: { readonly reads_decision: boolean }): { readonly see_decision: boolean } {
  return Object.freeze({ see_decision: facts.reads_decision });
}

export function openItemSendAccessV1(facts: { readonly viewer: string; readonly approver: string; readonly reads_decision: boolean }): { readonly send: boolean } {
  return Object.freeze({ send: facts.viewer === facts.approver && facts.reads_decision });
}
