import bcrypt from 'bcryptjs';

/**
 * PHP password_hash(PASSWORD_DEFAULT) / password_verify(): bcrypt, cost 10.
 * Hashes are written with PHP's "$2y$" prefix so the PHP app (still running
 * during the migration) verifies them the same way; both prefixes verify here.
 */
export async function hashPassword(plain: string): Promise<string> {
  const hash = await bcrypt.hash(plain, 10);
  return hash.replace(/^\$2[ab]\$/, '$2y$');
}

export async function verifyPassword(plain: unknown, hash: unknown): Promise<boolean> {
  if (typeof hash !== 'string' || !/^\$2[aby]\$/.test(hash)) return false;
  try {
    return await bcrypt.compare(String(plain ?? ''), hash.replace(/^\$2y\$/, '$2b$'));
  } catch {
    return false;
  }
}
