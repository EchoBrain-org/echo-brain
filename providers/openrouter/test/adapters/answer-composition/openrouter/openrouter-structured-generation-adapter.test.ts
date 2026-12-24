import { describe, expect, it, vi } from "vitest";
import { observeCoreRuntimeV1, type CoreRuntimeObservationV1 } from "@echo-brain/organization-authority-kernel/shared/core-runtime-observation-v1";
import { createOpenRouterStructuredGenerationAdapter, OpenRouterStructuredGenerationError, parseModelJson } from "../../../../src/adapters/answer-composition/openrouter/openrouter-structured-generation-adapter.js";

const structuredRequest = {
  model: "anthropic/claude-sonnet-5.5",
  system_prompt: "system",
  user_prompt: "user",
  schema: { type: "object" },
  max_output_tokens: 300,
  timeout_ms: 1_000,
} as const;

const CREDENTIAL = "secret-credential";
type Adapter = ReturnType<typeof createOpenRouterStructuredGenerationAdapter>;

/** The real adapter over a provider that answers every call with `reply`, or over `reply` itself when it is a fetch. */
function adapter(reply: unknown, status = 200, now_ms?: () => number): Adapter {
  return createOpenRouterStructuredGenerationAdapter({
    credential_ref: "openrouter-production",
    credential_resolver: () => CREDENTIAL,
    fetch_impl: typeof reply === "function" ? reply as typeof fetch
      : async () => new Response(JSON.stringify(reply), { status, headers: { "content-type": "application/json" } }),
    ...(now_ms === undefined ? {} : { now_ms }),
  });
}

/** The adapter over one reply per call, the last one repeated, and every request it sent. */
function recording(...replies: readonly unknown[]) {
  const requests: Array<{ readonly headers: HeadersInit | undefined; readonly body: Record<string, unknown> }> = [];
  const serving = adapter(async (_input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({ headers: init?.headers, body: JSON.parse(init?.body as string) as Record<string, unknown> });
    return new Response(JSON.stringify(replies[Math.min(requests.length, replies.length) - 1]), { status: 200 });
  });
  return { serving, requests };
}

const stopped = (content: string) => ({ choices: [{ finish_reason: "stop", message: { content } }] });

/** An object schema of `fields` string fields, which is `fields` + 1 positions of Claude's strict grammar. */
const schemaOf = (fields: number, field: Record<string, unknown> = { type: "string" }) =>
  ({ type: "object", additionalProperties: false, required: ["f0"], properties: Object.fromEntries(Array.from({ length: fields }, (_, index) => [`f${index}`, field])) });

/** The adapter's failure, which never carries the credential. */
async function caught(failing: Adapter, timeout_ms: number = structuredRequest.timeout_ms): Promise<OpenRouterStructuredGenerationError> {
  const error = await failing.generate({ ...structuredRequest, timeout_ms }).then(() => undefined, (thrown: unknown) => thrown);
  if (!(error instanceof OpenRouterStructuredGenerationError)) throw error ?? new Error("expected OpenRouter adapter to fail");
  expect(error.message + JSON.stringify(error)).not.toContain(CREDENTIAL);
  return error;
}

/** The adapter's observed result, which never carries the credential. */
async function observed(serving: Adapter) {
  const result = await serving.generate_with_observation!(structuredRequest);
  expect(JSON.stringify(result)).not.toContain(CREDENTIAL);
  return result;
}

describe("OpenRouter structured generation", () => {
  it("retains measured failure latency in canonical metadata without inventing token counts", async () => {
    const events: CoreRuntimeObservationV1[] = [];
    const now = vi.fn<() => number>().mockReturnValueOnce(100).mockReturnValueOnce(125);
    const failing = adapter(async () => { throw new Error("PRIVATE PROVIDER BODY"); }, 200, now);
    await observeCoreRuntimeV1("ask_planner", () => caught(failing), { observer: event => { events.push(event); } });
    const completedCalls = events.filter(event => event.phase === "model_call" && event.event !== "started");
    expect(completedCalls).toHaveLength(1);
    expect(completedCalls[0]).toMatchObject({ event: "failed", result: "unavailable", counts: { provider_latency_ms: 25, input_tokens: null, output_tokens: null, total_tokens: null, cached_input_tokens: null, reasoning_tokens: null } });
    expect(JSON.stringify(events)).not.toContain("PRIVATE PROVIDER BODY");
    expect(JSON.stringify(events)).not.toContain(CREDENTIAL);
  });

  it("uses JSON-schema output with the configured bounds", async () => {
    const { serving, requests } = recording(stopped('{"queries":[]}'));
    await expect(serving.generate(structuredRequest)).resolves.toEqual({ queries: [] });
    expect(requests).toHaveLength(1);
    const { headers, body } = requests[0]!;
    expect(headers).toMatchObject({ authorization: `Bearer ${CREDENTIAL}`, "x-openrouter-metadata": "enabled" });
    expect(body).toMatchObject({
      stream: true,
      // The caller's allowance is the model's whole output, reasoning included: nothing is added to it.
      max_tokens: 300,
      reasoning: { effort: "medium" },
      response_format: { type: "json_schema", json_schema: {
        name: "echo_layer4", strict: true, schema: { ...structuredRequest.schema, additionalProperties: false },
      } },
    });
    expect(body).not.toHaveProperty("temperature");
    expect(body.provider).toEqual({ require_parameters: true, data_collection: "deny", sort: "throughput" });
  });

  it("sends a schema too large for Claude's grammar as the SDK's StructuredOutput tool, and reads the reply from its call or from text", async () => {
    // 61 schema positions: one more than Claude's strict grammar is trusted to hold.
    const schema = schemaOf(60, { type: "string", maxLength: 40 });
    const { serving, requests } = recording(
      { choices: [{ finish_reason: "tool_calls", message: { content: null, tool_calls: [{ type: "function", function: { name: "StructuredOutput", arguments: '{"f0":"from the tool"}' } }] } }] },
      stopped('{"f0":"from text"}'),
    );
    await expect(serving.generate_with_observation!({ ...structuredRequest, schema })).resolves.toMatchObject({ value: { f0: "from the tool" }, finish_reason: "stop" });
    await expect(serving.generate({ ...structuredRequest, schema })).resolves.toEqual({ f0: "from text" });
    const { body } = requests[0]!;
    expect(body).not.toHaveProperty("response_format");
    expect(body).not.toHaveProperty("tool_choice");
    expect(body.tools).toEqual([{ type: "function", function: { name: "StructuredOutput", description: expect.any(String), parameters: schema } }]);
    expect(body.provider).toEqual({ require_parameters: true, data_collection: "deny", sort: "throughput" });
  });

  it.each([
    ["two calls of the reply tool", { finish_reason: "tool_calls", message: { content: null, tool_calls: [{ function: { name: "StructuredOutput", arguments: '{"f0":"first"}' } }, { function: { name: "StructuredOutput", arguments: '{"f0":"second"}' } }] } }, "adapter_response"],
    ["another tool's call beside JSON text", { finish_reason: "tool_calls", message: { content: '{"f0":"text"}', tool_calls: [{ function: { name: "Search", arguments: '{"f0":"x"}' } }] } }, "adapter_response"],
    ["empty arguments beside JSON text", { finish_reason: "tool_calls", message: { content: '{"f0":"text"}', tool_calls: [{ function: { name: "StructuredOutput", arguments: " " } }] } }, "adapter_response"],
    ["arguments that are not JSON", { finish_reason: "tool_calls", message: { content: null, tool_calls: [{ function: { name: "StructuredOutput", arguments: "not json" } }] } }, "adapter_json"],
    ["a reply cut at the output limit", { finish_reason: "length", message: { content: null, tool_calls: [{ function: { name: "StructuredOutput", arguments: '{"f0":"x"}' } }] } }, "adapter_finish"],
    ["a refusal beside a call", { finish_reason: "tool_calls", message: { content: null, refusal: "no", tool_calls: [{ function: { name: "StructuredOutput", arguments: '{"f0":"x"}' } }] } }, "adapter_refusal"],
  ])("never reads a tool-sent schema's reply from %s", async (_name, choice, failureClass) => {
    await expect(adapter({ choices: [choice] }).generate({ ...structuredRequest, schema: schemaOf(60) })).rejects.toMatchObject({ diagnostic: { failure_class: failureClass } });
  });

  it("keeps a schema Claude's grammar holds strict, where a tool call is not a reply", async () => {
    // 60 schema positions: the most the strict grammar is trusted to hold.
    const { serving, requests } = recording({ choices: [{ finish_reason: "tool_calls", message: { content: null, tool_calls: [{ type: "function", function: { name: "StructuredOutput", arguments: '{"f0":"x"}' } }] } }] });
    await expect(serving.generate({ ...structuredRequest, schema: schemaOf(59) })).rejects.toMatchObject({ diagnostic: { failure_class: "adapter_finish", finish_reason: "other" } });
    expect(requests[0]!.body).not.toHaveProperty("tools");
    expect(requests[0]!.body.response_format).toMatchObject({ type: "json_schema", json_schema: { strict: true } });
  });

  it("sends the model's own maximum output and any silence period the profile states, and refuses only what is not a whole positive number", async () => {
    const { serving, requests } = recording(stopped('{"queries":[]}'));
    await serving.generate({ ...structuredRequest, max_output_tokens: 128_000, timeout_ms: 600_000 });
    expect(requests[0]!.body).toMatchObject({ model: structuredRequest.model, max_tokens: 128_000 });
    await serving.generate({ ...structuredRequest, timeout_ms: 3_600_000 });
    for (const max_output_tokens of [0, 1.5]) await expect(serving.generate({ ...structuredRequest, max_output_tokens })).rejects.toThrow("OpenRouter output limit is invalid");
    for (const timeout_ms of [0, 10.5]) await expect(serving.generate({ ...structuredRequest, timeout_ms })).rejects.toThrow("OpenRouter timeout is invalid");
    expect(requests).toHaveLength(2);
  });

  it.each([
    ["the selected endpoint in routing metadata", { openrouter_metadata: { endpoints: { total: 2, available: [
      { provider: "SiliconFlow", model: "deepseek/deepseek-v3.2", selected: false },
      { provider: "Friendli", model: "deepseek/deepseek-v3.2", selected: true },
    ] } }, provider: "DeepInfra" }, "Friendli"],
    ["Sonnet's Anthropic endpoint", { provider: "Anthropic" }, "Anthropic"],
    ["Sonnet's Bedrock endpoint", { provider: "Amazon Bedrock" }, "Amazon Bedrock"],
    ["Sonnet's Azure endpoint", { provider: "Azure" }, "Azure"],
    ["Sonnet's Claude Platform on AWS endpoint", { provider: "Claude Platform on AWS" }, "Claude Platform on AWS"],
    ["the top-level provider name", { provider: "DeepInfra" }, "DeepInfra"],
    ["an unlisted name, as other", { provider: "SOURCESECRET79a3067" }, "other"],
    ["nothing, as null", {}, null],
  ] as const)("records the upstream host from %s and the generation id", async (_label, routing, upstream) => {
    const result = await observed(adapter({ id: "gen-1790820122-fbcrJhMV9hV6DelT6StD", ...routing, ...stopped('{"queries":[]}') }));
    expect(result).toMatchObject({ value: { queries: [] }, upstream_provider: upstream, generation_id: "gen-1790820122-fbcrJhMV9hV6DelT6StD" });
    expect(JSON.stringify(result)).not.toContain("SOURCESECRET79a3067");
  });

  it("returns only safe successful generation metadata alongside the parsed value", async () => {
    const nowMs = vi.fn<() => number>().mockReturnValueOnce(100).mockReturnValueOnce(125);
    const result = await observed(adapter({
      choices: [{
        finish_reason: "stop",
        message: { content: '{"queries":[]}', reasoning: "private-reasoning" },
        reasoning_details: "private-reasoning-details",
      }],
      usage: {
        prompt_tokens: 11,
        completion_tokens: 7,
        total_tokens: 18,
        prompt_tokens_details: { cached_tokens: 3 },
        completion_tokens_details: { reasoning_tokens: 2 },
        provider_content: "private-content",
      },
    }, 200, nowMs));

    expect(result).toEqual({
      value: { queries: [] },
      usage: { input_tokens: 11, output_tokens: 7, total_tokens: 18, cached_input_tokens: 3, reasoning_tokens: 2 },
      finish_reason: "stop",
      provider_latency_ms: 25,
      upstream_provider: null,
      generation_id: null,
    });
    expect(nowMs).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(result)).not.toContain("private-");
  });

  it.each([
    ["missing", {}],
    ["malformed", { usage: {
      prompt_tokens: -1,
      completion_tokens: 3.5,
      total_tokens: "12",
      prompt_tokens_details: { cached_tokens: Number.MAX_SAFE_INTEGER + 1 },
      completion_tokens_details: { reasoning_tokens: null },
    } }],
  ])("normalizes %s successful usage metadata to null", async (_label, usage) => {
    await expect(observed(adapter({ choices: [{ message: { content: '{"queries":[]}' } }], ...usage }))).resolves.toEqual({
      value: { queries: [] },
      usage: { input_tokens: null, output_tokens: null, total_tokens: null, cached_input_tokens: null, reasoning_tokens: null },
      finish_reason: null,
      provider_latency_ms: expect.any(Number),
      upstream_provider: null,
      generation_id: null,
    });
  });

  it("reports only safe provider metadata for a 429 response", async () => {
    const error = await caught(adapter({
      id: "gen-1234567890",
      error: {
        provider_name: "openai",
        message: "private provider body",
        prompt: "private prompt",
        reasoning: "private reasoning",
        metadata: { provider_name: "openai", generation_id: "gen-1234567890" },
      },
    }, 429));

    expect(error.message).toBe("OpenRouter request failed");
    expect(error.diagnostic).toEqual({
      failure_class: "adapter_provider_error",
      http_status: 429,
      adapter_id: "openrouter",
      finish_reason: null,
      adapter_request_id: "gen-1234567890",
      // A rate-limit refusal generated nothing: the gate may send it once more.
      unbilled: true,
    });
    expect(JSON.stringify(error)).not.toContain("private");
  });

  it("reports a finish_reason:length without retaining generated content", async () => {
    const error = await caught(adapter({
      id: "gen-abcdefgh12345678",
      provider: "openai",
      choices: [{ finish_reason: "length", message: { content: "private generated content" } }],
      usage: {
        prompt_tokens: 31,
        completion_tokens: 13,
        total_tokens: 44,
        prompt_tokens_details: { cached_tokens: 7 },
        completion_tokens_details: { reasoning_tokens: 5 },
      },
    }));

    expect(error.message).toBe("OpenRouter response is invalid");
    expect(error.diagnostic).toEqual({
      failure_class: "adapter_finish",
      http_status: 200,
      adapter_id: "openrouter",
      finish_reason: "length",
      adapter_request_id: "gen-abcdefgh12345678",
    });
    expect(error.generation_observation).toEqual({
      usage: { input_tokens: 31, output_tokens: 13, total_tokens: 44, cached_input_tokens: 7, reasoning_tokens: 5 },
      provider_latency_ms: expect.any(Number),
      upstream_provider: "other",
      generation_id: "gen-abcdefgh12345678",
    });
    expect(JSON.stringify(error)).not.toContain("private generated content");
  });

  it("drops token-shaped upstream fields that are not OpenRouter metadata", async () => {
    const error = await caught(adapter({
      id: "QUESTIONTOKEN79a3067",
      provider: "SOURCESECRET79a3067",
      choices: [{ finish_reason: "length", message: { content: "{}" } }],
    }));

    expect(error.diagnostic.adapter_request_id).toBeNull();
    expect(error.diagnostic.adapter_id).toBe("openrouter");
    expect(error.generation_observation).toMatchObject({ upstream_provider: "other", generation_id: null });
    expect(JSON.stringify(error)).not.toContain("QUESTIONTOKEN79a3067");
    expect(JSON.stringify(error)).not.toContain("SOURCESECRET79a3067");
  });

  const throwing = (error: Error) => async () => { throw error; };
  const stalling = (error: Error) => async () => new Response(new ReadableStream<Uint8Array>({ pull() { throw error; } }), { status: 200 });
  it.each([
    { name: "a transport failure", fetch: throwing(new Error("private detail")), failure_class: "adapter_transport", http_status: null },
    { name: "a timeout that fetch reports", fetch: throwing(new DOMException("private detail", "TimeoutError")), failure_class: "adapter_timeout", http_status: null },
    // The call's own timeout, which fetch reports as an AbortError.
    { name: "the call's own timeout", timeout_ms: 20, failure_class: "adapter_timeout", http_status: null,
      fetch: (_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("private detail", "AbortError")), { once: true });
      }) },
    { name: "a timeout while reading an HTTP 200 body", fetch: stalling(new DOMException("private detail", "TimeoutError")), failure_class: "adapter_timeout", http_status: 200 },
    { name: "a transport failure while reading an HTTP 200 body", fetch: stalling(new TypeError("private detail")), failure_class: "adapter_transport", http_status: 200 },
  ])("labels $name as $failure_class without retaining its text", async ({ fetch: failing, timeout_ms, failure_class, http_status }) => {
    const error = await caught(adapter(failing), timeout_ms);

    expect(error.message).toBe("OpenRouter request failed");
    expect(error.diagnostic).toEqual({ failure_class, http_status, adapter_id: "openrouter", finish_reason: null, adapter_request_id: null });
    expect(JSON.stringify(error)).not.toContain("private detail");
  });

  it("takes the JSON object out of a Markdown fence or short preamble, and still rejects non-JSON", async () => {
    expect(parseModelJson('{"a":1}')).toEqual({ a: 1 });
    expect(parseModelJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(parseModelJson('Here is the JSON:\n{"a":{"b":2}}')).toEqual({ a: { b: 2 } });
    expect(() => parseModelJson("no json here")).toThrow();
    await expect(adapter(stopped('```json\n{"queries":[]}\n```')).generate(structuredRequest)).resolves.toEqual({ queries: [] });
  });

  it("counts a fence or surrounding text it read past on the reply's parse span, and nothing for a reply that is JSON", async () => {
    const corrected = async (content: string) => {
      const events: CoreRuntimeObservationV1[] = [];
      await observeCoreRuntimeV1("ask_planner", () => adapter(stopped(content)).generate(structuredRequest), { observer: event => { events.push(event); } }).catch(() => undefined);
      return events.filter(event => event.event !== "started" && event.model_corrections !== undefined).map(event => [event.phase, event.model_corrections]);
    };
    expect(await corrected('{"queries":[]}')).toEqual([]);
    expect(await corrected('```json\n{"queries":[]}\n```')).toEqual([["model_parse", { model_json_fence_stripped: 1 }]]);
    expect(await corrected('Here is the JSON:\n{"queries":[]}')).toEqual([["model_parse", { model_json_outer_text_dropped: 1 }]]);
    expect(await corrected("```json\n{\"queries\":\n```")).toEqual([]);
    expect(await corrected("no json here")).toEqual([]);
  });
});
