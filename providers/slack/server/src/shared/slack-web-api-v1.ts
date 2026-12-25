import { abortableProviderOperationV1, BoundedJsonResponseErrorV1, disposeProviderResponseV1, readBoundedJsonResponseV1 } from "@echo-brain/provider-runtime/bounded-json-response-v1";

/** Calls refuse redirects, so the bot token cannot follow one to another endpoint. */
const SLACK_WEB_API = "https://slack.com/api";
const MAXIMUM_RESPONSE_BYTES = 512 * 1024;
const SLACK_SCOPE = /^[a-z][a-z0-9:_-]{0,127}$/;

export interface SlackWebApiCallV1 {
  readonly token: string;
  readonly method: string;
  readonly parameters: Readonly<Record<string, unknown>>;
  /** Slack's read methods can ignore a JSON body: send them `query` or `form`. */
  readonly encoding: "json" | "query" | "form";
  readonly timeout_ms: number;
  readonly fetch: typeof fetch;
  readonly signal?: AbortSignal | undefined;
}

export type SlackWebApiAnswerV1 =
  | { readonly kind: "http_error"; readonly status: number; readonly headers: Headers }
  | { readonly kind: "empty" }
  | { readonly kind: "not_object" }
  /** Slack commonly reports failures as HTTP 200 with `ok: false`. */
  | { readonly kind: "slack_error"; readonly error: unknown }
  | { readonly kind: "ok"; readonly body: Record<string, unknown>; readonly headers: Headers };

export class SlackWebApiTransportErrorV1 extends Error {
  constructor(
    readonly stage: "request" | "body",
    readonly code: "transport" | "oversized" | "invalid_json",
    message: string,
  ) {
    super(message);
    this.name = "SlackWebApiTransportErrorV1";
  }
}

function request(call: SlackWebApiCallV1): { readonly url: string; readonly init: RequestInit } {
  const url = `${SLACK_WEB_API}/${call.method}`;
  const authorization = `Bearer ${call.token}`;
  const fields = () => new URLSearchParams(Object.entries(call.parameters).map(([key, value]): [string, string] => [key, String(value)]));
  switch (call.encoding) {
    case "json":
      return { url, init: { method: "POST", headers: { authorization, "content-type": "application/json; charset=utf-8" }, body: JSON.stringify(call.parameters) } };
    case "query":
      return { url: `${url}?${fields().toString()}`, init: { method: "GET", headers: { authorization } } };
    case "form":
      return { url, init: { method: "POST", headers: { accept: "application/json", authorization, "content-type": "application/x-www-form-urlencoded" }, body: fields() } };
  }
}

export async function callSlackWebApiV1(call: SlackWebApiCallV1): Promise<SlackWebApiAnswerV1> {
  const { url, init } = request(call);
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(new Error(`Slack ${call.method} timed out`)), call.timeout_ms);
  const signal = call.signal === undefined ? deadline.signal : AbortSignal.any([call.signal, deadline.signal]);
  let response: Response | undefined;
  try {
    try {
      response = await abortableProviderOperationV1(() => call.fetch(url, { ...init, redirect: "error", signal }), signal, disposeProviderResponseV1);
    } catch (error) {
      throw new SlackWebApiTransportErrorV1("request", "transport", String((error as Error | undefined)?.message));
    }
    if (!response.ok) return Object.freeze({ kind: "http_error", status: response.status, headers: response.headers });
    let json: unknown;
    try {
      json = await readBoundedJsonResponseV1(response, { maxBytes: MAXIMUM_RESPONSE_BYTES, signal, emptyBody: "undefined" });
    } catch (error) {
      const failure = error instanceof BoundedJsonResponseErrorV1 ? error : new BoundedJsonResponseErrorV1("transport");
      throw new SlackWebApiTransportErrorV1("body", failure.code, failure.message);
    }
    if (json === undefined) return Object.freeze({ kind: "empty" });
    if (json === null || typeof json !== "object" || Array.isArray(json)) return Object.freeze({ kind: "not_object" });
    const body = json as Record<string, unknown>;
    if (body.ok !== true) return Object.freeze({ kind: "slack_error", error: body.error });
    return Object.freeze({ kind: "ok", body, headers: response.headers });
  } finally {
    clearTimeout(timer);
    disposeProviderResponseV1(response);
  }
}

export function slackOAuthScopesV1(header: string): readonly string[] | undefined {
  const scopes = [...new Set(header.split(",").map((scope) => scope.trim()))].filter((scope) => scope.length > 0).sort();
  return scopes.length === 0 || scopes.some((scope) => !SLACK_SCOPE.test(scope)) ? undefined : Object.freeze(scopes);
}
