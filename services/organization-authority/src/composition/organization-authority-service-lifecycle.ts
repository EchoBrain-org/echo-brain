import { annotateCoreRuntimeV1, observeCoreRuntimeRootV1 } from "@echo-brain/organization-authority-kernel/shared/core-runtime-observation-v1";
import { ReadableSearchReconciliationTask } from "./readable-search-reconciliation-task.js";
import type { ApprovalPresentationReconciliationResultV1 } from "@echo-brain/organization-processing/ports/approval-workflow-bundle-v1";
import type { CoreRuntimeObservationScopeV1 } from "@echo-brain/organization-authority-kernel/shared/core-runtime-observation-v1";
import type { AddressInfo } from "node:net";
import {
  SerializedMeetingProcessingWorker,
  type MeetingProcessingExclusiveV1,
  type SerializedMeetingProcessingWorkerOptions,
} from "@echo-brain/organization-processing/admitted-meeting-processing/serialized-meeting-processing-worker";
import {
  MeetingProcessingWorkerLifecycleV1,
  type MeetingProcessingWorkerPhaseRunnerV1,
  type MeetingProcessingWorkerTelemetryEventV1,
} from "@echo-brain/organization-processing/admitted-meeting-processing/meeting-processing-worker-lifecycle";
import {
  startOrganizationAuthorityApiRuntime,
  type OrganizationAuthorityApiRuntimeConfig,
  type OrganizationAuthorityApiRuntimeDependencies,
  type RunningOrganizationAuthorityApiRuntime,
} from "./organization-authority-api-runtime.js";
import { clearReadableSearchActiveGenerationV1, readableSearchExceededLimitV1 } from "@echo-brain/organization-retrieval/readable-search-engine-v1";

export interface OrganizationAuthorityProcessingCycleV1 {
  recoverV4Appends?(signal: AbortSignal): Promise<void>;
  /** With `report`, passes may outlive this call; they send failures to `report` and call `settled`, and neither callback throws. */
  pollAndStageAdmittedMeetings?(signal: AbortSignal, report?: (failure: unknown) => void, settled?: () => void): Promise<void>;
  /** Resolves once no meeting pass is running. With `stop` (shutdown), no new lane starts from then on. */
  settle?(stop?: boolean): Promise<void>;
  appendFinalizedApprovalsToV4?(signal: AbortSignal): Promise<void>;
  reconcileApprovalPresentations?(signal: AbortSignal): Promise<ApprovalPresentationReconciliationResultV1 | void>;
  reconcileReadableSearchGeneration?(signal: AbortSignal): Promise<{
    readonly status: "current" | "published" | "superseded";
  } | void>;
  setWorkerLifecycle?(lifecycle: MeetingProcessingWorkerPhaseRunnerV1): void;
}

interface OrganizationAuthorityServiceLifecycleConfig {
  readonly api: OrganizationAuthorityApiRuntimeConfig;
  readonly worker_interval_ms?: number;
}

export interface OrganizationAuthorityServiceLifecycleDependencies {
  readonly core_runtime_observation?: CoreRuntimeObservationScopeV1;
  readonly api: OrganizationAuthorityApiRuntimeDependencies;
  readonly processing: OrganizationAuthorityProcessingCycleV1;
  readonly additional_processing?: OrganizationAuthorityProcessingCycleV1;
  readonly start_api_runtime?: (
    config: OrganizationAuthorityApiRuntimeConfig,
    dependencies: OrganizationAuthorityApiRuntimeDependencies,
  ) => Promise<RunningOrganizationAuthorityApiRuntime>;
  readonly on_worker_error?: SerializedMeetingProcessingWorkerOptions["onError"];
  readonly on_worker_telemetry?: (event: MeetingProcessingWorkerTelemetryEventV1) => void;
  readonly worker_telemetry_now?: () => number;
  readonly clear_readable_search_handle?: () => void;
}

export interface RunningOrganizationAuthorityServiceLifecycle {
  readonly address: AddressInfo;
  /** Only for work that appends no records: it runs outside the writer gate, one at a time, and drain and close wait for it. */
  runUngated<T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T>;
  /** Callers must supply a bounded signal. This is a readiness barrier, not operator exclusion or a retry trigger. */
  drain(signal: AbortSignal): Promise<void>;
  /** Never throws or blocks the caller; failures go to `on_worker_error`. */
  requestApprovalPublication(): void;
  close(): Promise<void>;
}

/** Must stay under the 30 s stop the retry wrapper gives the container. */
const MEETING_LANE_GRACE_MS = 20_000;

/** Recovery leads, so a restart completes every recoverable finalized action before it takes new source input. Only recovery and
 *  publication, which append to the record log, hold the writer gate; source intake waits on providers and models outside it,
 *  kept correct by durable fences (leases, cursor compare-and-swap). */
export async function runOrganizationAuthorityProcessingCycleV1(
  processing: OrganizationAuthorityProcessingCycleV1,
  signal: AbortSignal,
  lifecycle?: MeetingProcessingWorkerPhaseRunnerV1,
  additional?: OrganizationAuthorityProcessingCycleV1,
  exclusive: MeetingProcessingExclusiveV1 = (operation) => operation(signal),
  report?: (failure: unknown) => void,
  settled?: () => void,
): Promise<void> {
  const phase = <T>(
    name: Parameters<MeetingProcessingWorkerPhaseRunnerV1["runPhase"]>[0],
    operation: () => Promise<T>,
  ): Promise<T> => lifecycle?.runPhase(name, operation, signal) ?? operation();
  await exclusive(() => phase("recovery", async () => { await processing.recoverV4Appends?.(signal); await additional?.recoverV4Appends?.(signal); }));
  signal.throwIfAborted();
  try {
    await processing.pollAndStageAdmittedMeetings?.(signal);
  } catch (failure) {
    if (report === undefined || signal.aborted) throw failure;
    report(failure);
  }
  signal.throwIfAborted();
  await additional?.pollAndStageAdmittedMeetings?.(signal, report, settled);
  signal.throwIfAborted();
  await exclusive(() => runOrganizationAuthorityApprovalPublicationV1(processing, signal, lifecycle, additional));
}

/** Source intake and card presentation stay out, so an approval never waits behind a source poll, an extraction call or a Slack post. */
export async function runOrganizationAuthorityApprovalPublicationV1(
  processing: OrganizationAuthorityProcessingCycleV1,
  signal: AbortSignal,
  lifecycle?: MeetingProcessingWorkerPhaseRunnerV1,
  additional?: OrganizationAuthorityProcessingCycleV1,
): Promise<void> {
  const phase = <T>(
    name: Parameters<MeetingProcessingWorkerPhaseRunnerV1["runPhase"]>[0],
    operation: () => Promise<T>,
  ): Promise<T> => lifecycle?.runPhase(name, operation, signal) ?? operation();
  // Empty: it stays so worker telemetry keeps its phases.
  await phase("approval_observation", async () => undefined);
  signal.throwIfAborted();
  await phase("record_append", async () => { await processing.appendFinalizedApprovalsToV4?.(signal); await additional?.appendFinalizedApprovalsToV4?.(signal); });
  signal.throwIfAborted();
}

export async function startOrganizationAuthorityServiceLifecycle(
  config: OrganizationAuthorityServiceLifecycleConfig,
  dependencies: OrganizationAuthorityServiceLifecycleDependencies,
): Promise<RunningOrganizationAuthorityServiceLifecycle> {
  const startApi =
    dependencies.start_api_runtime ?? startOrganizationAuthorityApiRuntime;
  const clearHandle =
    dependencies.clear_readable_search_handle ??
    clearReadableSearchActiveGenerationV1;
  const startup = new AbortController();
  const lifecycle = new MeetingProcessingWorkerLifecycleV1(
    dependencies.on_worker_telemetry ?? (() => undefined),
    dependencies.worker_telemetry_now,
    dependencies.core_runtime_observation,
  );
  dependencies.processing.setWorkerLifecycle?.(lifecycle);
  let api: RunningOrganizationAuthorityApiRuntime | undefined;
  try {
    // Recovery can advance the V4 head, so it finishes before the generation served at startup is validated.
    await lifecycle.runPhase(
      "recovery",
      async () => { await dependencies.processing.recoverV4Appends?.(startup.signal); await dependencies.additional_processing?.recoverV4Appends?.(startup.signal); },
      startup.signal,
      false,
    );
    startup.signal.throwIfAborted();
    // The API listener must not bind before the persisted generation is validated into the process-local handle. Clearing first
    // forces full validation even of a generation an earlier run left warm.
    clearHandle();
    try {
      await lifecycle.runPhase(
        "search_reconciliation",
        async () => dependencies.processing.reconcileReadableSearchGeneration?.(startup.signal),
        startup.signal,
        false,
      );
    } catch (error) {
      // Records past the search ceiling never keep the API down: the refused build touched nothing, and record reads treat the
      // published generation as a lag.
      if (readableSearchExceededLimitV1(error) === undefined) throw error;
      try { dependencies.on_worker_error?.(error as Error); } catch { /* observational only */ }
    }
    startup.signal.throwIfAborted();
    api = await startApi(config.api, dependencies.api);
    const startedApi = api;
    const reportError = (failure: unknown): void => {
      try {
        dependencies.on_worker_error?.(failure instanceof Error ? failure : new Error(String(failure)));
      } catch { /* observational only */ }
    };
    const search = new ReadableSearchReconciliationTask(
      (signal) => observeCoreRuntimeRootV1("search_reconciliation", async () => {
        try {
          const result = await lifecycle.runPhase("search_reconciliation",
            async () => dependencies.processing.reconcileReadableSearchGeneration?.(signal), signal);
          if (result !== undefined) annotateCoreRuntimeV1({ result: result.status });
          return result;
        } catch (error) {
          annotateCoreRuntimeV1({ result: signal.aborted ? "cancelled" : "failed" });
          throw error;
        }
      }, dependencies.core_runtime_observation),
      reportError,
    );
    let closing = false;
    const shutdown = new AbortController();
    const ungated = <T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T> => observeCoreRuntimeRootV1("worker_execution", async () => {
      shutdown.signal.throwIfAborted();
      return operation(shutdown.signal);
    }, dependencies.core_runtime_observation);
    let ungatedTail: Promise<void> = Promise.resolve();
    let presentationPending = false;
    let presentationActive = false;
    let presentationImmediate: ReturnType<typeof setImmediate> | undefined;
    let presentationTail: Promise<void> = Promise.resolve();
    let completePresentation: (() => void) | undefined;
    let requestApprovalPresentation!: () => void;
    let cycleTail: Promise<void> = Promise.resolve();
    // Meeting lanes outlive the cycle that started them, on the worker's signal.
    const meetingLanes = async (stop?: boolean): Promise<void> => { await dependencies.additional_processing?.settle?.(stop); };
    const worker = new SerializedMeetingProcessingWorker({
      ...(dependencies.core_runtime_observation === undefined ? {} : { observation: dependencies.core_runtime_observation }),
      intervalMs: config.worker_interval_ms,
      runCycle: async (signal, exclusive) => {
        if (closing) return;
        let finished!: () => void;
        cycleTail = new Promise((resolve) => { finished = resolve; });
        lifecycle.startCycle();
        try {
          await runOrganizationAuthorityProcessingCycleV1(
            dependencies.processing,
            signal,
            lifecycle,
            dependencies.additional_processing,
            exclusive,
            reportError,
            // A lane that staged after its cycle returned gets its card now, not at the next cycle's wake.
            () => requestApprovalPresentation(),
          );
          lifecycle.succeedCycle();
        } catch (error) {
          lifecycle.failCycle(error, signal.aborted);
          throw error;
        } finally { finished(); }
      },
      onCycleComplete: () => {
        search.request();
        requestApprovalPresentation();
      },
      onError: dependencies.on_worker_error,
    });
    const finishPresentation = (): void => {
      completePresentation?.();
      completePresentation = undefined;
    };
    const schedulePresentation = (): void => {
      if (closing || !presentationPending || presentationActive || presentationImmediate !== undefined) return;
      // Cards run outside the writer gate; compare-and-swap guards their transitions.
      presentationImmediate = setImmediate(() => {
        presentationImmediate = undefined;
        presentationActive = true;
        void ungated(async (signal) => {
          // Cleared before the attempt, so a wake that arrives during it is kept even if the provider fails.
          presentationPending = false;
          const primary = dependencies.processing.reconcileApprovalPresentations;
          const additional = dependencies.additional_processing?.reconcileApprovalPresentations;
          const first = primary === undefined ? 'idle' : await primary(signal);
          const second = additional === undefined ? 'idle' : await additional(signal);
          return first === 'uncertain' || second === 'uncertain' ? 'uncertain' : first === 'rendered' || second === 'rendered' ? 'rendered' : 'idle';
        })
          .then((result) => {
            if (result === "rendered") presentationPending = true;
          })
          .catch((failure: unknown) => {
            // A failed or uncertain redraw never schedules its own retry.
            if (!closing) reportError(failure);
          })
          .finally(() => {
            presentationActive = false;
            if (closing) presentationPending = false;
            if (presentationPending) schedulePresentation();
            else finishPresentation();
          });
      });
    };
    requestApprovalPresentation = (): void => {
      if (closing || (dependencies.processing.reconcileApprovalPresentations === undefined && dependencies.additional_processing?.reconcileApprovalPresentations === undefined)) return;
      presentationPending = true;
      if (completePresentation === undefined) {
        presentationTail = new Promise((resolve) => { completePresentation = resolve; });
      }
      schedulePresentation();
    };
    let publicationPending = false;
    let publicationImmediate: ReturnType<typeof setImmediate> | undefined;
    let publicationTail: Promise<void> = Promise.resolve();
    let cancelPublication: (() => void) | undefined;
    const requestApprovalPublication = (): void => {
      if (closing) return;
      if (publicationPending) { annotateCoreRuntimeV1({ result: "coalesced" }); return; }
      publicationPending = true;
      let complete!: () => void;
      publicationTail = new Promise((resolve) => { complete = resolve; });
      cancelPublication = complete;
      publicationImmediate = setImmediate(() => {
        publicationImmediate = undefined;
        cancelPublication = undefined;
        void worker
          .runExclusive(async (signal) => {
            // Cleared before the run, so a request that arrives mid-publication schedules one follow-up run.
            publicationPending = false;
            await runOrganizationAuthorityApprovalPublicationV1(
              dependencies.processing,
              signal,
              lifecycle,
              dependencies.additional_processing,
            );
          })
          .catch((failure: unknown) => {
            // The only failure before `publicationPending` is cleared is the closed worker's aborted signal.
            if (!closing) reportError(failure);
          })
          .then(() => {
            // Search and cards derive from durable state, so a failed run still wakes them.
            if (!closing) {
              search.request();
              requestApprovalPresentation();
            }
          })
          .finally(complete);
      });
    };
    let closed: Promise<void> | undefined;
    return {
      address: startedApi.address,
      runUngated: (operation) => {
        const run = ungatedTail.then(() => ungated(operation));
        ungatedTail = run.then(() => undefined, () => undefined);
        return run;
      },
      drain: async (deadline) => {
        const signal = AbortSignal.any([deadline, shutdown.signal]);
        signal.throwIfAborted();
        // A caller's deadline bounds waiting only; it must not abort shared work.
        let abort!: () => void;
        const cancelled = new Promise<never>((_resolve, reject) => {
          abort = () => reject(signal.reason);
          signal.addEventListener("abort", abort, { once: true });
        });
        try {
          await Promise.race([cancelled, (async () => {
            let observedPublication: Promise<void>;
            let observedPresentation: Promise<void>;
            let observedCycle: Promise<void>;
            let observedUngated: Promise<void>;
            do {
              observedPublication = publicationTail;
              observedPresentation = presentationTail;
              observedCycle = cycleTail;
              observedUngated = ungatedTail;
              await Promise.all([observedPublication, observedPresentation, observedCycle, observedUngated, meetingLanes()]);
              signal.throwIfAborted();
              await worker.runExclusive(async () => undefined);
              signal.throwIfAborted();
              await search.drain();
              signal.throwIfAborted();
            } while (
              publicationTail !== observedPublication ||
              presentationTail !== observedPresentation ||
              cycleTail !== observedCycle ||
              ungatedTail !== observedUngated
            );
          })()]);
        } finally { signal.removeEventListener("abort", abort); }
      },
      requestApprovalPublication,
      close: () => {
        if (closed !== undefined) return closed;
        closing = true;
        shutdown.abort();
        presentationPending = false;
        if (presentationImmediate !== undefined) {
          clearImmediate(presentationImmediate);
          presentationImmediate = undefined;
        }
        if (!presentationActive) finishPresentation();
        if (publicationImmediate !== undefined) {
          clearImmediate(publicationImmediate);
          publicationImmediate = undefined;
          publicationPending = false;
          cancelPublication?.();
          cancelPublication = undefined;
        }
        startedApi.stopAcceptingRequests?.();
        const searchClosed = search.close();
        let grace: ReturnType<typeof setTimeout> | undefined;
        const lanesFinished = Promise.race([meetingLanes(true), new Promise<void>((resolve) => { grace = setTimeout(resolve, MEETING_LANE_GRACE_MS); })])
          .finally(() => clearTimeout(grace));
        // Once the worker has stopped no cycle can start a meeting lane, so its aborted lanes are the last to wait for.
        const workerClosed = lanesFinished.then(() => worker.close(), () => worker.close()).finally(() => meetingLanes());
        const lanesSettled = Promise.all([presentationTail, ungatedTail]);
        closed = (async () => {
          try {
            try {
              await Promise.all([workerClosed, searchClosed, lanesSettled]);
            } finally {
              await startedApi.close();
            }
          } finally {
            clearHandle();
          }
        })();
        return closed;
      },
    };
  } catch (error) {
    clearHandle();
    await api?.close();
    throw error;
  }
}
