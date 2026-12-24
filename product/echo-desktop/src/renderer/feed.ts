function time(iso: string): number {
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/** Rows carry names only, so call this only while no other project of yours had the old name. */
export function renamedProject<T extends { projects: readonly string[] }>(items: readonly T[], from: string, to: string): T[] {
  return items.map(item => item.projects.includes(from) ? { ...item, projects: item.projects.map(name => name === from ? to : name) } : item);
}

export function reread<T extends { added_at: string }>(
  shown: { items: readonly T[]; next: string | null }, first: { items: readonly T[]; next: string | null }, key: (item: T) => string,
): { items: T[]; next: string | null } {
  if (first.next === null) return { items: [...first.items], next: null };
  const seen = new Set(first.items.map(key));
  // The Authority orders rows newest first, then by ref.
  const last = first.items.at(-1);
  const boundary = last ? time(last.added_at) : Infinity;
  const lastKey = last ? key(last) : '';
  const older = shown.items.filter(item => !seen.has(key(item)) && (time(item.added_at) < boundary || (time(item.added_at) === boundary && key(item) > lastKey)));
  return older.length > 0 ? { items: [...first.items, ...older], next: shown.next } : { items: [...first.items], next: first.next };
}
