import { ApiError, Problem } from './api-error';
import { forField } from './messages';

export interface Rule {
  required?: boolean;
  min?: number;
  max?: number;
  positive?: boolean;
  query?: boolean;
  default?: unknown;
  notEmpty?: boolean;
  pattern?: RegExp;
  patternMessage?: string;
  unique?: boolean;
  each?: (item: unknown, index: number) => string | null;
}

/** A PHP list after json_decode: a JS array, or an object keyed 0..n-1 (incl. {}). */
export function isList(v: unknown): v is unknown[] | Record<string, unknown> {
  if (Array.isArray(v)) return true;
  if (!v || typeof v !== 'object') return false;
  const keys = Object.keys(v);
  return keys.every((k, i) => k === String(i));
}

/** A PHP associative array after json_decode: an object (or an empty array, which PHP can't tell from {}). */
export function isAssoc(v: unknown): v is Record<string, unknown> {
  if (Array.isArray(v)) return v.length === 0;
  if (!v || typeof v !== 'object') return false;
  const keys = Object.keys(v);
  return keys.length === 0 || !keys.every((k, i) => k === String(i));
}

const isNumberValue = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const ucfirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Request validation (Libraries/Nutrition/Input.php): every rule failure is
 * collected and reported together as one 400 with the field messages.
 */
export class Input {
  private readonly data: Record<string, any>;
  private problems: Problem[] = [];

  constructor(data: unknown, private readonly prefix = '') {
    this.data = data && typeof data === 'object' ? (Array.isArray(data) ? { ...data } : (data as Record<string, any>)) : {};
  }

  has(key: string): boolean {
    return Object.prototype.hasOwnProperty.call(this.data, key) && this.data[key] !== null && this.data[key] !== undefined;
  }

  /** Was the key sent at all (null included)? For "omitted = unchanged" fields. */
  sent(key: string): boolean {
    return Object.prototype.hasOwnProperty.call(this.data, key);
  }

  raw(key: string): any {
    return this.data[key] ?? null;
  }

  fail(key: string, message: string, code = 'INVALID', rule: Record<string, unknown> = {}): void {
    const field = this.prefix + key;
    this.problems.push({
      field,
      code,
      message: forField(key, code, rule) ?? `${ucfirst(`${field} ${message}`)}.`,
      legacy: `${field} ${message}`,
    });
  }

  failAll(problems: Problem[]): void {
    this.problems.push(...problems);
  }

  errors(): Problem[] {
    return this.problems;
  }

  merge(nested: Input): void {
    this.problems = [...this.problems, ...nested.errors()];
  }

  /** Records every field not in `allowed` (typos would otherwise be ignored). */
  rejectUnknown(allowed: string[]): void {
    for (const key of Object.keys(this.data)) {
      if (!allowed.includes(key)) this.fail(key, 'is not a supported field', 'UNKNOWN_FIELD');
    }
  }

  /** Throws 400 VALIDATION_FAILED with every problem collected. */
  done(): void {
    if (this.problems.length) throw ApiError.validation(this.problems);
  }

  private missing(key: string, required: boolean, rule: Rule = {}): boolean {
    if (this.has(key)) return false;
    if (required) this.fail(key, 'is required', 'REQUIRED', rule as Record<string, unknown>);
    return true;
  }

  /** A number (query strings converted with `query`); null when omitted. */
  number(key: string, o: Rule = {}): number | null {
    if (this.missing(key, !!o.required, o)) return null;
    let v = this.data[key];
    if (typeof v === 'string' && o.query && /^\s*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?\s*$/.test(v)) v = Number(v.trim());
    if (!isNumberValue(v)) {
      this.fail(key, 'must be a number', 'INVALID_TYPE', o as Record<string, unknown>);
      return null;
    }
    return this.bounds(key, v, o);
  }

  /** An integer; query-string values converted when `query` is set. */
  int(key: string, o: Rule = {}): number | null {
    if (this.missing(key, !!o.required, o)) return o.default !== undefined ? (o.default as number) : null;
    let v = this.data[key];
    if (typeof v === 'string' && o.query && /^-?\d+$/.test(v.trim())) v = parseInt(v.trim(), 10);
    if (!(typeof v === 'number' && Number.isInteger(v))) {
      this.fail(key, 'must be an integer number', 'INVALID_TYPE', o as Record<string, unknown>);
      return null;
    }
    return this.bounds(key, v, o);
  }

  private bounds(key: string, v: number, o: Rule): number | null {
    const r = o as Record<string, unknown>;
    if (o.min !== undefined && v < o.min) {
      this.fail(key, `must not be less than ${o.min}`, 'OUT_OF_RANGE', r);
      return null;
    }
    if (o.max !== undefined && v > o.max) {
      this.fail(key, `must not be greater than ${o.max}`, 'OUT_OF_RANGE', r);
      return null;
    }
    if (o.positive && v <= 0) {
      this.fail(key, 'must be a positive number', 'OUT_OF_RANGE', r);
      return null;
    }
    return v;
  }

  bool(key: string, o: Rule = {}): boolean | null {
    if (this.missing(key, !!o.required, o)) return null;
    const v = this.data[key];
    if (o.query && (v === 'true' || v === 'false')) return v === 'true';
    if (typeof v !== 'boolean') {
      this.fail(key, 'must be a boolean value', 'INVALID_TYPE');
      return null;
    }
    return v;
  }

  /** Options: required, min/max (length), notEmpty, pattern + patternMessage. */
  string(key: string, o: Rule = {}): string | null {
    if (this.missing(key, !!o.required, o)) return null;
    const v = this.data[key];
    const r = o as Record<string, unknown>;
    if (typeof v !== 'string') {
      this.fail(key, 'must be a string', 'INVALID_TYPE', r);
      return null;
    }
    const length = [...v].length;
    if (o.notEmpty && v.trim() === '') {
      this.fail(key, 'should not be empty', 'REQUIRED', r);
      return null;
    }
    if (o.min !== undefined && length < o.min) {
      this.fail(key, `must be longer than or equal to ${o.min} characters`, 'TOO_SHORT', r);
      return null;
    }
    if (o.max !== undefined && length > o.max) {
      this.fail(key, `must be shorter than or equal to ${o.max} characters`, 'TOO_LONG', r);
      return null;
    }
    if (o.pattern && !o.pattern.test(v)) {
      this.fail(key, o.patternMessage ?? 'has the wrong format', 'INVALID_FORMAT', r);
      return null;
    }
    return v;
  }

  /** One of `allowed` (strict comparison). */
  oneOf<T>(key: string, allowed: readonly T[], o: Rule = {}): T | null {
    if (this.missing(key, !!o.required, o)) return (o.default as T) ?? null;
    let v = this.data[key];
    if (o.query && typeof v === 'string' && typeof allowed[0] === 'number' && /^\d+$/.test(v)) v = parseInt(v, 10);
    if (!allowed.includes(v)) {
      this.fail(key, `must be one of the following values: ${allowed.map(String).join(', ')}`, 'INVALID_OPTION', o as Record<string, unknown>);
      return null;
    }
    return v as T;
  }

  /** A JSON array (or comma-separated text for query strings). Options: min, max, unique, each. */
  list(key: string, o: Rule = {}): any[] | null {
    if (this.missing(key, !!o.required, o)) return null;
    let v = this.data[key];
    if (typeof v === 'string' && o.query) v = v.split(',').map((s: string) => s.trim());
    if (!isList(v)) {
      this.fail(key, 'must be an array', 'INVALID_TYPE');
      return null;
    }
    const items = Array.isArray(v) ? v : Object.values(v);
    if (o.min !== undefined && items.length < o.min) {
      this.fail(key, `must contain at least ${o.min} elements`);
      return null;
    }
    if (o.max !== undefined && items.length > o.max) {
      this.fail(key, `must contain no more than ${o.max} elements`);
      return null;
    }
    if (o.unique && new Set(items.map((i) => JSON.stringify(i))).size !== items.length) {
      this.fail(key, 'all elements must be unique');
      return null;
    }
    if (o.each) {
      for (let i = 0; i < items.length; i++) {
        const error = o.each(items[i], i);
        if (error !== null) {
          this.fail(key, error);
          return null;
        }
      }
    }
    return items;
  }

  /** A nested object, validated by `read(nested)`. */
  object<T>(key: string, read: (nested: Input) => T, o: Rule = {}): T | null {
    if (this.missing(key, !!o.required, o)) return null;
    const v = this.data[key];
    if (!isAssoc(v)) {
      this.fail(key, 'must be an object', 'INVALID_TYPE');
      return null;
    }
    const nested = new Input(Array.isArray(v) ? {} : v, `${this.prefix}${key}.`);
    const result = read(nested);
    this.merge(nested);
    return result;
  }
}
