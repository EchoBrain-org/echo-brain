export interface ProviderHttpRouteV1 {
  readonly route_id: string;
  readonly method: "POST" | "GET";
  readonly path: string;
  readonly accepts_query?: true;
}

export interface ProviderHttpRequestV1 {
  readonly route_id: string;
  readonly method: "POST" | "GET";
  readonly path: string;
  /** Exact received bytes: provider signatures are verified over them. */
  readonly raw_body: Uint8Array;
  readonly content_type: string | undefined;
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly query?: URLSearchParams;
  /** Aborted when the client disconnects before the response is released. */
  readonly signal?: AbortSignal;
}

/** The host sets length, cache and security headers; an application cannot add headers, redirects or cookies. */
export type ProviderHttpResponseV1 = { readonly status: 200 | 201 | 202 } & (
  | { readonly body: unknown; readonly content_type?: undefined }
  /** Fixed, provider-owned callback pages only; never reflect request fields. */
  | { readonly body: string; readonly content_type: "text/html" }
  | {
      readonly raw_body: Uint8Array;
      /** Required when `raw_body` is not empty. */
      readonly content_type?: "text/plain" | "application/octet-stream";
    }
);

/** Transport only: the application must verify, authorize and durably accept each request itself. */
export interface ProviderHttpApplicationV1 {
  readonly routes: readonly ProviderHttpRouteV1[];
  accept(request: ProviderHttpRequestV1): Promise<ProviderHttpResponseV1>;
}
