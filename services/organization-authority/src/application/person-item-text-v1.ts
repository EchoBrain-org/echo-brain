export function boundedTextV1(value: string | undefined | null, maxBytes: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const line = value.normalize("NFC").replace(/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/gu, " ").trim();
  if (line.length === 0) return undefined;
  if (Buffer.byteLength(line, "utf8") <= maxBytes) return line;
  let prefix = "";
  for (const scalar of line) {
    if (Buffer.byteLength(prefix + scalar, "utf8") > maxBytes - 3) break;
    prefix += scalar;
  }
  return `${prefix.trimEnd()}…`;
}

/** The Person contracts refuse these characters in a body, and one must not make an item unreadable. */
export function releasableBodyV1(value: string): string {
  return value
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, " ")
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "�");
}
