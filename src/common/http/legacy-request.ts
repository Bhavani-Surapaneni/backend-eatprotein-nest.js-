import 'multer';
import type { Request } from 'express';
import { LegacyMethod } from './messages';

/** An uploaded file, from the multipart body (multer, kept in memory). */
export type UploadedFile = Pick<Express.Multer.File, 'fieldname' | 'originalname' | 'mimetype' | 'size' | 'buffer'>;

/** Express request with what BodyCaptureMiddleware adds. */
export interface CapturedRequest extends Request {
  rawBody?: Buffer;
  /** $_POST: urlencoded or multipart fields. */
  formBody?: Record<string, any>;
}

/** PHP `filter_var($value, FILTER_DEFAULT)` on a JSON scalar: everything becomes a string. */
function filterDefault(value: unknown): unknown {
  if (value === null || value === undefined || value === false) return '';
  if (value === true) return '1';
  if (typeof value === 'number') return phpNumberToString(value);
  if (typeof value === 'object') return value;
  return String(value);
}

/** How PHP prints a number in string context (no exponent for normal magnitudes, "1.0E+25" style otherwise). */
function phpNumberToString(n: number): string {
  if (Number.isInteger(n) && Math.abs(n) < 1e15) return String(n);
  const s = String(n);
  return s.includes('e') ? s.replace('e+', 'E+').replace('e-', 'E-') : s;
}

/**
 * Reads the request the way CodeIgniter 4.1's IncomingRequest does, so the
 * ported controllers keep every quirk the apps rely on:
 * - getJSON() decodes the raw body whatever the Content-Type is;
 * - getVar() reads the JSON body (scalars as strings) when the Content-Type is
 *   JSON, else $_REQUEST (POST fields win over query parameters);
 * - getMethod() is lower case.
 */
export class LegacyRequest {
  private jsonCache: { value: any } | null = null;

  constructor(readonly raw: CapturedRequest, readonly segments: string[] = []) {}

  /** Lower-case HTTP method ("post"), as CodeIgniter 4.1 returns it. */
  method(): LegacyMethod | string {
    return this.raw.method.toLowerCase();
  }

  isMethod(method: LegacyMethod): boolean {
    return this.method() === method;
  }

  header(name: string): string {
    const value = this.raw.headers[name.toLowerCase()];
    if (Array.isArray(value)) return value.join(', ');
    return value ?? '';
  }

  hasHeader(name: string): boolean {
    return this.raw.headers[name.toLowerCase()] !== undefined;
  }

  /** The raw request body ('' when there is none). */
  body(): string {
    return this.raw.rawBody ? this.raw.rawBody.toString('utf8') : '';
  }

  /** json_decode($body, true): the decoded value, or null when the body is empty or not JSON. */
  json(): any {
    if (!this.jsonCache) {
      let value: any = null;
      const text = this.body();
      if (text.trim() !== '') {
        try {
          value = JSON.parse(text);
        } catch {
          value = null;
        }
      }
      this.jsonCache = { value };
    }
    return this.jsonCache.value;
  }

  /**
   * Truthiness of `$this->request->getJSON()` in PHP: a decoded object is
   * always truthy, an empty array, "", "0", 0, false and null are not.
   */
  hasJson(): boolean {
    const value = this.json();
    if (value === null || value === false || value === 0 || value === '' || value === '0') return false;
    if (Array.isArray(value)) return value.length > 0;
    return true;
  }

  /** The decoded JSON body as an object (`json_decode($body, true)`), or {} when it is not one. */
  input(): Record<string, any> {
    const value = this.json();
    return value && typeof value === 'object' ? value : {};
  }

  /** $_GET[name] (or all of $_GET). */
  getGet(): Record<string, any>;
  getGet(name: string): any;
  getGet(name?: string): any {
    const query = (this.raw.query ?? {}) as Record<string, any>;
    return name === undefined ? query : query[name] ?? null;
  }

  /** $_POST[name] (or all of $_POST): urlencoded and multipart fields only, never JSON. */
  getPost(): Record<string, any>;
  getPost(name: string): any;
  getPost(name?: string): any {
    const form = this.raw.formBody ?? {};
    return name === undefined ? form : form[name] ?? null;
  }

  /** CodeIgniter getVar(): JSON body when the Content-Type says JSON, else POST then GET. */
  getVar(name: string): any {
    const contentType = this.header('content-type');
    if (contentType.includes('application/json')) {
      const data = this.json();
      const value = dotSearch(name, data && typeof data === 'object' ? data : null);
      return filterDefault(value);
    }
    const form = this.raw.formBody ?? {};
    if (form[name] !== undefined) return form[name];
    const query = (this.raw.query ?? {}) as Record<string, any>;
    return query[name] ?? null;
  }

  /** The first uploaded file for a field, or null. */
  getFile(name: string): UploadedFile | null {
    const files = this.raw.files as UploadedFile[] | Record<string, UploadedFile[]> | undefined;
    if (!files) return null;
    const list = Array.isArray(files) ? files : Object.values(files).flat();
    return list.find((file) => file.fieldname === name) ?? null;
  }

  /** All uploaded files for a field (`name[]` style fields included). */
  getFiles(name: string): UploadedFile[] {
    const files = this.raw.files as UploadedFile[] | Record<string, UploadedFile[]> | undefined;
    if (!files) return [];
    const list = Array.isArray(files) ? files : Object.values(files).flat();
    return list.filter((file) => file.fieldname === name || file.fieldname === `${name}[]`);
  }

  /** Extra URI segments after the method name (CodeIgniter passes them as method arguments). */
  segment(index: number): string | undefined {
    const value = this.segments[index];
    return value === undefined ? undefined : decodeURIComponent(value);
  }

  ip(): string {
    const forwarded = this.header('x-forwarded-for');
    if (forwarded) return forwarded.split(',')[0].trim();
    return this.raw.ip ?? this.raw.socket?.remoteAddress ?? '0.0.0.0';
  }
}

/** CodeIgniter's dot_array_search() for the plain-key and a.b cases. */
function dotSearch(index: string, data: Record<string, any> | null): unknown {
  if (!data) return null;
  if (Object.prototype.hasOwnProperty.call(data, index)) return data[index];
  if (!index.includes('.')) return null;
  let current: any = data;
  for (const key of index.split('.')) {
    if (current === null || typeof current !== 'object' || !(key in current)) return null;
    current = current[key];
  }
  return current;
}
