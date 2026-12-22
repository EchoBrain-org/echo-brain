import type { ServerResponse } from 'node:http';
import { afterEach, expect, it, vi } from 'vitest';
import { DOCUMENT_REVIEW_KEEP_ALIVE_MS_V1, DOCUMENT_REVIEW_KEEP_ALIVE_V1, parseDocumentReviewKeptAliveReplyV1 } from '@echo-brain/organization-api';
import { startDocumentReviewKeptAliveReplyV1 } from '../src/presentation/document-review-kept-alive-reply-v1.js';

function response() {
  const writes: string[] = [];
  const value = {
    destroyed: false, writableEnded: false,
    writeHead: vi.fn(() => value), flushHeaders: vi.fn(),
    write: vi.fn((chunk: string) => { writes.push(chunk); return true; }),
    end: vi.fn((chunk?: string) => { if (chunk !== undefined) writes.push(chunk); value.writableEnded = true; return value; }),
  };
  return { value, response: value as unknown as ServerResponse, writes };
}

afterEach(() => { vi.useRealTimers(); });

it('answers at once, writes a comment every quiet interval, then exactly one reply', () => {
  vi.useFakeTimers();
  const r = response();
  const reply = startDocumentReviewKeptAliveReplyV1(r.response);
  expect(r.value.writeHead).toHaveBeenCalledWith(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' });
  expect(r.value.flushHeaders).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(DOCUMENT_REVIEW_KEEP_ALIVE_MS_V1 - 1);
  expect(r.writes).toEqual([]);
  vi.advanceTimersByTime(2 * DOCUMENT_REVIEW_KEEP_ALIVE_MS_V1);
  expect(r.writes).toEqual([DOCUMENT_REVIEW_KEEP_ALIVE_V1, DOCUMENT_REVIEW_KEEP_ALIVE_V1]);
  reply.end(409, { error: { code: 'conflict', message: 'request failed' } });
  reply.end(200, { kind: 'stopped', message: 'late' });
  vi.advanceTimersByTime(10 * DOCUMENT_REVIEW_KEEP_ALIVE_MS_V1);
  expect(parseDocumentReviewKeptAliveReplyV1(r.writes.join(''))).toEqual({ status: 409, body: { error: { code: 'conflict', message: 'request failed' } } });
  expect(r.value.end).toHaveBeenCalledOnce();
});

it('writes nothing more once the person has gone', () => {
  vi.useFakeTimers();
  const r = response();
  const reply = startDocumentReviewKeptAliveReplyV1(r.response);
  r.value.destroyed = true;
  vi.advanceTimersByTime(3 * DOCUMENT_REVIEW_KEEP_ALIVE_MS_V1);
  reply.end(200, { kind: 'stopped', message: 'late' });
  expect(r.writes).toEqual([]);
});
