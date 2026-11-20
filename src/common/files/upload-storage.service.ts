import { Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { AppConfig } from '../../config/app-config';
import { phpDate } from '../php/date';
import { UploadedFile } from '../http/legacy-request';
import { sniffMime } from '../validation/legacy-validator';

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
};

/**
 * CodeIgniter UploadedFile::store() on the shared writable folder. Files land
 * in `<WRITABLE_PATH>/uploads/<folder>/<name>` and the database stores
 * `api/writable/uploads/<folder>/<name>`, which the web server serves.
 */
@Injectable()
export class UploadStorage {
  constructor(private readonly config: AppConfig) {}

  /**
   * `$file->store($folder, $name)`: the stored path relative to uploads
   * ("images/user/5.jpg"). An existing file is never overwritten: like
   * CodeIgniter, a "_1", "_2"... suffix is added.
   */
  async store(file: UploadedFile, folder?: string | null, fileName?: string | null): Promise<string> {
    const dir = (folder ?? phpDate('Ymd')).replace(/\/+$/, '') + '/';
    const name = fileName ?? this.randomName(file);
    const targetDir = path.join(this.config.writablePath, 'uploads', dir);
    await mkdir(targetDir, { recursive: true });
    const destination = uniqueDestination(path.join(targetDir, name));
    await writeFile(destination, file.buffer);
    return dir + path.basename(destination);
  }

  /** The value the legacy code saves in image_path columns. */
  publicPath(storedPath: string): string {
    return 'api/writable/uploads/' + storedPath;
  }

  /** `$file->getRandomName()`: time + random hex + the real extension. */
  randomName(file: UploadedFile): string {
    const ext = EXTENSIONS[sniffMime(file)] ?? (path.extname(file.originalname).slice(1) || 'bin');
    return `${Math.floor(Date.now() / 1000)}_${randomBytes(10).toString('hex')}.${ext}`;
  }

  /** `$file->move($dir, $name, true)`: write to an exact path under WRITABLE_PATH, overwriting. */
  async put(relativePath: string, data: Buffer): Promise<string> {
    const target = path.join(this.config.writablePath, relativePath);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, data);
    return target;
  }
}

/** CodeIgniter UploadedFile::getDestination(): "name.jpg" → "name_1.jpg" → "name_2.jpg"... */
export function uniqueDestination(destination: string, delimiter = '_'): string {
  let current = destination;
  let i = 0;
  while (existsSync(current)) {
    const dir = path.dirname(current);
    const ext = path.extname(current);
    const base = path.basename(current, ext);
    if (base.includes(delimiter)) {
      const parts = base.split(delimiter);
      const last = parts[parts.length - 1];
      if (/^\d+$/.test(last)) {
        i = Number(last);
        parts.pop();
        parts.push(String(++i));
        current = path.join(dir, parts.join(delimiter) + ext);
        continue;
      }
    }
    current = path.join(dir, base + delimiter + ++i + ext);
  }
  return current;
}
