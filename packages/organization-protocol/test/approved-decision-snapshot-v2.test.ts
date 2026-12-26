import { describe, expect, it } from "vitest";
import { canonicalSha256 } from "@echo-brain/federation-protocol";
import {
  APPROVED_DECISION_SNAPSHOT_V2_KIND,
  validateApprovedDecisionSnapshotV2,
} from "../src/approved-decision-snapshot-v2.js";

function approvedPayload(): Record<string, unknown> {
  return {
    brief: {
      schema_version: 1,
      id: "brief-1",
      meeting: { id: "meeting-1", participants: [] },
      decisions: [
        {
          id: "decision-1",
          kind: "decision",
          text: "Ship the pilot.",
          subject: null,
          confidence: null,
          evidence: [{ meeting_id: "meeting-1", block_id: "block-1" }],
          status: "decided",
        },
      ],
      actions: [],
      rationales: [],
      provenance: {
        meeting_revision: "revision-1",
        processor: {
          kind: "decision-processor",
          adapter_id: "structured-text",
          instance_id: "default",
          version: "1.0.0",
        },
        generated_at: "2026-08-20T12:00:00.000Z",
      },
    },
    source: {
      adapter_id: "meeting-source",
      instance_id: "primary",
      external_id: "meeting-1",
    },
  };
}

function snapshot(): Record<string, unknown> {
  return {
    schema_version: 2,
    kind: APPROVED_DECISION_SNAPSHOT_V2_KIND,
    approval_id: "approval-1",
    approved_payload: approvedPayload(),
  };
}

// Moved unchanged from the retired human-act record input V1 test: the snapshot outlived it, and approval-decision V2 input carries it.
describe("approved decision snapshot v2", () => {
  it("closes the approved snapshot and detaches it from its input", () => {
    const input = snapshot();
    const validated = validateApprovedDecisionSnapshotV2(input);
    expect(validated).toEqual(input);
    expect(validated.approved_payload).not.toBe(input.approved_payload);
    for (const change of [
      { schema_version: 3 },
      { kind: "wrong" },
      { approval_id: "" },
      { approved_payload: { brief: approvedPayload().brief } },
      { approved_payload: { ...approvedPayload(), surface: "person-approval" } },
      { delivery_binding_id: "forbidden" },
    ]) {
      expect(() => validateApprovedDecisionSnapshotV2({ ...input, ...change }), JSON.stringify(change)).toThrow();
    }
    const zeroSignal = approvedPayload();
    const zeroBrief = zeroSignal.brief as Record<string, unknown>;
    zeroBrief.decisions = [];
    zeroBrief.actions = [];
    zeroBrief.rationales = [];
    expect(
      validateApprovedDecisionSnapshotV2({
        ...snapshot(),
        approved_payload: zeroSignal,
      }).approved_payload.brief.decisions,
    ).toEqual([]);
  });

  it("pins the bytes of an approved snapshot", () => {
    expect(canonicalSha256(validateApprovedDecisionSnapshotV2(snapshot()))).toBe(
      "sha256:57655c548855c015b8e7f206865c92935ad9b19801c78798f2db926755be3203",
    );
  });

  it("accepts a snapshot whose cited evidence passes 256 KiB: only the record store's capacity bounds it", () => {
    const payload = approvedPayload();
    const decision = (payload.brief as { decisions: Record<string, unknown>[] }).decisions[0]!;
    decision.evidence = Array.from({ length: 1_000 }, (_, n) => ({ meeting_id: "meeting-1", block_id: `block-${n}`, quote: "q".repeat(1_000) }));
    const large = { ...snapshot(), approved_payload: payload };
    expect(Buffer.byteLength(JSON.stringify(large))).toBeGreaterThan(256 * 1024);
    expect(validateApprovedDecisionSnapshotV2(large).approved_payload.brief.decisions[0]!.evidence).toHaveLength(1_000);
  });

  it("accepts neither accessors nor symbols, a null prototype, non-enumerable keys, NaN nor an unpaired surrogate", () => {
    const accessor = snapshot();
    Object.defineProperty(accessor, "approval_id", { enumerable: true, get: () => "approval-1" });
    expect(() => validateApprovedDecisionSnapshotV2(accessor)).toThrow();
    const symbol = Symbol("hidden");
    const withSymbol = snapshot();
    Object.defineProperty(withSymbol, symbol, { value: "hidden" });
    expect(() => validateApprovedDecisionSnapshotV2(withSymbol)).toThrow();
    const customPrototype = snapshot();
    Object.setPrototypeOf(customPrototype, null);
    expect(() => validateApprovedDecisionSnapshotV2(customPrototype)).toThrow();
    const nonEnumerable = snapshot();
    Object.defineProperty(nonEnumerable, "hidden", {
      enumerable: false,
      value: "hidden",
    });
    expect(() => validateApprovedDecisionSnapshotV2(nonEnumerable)).toThrow();
    const nonFinite = snapshot();
    ((nonFinite.approved_payload as Record<string, unknown>).brief as Record<string, unknown>).schema_version = Number.NaN;
    expect(() => validateApprovedDecisionSnapshotV2(nonFinite)).toThrow();
    const unpairedSurrogate = snapshot();
    unpairedSurrogate.approval_id = "approval-\ud800";
    expect(() => validateApprovedDecisionSnapshotV2(unpairedSurrogate)).toThrow();
  });
});
