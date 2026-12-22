import type { ServerResponse } from 'node:http';
import {
  DOCUMENT_REVIEW_KEEP_ALIVE_MS_V1, DOCUMENT_REVIEW_KEEP_ALIVE_V1, DOCUMENT_REVIEW_KEPT_ALIVE_CONTENT_TYPE_V1,
  formatDocumentReviewKeptAliveReplyV1,
} from '@echo-brain/organization-api';

export interface DocumentReviewKeptAliveReplyV1 {
  end(status: number, body: unknown): void;
  /** Ends the response with no reply: the person disconnected. */
  close(): void;
}

export function startDocumentReviewKeptAliveReplyV1(response: ServerResponse): DocumentReviewKeptAliveReplyV1 {
  response.writeHead(200, { 'content-type': `${DOCUMENT_REVIEW_KEPT_ALIVE_CONTENT_TYPE_V1}; charset=utf-8`, 'cache-control': 'no-store' });
  response.flushHeaders();
  const open = () => !response.destroyed && !response.writableEnded;
  const timer = setInterval(() => { if (open()) response.write(DOCUMENT_REVIEW_KEEP_ALIVE_V1); }, DOCUMENT_REVIEW_KEEP_ALIVE_MS_V1);
  timer.unref();
  return Object.freeze({
    end(status: number, body: unknown) {
      clearInterval(timer);
      if (open()) response.end(formatDocumentReviewKeptAliveReplyV1(status, body));
    },
    close() {
      clearInterval(timer);
      if (!response.writableEnded) response.end();
    },
  });
}
