import { PersonRecordSearchSnapshotChangedV1 } from './person-record-search-route.js';

/**
 * Restarts once, with a new desk, evidence and model state. There is no whole-Ask deadline: the run stops itself when
 * something it waits on stalls.
 */
export async function withPersonAskSnapshotRetryV1<T>(input: {
  readonly signal?: AbortSignal;
  readonly run: (signal: AbortSignal) => Promise<T>;
}): Promise<T> {
  const signal = input.signal ?? new AbortController().signal;
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      const value = await input.run(signal);
      signal.throwIfAborted();
      return value;
    } catch (error) {
      signal.throwIfAborted();
      if (attempt > 0 || !(error instanceof PersonRecordSearchSnapshotChangedV1)) throw error;
    }
  }
}
