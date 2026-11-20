import { Injectable } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { AppConfig } from '../../../config/app-config';
import { ApiError } from './api-error';

export const PRODUCT_UPDATE = 'PRODUCT_UPDATE';
export const NUTRITION_REVIEW = 'NUTRITION_REVIEW';

/** The signed-in user: sub (user id as text), name, role, permissions. */
export interface TokenUser {
  sub: string;
  name: string | null;
  role: string | null;
  permissions: string[];
  type: 'access';
  iat?: number;
  exp?: number;
  [claim: string]: unknown;
}

/**
 * Bearer tokens for the nutrition routes (Libraries/Nutrition/Auth.php):
 * HS256 JWTs signed with nutrition.jwtSecret. Tokens issued by the PHP app
 * stay valid here and the other way round.
 */
@Injectable()
export class NutritionAuth {
  constructor(private readonly config: AppConfig) {}

  private secret(): string {
    const secret = this.config.nutrition.jwtSecret;
    if (secret.length < 32) {
      throw new ApiError(500, 'Set nutrition.jwtSecret (32+ characters) in .env to use the nutrition admin and diary routes');
    }
    return secret;
  }

  /** A key for signing other things (photo links), derived from the JWT secret. */
  signingKey(purpose: string): string {
    return createHmac('sha256', this.secret()).update(`eatprotein:${purpose}`).digest('hex');
  }

  /** Permissions for a legacy role name (admins edit; approving is for nutrition experts). */
  permissionsFor(role: string | null | undefined): string[] {
    if (role && this.config.nutrition.adminRoles.includes(role)) return [PRODUCT_UPDATE];
    return this.config.nutrition.rolePermissions[role ?? ''] ?? [];
  }

  isAdmin(user: { role?: unknown }): boolean {
    return typeof user.role === 'string' && this.config.nutrition.adminRoles.includes(user.role);
  }

  /** A nutrition expert (admins never count, even with an older token listing NUTRITION_REVIEW). */
  isReviewer(user: TokenUser): boolean {
    return !this.isAdmin(user) && user.permissions.includes(NUTRITION_REVIEW);
  }

  requireReviewer(user: TokenUser): void {
    if (!this.isReviewer(user)) throw ApiError.forbidden('Only a nutrition expert can approve or reject nutrition');
  }

  issue(user: { id: unknown; name?: string | null; role?: string | null }) {
    const hours = this.config.nutrition.tokenHours;
    const now = Math.floor(Date.now() / 1000);
    const claims = {
      sub: String(user.id),
      name: user.name ?? null,
      role: user.role ?? null,
      permissions: this.permissionsFor(user.role ?? null),
      type: 'access',
      iat: now,
      exp: now + hours * 3600,
    };
    return {
      accessToken: jwt.sign(claims, this.secret(), { algorithm: 'HS256', noTimestamp: true }),
      expiresIn: hours * 3600,
      user: { id: claims.sub, name: claims.name, role: claims.role, permissions: claims.permissions },
    };
  }

  /** The user from `Authorization: Bearer ...`; 401 without a valid token. */
  user(authorization: string): TokenUser {
    const trimmed = authorization.trim();
    const space = trimmed.indexOf(' ');
    const scheme = space === -1 ? trimmed : trimmed.slice(0, space);
    const token = space === -1 ? '' : trimmed.slice(space + 1);
    if (scheme !== 'Bearer' || token === '') throw ApiError.unauthorized('Missing bearer token');
    const secret = this.secret();
    let claims: Record<string, unknown>;
    try {
      claims = jwt.verify(token, secret, { algorithms: ['HS256'] }) as Record<string, unknown>;
    } catch {
      throw ApiError.unauthorized('Invalid or expired token');
    }
    if (claims.type !== 'access') throw ApiError.unauthorized('Invalid token type');
    const permissions = Array.isArray(claims.permissions) ? claims.permissions.map(String) : claims.permissions ? Object.values(claims.permissions as object).map(String) : [];
    return { ...claims, permissions } as TokenUser;
  }

  requireAll(user: TokenUser, permissions: string[]): void {
    if (this.isAdmin(user)) return;
    const missing = permissions.filter((p) => !user.permissions.includes(p));
    if (missing.length) throw ApiError.forbidden(`Missing permissions: ${missing.join(', ')}`);
  }

  requireAny(user: TokenUser, permissions: string[]): void {
    if (this.isAdmin(user)) return;
    if (!permissions.some((p) => user.permissions.includes(p))) throw ApiError.forbidden(`Needs one of: ${permissions.join(', ')}`);
  }
}
