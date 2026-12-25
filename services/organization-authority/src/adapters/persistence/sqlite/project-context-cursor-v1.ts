import { AuthorityOperationError } from '@echo-brain/organization-authority-kernel/domain/errors';

function invalid(): never { throw new AuthorityOperationError('invalid_request', 'request failed'); }

/** Each cursor family owns its version byte and validates its own fields. */
export function frameCursorV1(version: number, binding: Buffer, fields: readonly string[]): string {
  const encoded = Buffer.concat([Buffer.from([version]), binding, Buffer.from(fields.join('\0'), 'utf8')]).toString('base64url');
  if (encoded.length > 512) invalid();
  return encoded;
}

export function unframeCursorV1(cursor: string, version: number, binding: Buffer): readonly string[] {
  if (!/^[A-Za-z0-9_-]+$/.test(cursor) || cursor.length > 512) invalid();
  const decoded = Buffer.from(cursor, 'base64url');
  if (decoded.length < 34 || decoded[0] !== version || decoded.toString('base64url') !== cursor ||
      !decoded.subarray(1, 33).equals(binding)) invalid();
  const encodedPosition = decoded.subarray(33);
  const text = encodedPosition.toString('utf8');
  if (!Buffer.from(text, 'utf8').equals(encodedPosition)) invalid();
  return text.split('\0');
}

export function normalizeProjectSearchQueryV1(query: string): string { return query.normalize('NFC').toLowerCase(); }
export function projectSearchTermsV1(query: string): readonly string[] {
  return [...new Set(normalizeProjectSearchQueryV1(query).match(/[\p{L}\p{N}]+/gu) ?? [])];
}
