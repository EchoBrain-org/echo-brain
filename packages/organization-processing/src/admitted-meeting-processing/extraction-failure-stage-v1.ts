import { AdapterError } from '../core/contracts/adapter.js';
import { EXTRACTION_OUTPUT_FAILURE_STAGES, ExtractionOutputError } from '../llm/llm-decision-processor.js';
import { EXTRACTION_ATTEMPT_FAILURE_CODES_V1 } from './extraction-attempt-store-v1.js';

/**
 * The CHECK on authority_live_source_held_extractions_v1.failure_stage lists exactly these values, in this order.
 * Structural codes only, never model output or meeting text.
 */
export const EXTRACTION_FAILURE_STAGES_V1 = [
  ...EXTRACTION_OUTPUT_FAILURE_STAGES,
  'output_contract',
  'output_too_long',
  'input_too_long',
  ...EXTRACTION_ATTEMPT_FAILURE_CODES_V1,
  'interrupted',
  'output_not_saved',
  'not_recorded',
] as const;
export type ExtractionFailureStageV1 = typeof EXTRACTION_FAILURE_STAGES_V1[number];

interface ExtractionFailureContextV1 {
  readonly aborted: boolean;
  readonly received_output: boolean;
}

export function classifyExtractionFailureStageV1(
  error: unknown,
  context: ExtractionFailureContextV1,
): ExtractionFailureStageV1 {
  if (context.aborted) return 'cancelled';
  if (context.received_output) return 'output_contract';
  if (error instanceof ExtractionOutputError) return error.stage;
  if (!(error instanceof AdapterError)) return 'unknown';
  // Read structurally: this layer may not import llm-provider.ts.
  if ((error as { readonly observation?: { readonly stopReason?: unknown } }).observation?.stopReason === 'length') return 'output_too_long';
  if (error.name === 'ExtractionInputTooLongError') return 'input_too_long';
  return error.code;
}

/**
 * Free only when it provably cost nothing and could succeed later. A timeout, a transport failure, a cancel or any
 * received output may have been billed.
 */
export function freeRetryExtractionFailureV1(error: unknown, context: ExtractionFailureContextV1): boolean {
  return !context.aborted && !context.received_output && error instanceof AdapterError && error.unbilled && error.retryable;
}
