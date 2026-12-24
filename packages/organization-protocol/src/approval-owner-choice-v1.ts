/** Every surface uses these predicates, so none accepts an owner another refuses. */

const CONTROL_OR_FORMAT = /[\p{Cc}\p{Cf}]/u;
const RECORD_IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;

/** NFC and single spacing are not required. */
export function isApprovalOwnerTextV1(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 1 && value === value.trim() && !CONTROL_OR_FORMAT.test(value);
}

export function isApprovalSignalIdV1(value: unknown): value is string {
  return typeof value === 'string' && RECORD_IDENTIFIER.test(value);
}
