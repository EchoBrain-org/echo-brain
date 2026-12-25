import { readPrivateAuthorityCredential } from "@echo-brain/organization-authority-kernel/adapters/security/private-file-credentials";
import { createOpenRouterStructuredGenerationAdapter } from "./adapters/answer-composition/openrouter/openrouter-structured-generation-adapter.js";
import type { AnswerCompositionGenerationBundleV1 } from "@echo-brain/organization-authority-kernel/composition/answer-composition-generation-bundle-v1";
import { createClaudeResearchDriverV1 } from './claude-research/driver.js';
import { openRouterClaudeForwarderV1 } from './claude-research/model-transport.js';

export const OPENROUTER_ANSWER_COMPOSITION_ADAPTER_ID_V1 =
  "openrouter" as const;
export const OPENROUTER_ANSWER_COMPOSITION_MODEL_V1 =
  "anthropic/claude-sonnet-5.5" as const;
/** A silence period: each piece of model output resets it. */
export const OPENROUTER_ANSWER_COMPOSITION_TIMEOUT_MS_V1 = 600_000;
/** Claude Sonnet 5.5's context window, in tokens (Anthropic's model table). */
export const OPENROUTER_ANSWER_COMPOSITION_CONTEXT_TOKENS_V1 = 1_000_000;
/** Claude Sonnet 5.5's maximum output, in tokens, reasoning included (Anthropic's model table). */
export const OPENROUTER_ANSWER_COMPOSITION_MAX_OUTPUT_TOKENS_V1 = 128_000;
export function createOpenRouterAnswerCompositionGenerationBundleV1(input: {
  readonly credential_file: string;
  readonly research_engine?: 'claude-sdk';
}): AnswerCompositionGenerationBundleV1 {
  return Object.freeze({
    load() {
      const credentialReference = `file:${input.credential_file}`;
      return Object.freeze({
        ...(input.research_engine === 'claude-sdk' ? { research_driver: createClaudeResearchDriverV1({
          model: OPENROUTER_ANSWER_COMPOSITION_MODEL_V1,
          forward: openRouterClaudeForwarderV1(() => readPrivateAuthorityCredential(credentialReference), OPENROUTER_ANSWER_COMPOSITION_MODEL_V1),
        }) } : {}),
        // Read the credential only when a request uses the model: startup must work before one is installed.
        structured_output: createOpenRouterStructuredGenerationAdapter({
          credential_ref: credentialReference,
          credential_resolver: (reference) => reference === credentialReference
            ? readPrivateAuthorityCredential(reference)
            : undefined,
        }),
        generation: Object.freeze({
          generation_adapter_id:
            input.research_engine === 'claude-sdk' ? 'openrouter-claude-sdk-v1' : OPENROUTER_ANSWER_COMPOSITION_ADAPTER_ID_V1,
          planner_model: OPENROUTER_ANSWER_COMPOSITION_MODEL_V1,
          answer_model: OPENROUTER_ANSWER_COMPOSITION_MODEL_V1,
          timeout_ms: OPENROUTER_ANSWER_COMPOSITION_TIMEOUT_MS_V1,
          context_tokens: OPENROUTER_ANSWER_COMPOSITION_CONTEXT_TOKENS_V1,
          max_output_tokens: OPENROUTER_ANSWER_COMPOSITION_MAX_OUTPUT_TOKENS_V1,
        }),
      });
    },
  });
}
