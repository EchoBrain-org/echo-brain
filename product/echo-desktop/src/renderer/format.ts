/** styles.css defines --id-1 to --id-6. */
const HUES = 6;

/** Opaque, so overlapping faces stay apart. */
export function identity(key: string): { background: string; color: string } {
  let hash = 0;
  for (const character of key) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  const hue = (hash % HUES) + 1;
  return { background: `linear-gradient(var(--id-${hue}-bg), var(--id-${hue}-bg)), var(--ink)`, color: `var(--id-${hue})` };
}

export function clip(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}…`;
}

export function initial(name: string): string {
  return [...name.trim()][0]?.toUpperCase() ?? '?';
}

export function initials(name: string): string {
  const letters = name.trim().split(/\s+/u).slice(0, 2).map(part => [...part][0]?.toUpperCase() ?? '').join('');
  return letters === '' ? '?' : letters;
}

const TYPES: Record<'pdf' | 'word' | 'markdown' | 'text', string> = { pdf: 'PDF', word: 'Word', markdown: 'Markdown', text: 'Text' };

export function documentDetail(document: { type: 'pdf' | 'word' | 'markdown' | 'text'; size: number }): string {
  return `${TYPES[document.type]} · ${bytes(document.size)}`;
}

export function startOfDay(now: number): number {
  const today = new Date(now);
  return new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
}

export function when(iso: string, now = Date.now()): string {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return '';
  const minutes = Math.max(0, Math.round((now - time) / 60_000));
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  const date = new Date(time);
  const startOfToday = startOfDay(now);
  if (time >= startOfToday) return `${Math.round(minutes / 60)}h`;
  if (time >= startOfToday - 86_400_000) return 'Yesterday';
  if (time >= startOfToday - 6 * 86_400_000) return date.toLocaleDateString(undefined, { weekday: 'short' });
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

const ASKED_TIME = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
const ASKED_DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const ASKED_DAY_AND_YEAR = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

export function askedWhen(iso: string, now = Date.now()): string {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return '';
  const date = new Date(time);
  if (time >= startOfDay(now)) return ASKED_TIME.format(date);
  return (date.getFullYear() === new Date(now).getFullYear() ? ASKED_DAY : ASKED_DAY_AND_YEAR).format(date);
}

export function askedStamp(iso: string, now = Date.now()): string {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return '';
  const clock = ASKED_TIME.format(new Date(time));
  return time >= startOfDay(now) ? `Today ${clock}` : `${askedWhen(iso, now)}, ${clock}`;
}

const STAMP_AFTER_MS = 60 * 60_000;

export function stamped(iso: string, before: string | undefined): boolean {
  if (before === undefined) return true;
  const [time, earlier] = [Date.parse(iso), Date.parse(before)];
  return time - earlier >= STAMP_AFTER_MS || startOfDay(time) !== startOfDay(earlier);
}

/** Decimal units, as Finder shows a size. */
export function bytes(size: number): string {
  if (size < 1000) return `${size} bytes`;
  if (size < 999_500) return `${Math.round(size / 1000)} KB`;
  return `${(size / 1_000_000).toFixed(1)} MB`;
}

/** An all-day meeting's time names its date in UTC. */
export function meetingTime(iso: string, timeZone?: string, allDay = false): string {
  const options: Intl.DateTimeFormatOptions = allDay
    ? { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' }
    : { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' };
  const date = new Date(iso);
  try {
    return new Intl.DateTimeFormat(undefined, timeZone && !allDay ? { ...options, timeZone } : options).format(date);
  } catch {
    return new Intl.DateTimeFormat(undefined, options).format(date); // a time zone this computer does not know
  }
}

/** A whole day's time names its date in UTC. */
export function dateTime(iso: string, allDay = false): string {
  const time = Date.parse(iso);
  return Number.isNaN(time) ? '' : new Date(time).toLocaleString(undefined, allDay ? { month: 'short', day: 'numeric', timeZone: 'UTC' }
    : { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}
