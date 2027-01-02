import type { NativeView } from '@echo-brain/organization-api';

// A recognizer can fuse the slip, panel and part prefix, then leave the
// part suffix immediately before "listed". Never treat that suffix as stock.
export function clarifyDelivery(text: string, view: NativeView): NativeView {
  if (view.kind !== 'form' || !view.fields) return view;
  const fields = new Map(view.fields.map(field => [field.key, field]));
  const fused = /^\s*slip\s+(\d{1,16})([a-z]{1,8}\d{1,10}[a-z]{1,8})\s+(\d{1,10})[,\s]+listed\b(.*)$/i.exec(text.trim());
  if (!fused) return view;
  const [, slip = '', prefix = '', suffix = '', tail = ''] = fused;
  if (fields.get('key')?.value !== '' || fields.get('slip')?.value.toUpperCase() !== (slip + prefix).toUpperCase()
      || fields.get('listed')?.value !== suffix || fields.get('counted')?.value !== '' || fields.get('damaged')?.value !== '') return view;

  const identifier = (prefix + suffix).toUpperCase();
  const matches = fields.get('key')?.options?.filter(({ value }) =>
    value.replace(/[\s./-]/g, '').toUpperCase() === identifier);
  const key = matches?.length === 1 ? matches[0]!.value : '';
  const replacements: Record<string, string> = { slip: key ? slip : '', key, listed: '' };
  const suggestion = key ? possibleCounts(tail) : undefined;
  return {
    ...view,
    detail: suggestion ? 'Did you mean these counts for “counted ' + suggestion.counted + '0 damaged”?'
      : key ? 'Check the slip and part, then enter the counts.' : 'Check the slip, part and counts. The identifiers ran together.',
    fields: view.fields.map(field => ({
      ...field, value: replacements[field.key] ?? field.value,
      ...(suggestion && suggestion[field.key] ? { suggestion: suggestion[field.key] } : {}),
    })),
  };
}

// "Counted thirty damaged" could also be "counted three, zero damaged".
// Only offer the split as a question. An answer creates a new ADMS preview.
function possibleCounts(tail: string): Record<string, string> | undefined {
  const match = /^\s+(for|[1-9]\d{0,3})[,\s]+counted\s+([1-9]\d{0,3})0\s+damaged[.!]?$/i.exec(tail);
  if (!match) return;
  const listed = match[1]!.toLowerCase() === 'for' ? '4' : match[1]!;
  const counted = match[2]!;
  if (Number(counted) <= Number(listed) && Number(counted) * 10 > Number(listed)) {
    return { listed, counted, damaged: '0' };
  }
}
