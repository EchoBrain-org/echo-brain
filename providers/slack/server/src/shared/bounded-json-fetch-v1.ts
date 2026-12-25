import { abortableProviderOperationV1, BoundedJsonResponseErrorV1, disposeProviderResponseV1, readBoundedJsonResponseV1 } from '@echo-brain/provider-runtime/bounded-json-response-v1';

export interface BoundedJsonFetchResultV1 {
  readonly status: number;
  readonly ok: boolean;
  readonly headers: Headers;
  readonly json: unknown;
}

interface BoundedJsonFetchInputV1 {
  readonly url: string;
  readonly init: Pick<RequestInit, "method" | "headers" | "body">;
  readonly fetch: typeof fetch;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
  readonly maxBytes: number;
}

/** Errors never carry request or response content: requests hold secrets, and responses can hold sensitive detail. */
export async function boundedJsonFetchV1(
  input: BoundedJsonFetchInputV1,
): Promise<BoundedJsonFetchResultV1> {
  const deadline = AbortSignal.timeout(input.timeoutMs);
  const combined =
    input.signal === undefined
      ? deadline
      : AbortSignal.any([input.signal, deadline]);
  let response: Response | undefined;
  try {
    response = await abortableProviderOperationV1(() => input.fetch(input.url, {
      ...input.init,
      redirect: "error",
      signal: combined,
    }), combined, disposeProviderResponseV1);
    if (!response.ok) {
      return Object.freeze({ status: response.status, ok: false, headers: response.headers, json: undefined });
    }
    const json = await readBoundedJsonResponseV1(response, { maxBytes: input.maxBytes, signal: combined, emptyBody: 'undefined' });
    return Object.freeze({ status: response.status, ok: true, headers: response.headers, json });
  } catch (error) {
    if (error instanceof BoundedJsonResponseErrorV1) throw error;
    throw new BoundedJsonResponseErrorV1("transport");
  } finally {
    disposeProviderResponseV1(response);
  }
}
