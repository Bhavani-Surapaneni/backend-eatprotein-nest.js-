/**
 * Engine/Js.php existed to make PHP behave like the original TypeScript
 * engine; in TypeScript these are the native operations. Kept as named
 * helpers so the ported engine code reads the same as its PHP source.
 */

/** Math.round (halves towards +∞). */
export const jsRound = (value: number): number => Math.round(value);

/** Math.round(value × 10^dp) / 10^dp */
export const roundTo = (value: number, dp: number): number => {
  const f = 10 ** dp;
  return Math.round(value * f) / f;
};

/** `${n}` in a template string. */
export const num = (value: unknown): string => String(value);

/** "a, b and c" */
export function listJoin(items: string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

export const lowerFirst = (s: string): string => (s === '' ? '' : s.charAt(0).toLowerCase() + s.slice(1));
export const upperFirst = (s: string): string => (s === '' ? '' : s.charAt(0).toUpperCase() + s.slice(1));

/** Array.prototype.sort() with no comparator. */
export const sortStrings = (items: string[]): string[] => [...items].sort();

const collator = new Intl.Collator('en');
/** String.prototype.localeCompare for product names. */
export const localeCompare = (a: string, b: string): number => collator.compare(a, b);

/** Unique values in first-seen order. */
export function unique<T>(items: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    const key = typeof item === 'object' && item !== null ? JSON.stringify(item) : `${typeof item}:${String(item)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

/** typeof value === 'number' (and not NaN). */
export const isNumber = (value: unknown): value is number => typeof value === 'number' && !Number.isNaN(value);

/** ISO 8601 with milliseconds (Date.toISOString), from a UTC datetime or a Unix timestamp. */
export function iso(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  const date = typeof value === 'number' || /^\d+$/.test(String(value)) ? new Date(Number(value) * 1000) : new Date(`${String(value).replace(' ', 'T')}Z`);
  if (Number.isNaN(date.getTime())) return null;
  return `${date.toISOString().slice(0, 19)}.000Z`;
}
