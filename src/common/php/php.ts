/**
 * Small, exact re-implementations of the PHP built-ins the legacy controllers
 * rely on. The API contract depends on PHP's loose semantics (what `empty()`
 * treats as missing, how `round()` rounds, how `date()` formats), so these are
 * used instead of "close enough" JavaScript idioms.
 */

export type PhpScalar = string | number | boolean | null | undefined;

/** PHP `empty()`: undefined, null, false, 0, 0.0, "", "0" and [] are empty. Objects never are. */
export function empty(value: unknown): boolean {
  if (value === undefined || value === null || value === false) return true;
  if (value === 0 || value === '' || value === '0') return true;
  if (typeof value === 'number' && Number.isNaN(value)) return false;
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

/** PHP `isset()` for a single value: anything but undefined and null. */
export function isset(value: unknown): boolean {
  return value !== undefined && value !== null;
}

/** PHP `is_numeric()` (PHP 8 rules: leading whitespace allowed, trailing whitespace allowed). */
export function isNumeric(value: unknown): boolean {
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'string') return false;
  return /^\s*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?\s*$/.test(value);
}

/** PHP `intval()` / `(int)` cast for strings and numbers. */
export function intval(value: unknown): number {
  if (value === null || value === undefined || value === false) return 0;
  if (value === true) return 1;
  if (typeof value === 'number') return Number.isFinite(value) ? Math.trunc(value) : 0;
  const match = /^\s*[+-]?\d+/.exec(String(value));
  if (!match) {
    // "1e3" style numeric strings cast through float in PHP 8.
    if (isNumeric(value)) return Math.trunc(Number(value));
    return 0;
  }
  if (isNumeric(value)) return Math.trunc(Number(value));
  return parseInt(match[0], 10);
}

/** PHP `floatval()` / `(float)` cast. */
export function floatval(value: unknown): number {
  if (value === null || value === undefined || value === false) return 0;
  if (value === true) return 1;
  if (typeof value === 'number') return value;
  const match = /^\s*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?/.exec(String(value));
  return match ? Number(match[0]) : 0;
}

/** PHP `round()` (half away from zero, with PHP's pre-rounding to avoid 1.005 → 1.00). */
export function round(value: unknown, precision = 0): number {
  const num = floatval(value);
  if (!Number.isFinite(num)) return num;
  const factor = Math.pow(10, precision);
  const shifted = num * factor;
  // PHP pre-rounds the shifted value to 15 significant digits before rounding.
  const pre = Number(shifted.toPrecision(15));
  const rounded = Math.sign(pre) * Math.round(Math.abs(pre));
  const result = rounded / factor;
  return Object.is(result, -0) ? 0 : result;
}

/** PHP `number_format($n, $decimals, $decPoint, $thousandsSep)`. */
export function numberFormat(value: unknown, decimals = 0, decPoint = '.', thousandsSep = ','): string {
  const num = round(value, decimals);
  const fixed = Math.abs(num).toFixed(decimals);
  const [intPart, frac] = fixed.split('.');
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, thousandsSep);
  const sign = num < 0 && Number(fixed) !== 0 ? '-' : '';
  return sign + grouped + (decimals > 0 ? decPoint + frac : '');
}

/** A value as PHP arithmetic sees it: numeric strings ("12", "3.50", "1,234" → 1) become numbers, null → 0. */
export function phpNumber(value: unknown): number {
  if (typeof value === 'number') return value;
  if (value === null || value === undefined || value === false || value === '') return 0;
  if (value === true) return 1;
  const text = String(value);
  if (isNumeric(text)) return Number(text);
  return floatval(text);
}

/** PHP `$a + $b` on mixed numeric strings. */
export function phpAdd(a: unknown, b: unknown): number {
  return phpNumber(a) + phpNumber(b);
}

/** PHP `$a - $b` on mixed numeric strings. */
export function phpSub(a: unknown, b: unknown): number {
  return phpNumber(a) - phpNumber(b);
}

/** PHP `$a * $b` on mixed numeric strings. */
export function phpMul(a: unknown, b: unknown): number {
  return phpNumber(a) * phpNumber(b);
}

/** PHP `ucfirst()`. */
export function ucfirst(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/** PHP `strcmp() === 0` on two values cast to string. */
export function strEquals(a: unknown, b: unknown): boolean {
  return String(a ?? '') === String(b ?? '');
}

/** PHP loose `==` for the scalar comparisons the legacy code does (string vs number). */
export function looseEquals(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if ((a === null || a === undefined) && (b === null || b === undefined)) return true;
  if (typeof a === 'boolean' || typeof b === 'boolean') return empty(a) === empty(b);
  if (isNumeric(a) && isNumeric(b)) return Number(a) === Number(b);
  if (a === null || a === undefined) return String(b) === '';
  if (b === null || b === undefined) return String(a) === '';
  return String(a) === String(b);
}

/** PHP `in_array($needle, $haystack)` (loose). */
export function inArray(needle: unknown, haystack: readonly unknown[]): boolean {
  return haystack.some((item) => looseEquals(item, needle));
}

/** PHP `explode()` that never returns an empty array. */
export function explode(separator: string, value: unknown): string[] {
  return String(value ?? '').split(separator);
}

/** PHP `trim()` default characters. */
export function trim(value: unknown): string {
  return String(value ?? '').replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');
}

/** PHP `json_decode($text, true)`: null on invalid JSON. */
export function jsonDecode(text: string | Buffer | null | undefined): any {
  if (text === null || text === undefined) return null;
  const raw = typeof text === 'string' ? text : text.toString('utf8');
  if (raw.trim() === '') return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** Seconds since the epoch, like PHP `time()`. */
export function time(): number {
  return Math.floor(Date.now() / 1000);
}

/** PHP `rand($min, $max)` (inclusive). */
export function rand(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

/** PHP `str_pad($s, $len, $pad, STR_PAD_LEFT)`. */
export function padLeft(value: unknown, length: number, pad = '0'): string {
  return String(value ?? '').padStart(length, pad);
}

/**
 * `$array['key']` without an isset()/empty() guard. On the production server
 * PHP notices/warnings did not stop the request (the cart code reads undefined
 * variables on every call and works), so a missing key simply reads as null.
 * Kept as a named helper so unguarded reads in the legacy code stay visible.
 */
export function at(source: Record<string, any> | null | undefined, key: string): any {
  if (!source || typeof source !== 'object') return null;
  return source[key] ?? null;
}

/**
 * PHP 8 `<=>` for the scalars the legacy code compares: null/bool with
 * anything compares as booleans; two numeric values compare as numbers; a
 * number and a non-numeric string compare as strings.
 */
export function phpCompare(a: unknown, b: unknown): number {
  const isBoolish = (v: unknown) => v === null || v === undefined || typeof v === 'boolean';
  if (isBoolish(a) || isBoolish(b)) {
    const x = !empty(a) ? 1 : 0;
    const y = !empty(b) ? 1 : 0;
    return x - y;
  }
  if (isNumeric(a) && isNumeric(b)) return Math.sign(Number(a) - Number(b));
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

/** How PHP prints a number in a string ("precision" = 14 significant digits): 0.1 + 0.2 → "0.3", 50.0 → "50". */
export function phpStr(value: unknown): string {
  if (typeof value !== 'number') return value === null || value === undefined ? '' : value === true ? '1' : value === false ? '' : String(value);
  if (Number.isInteger(value)) return String(value);
  if (!Number.isFinite(value)) return value > 0 ? 'INF' : value < 0 ? '-INF' : 'NAN';
  const text = String(Number(value.toPrecision(14)));
  return text.includes('e') ? text.replace('e+', 'E+').replace('e-', 'E-') : text;
}

/**
 * A database value pasted into SQL as a number literal, exactly as the PHP
 * interpolated it ("10.50" stays 10.50, so MySQL keeps the same decimal
 * scale in the results). Anything not numeric becomes NULL.
 */
export function sqlNumber(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) return phpStr(value);
  const text = String(value ?? '').trim();
  return isNumeric(text) ? text : 'NULL';
}
