import { TELEMETRY_FIXTURE_VOCABULARY_V1 } from "../../../../tests/support/telemetry-fixture-vocabulary-v1.js";
import { annotateCoreRuntimeV1, observeCoreRuntimeV1 } from "@echo-brain/organization-authority-kernel/shared/core-runtime-observation-v1";
import { canonicalJson } from "@echo-brain/federation-protocol";
import { describe, expect, it } from "vitest";
import {
  createJourneyTelemetryEventV1,
  type JourneyTelemetryEventV1,
} from "@echo-brain/organization-authority-kernel/shared/journey-telemetry-v1";
import {
  JOURNEY_TELEMETRY_HEARTBEAT_INTERVAL_MS_V1,
  JOURNEY_TELEMETRY_LIVENESS_KIND_V1,
  createJourneyTelemetryTransportFromEnvironmentV1,
  createJourneyTelemetryTransportV1,
  type JourneyTelemetryIdentityV1,
  type JourneyTelemetryTransportDependenciesV1,
  type JourneyTelemetryTransportOptionsV1,
} from "../../src/composition/observability/journey-telemetry-transport-v1.js";
import { AUTHORITY_JOURNEY_METRICS_NAMESPACE_V1, STAGING_JOURNEY_METRICS_NAMESPACE_V1 } from "../../src/composition/observability/journey-metrics-v1.js";
import { coreRuntimeDetail } from "./core-runtime-detail-fixture.js";

const RELEASE_SHA = "f7018e16232aa11d24f9ecc880943b0bbb8c6ea2";
const STARTED_AT = "2026-09-02T12:34:56.000Z";
const HEARTBEAT_AT = "2026-09-02T12:35:56.000Z";
const JOURNEY_ID = "1b3c4d5e-6f70-4a12-8b34-5c6d7e8f9012";
const DEPLOYED = { release_sha: RELEASE_SHA, build_number: 42 };
const BAKED = { ECHO_STAGING_JOURNEY_TELEMETRY_V1: "true", ECHO_SOURCE_SHA: RELEASE_SHA, ECHO_BUILD_NUMBER: "42" };
const SCHEDULER = { set_interval: () => 1, clear_interval: () => undefined };

function liveness(event: "startup" | "heartbeat", observedAt: string) {
  return {
    schema_version: 1,
    kind: JOURNEY_TELEMETRY_LIVENESS_KIND_V1,
    observed_at: observedAt,
    environment: "staging",
    release_sha: RELEASE_SHA,
    build_number: 42,
    event,
  };
}

function coreEvent(input: {
  readonly sequence?: number;
  readonly observed_at?: string;
  readonly elapsed_ms?: number;
} = {}): JourneyTelemetryEventV1 {
  return createJourneyTelemetryEventV1({
    journey_id: JOURNEY_ID,
    sequence: input.sequence ?? 1,
    observed_at: input.observed_at ?? HEARTBEAT_AT,
    context: {
      environment: "staging",
      workflow: "core_runtime",
      release_sha: RELEASE_SHA,
      build_number: 42,
    },
    event: {
      stage: "core_operation",
      event: "succeeded",
      elapsed_ms: input.elapsed_ms ?? 1,
      diagnostic: coreRuntimeDetail({ phase: "search_validation", purpose: "search_validation", result: "completed" }),
    },
  }, TELEMETRY_FIXTURE_VOCABULARY_V1);
}

function openTransport(
  dependencies: Partial<JourneyTelemetryTransportDependenciesV1> = {},
  options: JourneyTelemetryTransportOptionsV1 = {},
  identity: JourneyTelemetryIdentityV1 = { release_sha: RELEASE_SHA, build_number: 42 },
) {
  const lines: string[] = [];
  let heartbeat: (() => void) | undefined;
  const transport = createJourneyTelemetryTransportV1("staging", identity, {
    write: (line) => {
      lines.push(line);
    },
    now: () => STARTED_AT,
    scheduler: {
      set_interval: (callback) => {
        heartbeat = callback;
        return 1;
      },
      clear_interval: () => undefined,
    },
    ...dependencies,
  }, { vocabulary: TELEMETRY_FIXTURE_VOCABULARY_V1, ...options });
  return {
    transport,
    lines,
    heartbeat: () => heartbeat?.(),
    scheduled: () => heartbeat !== undefined,
  };
}

describe("journey telemetry transport v1", () => {
  it("stays inert until explicitly started, then writes liveness and closes idempotently", () => {
    const times = [STARTED_AT, HEARTBEAT_AT];
    let callback: (() => void) | undefined;
    const cleared: unknown[] = [];
    const intervalId = { timer: "liveness" };
    const { transport, lines } = openTransport({
      now: () => times.shift() ?? HEARTBEAT_AT,
      scheduler: {
        set_interval: (received, intervalMs) => {
          callback = received;
          expect(intervalMs).toBe(
            JOURNEY_TELEMETRY_HEARTBEAT_INTERVAL_MS_V1,
          );
          return intervalId;
        },
        clear_interval: (id) => cleared.push(id),
      },
    });

    expect(transport.enabled).toBe(true);
    expect(lines).toEqual([]);
    expect(callback).toBeUndefined();

    transport.start();
    expect(JSON.parse(lines[0]!)).toMatchObject(liveness("startup", STARTED_AT));
    expect(JSON.parse(lines[1] ?? "{}")).toMatchObject({
      _aws: {
        Timestamp: Date.parse(STARTED_AT),
        CloudWatchMetrics: [
          {
            Namespace: STAGING_JOURNEY_METRICS_NAMESPACE_V1,
            Dimensions: [[]],
            Metrics: [{ Name: "JourneyTelemetryAlive", Unit: "Count" }],
          },
        ],
      },
      JourneyTelemetryAlive: 1,
    });
    callback?.();
    expect(JSON.parse(lines[2]!)).toMatchObject(liveness("heartbeat", HEARTBEAT_AT));
    expect(JSON.parse(lines[3] ?? "{}")).toMatchObject({
      _aws: { Timestamp: Date.parse(HEARTBEAT_AT) },
      JourneyTelemetryAlive: 1,
    });

    transport.close();
    transport.close();
    callback?.();
    expect(cleared).toEqual([intervalId]);
    expect(lines).toHaveLength(4);
  });

  it("makes close-before-start inert and prevents a later start from claiming liveness", () => {
    const { transport, lines, scheduled } = openTransport();

    transport.close();
    transport.start();
    transport.close();

    expect(lines).toEqual([]);
    expect(scheduled()).toBe(false);
  });

  it("writes no liveness for an unreadable clock", () => {
    const { transport, lines } = openTransport({ now: () => "yesterday" });
    transport.start();
    transport.close();
    expect(lines).toEqual([]);
  });

  it("reconstructs and canonically serializes exact journey events without injected fields", () => {
    const identity = { release_sha: RELEASE_SHA, build_number: 42, injected: "must-not-serialize" };
    const { transport, lines } = openTransport({}, {}, identity);
    identity.release_sha = "b".repeat(40);
    expect(transport.identity).toEqual({ release_sha: RELEASE_SHA, build_number: 42 });
    const event = coreEvent({ sequence: 3, elapsed_ms: 8 });
    const injected = {
      ...event,
      request_content: "must-not-serialize",
      diagnostic: {
        ...event.diagnostic,
        private_body: "must-not-serialize",
      },
    } as JourneyTelemetryEventV1;

    transport.start();
    transport.observer(injected);

    expect(lines.join("")).not.toContain("must-not-serialize");
    expect(lines[2]).toBe(`${canonicalJson(event)}\n`);
    expect(JSON.parse(lines[2] ?? "{}")).toEqual(event);
    for (const metricLine of lines.slice(3)) {
      expect(metricLine).not.toContain(JOURNEY_ID);
      expect(metricLine).not.toContain(RELEASE_SHA);
      expect(JSON.parse(metricLine)).toHaveProperty("_aws.CloudWatchMetrics");
    }

    for (const mismatched of [
      { ...event, environment: "production" },
      { ...event, release_sha: "a".repeat(40) },
      { ...event, build_number: 43 },
    ]) {
      transport.observer(mismatched as JourneyTelemetryEventV1);
    }
    expect(lines).toHaveLength(4);
  });

  it('counts unavailable provider usage and zero research totals without fabricating token or latency values', async () => {
    const lines: Record<string, unknown>[] = [];
    const transport = createJourneyTelemetryTransportV1('production', DEPLOYED, { write: line => { lines.push(JSON.parse(line)); }, scheduler: SCHEDULER });
    await observeCoreRuntimeV1('research_run', async () => {
      await expect(observeCoreRuntimeV1('ask_planner', () => observeCoreRuntimeV1('model_call', async () => {
        throw Object.assign(new Error('PRIVATE'), { diagnostic: { failure_class: 'adapter_timeout' } });
      }))).rejects.toThrow('PRIVATE');
      annotateCoreRuntimeV1({ result: 'not_found', research_stop_reason: 'empty_catalog', counts: { planned_query_count: 0, query_hit_count: 0, released_atom_count: 0, context_atom_count: 0, citation_count: 0 } });
      // A renderer or output-view span is not another completed research run.
      await observeCoreRuntimeV1('research_output_view', async () => { annotateCoreRuntimeV1({ result: 'not_found', counts: { citation_count: 0 } }); });
    }, transport.core_runtime);
    const usage = lines.filter(line => line.LlmAttempt);
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({ stage: 'ask_planner', provider: 'other', model: 'other', LlmAttempt: 1, LlmUsageUnavailable: 1 });
    expect(usage[0]).not.toHaveProperty('LlmTotalTokens');
    expect(usage[0]).not.toHaveProperty('LlmProviderLatencyMs');
    expect(lines.filter(line => line.TerminalOutcome)).toEqual([expect.objectContaining({ stage: 'research_run', outcome: 'not_found', TerminalOutcome: 1 })]);
    expect(lines.filter(line => 'RetrievalCitations' in line)).toEqual([expect.objectContaining({ stage: 'research_run', RetrievalPlannedQueries: 0, RetrievalQueryHits: 0, RetrievalReleasedAtoms: 0, RetrievalContextAtoms: 0, RetrievalCitations: 0 })]);
    expect(lines).toContainEqual(expect.objectContaining({ event: 'failed', failure_class: 'timeout', retryable: true }));
    expect(JSON.stringify(lines)).not.toContain('PRIVATE');
    transport.close();
  });

  it('emits production liveness and core resource spans', async () => {
    const lines: string[] = [];
    const transport = createJourneyTelemetryTransportFromEnvironmentV1('production', BAKED,
      { write: line => { lines.push(line); }, now: () => STARTED_AT, scheduler: SCHEDULER });
    expect(transport).toMatchObject({ enabled: true, environment: 'production', identity: DEPLOYED });
    transport.start();
    await observeCoreRuntimeV1('ask_request', async () => undefined, transport.core_runtime);
    transport.close();
    const records = lines.map(line => JSON.parse(line));
    expect(records).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'echo-authority-journey-telemetry-liveness-v1', environment: 'production', ...DEPLOYED }),
      expect.objectContaining({ kind: 'echo-authority-journey-stage-v1', environment: 'production', workflow: 'core_runtime', event: 'succeeded', diagnostic: expect.objectContaining({ phase: 'ask_request', root: true, counts: expect.objectContaining({ rss_bytes: expect.any(Number) }) }) }),
    ]));
    expect(records.filter(record => record._aws).every(record => record._aws.CloudWatchMetrics[0].Namespace === AUTHORITY_JOURNEY_METRICS_NAMESPACE_V1)).toBe(true);
  });

  it('requires canonical image capability and deploy identity in both environments', () => {
    for (const environment of ['staging', 'production'] as const) {
      for (const values of [
        { ...BAKED, ECHO_STAGING_JOURNEY_TELEMETRY_V1: undefined },
        { ...BAKED, ECHO_STAGING_JOURNEY_TELEMETRY_V1: 'false' },
        { ...BAKED, ECHO_SOURCE_SHA: 'CUSTOMER-TEXT' },
        { ...BAKED, ECHO_SOURCE_SHA: RELEASE_SHA.toUpperCase() },
        { ...BAKED, ECHO_BUILD_NUMBER: '01' },
        { ...BAKED, ECHO_BUILD_NUMBER: '0' },
        { ...BAKED, ECHO_BUILD_NUMBER: '1.5' },
        { ...BAKED, ECHO_BUILD_NUMBER: String(Number.MAX_SAFE_INTEGER + 1) },
      ]) {
        const transport = createJourneyTelemetryTransportFromEnvironmentV1(environment, values, { write: () => { throw new Error('disabled transport wrote'); } });
        expect(transport.enabled).toBe(false);
        expect(() => { transport.start(); transport.observer(coreEvent()); transport.close(); }).not.toThrow();
      }
    }
  });
});

describe("bounded rejection accounting", () => {
  it("rejects malformed metric/observer inputs and still delivers the next valid event before start without liveness", () => {
    const { transport, lines, scheduled } = openTransport();
    const valid = coreEvent({ observed_at: STARTED_AT });
    for (const invalid of [null, new Proxy({}, { get() { throw new Error("private-getter"); } }),
      { ...valid, diagnostic: { ...valid.diagnostic, counts: { total_tokens: -1 } } },
    ]) expect(() => transport.observer(invalid as never)).not.toThrow();
    expect(lines).toEqual([]);
    transport.observer(valid);
    expect(lines[0]).toBe(`${canonicalJson(valid)}\n`);
    expect(JSON.parse(lines[1]!)).toMatchObject({
      StageSucceeded: 1, StageClosedLatencyMs: 1, workflow: "core_runtime", stage: "search_validation",
    });
    expect(lines).toHaveLength(2);
    expect(scheduled()).toBe(false);
    transport.start();
    transport.close();
    expect(JSON.parse(lines[2]!)).toMatchObject({
      delivery: { rejected_events: 3, writes_failed: 0, writes_dropped: 0, writes_pending: 0 },
      rejection_counts: { journey_observer: { invalid_journey_event: 3 } },
    });
    expect(lines.join("")).not.toContain("private-");
  });

  it("keeps pending and dropped writes separate from rejection attribution", async () => {
    const lines: string[] = [];
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    let block = true;
    const { transport, heartbeat } = openTransport({
      write: (line) => { lines.push(line); return block ? pending : undefined; },
    });
    transport.start();
    for (let i = 0; i < 500; i += 1) heartbeat();
    expect(JSON.parse(lines[998]!)).toMatchObject({ delivery: { writes_pending: 998, rejected_events: 0 } });
    transport.observer(null as never);
    release();
    await new Promise<void>((resolve) => setImmediate(resolve));
    block = false;
    heartbeat();
    transport.close();
    expect(JSON.parse(lines[1000]!)).toMatchObject({
      delivery: { writes_pending: 0, writes_dropped: 2, writes_failed: 0, rejected_events: 1 },
      rejection_counts: { journey_observer: { invalid_journey_event: 1 } },
    });
  });

  it.each(["synchronous", "asynchronous"])("keeps %s write failures separate from rejections", async (mode) => {
    const lines: string[] = [];
    let fail = true;
    const { transport, heartbeat } = openTransport({
      write: (line) => {
        if (!fail) { lines.push(line); return; }
        if (mode === "synchronous") throw new Error("private-writer-error");
        return Promise.reject(new Error("private-writer-error"));
      },
    });
    transport.start();
    expect(() => transport.observer(coreEvent())).not.toThrow();
    await new Promise<void>((resolve) => setImmediate(resolve));
    fail = false;
    heartbeat();
    transport.close();
    expect(JSON.parse(lines[0]!).delivery).toMatchObject({ writes_failed: 4, writes_pending: 0, writes_dropped: 0, rejected_events: 0 });
    expect(JSON.parse(lines[0]!).rejection_counts).toEqual({ journey_observer: { invalid_journey_event: 0 } });
  });
});
