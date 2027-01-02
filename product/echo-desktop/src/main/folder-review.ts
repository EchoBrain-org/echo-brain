import { createHash } from 'node:crypto';
import { get, request } from 'node:http';
import { PERSON_OPEN_TEXT_PAGE_MAX_BYTES_V1, nativeCommand, nativeView, type NativeView } from '@echo-brain/organization-api';
import { MAX_REQUEST_BYTES, sameExpect, type AppStatus, type Expect, type MainMethods, type Opened, type Result } from '../shared/protocol.js';

import { clarifyDelivery } from './delivery-clarification.js';

const MAX_CLARIFICATION_BYTES = 1024;
// A UTF-8 scalar can leave up to three bytes unused in a full page.
const MAX_NOTE_PAGES = Math.ceil(MAX_REQUEST_BYTES / (PERSON_OPEN_TEXT_PAGE_MAX_BYTES_V1 - 3));

interface FolderReviewOptions {
  enabled: boolean;
  allowed(account: Expect): Promise<boolean>;
  port: string | undefined;
  account(): Expect | null;
  callHost(method: 'open.ref' | 'app.status', params: unknown): Promise<Result<unknown>>;
}

function refused(code: string): Result<never> { return { ok: false, failure: { code, retryable: false } }; }

function admsAvailable(url: URL): Promise<boolean> {
  return new Promise(resolve => {
    // A private connection to the literal loopback address. No proxy or redirect can supply the marker.
    const request = get(url, { agent: false, signal: AbortSignal.timeout(2000) }, response => {
      const matches = response.statusCode === 200 && response.headers['adms-review'] === '1'
        && response.headers['adms-native-review'] === '1';
      response.destroy();
      resolve(matches);
    });
    request.on('error', () => resolve(false));
  });
}

export async function reviewFolder(params: MainMethods['source.reviewFolder']['params'], options: FolderReviewOptions): Promise<Result<NativeView>> {
  if (!options.enabled) return refused('unavailable');
  const { expect, context_id } = params;
  let command;
  try { command = nativeCommand('command' in params ? params.command : { action: 'open' }); }
  catch { return refused('invalid_request'); }
  if (!expect || typeof expect.authority !== 'string' || typeof expect.membership_id !== 'string' ||
      Object.keys(expect).length !== 2 || Object.keys(params).length !== ('command' in params ? 3 : 2) ||
      typeof context_id !== 'string' || !/^ctx_[0-9a-f]{64}$/.test(context_id)) return refused('invalid_request');
  const account = options.account();
  if (!account || !sameExpect(account, expect)) return refused('account_changed');
  const port = options.port ?? '8847';
  if (!/^[0-9]{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) return refused('unavailable');
  const url = new URL(`http://127.0.0.1:${Number(port)}/review`);
  try {
    const ref = { kind: 'note', id: context_id };
    const seen = new Set<string>();
    let cursor: string | undefined;
    let bytes = 0;
    let note = '';
    while (true) {
      const read = await options.callHost('open.ref', { expect, ref, ...(cursor === undefined ? {} : { cursor }) });
      if (!sameExpect(account, options.account())) return refused('account_changed');
      if (!read.ok) return read;
      const opened = read.value as Opened;
      if (opened?.kind !== 'note' || opened.content.context_id !== context_id) return refused('unavailable');
      if (opened.content.audience !== 'only-me') return refused('forbidden');
      bytes += Buffer.byteLength(opened.content.text);
      if (bytes > MAX_REQUEST_BYTES) return refused('unavailable');
      if (bytes <= MAX_CLARIFICATION_BYTES) note += opened.content.text;
      const next = opened.next_cursor;
      if (next === null) break;
      if (typeof next !== 'string' || !next || !opened.content.text || seen.has(next) || seen.size >= MAX_NOTE_PAGES - 1) return refused('unavailable');
      seen.add(next);
      cursor = next;
    }
    if (!await options.allowed(expect)) return refused('unavailable');
    if (!sameExpect(account, options.account())) return refused('account_changed');
    if (!(await admsAvailable(url))) return refused('unavailable');
    const status = await options.callHost('app.status', {});
    if (!status.ok) return status;
    const current = status.value as AppStatus;
    if (!current.signed_in || !sameExpect(account, current.account) || !sameExpect(account, options.account())) return refused('account_changed');
    const pin = createHash('sha256').update(account.authority + '\n' + account.membership_id).digest('hex');
    const value = await exchange(url.origin, { ...command, ref: 'note:' + context_id, account: pin });
    if (!sameExpect(account, options.account())) return refused('account_changed');
    const opening = command.action === 'open' || command.action === 'choose';
    return { ok: true, value: opening && bytes <= MAX_CLARIFICATION_BYTES ? clarifyDelivery(note, value) : value };
  } catch { return refused('unavailable'); }
}

// HTTP stays in main. Neither a renderer nor a phone may choose an endpoint, headers or a path.
function exchange(origin: string, body: object): Promise<NativeView> {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(body));
    if (data.length > 65536) { reject(); return; }
    const post = request(origin + '/echo/review', {
      method: 'POST', agent: false, signal: AbortSignal.timeout(240000),
      headers: { Origin: origin, 'Content-Type': 'application/json', 'Content-Length': data.length },
    }, response => {
      if (response.statusCode !== 200) { response.destroy(); reject(); return; }
      const parts: Buffer[] = [];
      let size = 0;
      response.on('error', reject);
      response.on('data', (part: Buffer) => {
        size += part.length;
        if (size > 50000) { response.destroy(); reject(); }
        else parts.push(part);
      });
      response.on('end', () => {
        try { resolve(nativeView(JSON.parse(Buffer.concat(parts).toString('utf8')))); }
        catch { reject(); }
      });
    });
    post.on('error', reject);
    post.end(data);
  });
}
