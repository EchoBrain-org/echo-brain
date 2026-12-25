import type { OrganizationAuthoritySigner } from "@echo-brain/organization-authority-kernel/application/ports/organization-authority-signer";
import type { AppendV4RecordInput, AppendedV4Record } from "@echo-brain/organization-record/organization-record-api-v1";
import type { ApprovalWorkflowStateV1 } from "../admitted-meeting-processing/approval-workflow-state-v1.js";

/** `uncertain`: the provider call's outcome is unknown, so wait for a later normal wake, not an immediate retry. */
export type ApprovalPresentationReconciliationResultV1 =
  | "rendered"
  | "idle"
  | "uncertain";

export interface ApprovalWorkflowProcessingV1 {
  recoverV4Appends(signal: AbortSignal): Promise<void>;
  appendFinalizedApprovalsToV4(signal: AbortSignal): Promise<void>;
  /** Must never be needed to make an approval terminal or a record durable. */
  reconcileApprovalPresentations?(
    signal: AbortSignal,
  ): Promise<ApprovalPresentationReconciliationResultV1 | void>;
}

export interface ApprovalWorkflowContextV1 {
  readonly state: ApprovalWorkflowStateV1;
  readonly record_append: { append(input: AppendV4RecordInput): Promise<AppendedV4Record> };
  readonly signer: OrganizationAuthoritySigner;
  readonly coordinates: {
    readonly authority_id: string;
    readonly organization_id: string;
    readonly state_lineage_id: string;
  };
  readonly next_envelope_id: () => string;
  /**
   * Call it only after the terminal action is durably queued. It may be a no-op, and its failure must never change the
   * surface's acknowledgement.
   */
  readonly on_terminal_action_queued?: () => void;
}
