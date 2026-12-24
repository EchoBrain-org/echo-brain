import { coreRuntimeIdentityV1, annotateCoreRuntimeV1, observeCoreRuntimeV1 } from "@echo-brain/organization-authority-kernel/shared/core-runtime-observation-v1";
import { canonicalSha256 } from "@echo-brain/federation-protocol";
import {
  AdapterError,
  assertCanonicalDecisionSet,
  MeetingSourceBridgeV1,
  meetingFromSourceEnvelopeV1,
  pullAndAdmitSourceBatchV1,
  type DecisionProcessorAdapter,
  type DecisionSet,
  type MeetingDocument,
  type MeetingSourceAdapter,
  type MeetingSourceContentV1,
  type SourceAdmissionBindingV1,
  type SourceAdmissionScopeV1,
} from "../core/index.js";
import type { AdmittedMeetingSourceCursorPolicyV1 } from "./admitted-meeting-source-cursor-policy-v1.js";
import type { ExtractionAttemptKeyV1, ExtractionAttemptReservationV1, ExtractionAttemptStoreV1 } from "./extraction-attempt-store-v1.js";
import { classifyExtractionFailureStageV1, freeRetryExtractionFailureV1, type ExtractionFailureStageV1 } from "./extraction-failure-stage-v1.js";
import {
  reviewInputSha256V1,
  reviewLineageIdV1,
  legacyRestrictedReviewerReviewPolicySnapshotV1,
  type ReviewPolicySnapshotV1,
} from "./review-lineage-semantics.js";

const MAXIMUM_PULL_LIMIT = 1;
/** Longer than one 600 s extraction silence period; an extraction still streaming past it can be parked as interrupted. */
const EXTRACTION_IN_FLIGHT_MS = 660_000;

export interface AdmittedMeetingProcessingAdmissionV1 {
  readonly source: {
    readonly adapter_id: string;
    readonly instance_id: string;
    readonly version: string;
    readonly cursor: string;
    /** Immutable: it does not move with the cursor. */
    readonly cutoff_at: string;
  };
  readonly processor: {
    readonly adapter_id: string;
    readonly instance_id: string;
    readonly version: string;
    readonly configuration_sha256: string;
  };
}

/**
 * `advanceCursor` must compare with the durable cursor, so a stale runner can never overwrite a newer checkpoint. A
 * queue changed since the pull only by other imports may still be accepted while the pulled one is queued; the advance
 * must keep those changes.
 */
export interface AuthorityMeetingProcessingStateV1 {
  readAdmission(): Promise<AdmittedMeetingProcessingAdmissionV1>;
  readFrozenCandidateForSourceRevision(input: {
    readonly external_id: string;
    readonly canonical_revision: string;
  }): Promise<FrozenMeetingProcessingCandidateSnapshotV1 | undefined>;
  readFrozenCandidateForReviewInput(input: {
    readonly review_lineage_id: string;
    readonly review_input_sha256: string;
  }): Promise<FrozenMeetingProcessingCandidateSnapshotV1 | undefined>;
  stageCandidate(
    input: MeetingProcessingCandidateSnapshotInputV1,
  ): Promise<MeetingProcessingCandidateV1>;
  advanceCursor(input: {
    readonly expected_cursor: string;
    readonly next_cursor: string;
  }): Promise<"advanced" | "state_drift" | "revoked">;
  /**
   * Returns the stage it holds: the stored one while the key and attempt are unchanged. Must never move the cursor, and
   * must park nothing once the pull no longer applies, so a cancelled import leaves no parked revision.
   */
  holdExtraction(input: HoldExtractionInputV1): Promise<ExtractionFailureStageV1>;
  listHeldExtractions(): Promise<readonly HeldExtractionV1[]>;
  readHeldMeeting(held: HeldExtractionV1): Promise<MeetingDocument>;
  releaseHeldExtraction(held: HeldExtractionV1): Promise<void>;
}

export interface HoldExtractionInputV1 {
  readonly meeting: MeetingDocument;
  readonly key: ExtractionAttemptKeyV1;
  readonly attempt: number;
  readonly failure_stage: ExtractionFailureStageV1;
  readonly expected_cursor?: string;
  readonly next_cursor?: string;
}

/** Identifiers and an allowlisted stage only, never meeting text. */
export interface HeldExtractionV1 {
  readonly external_id: string;
  readonly source_id: string;
  readonly revision_id: string;
  readonly key: ExtractionAttemptKeyV1;
  readonly attempt: number;
  readonly failure_stage: ExtractionFailureStageV1;
  readonly held_at: string;
}

export interface MeetingProcessingCandidateSnapshotInputV1 {
  readonly admission: AdmittedMeetingProcessingAdmissionV1;
  readonly meeting: MeetingDocument;
  readonly decisions: DecisionSet;
  readonly review_policy: ReviewPolicySnapshotV1;
  readonly next_cursor?: string;
}

interface MeetingProcessingCandidateBaseV1 {
  readonly candidate_id: string;
  readonly candidate_semantic_sha256: string;
  readonly review_lineage_id: string;
  readonly review_input_sha256: string;
  readonly review_semantic_sha256: string;
}

export interface ActionableMeetingProcessingCandidateV1
  extends MeetingProcessingCandidateBaseV1 {
  readonly disposition: "actionable";
  readonly approval_id: string;
  readonly stage_command_id: string;
  readonly state: "queued" | "staged" | "superseded";
}

export interface NonActionableMeetingProcessingCandidateV1
  extends MeetingProcessingCandidateBaseV1 {
  readonly disposition: "coalesced" | "no_signals";
  readonly approval_id: null;
  readonly stage_command_id: null;
  readonly state: "coalesced" | "no_signals";
}

export type MeetingProcessingCandidateV1 =
  | ActionableMeetingProcessingCandidateV1
  | NonActionableMeetingProcessingCandidateV1;

export type FrozenMeetingProcessingCandidateSnapshotV1 = MeetingProcessingCandidateV1 & {
  readonly admission: AdmittedMeetingProcessingAdmissionV1;
  readonly meeting: MeetingDocument;
  readonly decisions: DecisionSet;
};

export interface ApprovalWorkflowStageInputV1 {
  readonly admission: AdmittedMeetingProcessingAdmissionV1;
  readonly candidate: ActionableMeetingProcessingCandidateV1;
  readonly meeting: MeetingDocument;
  readonly decisions: DecisionSet;
}

export type ApprovalWorkflowStageResultV1 =
  | { readonly kind: "staged"; readonly stage_id: string }
  | { readonly kind: "revoked" }
  | { readonly kind: "state_drift" };

/** `stage` runs after the candidate commits and before the cursor advances: never rely on rows the advance writes. */
export interface ApprovalWorkflowStagerV1 {
  stage(
    input: ApprovalWorkflowStageInputV1,
    context?: { readonly signal: AbortSignal },
  ): Promise<ApprovalWorkflowStageResultV1>;
  /** `true` means more may be left to freeze now. */
  reconcilePendingDeliveries(
    context?: { readonly signal: AbortSignal },
  ): Promise<boolean | void>;
}

export type AdmittedMeetingProcessingCycleResultV1 =
  | {
      readonly kind: "empty";
      readonly cursor_advanced: false;
    }
  | {
      readonly kind: "empty_cursor_advanced";
      readonly cursor_advanced: true;
    }
  | {
      readonly kind: "empty_cursor_not_advanced";
      readonly reason: "revoked" | "state_drift";
      readonly cursor_advanced: false;
    }
  | {
      readonly kind: "no_signals";
      readonly cursor_advanced: false;
    }
  | {
      readonly kind: "no_signals_cursor_advanced";
      readonly cursor_advanced: true;
    }
  | {
      readonly kind: "no_signals_cursor_not_advanced";
      readonly reason: "revoked" | "state_drift";
      readonly cursor_advanced: false;
    }
  | {
      readonly kind: "staged";
      readonly stage_id: string;
      readonly cursor_advanced: boolean;
    }
  | {
      readonly kind: "not_staged";
      readonly reason: "revoked" | "state_drift";
      readonly cursor_advanced: false;
    }
  | {
      readonly kind: "staged_cursor_not_advanced";
      readonly stage_id: string;
      readonly reason: "revoked" | "state_drift";
      readonly cursor_advanced: false;
    }
  | {
      readonly kind: "already_processed";
      readonly cursor_advanced: boolean;
    }
  | {
      readonly kind: "already_processed_cursor_not_advanced";
      readonly reason: "revoked" | "state_drift";
      readonly cursor_advanced: false;
    }
  | {
      readonly kind: "held";
      readonly stage: ExtractionFailureStageV1;
      readonly cursor_advanced: boolean;
    }
  | {
      readonly kind: "in_flight";
      readonly cursor_advanced: false;
    }
  | {
      readonly kind: "retry_scheduled";
      readonly stage: ExtractionFailureStageV1;
      readonly cursor_advanced: false;
    };

export interface AdmittedMeetingProcessingCycleV1Options {
  readonly source: MeetingSourceAdapter;
  readonly source_ingestion: SourceAdmissionBindingV1<MeetingSourceContentV1>;
  readonly processor: DecisionProcessorAdapter;
  readonly state: AuthorityMeetingProcessingStateV1;
  readonly stager: ApprovalWorkflowStagerV1;
  readonly source_cursor_policy: AdmittedMeetingSourceCursorPolicyV1;
  readonly extraction_attempts: ExtractionAttemptStoreV1;
}

function automaticMeetingSourceAdmission(
  binding: SourceAdmissionBindingV1<MeetingSourceContentV1>,
): SourceAdmissionBindingV1<MeetingSourceContentV1> {
  const requireAutomatic = (scope: SourceAdmissionScopeV1): SourceAdmissionScopeV1 => {
    if (scope.analysis_policy !== "automatic") throw new Error("automatic meeting processing requires automatic source analysis policy");
    return scope;
  };
  const scope = binding.scope;
  return {
    store: binding.store,
    scope: typeof scope === "function" ? (source) => requireAutomatic(scope(source)) : requireAutomatic(scope),
  };
}

function assertAdmissionMatchesAdapters(
  admission: AdmittedMeetingProcessingAdmissionV1,
  source: MeetingSourceAdapter,
  processor: DecisionProcessorAdapter,
  sourceCursorPolicy: AdmittedMeetingSourceCursorPolicyV1,
): void {
  if (
    source.identity.adapter_id !== admission.source.adapter_id ||
    source.identity.instance_id !== admission.source.instance_id ||
    source.identity.version !== admission.source.version
  ) {
    throw new Error(
      "admitted meeting source adapter differs from the admitted source",
    );
  }
  if (
    processor.identity.adapter_id !== admission.processor.adapter_id ||
    processor.identity.instance_id !== admission.processor.instance_id ||
    processor.identity.version !== admission.processor.version
  ) {
    throw new Error(
      "admitted decision processor adapter differs from the admitted decision processor",
    );
  }
  if (
    new Date(admission.source.cutoff_at).toISOString() !==
      admission.source.cutoff_at
  ) {
    throw new Error("admitted meeting-processing admission has an invalid source cutoff");
  }
  sourceCursorPolicy.assert_live_cursor(admission.source.cursor);
}

function inputFingerprint(
  meeting: MeetingDocument,
  processor: DecisionProcessorAdapter,
): string {
  return `clean-live-v1:${JSON.stringify([
    meeting.provenance.source.adapter_id,
    meeting.provenance.source.instance_id,
    meeting.provenance.source.version,
    meeting.provenance.external_id,
    meeting.provenance.canonical_revision,
    meeting.provenance.normalizer_version,
    processor.identity.instance_id,
    processor.identity.version,
  ])}`;
}

/** One paid attempt per key: provider revisions, observation times and moving cursors must stay out of it. */
function extractionAttemptKeyV1(
  admission: AdmittedMeetingProcessingAdmissionV1,
  meeting: MeetingDocument,
): ExtractionAttemptKeyV1 {
  return {
    admission_sha256: canonicalSha256({
      schema_version: 1,
      kind: "echo-meeting-extraction-admission-v1",
      source: {
        adapter_id: admission.source.adapter_id,
        instance_id: admission.source.instance_id,
        version: admission.source.version,
        cutoff_at: admission.source.cutoff_at,
      },
      processor: { ...admission.processor },
    }),
    review_lineage_id: reviewLineageIdV1({
      adapter_id: meeting.provenance.source.adapter_id,
      instance_id: meeting.provenance.source.instance_id,
      external_id: meeting.provenance.external_id,
    }),
    review_input_sha256: reviewInputSha256V1({
      meeting,
      processor: {
        adapter_id: admission.processor.adapter_id,
        instance_id: admission.processor.instance_id,
        version: admission.processor.version,
        configuration_sha256: admission.processor.configuration_sha256,
      },
    }),
  };
}

/** A pending reservation here is already older than the in-flight lease. */
function blockedExtractionStageV1(
  blocked: Extract<ExtractionAttemptReservationV1, { readonly status: "blocked" }>,
): ExtractionFailureStageV1 {
  if (blocked.outcome === "pending") return "interrupted";
  if (blocked.outcome === "succeeded") return "output_not_saved";
  return blocked.failure_code === "cancelled" ? "cancelled" : "not_recorded";
}

function operationContext(
  signal: AbortSignal | undefined,
): { readonly signal: AbortSignal } | undefined {
  return signal === undefined ? undefined : { signal };
}

function rebindDecisionsToRevision(
  frozen: DecisionSet,
  frozenMeeting: MeetingDocument,
  meeting: MeetingDocument,
): DecisionSet {
  const frozenPromptBlocks = frozenMeeting.content.filter(
    (block) => block.text.trim().length > 0,
  );
  const currentPromptBlocks = meeting.content.filter(
    (block) => block.text.trim().length > 0,
  );
  if (frozenPromptBlocks.length !== currentPromptBlocks.length) {
    throw new Error("reused decision input no longer matches the meeting");
  }
  const contentByFrozenId = new Map(
    frozenPromptBlocks.map((block, index) => {
      const current = currentPromptBlocks[index];
      if (
        current === undefined ||
        current.kind !== block.kind ||
        current.text !== block.text
      ) {
        throw new Error("reused decision input no longer matches the meeting");
      }
      return [block.id, current] as const;
    }),
  );
  return {
    ...frozen,
    meeting_id: meeting.id,
    meeting_revision: meeting.provenance.canonical_revision,
    signals: frozen.signals.map((signal) => ({
      // Keep the original extraction's signal ids: rationale links point at them.
      ...signal,
      evidence: signal.evidence.map((evidence) => {
        const block = contentByFrozenId.get(evidence.block_id);
        if (block === undefined) {
          throw new Error("reused decision evidence does not resolve to the meeting");
        }
        const {
          started_at: _previousStartedAt,
          ended_at: _previousEndedAt,
          ...stableEvidence
        } = evidence;
        return {
          ...stableEvidence,
          meeting_id: meeting.id,
          block_id: block.id,
          ...(block.started_at === undefined
            ? {}
            : { started_at: block.started_at }),
          ...(block.ended_at === undefined ? {} : { ended_at: block.ended_at }),
        };
      }),
    })),
  };
}

/**
 * The cursor advances only after an empty provider page, a durably recorded candidate, or a durably parked failure. An
 * aborted run parks nothing: the next poll parks its revision as `cancelled`.
 */
export class AdmittedMeetingProcessingCycleV1 {
  constructor(private readonly options: AdmittedMeetingProcessingCycleV1Options) {}

  runOnce(signal?: AbortSignal): Promise<AdmittedMeetingProcessingCycleResultV1> {
    return this.run(() => this.processSource(signal), signal);
  }

  /** Re-runs a parked revision from custody: it must never pull from the provider or move the cursor. */
  retryHeldOnce(signal?: AbortSignal): Promise<AdmittedMeetingProcessingCycleResultV1> {
    return this.run(() => this.retryHeld(signal), signal);
  }

  private async run(
    work: () => Promise<AdmittedMeetingProcessingCycleResultV1>,
    signal: AbortSignal | undefined,
  ): Promise<AdmittedMeetingProcessingCycleResultV1> {
    let result: AdmittedMeetingProcessingCycleResultV1;
    try { result = await work(); }
    catch (error) {
      if (error instanceof AdapterError && signal?.aborted !== true) {
        await this.options.stager.reconcilePendingDeliveries(operationContext(signal));
      }
      throw error;
    }
    // After source work, so a broken older card cannot keep the next meeting from being admitted.
    await this.options.stager.reconcilePendingDeliveries(operationContext(signal));
    return result;
  }

  private async retryHeld(
    signal: AbortSignal | undefined,
  ): Promise<AdmittedMeetingProcessingCycleResultV1> {
    signal?.throwIfAborted();
    const admission = await this.options.state.readAdmission();
    assertAdmissionMatchesAdapters(
      admission,
      this.options.source,
      this.options.processor,
      this.options.source_cursor_policy,
    );
    const attempts = this.options.extraction_attempts;
    const held = (await this.options.state.listHeldExtractions()).find((row) => attempts.inspect(row.key)?.retry_authorized === true);
    if (held === undefined) return { kind: "empty", cursor_advanced: false };
    const meeting = await this.options.state.readHeldMeeting(held);
    const key = extractionAttemptKeyV1(admission, meeting);
    if (
      key.admission_sha256 !== held.key.admission_sha256 ||
      key.review_lineage_id !== held.key.review_lineage_id ||
      key.review_input_sha256 !== held.key.review_input_sha256
    ) {
      throw new Error("held extraction key differs from its custody");
    }
    const frozen = await this.options.state.readFrozenCandidateForSourceRevision({
      external_id: meeting.provenance.external_id,
      canonical_revision: meeting.provenance.canonical_revision,
    });
    if (frozen !== undefined) await this.options.state.releaseHeldExtraction(held);
    return this.processMeeting(admission, meeting, frozen, undefined, signal, true);
  }

  private async processSource(
    signal: AbortSignal | undefined,
  ): Promise<AdmittedMeetingProcessingCycleResultV1> {
    if (signal?.aborted === true) {
      throw signal.reason instanceof Error
        ? signal.reason
        : new Error("admitted meeting-processing cycle was cancelled");
    }
    const admission = await this.options.state.readAdmission();
    assertAdmissionMatchesAdapters(
      admission,
      this.options.source,
      this.options.processor,
      this.options.source_cursor_policy,
    );
    annotateCoreRuntimeV1({ cursor: coreRuntimeIdentityV1("source_cursor", admission.source.cursor) });
    const sourceBatch = await observeCoreRuntimeV1("source_poll", () => pullAndAdmitSourceBatchV1({
      source: new MeetingSourceBridgeV1(this.options.source),
      request: { cursor: admission.source.cursor, limit: MAXIMUM_PULL_LIMIT },
      admission: automaticMeetingSourceAdmission(this.options.source_ingestion),
      context: operationContext(signal),
    }));
    const batch = { meetings: sourceBatch.sources.map(meetingFromSourceEnvelopeV1), next_cursor: sourceBatch.next_cursor };
    const meeting = batch.meetings[0];
    if (meeting === undefined) {
      if (
        batch.next_cursor === undefined ||
        batch.next_cursor === admission.source.cursor
      ) {
        return { kind: "empty", cursor_advanced: false };
      }
      const advanced = await this.advanceCursor({
        expected_cursor: admission.source.cursor,
        next_cursor: batch.next_cursor,
      });
      return advanced === "advanced"
        ? { kind: "empty_cursor_advanced", cursor_advanced: true }
        : { kind: "empty_cursor_not_advanced", reason: advanced, cursor_advanced: false };
    }
    const frozen = await this.options.state.readFrozenCandidateForSourceRevision({
      external_id: meeting.provenance.external_id,
      canonical_revision: meeting.provenance.canonical_revision,
    });
    return this.processMeeting(admission, meeting, frozen, batch.next_cursor, signal);
  }

  private async processMeeting(
    admission: AdmittedMeetingProcessingAdmissionV1,
    meeting: MeetingDocument,
    frozen: FrozenMeetingProcessingCandidateSnapshotV1 | undefined,
    nextCursor: string | undefined,
    signal: AbortSignal | undefined,
    fromCustody = false,
  ): Promise<AdmittedMeetingProcessingCycleResultV1> {
    const reviewPolicy = legacyRestrictedReviewerReviewPolicySnapshotV1;
    annotateCoreRuntimeV1({ meeting_id: coreRuntimeIdentityV1("meeting", meeting.id), source_revision: coreRuntimeIdentityV1("source_revision", JSON.stringify([meeting.provenance.external_id, meeting.provenance.canonical_revision])) });
    if (frozen !== undefined) {
      if (frozen.disposition === "actionable" && frozen.state === "queued") {
        // This poll's cursor, which its next cursor was computed from; the snapshot's own cursor may be older.
        return this.stageAndAdvance(
          frozen,
          admission,
          frozen.meeting,
          frozen.decisions,
          nextCursor,
          signal,
        );
      }
      return this.finishWithoutStage("already_processed", admission, nextCursor);
    }
    const extraction = await this.extractOrHold(admission, meeting, nextCursor, signal, fromCustody);
    if ("done" in extraction) return extraction.done;
    const { decisions } = extraction;
    const candidate: MeetingProcessingCandidateV1 = await observeCoreRuntimeV1("candidate_persist", async () => {
      const saved = await this.options.state.stageCandidate({
        // A retry never moves the cursor, so an import queued during its extraction must not discard the paid result.
        admission: fromCustody ? await this.options.state.readAdmission() : admission,
        meeting,
        decisions,
        review_policy: reviewPolicy,
        next_cursor: nextCursor,
      });
      annotateCoreRuntimeV1({ result: saved.disposition === 'no_signals' ? 'empty' : saved.disposition === 'coalesced' ? 'coalesced' : 'published',
        ...(saved.disposition === 'actionable' ? { approval_id: coreRuntimeIdentityV1('approval', saved.approval_id) } : {}) });
      return saved;
    });
    if (candidate.disposition !== "actionable") {
      return candidate.disposition === "no_signals"
        ? this.finishWithoutStage(
            "no_signals",
            admission,
            nextCursor,
          )
        : this.finishWithoutStage(
            "already_processed",
            admission,
            nextCursor,
          );
    }
    return this.stageAndAdvance(
      candidate,
      admission,
      meeting,
      decisions,
      nextCursor,
      signal,
    );
  }

  private async extractOrHold(
    admission: AdmittedMeetingProcessingAdmissionV1,
    meeting: MeetingDocument,
    nextCursor: string | undefined,
    signal: AbortSignal | undefined,
    fromCustody: boolean,
  ): Promise<{ readonly decisions: DecisionSet } | { readonly done: AdmittedMeetingProcessingCycleResultV1 }> {
    const extractionKey = extractionAttemptKeyV1(admission, meeting);
    const reusable =
      await this.options.state.readFrozenCandidateForReviewInput({
        review_lineage_id: extractionKey.review_lineage_id,
        review_input_sha256: extractionKey.review_input_sha256,
      });
    if (reusable !== undefined) {
      const rebound = rebindDecisionsToRevision(
        reusable.decisions,
        reusable.meeting,
        meeting,
      );
      return { decisions: rebound };
    }

    signal?.throwIfAborted();
    // Reserve only after source custody and both frozen-result reuse paths have run.
    const attempts = this.options.extraction_attempts;
    // A retry from custody parks whatever the cursor did.
    const pulled = fromCustody ? {} : { expected_cursor: admission.source.cursor, next_cursor: nextCursor };
    const claim = attempts.reserve(extractionKey);
    annotateCoreRuntimeV1({ attempt: claim.attempt });
    if (claim.status === "blocked") {
      // It may still be running in another process: never race its paid result.
      if (claim.outcome === "pending" && Date.now() - Date.parse(claim.reserved_at) < EXTRACTION_IN_FLIGHT_MS) {
        return { done: { kind: "in_flight", cursor_advanced: false } };
      }
      const stage = await this.options.state.holdExtraction({
        meeting, key: extractionKey, attempt: claim.attempt, failure_stage: blockedExtractionStageV1(claim), ...pulled,
      });
      return { done: await this.finishHeld(stage, admission, nextCursor) };
    }
    let receivedOutput = false;
    let extracted: DecisionSet;
    try {
      extracted = await this.options.processor.extract(
        meeting,
        {
          processor_version: this.options.processor.identity.version,
          input_fingerprint: inputFingerprint(meeting, this.options.processor),
        },
        operationContext(signal),
      );
      receivedOutput = true;
      assertCanonicalDecisionSet(
        extracted,
        meeting,
        this.options.processor.identity,
      );
    } catch (error) {
      const aborted = signal?.aborted === true;
      const complete = () => attempts.complete({
        key: extractionKey,
        attempt: claim.attempt,
        claim_id: claim.claim_id,
        outcome: "failed",
        failure_code: aborted ? "cancelled"
          : receivedOutput ? "invalid_output"
          : error instanceof AdapterError ? error.code : "unknown",
      });
      if (aborted) { complete(); throw error; }
      const failure = { aborted, received_output: receivedOutput };
      const failureStage = classifyExtractionFailureStageV1(error, failure);
      // A crash before the grant leaves a failed attempt, which the next poll parks as not_recorded.
      if (!fromCustody && claim.attempt === 1 && freeRetryExtractionFailureV1(error, failure)) {
        complete();
        attempts.authorizeRetry({ key: extractionKey, expected_attempt: claim.attempt, expected_outcome: "failed" });
        return { done: { kind: "retry_scheduled", stage: failureStage, cursor_advanced: false } };
      }
      // Park before closing the attempt, so a crash between them parks again later without a model call.
      let stage: ExtractionFailureStageV1;
      try {
        stage = await this.options.state.holdExtraction({
          meeting, key: extractionKey, attempt: claim.attempt, ...pulled, failure_stage: failureStage,
        });
      } catch (holdError) {
        complete();
        if (error instanceof Error) error.cause ??= holdError;
        throw error;
      }
      complete();
      return { done: await this.finishHeld(stage, admission, nextCursor) };
    }
    // Closed before the candidate is saved: a later failure must not repeat the paid call.
    attempts.complete({
      key: extractionKey,
      attempt: claim.attempt,
      claim_id: claim.claim_id,
      outcome: "succeeded",
    });
    return { decisions: extracted };
  }

  private async stageAndAdvance(
    candidate: ActionableMeetingProcessingCandidateV1,
    admission: AdmittedMeetingProcessingAdmissionV1,
    meeting: MeetingDocument,
    decisions: DecisionSet,
    nextCursor: string | undefined,
    signal: AbortSignal | undefined,
  ): Promise<AdmittedMeetingProcessingCycleResultV1> {
    annotateCoreRuntimeV1({ approval_id: coreRuntimeIdentityV1("approval", candidate.approval_id) });
    let staged: Awaited<ReturnType<ApprovalWorkflowStagerV1["stage"]>>;
    try {
      staged = await this.options.stager.stage(
        { admission, candidate, meeting, decisions },
        operationContext(signal),
      );
    } catch (error) {
      // The candidate is already durable, so intake moves on: one proposal defect must not block later meetings. The
      // freeze failure stays the reported error, even when this advance fails.
      if (signal?.aborted !== true) {
        await this.advanceAfterStageFailure(admission, nextCursor).catch(() => undefined);
      }
      throw error;
    }
    if (staged.kind !== "staged") {
      return {
        kind: "not_staged",
        reason: staged.kind,
        cursor_advanced: false,
      };
    }
    if (
      nextCursor === undefined ||
      nextCursor === admission.source.cursor
    ) {
      return {
        kind: "staged",
        stage_id: staged.stage_id,
        cursor_advanced: false,
      };
    }
    const advanced = await this.advanceCursor({
      expected_cursor: admission.source.cursor,
      next_cursor: nextCursor,
    });
    if (advanced !== "advanced") {
      return {
        kind: "staged_cursor_not_advanced",
        stage_id: staged.stage_id,
        reason: advanced,
        cursor_advanced: false,
      };
    }
    return { kind: "staged", stage_id: staged.stage_id, cursor_advanced: true };
  }

  private async advanceAfterStageFailure(
    admission: AdmittedMeetingProcessingAdmissionV1,
    nextCursor: string | undefined,
  ): Promise<void> {
    if (nextCursor === undefined || nextCursor === admission.source.cursor) return;
    await this.advanceCursor({
      expected_cursor: admission.source.cursor,
      next_cursor: nextCursor,
    });
  }

  private async finishHeld(
    stage: ExtractionFailureStageV1,
    admission: AdmittedMeetingProcessingAdmissionV1,
    nextCursor: string | undefined,
  ): Promise<AdmittedMeetingProcessingCycleResultV1> {
    if (nextCursor === undefined || nextCursor === admission.source.cursor) {
      return { kind: "held", stage, cursor_advanced: false };
    }
    const advanced = await this.advanceCursor({
      expected_cursor: admission.source.cursor,
      next_cursor: nextCursor,
    });
    return { kind: "held", stage, cursor_advanced: advanced === "advanced" };
  }

  private async finishWithoutStage(
    kind: "no_signals" | "already_processed",
    admission: AdmittedMeetingProcessingAdmissionV1,
    nextCursor: string | undefined,
  ): Promise<AdmittedMeetingProcessingCycleResultV1> {
    if (nextCursor === undefined || nextCursor === admission.source.cursor) {
      return { kind, cursor_advanced: false };
    }
    const advanced = await this.advanceCursor({
      expected_cursor: admission.source.cursor,
      next_cursor: nextCursor,
    });
    if (advanced === "advanced") {
      return kind === "no_signals"
        ? { kind: "no_signals_cursor_advanced", cursor_advanced: true }
        : { kind: "already_processed", cursor_advanced: true };
    }
    return kind === "no_signals"
      ? {
          kind: "no_signals_cursor_not_advanced",
          reason: advanced,
          cursor_advanced: false,
        }
      : {
          kind: "already_processed_cursor_not_advanced",
          reason: advanced,
          cursor_advanced: false,
        };
  }

  private advanceCursor(
    input: Parameters<AuthorityMeetingProcessingStateV1["advanceCursor"]>[0],
  ): ReturnType<AuthorityMeetingProcessingStateV1["advanceCursor"]> {
    return observeCoreRuntimeV1("source_cursor", async () => {
      const advanced = await this.options.state.advanceCursor(input);
      annotateCoreRuntimeV1({ result: advanced === "advanced" ? "advanced" : "retry_pending" });
      return advanced;
    });
  }
}
