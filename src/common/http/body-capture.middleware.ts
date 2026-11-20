import type { NextFunction, Response } from 'express';
import multer from 'multer';
import { CapturedRequest } from './legacy-request';

const MAX_BODY_BYTES = 20 * 1024 * 1024;

/** Multipart forms (fields → $_POST, files → $_FILES), parsed for every route like PHP does. */
const multipart = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024, files: 20, fieldSize: 2 * 1024 * 1024 },
}).any();

/**
 * PHP's `parse_str()` for urlencoded bodies: `a[]=1&a[]=2` → { a: ['1','2'] },
 * `a[k]=v` → { a: { k: 'v' } }, last plain key wins.
 */
export function parseStr(text: string | null | undefined): Record<string, any> {
  if (!text) return {};
  const out: Record<string, any> = {};
  for (const pair of text.split('&')) {
    if (!pair) continue;
    const eq = pair.indexOf('=');
    const rawKey = eq === -1 ? pair : pair.slice(0, eq);
    const rawValue = eq === -1 ? '' : pair.slice(eq + 1);
    const key = safeDecode(rawKey.replace(/\+/g, ' '));
    const value = safeDecode(rawValue.replace(/\+/g, ' '));
    const bracket = key.indexOf('[');
    if (bracket <= 0) {
      out[key.replace(/[ .]/g, '_')] = value;
      continue;
    }
    const base = key.slice(0, bracket).replace(/[ .]/g, '_');
    const parts = [...key.slice(bracket).matchAll(/\[([^\]]*)\]/g)].map((m) => m[1]);
    let node: any = (out[base] = out[base] && typeof out[base] === 'object' ? out[base] : {});
    parts.forEach((part, i) => {
      const last = i === parts.length - 1;
      const k = part === '' ? String(Object.keys(node).length) : part;
      if (last) node[k] = value;
      else node = node[k] = node[k] && typeof node[k] === 'object' ? node[k] : {};
    });
  }
  // Objects whose keys are 0..n-1 become arrays (PHP lists encode as JSON arrays).
  return listify(out);
}

function listify(value: any): any {
  if (!value || typeof value !== 'object') return value;
  for (const key of Object.keys(value)) value[key] = listify(value[key]);
  const keys = Object.keys(value);
  if (!Array.isArray(value) && keys.length && keys.every((k, i) => k === String(i))) return keys.map((k) => value[k]);
  return value;
}

function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/**
 * Keeps the raw body (for getJSON()/getBody()) and fills $_POST, whatever the
 * route. Replaces Nest's JSON body parser, which would reject or reshape
 * bodies the PHP API accepted (JSON sent as text/plain, empty bodies, etc.).
 */
export function bodyCaptureMiddleware(req: CapturedRequest, res: Response, next: NextFunction): void {
  const contentType = String(req.headers['content-type'] ?? '').toLowerCase();
  if (contentType.startsWith('multipart/form-data')) {
    multipart(req, res, (err?: unknown) => {
      if (err) return next(err);
      req.formBody = listify({ ...(req.body ?? {}) });
      req.rawBody = Buffer.alloc(0);
      next();
    });
    return;
  }

  const chunks: Buffer[] = [];
  let size = 0;
  let failed = false;
  req.on('data', (chunk: Buffer) => {
    size += chunk.length;
    if (size > MAX_BODY_BYTES && !failed) {
      failed = true;
      res.status(413).json({ status: false, statusCode: 413, responseCode: 413, result: null, message: 'Request body too large' });
      req.destroy();
      return;
    }
    chunks.push(chunk);
  });
  req.on('end', () => {
    if (failed) return;
    req.rawBody = Buffer.concat(chunks);
    req.formBody = contentType.startsWith('application/x-www-form-urlencoded') ? parseStr(req.rawBody.toString('utf8')) : {};
    req.body = req.formBody;
    next();
  });
  req.on('error', next);
}
