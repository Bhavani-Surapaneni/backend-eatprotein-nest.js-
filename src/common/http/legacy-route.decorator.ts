import { All, applyDecorators, createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import { CapturedRequest, LegacyRequest } from './legacy-request';

/**
 * A CodeIgniter auto-routed method: `/{Controller}/{method}` plus any extra
 * segments, which CodeIgniter passes as method arguments. Any HTTP method
 * reaches it (as in CodeIgniter); the handler checks the method itself and
 * replies 405 the legacy way. Express routing is case-insensitive, like PHP
 * method names.
 */
export function LegacyRoute(method: string): MethodDecorator {
  // The controller's default method (`/Home`) matches only the bare path, so
  // unknown methods (`/Home/nope`) still 404 as with CodeIgniter.
  const path = method === '' ? '' : `${method}{/*segments}`;
  return applyDecorators(All(path));
}

/** The request as CodeIgniter's IncomingRequest would see it. */
export const Legacy = createParamDecorator((_data: unknown, ctx: ExecutionContext): LegacyRequest => {
  const req = ctx.switchToHttp().getRequest<CapturedRequest & { legacy?: LegacyRequest }>();
  if (!req.legacy) {
    const segments = (req.params as Record<string, unknown>)?.segments;
    const list = Array.isArray(segments) ? segments.map(String) : typeof segments === 'string' ? segments.split('/') : [];
    req.legacy = new LegacyRequest(req, list.filter((s) => s !== ''));
  }
  return req.legacy;
});

export const SKIP_API_KEY = 'legacy:skipApiKey';

/** For controllers that extended BaseCommonController in PHP (no api-access-key check). */
export const SkipApiKey = () => SetMetadata(SKIP_API_KEY, true);
