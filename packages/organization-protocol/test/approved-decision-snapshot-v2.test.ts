import { describe, expect, it } from "vitest";
import {
  approvedDecisionSnapshotV2Sha256,
  validateApprovedDecisionSnapshotV2,
} from "../src/approved-decision-snapshot-v2.js";
import { approvedSnapshot, digest } from "./fixtures/record-v4-fixture.js";

function snapshot(): Record<string, unknown> {
  return structuredClone(approvedSnapshot("approval-1", 1)) as unknown as Record<string, unknown>;
}
const approvedPayload = () => snapshot().approved_payload as Record<string, unknown>;

function mutate<T extends Record<string, unknown>>(
  value: T,
  key: string,
  replacement: unknown,
): T {
  return { ...structuredClone(value), [key]: replacement } as T;
}

// Moved unchanged from the retired human-act record input V1 test: the snapshot outlived it, and approval-decision V2 input carries it.
describe("approved decision snapshot v2", () => {
  it("closes and hashes the approved snapshot without claiming to derive frozen content digests", () => {
    const input = snapshot();
    const validated = validateApprovedDecisionSnapshotV2(input);
    expect(validated).not.toBe(input);
    expect(validated.approved_payload.alternatives).toEqual([]);
    expect(validated.approved_payload.links).toBeNull();
    const baseline = approvedDecisionSnapshotV2Sha256(validated);
    expect(baseline).toBe(
      "sha256:daf172ca8de972cb19bb818f1d302f61fcaaf631d1fd387e7f3128850ed0b925",
    );
    const changes: Record<string, unknown> = {
      schema_version: 3,
      kind: "wrong",
      approval_id: "approval-2",
      staged_content_sha256: digest("1"),
      final_content_sha256: digest("2"),
      payload_contract_id: "wrong",
      approved_payload: { ...approvedPayload(), surface: "another-surface" },
    };
    for (const [key, replacement] of Object.entries(changes)) {
      const changed = mutate(input, key, replacement);
      if (key === "staged_content_sha256" || key === "final_content_sha256" || key === "approval_id" || key === "approved_payload") {
        expect(approvedDecisionSnapshotV2Sha256(validateApprovedDecisionSnapshotV2(changed))).not.toBe(baseline);
      } else {
        expect(() => validateApprovedDecisionSnapshotV2(changed)).toThrow();
      }
    }
    expect(() => validateApprovedDecisionSnapshotV2({ ...input, delivery_binding_id: "forbidden" })).toThrow();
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

  it("accepts a snapshot whose cited evidence passes 256 KiB: only the record store's capacity bounds it", () => {
    const payload = approvedPayload();
    const decision = (payload.brief as { decisions: Record<string, unknown>[] }).decisions[0]!;
    decision.evidence = Array.from({ length: 1_000 }, (_, n) => ({ meeting_id: "meeting-approval-1", block_id: `block-${n}`, quote: "q".repeat(1_000) }));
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
