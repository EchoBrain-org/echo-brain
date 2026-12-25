import {
  AdapterError,
  type AdapterErrorCode,
  type JsonObject,
} from "../core/index.js";
import { EXTRACTION_MODEL_MAX_OUTPUT_TOKENS_V1 } from "./extraction-model-v1.js";

export type LlmProviderId = string;

export interface StructuredGenerationRequest {
  model: string;
  systemPrompt: string;
  userPrompt: string;
  schema: JsonObject;
  maxOutputTokens: number;
  signal?: AbortSignal;
}

export interface StructuredGenerationResult {
  content: string;
  requestId?: string;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  cachedInputTokens?: number;
  reasoningTokens?: number;
  stopReason?: string;
}

/** Crosses into telemetry: never add request identifiers, prompts, response content or provider error detail. */
export interface StructuredGenerationFailureObservation {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  cachedInputTokens?: number;
  reasoningTokens?: number;
  stopReason?: string;
}

export class StructuredGenerationAttemptError extends AdapterError {
  constructor(
    code: AdapterErrorCode,
    message: string,
    retryable: boolean,
    public readonly observation: StructuredGenerationFailureObservation,
  ) {
    super(code, message, retryable);
    this.name = 'StructuredGenerationAttemptError';
  }
}

export interface LlmProviderClient {
  readonly provider: LlmProviderId;
  generateStructured(
    request: StructuredGenerationRequest,
  ): Promise<StructuredGenerationResult>;
  verifyModel(model: string, signal?: AbortSignal): Promise<void>;
}

export type LlmCredentialResolver = (reference: string) => string | undefined;

/** A silence period, not a total time: a streaming client restarts it at every piece of the reply. */
export const DEFAULT_LLM_REQUEST_TIMEOUT_MS = 120_000;
export const MAX_LLM_REQUEST_TIMEOUT_MS = 600_000;
export const DEFAULT_MAX_OUTPUT_TOKENS = EXTRACTION_MODEL_MAX_OUTPUT_TOKENS_V1;
export const MAX_OUTPUT_TOKENS = EXTRACTION_MODEL_MAX_OUTPUT_TOKENS_V1;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function optionalPositiveInteger(value: unknown): number | undefined {
  return Number.isSafeInteger(value) && typeof value === 'number' && value >= 0
    ? value
    : undefined;
}

function statusTaxonomy(provider: string, status: number): {
  code: AdapterErrorCode;
  retryable: boolean;
} {
  if (status === 401 || status === 403) {
    return { code: 'unauthorized', retryable: false };
  }
  if (provider === 'OpenRouter' && status === 402) return { code: 'temporarily_unavailable', retryable: true };
  if (status === 429) return { code: 'rate_limited', retryable: true };
  if (status === 408) return { code: 'timeout', retryable: true };
  if (status >= 500) {
    return { code: 'temporarily_unavailable', retryable: true };
  }
  return { code: 'permanently_rejected', retryable: false };
}

class ProviderStatusError extends AdapterError {
  constructor(provider: string, readonly http_status: number, unbilled = false) {
    super(
      statusTaxonomy(provider, http_status).code,
      `${provider} rejected the request with status ${http_status}`,
      statusTaxonomy(provider, http_status).retryable,
      { unbilled },
    );
  }
}

export function providerStatusError(
  provider: string,
  status: number,
  unbilled = false,
): AdapterError {
  return new ProviderStatusError(provider, status, unbilled);
}

/** Unbilled and never retried: nothing was generated, and the same prompt would be refused again. */
export class ExtractionInputTooLongError extends AdapterError {
  constructor(provider: string) {
    super('permanently_rejected', `${provider} refused the meeting: it is longer than the model's context window`, false, { unbilled: true });
    this.name = 'ExtractionInputTooLongError';
  }
}

/** The provider's own words: OpenRouter's, and Anthropic's through it. */
const CONTEXT_WINDOW_REFUSAL = /maximum context length|context length exceeded|prompt is too long|context window/iu;

export function isContextWindowRefusal(status: number, body: unknown): boolean {
  if (status !== 400 || !isRecord(body)) return false;
  const error = body['error'];
  const message = isRecord(error) ? error['message'] : undefined;
  return typeof message === 'string' && CONTEXT_WINDOW_REFUSAL.test(message);
}

export function invalidProviderResponse(
  provider: string,
  detail: string,
  retryable = true,
): AdapterError {
  return new AdapterError(
    retryable ? 'temporarily_unavailable' : 'permanently_rejected',
    `${provider} ${detail}`,
    retryable,
  );
}
