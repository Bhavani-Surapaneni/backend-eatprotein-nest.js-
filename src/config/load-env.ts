import { existsSync } from 'node:fs';
import * as path from 'node:path';

/**
 * Loads `.env` from the working directory (or ENV_FILE) into process.env
 * without overriding variables already set. Uses Node's built-in parser,
 * which also accepts the CodeIgniter-style dotted keys.
 */
export function loadEnvFile(): void {
  const file = path.resolve(process.env.ENV_FILE ?? '.env');
  if (!existsSync(file)) return;
  const before = { ...process.env };
  process.loadEnvFile(file);
  for (const [key, value] of Object.entries(before)) process.env[key] = value;
}
