import { formatPersonAskProgressEventV3, type PersonAskProgressEventV3, type PersonAskProgressStepEventV3 } from '@echo-brain/organization-api';
import { vi } from 'vitest';

const headers = { 'content-type': 'text/event-stream; charset=utf-8' };

/** A `/v7` Ask's reply: its answer, streamed (ADR-0039), unchecked, with an empty receipt. */
export function askStream(answer: unknown): Response {
  return new Response(`data: ${JSON.stringify({ type: 'answer', response: answer, receipt: { looked_through: 0, elapsed_ms: 0, rows: [] } })}\n\n`,
    { status: 200, headers });
}

export const RECEIPT = { looked_through: 0, elapsed_ms: 1, rows: [] };
/** An Authority whose one reply streams `steps`, then `response` with RECEIPT, each event checked against the contract. */
export const replying = (response: unknown, steps: readonly PersonAskProgressStepEventV3[] = []) => vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(new Response(
  [...steps, { type: 'answer', response, receipt: RECEIPT } as PersonAskProgressEventV3].map(event => formatPersonAskProgressEventV3(event)).join(''), { status: 200, headers }));
