import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { timingSafeEqual } from 'node:crypto';
import { AppConfig } from '../../config/app-config';
import { isNumeric } from '../php/php';
import { CapturedRequest } from './legacy-request';
import { SKIP_API_KEY } from './legacy-route.decorator';
import { Http, Msg } from './messages';
import { EnvelopeReply, ReplyException } from './reply';

/**
 * BaseController::initController(): every route needs the shared
 * `api-access-key` header (403 when missing, 401 when wrong), and latitude /
 * longitude / lat / lng must be numbers because they end up in distance SQL.
 */
@Injectable()
export class ApiKeyGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly config: AppConfig) {}

  canActivate(context: ExecutionContext): boolean {
    if (context.getType() !== 'http') return true;
    const skip = this.reflector.getAllAndOverride<boolean>(SKIP_API_KEY, [context.getHandler(), context.getClass()]);
    if (skip) return true;

    const req = context.switchToHttp().getRequest<CapturedRequest>();
    const sent = req.headers['api-access-key'];
    if (sent === undefined) {
      throw new ReplyException(new EnvelopeReply(false, null, Msg.API_KEY_MISSING, Http.FORBIDDEN, Http.FORBIDDEN));
    }
    const value = Array.isArray(sent) ? sent.join(', ') : sent;
    if (!this.matches(value)) {
      throw new ReplyException(new EnvelopeReply(false, null, Msg.API_KEY_MISMATCH, Http.UNAUTHORIZED, Http.UNAUTHORIZED));
    }

    const query = (req.query ?? {}) as Record<string, unknown>;
    const form = req.formBody ?? {};
    for (const name of ['latitude', 'longitude', 'lat', 'lng']) {
      const value = query[name] ?? form[name];
      if (value !== undefined && value !== null && value !== '' && !isNumeric(value)) {
        throw new ReplyException(new EnvelopeReply(false, null, `${name} must be a number`, Http.BAD_REQUEST, Http.BAD_REQUEST));
      }
    }
    return true;
  }

  private matches(value: string): boolean {
    const expected = Buffer.from(this.config.apiAccessKey);
    const actual = Buffer.from(value);
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  }
}
