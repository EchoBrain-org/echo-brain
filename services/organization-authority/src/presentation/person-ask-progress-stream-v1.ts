import type { ServerResponse } from 'node:http';
import {
  PERSON_ASK_PROGRESS_CONTENT_TYPE_V1,
  PERSON_ASK_PROGRESS_HEARTBEAT_MS_V1,
  PERSON_ASK_PROGRESS_HEARTBEAT_V1,
  PERSON_ASK_PROGRESS_LINE_MAX_CHARS_V1,
  PERSON_ASK_PROGRESS_STREAM_MAX_BYTES_V1,
  formatPersonAskProgressEventV3,
  type PersonAskProgressEventV3,
} from '@echo-brain/organization-api';

/**
 * Payload lines stay within PERSON_ASK_PROGRESS_STREAM_MAX_BYTES_V1, the bound clients enforce; comment and blank lines
 * are counted on neither side. At most one terminal event, always last.
 */
export interface PersonAskProgressStreamV1 {
  step(event: PersonAskProgressEventV3): void;
  end(event: PersonAskProgressEventV3): void;
  /** For a client that disconnected: no terminal event is written. */
  close(): void;
}

export const PERSON_ASK_PROGRESS_SHORTENED_V1 = ': progress shortened: the rest of the stream is kept for the answer\n\n';
/** Keeps room for the largest terminal line, so the answer always fits the bound clients enforce. */
const STEPS_MAX_BYTES = PERSON_ASK_PROGRESS_STREAM_MAX_BYTES_V1 - (PERSON_ASK_PROGRESS_LINE_MAX_CHARS_V1 + 1);
/** Clients count the payload line with its newline, not the blank separator line. */
const payloadBytes = (frame: string): number => Buffer.byteLength(frame) - 1;

/** Headers are flushed at once so a proxy sees the stream start before research runs. */
export function startPersonAskProgressStreamV1(response: ServerResponse, options: { readonly heartbeat_ms?: number } = {}): PersonAskProgressStreamV1 {
  const heartbeatMs = options.heartbeat_ms ?? PERSON_ASK_PROGRESS_HEARTBEAT_MS_V1;
  response.writeHead(200, { 'content-type': `${PERSON_ASK_PROGRESS_CONTENT_TYPE_V1}; charset=utf-8`, 'cache-control': 'no-store' });
  response.flushHeaders();
  let ended = false;
  let timer: NodeJS.Timeout | undefined;
  let written = 0;
  let shortened = false;
  const open = () => !ended && !response.destroyed && !response.writableEnded;
  const stop = () => { ended = true; if (timer !== undefined) clearTimeout(timer); timer = undefined; };
  const arm = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => { if (!open()) return; response.write(PERSON_ASK_PROGRESS_HEARTBEAT_V1); arm(); }, heartbeatMs);
    timer.unref?.();
  };
  arm();
  return Object.freeze({
    step(event: PersonAskProgressEventV3) {
      if (!open() || shortened) return;
      let frame: string;
      try { frame = formatPersonAskProgressEventV3(event); } catch { return; }
      const bytes = payloadBytes(frame);
      if (written + bytes > STEPS_MAX_BYTES) { shortened = true; response.write(PERSON_ASK_PROGRESS_SHORTENED_V1); }
      else { response.write(frame); written += bytes; }
      arm();
    },
    end(event: PersonAskProgressEventV3) {
      if (ended) return;
      // Clear the heartbeat first: nothing may follow the terminal event.
      stop();
      if (response.destroyed || response.writableEnded) return;
      let frame: string;
      try { frame = formatPersonAskProgressEventV3(event); }
      catch { frame = formatPersonAskProgressEventV3({ type: 'error', status: 500, error: { code: 'internal', message: 'request failed' } }); }
      response.end(frame);
    },
    close() {
      stop();
      if (!response.writableEnded) response.end();
    },
  });
}
