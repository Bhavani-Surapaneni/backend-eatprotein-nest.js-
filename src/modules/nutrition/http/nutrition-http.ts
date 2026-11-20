import { HttpException, Injectable, Logger, NestMiddleware, NotFoundException } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { ApiReply } from '../../../common/http/reply';
import { LegacyRequest } from '../../../common/http/legacy-request';
import { Msg } from '../../../common/http/messages';
import { AppConfig } from '../../../config/app-config';
import { ApiError } from '../core/api-error';
import { Input } from '../core/input';
import { NutritionAuth, TokenUser } from '../core/nutrition-auth.service';
import { NutritionDb } from '../core/nutrition-db';

export const RETRIEVED = Msg.RECORD_RETRIVED_SUCCESS;
export const SAVED = Msg.RECORD_CREATED_UPDATED_SUCCESS;
export const DELETED = Msg.RECORD_DELETED_SUCCESS;
export const LOGIN = Msg.USER_LOGIN_SUCCESS;

const logger = new Logger('Nutrition');

/**
 * NutritionController::handle: the work's result as a 200 reply, an ApiError
 * as its own status/errorCode, anything else logged and answered with a
 * generic 500 SERVER_ERROR.
 */
export async function handle(work: () => unknown | Promise<unknown>, message: string | (() => string) = RETRIEVED): Promise<ApiReply> {
  try {
    const result = await work();
    return new ApiReply(true, result, typeof message === 'function' ? message() : message, 200);
  } catch (e) {
    if (e instanceof ApiError) return new ApiReply(false, e.details, e.message, e.status, e.errorCode, e.errors);
    if (e instanceof HttpException) throw e;
    const error = e instanceof Error ? e : new Error(String(e));
    logger.error(`${error.name}: ${error.message}`, error.stack);
    return new ApiReply(false, null, 'Something went wrong; try again', 500, 'SERVER_ERROR');
  }
}

/** The JSON body as an array/object (empty body = {}), else 400. */
export function body(req: LegacyRequest): Record<string, any> {
  const raw = req.body();
  if (raw.trim() === '') return {};
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    data = null;
  }
  if (!data || typeof data !== 'object') throw ApiError.badRequest('The request body must be a JSON object');
  return data as Record<string, any>;
}

export const query = (req: LegacyRequest): Record<string, any> => ({ ...(req.getGet() ?? {}) });

/** A `(:num)` route segment; anything else is no route (404). */
export function num(value: string): number {
  if (!/^\d+$/.test(value)) throw new NotFoundException();
  return parseInt(value, 10);
}

const isMultipart = (req: LegacyRequest) => req.header('Content-Type').toLowerCase().includes('multipart/form-data');

/** Bearer-token user and permission checks shared by the nutrition controllers. */
@Injectable()
export class NutritionHttp {
  constructor(
    private readonly auth: NutritionAuth,
    private readonly db: NutritionDb,
  ) {}

  user(req: LegacyRequest): TokenUser {
    return this.auth.user(req.header('Authorization'));
  }

  requireAll(req: LegacyRequest, ...permissions: string[]): TokenUser {
    const user = this.user(req);
    this.auth.requireAll(user, permissions);
    return user;
  }

  requireAny(req: LegacyRequest, ...permissions: string[]): TokenUser {
    const user = this.user(req);
    this.auth.requireAny(user, permissions);
    return user;
  }

  /** The signed-in user, or (for the open calculator screens) an existing `userId`. */
  async customerId(req: LegacyRequest, userId: unknown): Promise<string> {
    if (req.header('Authorization').trim() !== '') return this.user(req).sub;
    const input = new Input({ userId });
    const id = input.int('userId', { required: true, positive: true, query: true });
    input.done();
    if (!(await this.db.row('SELECT id FROM user WHERE id = ?', [id]))) throw ApiError.notFound('No user with this userId');
    return String(id);
  }

  multipart = isMultipart;
}

/**
 * Filters/PublicRateLimit.php: CodeIgniter's token-bucket throttler per client
 * IP on the open calculator endpoints. Runs before the api-access-key check,
 * as the CodeIgniter filter did.
 */
@Injectable()
export class PublicRateLimitMiddleware implements NestMiddleware {
  private readonly buckets = new Map<string, { tokens: number; time: number; expires: number }>();

  constructor(private readonly config: AppConfig) {}

  use(req: Request, res: Response, next: NextFunction): void {
    if (req.method.toUpperCase() === 'OPTIONS') return next();
    const capacity = Math.max(1, Math.trunc(this.config.nutrition.publicRateLimit));
    const seconds = Math.max(1, Math.trunc(this.config.nutrition.publicRateWindowSeconds));
    const retryAfter = this.check(`nutrition-public-${req.ip ?? ''}`, capacity, seconds);
    if (retryAfter === 0) return next();
    res
      .status(429)
      .set('Retry-After', String(retryAfter))
      .set('Access-Control-Allow-Origin', '*')
      .type('application/json')
      .send(
        JSON.stringify({
          status: false,
          statusCode: 429,
          responseCode: 429,
          result: { retryAfterSeconds: retryAfter },
          message: `Too many requests; try again in ${retryAfter} seconds`,
          errorCode: 'RATE_LIMITED',
          errors: null,
        }),
      );
  }

  /** 0 when allowed, else the seconds until a token is free (CodeIgniter\Throttle\Throttler::check). */
  private check(key: string, capacity: number, seconds: number): number {
    const now = Math.floor(Date.now() / 1000);
    if (this.buckets.size > 10_000) for (const [k, b] of this.buckets) if (b.expires <= now) this.buckets.delete(k);
    const rate = capacity / seconds;
    const bucket = this.buckets.get(key);
    if (!bucket || bucket.expires <= now) {
      this.buckets.set(key, { tokens: capacity - 1, time: now, expires: now + seconds });
      return 0;
    }
    const elapsed = now - bucket.time;
    const tokens = Math.min(capacity, bucket.tokens + rate * elapsed);
    if (tokens >= 1) {
      this.buckets.set(key, { tokens: tokens - 1, time: now, expires: now + seconds });
      return 0;
    }
    return Math.max(1, Math.trunc(1 / rate - elapsed));
  }
}
