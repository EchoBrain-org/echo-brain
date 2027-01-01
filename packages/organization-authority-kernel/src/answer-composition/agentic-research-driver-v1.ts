import type { AgenticModelGateV1 } from './agentic-model-gate-v1.js';
import { AgenticAskOutputErrorV1, askIntents, type StepPart } from './agentic-ask-v1-model-protocol.js';
import type { AskIntentsV1 } from './agentic-research-v1.js';
import { object } from './agentic-model-gate-v1.js';

/** Optional research harness. ECHO owns sources, tool state, completion and release. */
export interface AgenticResearchDriverV1 {
  /** Calls `start` when a session's turn under a shared limit comes, with a driver that runs at once. */
  in_turn?(signal: AbortSignal, start: (driver: AgenticResearchDriverV1) => Promise<void>): Promise<void>;
  run(session: AgenticResearchDriverSessionV1): Promise<void>;
}

export function parseAgenticDriverFinishV1(value: unknown, question: boolean, documentQuestion?: string): AskIntentsV1 & { readonly completed: boolean; readonly parts: readonly StepPart[] } {
  const body = object(value);
  if (body === null || typeof body.completed !== 'boolean' || !Array.isArray(body.parts)) throw new AgenticAskOutputErrorV1('finish requires completed and parts');
  const intents = askIntents(body, question, documentQuestion);
  if (body.parts.length === 0 && Object.keys(intents).length === 0) throw new AgenticAskOutputErrorV1('finish requires factual parts unless requesting a document review, an unsupported action or a follow-up');
  const text = (value: unknown, field: string): string => {
    if (typeof value !== 'string' || !value.trim()) throw new AgenticAskOutputErrorV1(`${field} must be nonempty text`);
    return value;
  };
  return { completed: body.completed, ...intents, parts: body.parts.map(raw => {
    const part = object(raw);
    if (part === null || !Array.isArray(part.needs) || part.needs.length === 0 || typeof part.notes !== 'string') throw new AgenticAskOutputErrorV1('Each part needs notes and nonempty needs');
    return { question: text(part.question, 'question'), notes: part.notes, needs: part.needs.map(raw => {
      const need = object(raw);
      if (need === null || !['open', 'found', 'not_found'].includes(String(need.status)) || !Array.isArray(need.evidence) || !need.evidence.every(id => typeof id === 'string' && /^[EL][1-9][0-9]*$/u.test(id))) throw new AgenticAskOutputErrorV1('Invalid need status or E/L evidence ids');
      if (question && !['content', 'which_items', 'which_say'].includes(String(need.kind))) throw new AgenticAskOutputErrorV1('Need kind must be content, which_items or which_say');
      return { need: text(need.need, 'need'), status: need.status as 'open' | 'found' | 'not_found', evidence: need.evidence as string[],
        ...(question ? { kind: need.kind as 'content' | 'which_items' | 'which_say' } : {}) };
    }) };
  }) };
}

/** No credentials, raw desk ids, provider cursors or trigger identity cross this port. */
export interface AgenticResearchDriverSessionV1 {
  readonly initial: Readonly<Record<string, unknown>>;
  readonly list_available: boolean;
  readonly question: boolean;
  readonly document_review?: true;
  readonly research_clarification?: true;
  readonly signal: AbortSignal;
  /** How long one model request may send nothing before the gate treats it as stalled. */
  readonly silence_ms: number;
  /** Every outbound model request, including retries/compaction, must use this gate. */
  readonly model_request: AgenticModelGateV1['external'];
  /** Read tools and finish return only request-owned evidence and validation feedback. */
  call(tool: 'search' | 'list' | 'open' | 'finish' | 'clarify', args: unknown): Promise<Readonly<Record<string, unknown>>>;
}
