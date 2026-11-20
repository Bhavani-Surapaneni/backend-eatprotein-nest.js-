import { ExpressAdapter } from '@nestjs/platform-express';
import { Reply } from './reply';

/**
 * Express adapter that lets a handler's returned Reply choose its own HTTP
 * status. Nest normally applies the route's fixed status (200/201) to every
 * reply; the legacy API sends 200, 400, 404... from the same route.
 */
export class LegacyExpressAdapter extends ExpressAdapter {
  override reply(response: any, body: any, statusCode?: number) {
    if (body instanceof Reply) {
      return super.reply(response, body.body(), body.httpStatus);
    }
    return super.reply(response, body, statusCode);
  }
}
