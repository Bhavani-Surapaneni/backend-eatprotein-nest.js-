import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Response } from 'express';
import { Http } from './messages';
import { EnvelopeReply, Reply, ReplyException } from './reply';

/**
 * Writes every error as a legacy JSON reply:
 * - ReplyException: the reply it carries (PHP: publisResult(...); die();)
 * - unknown route: 404 in the envelope (CodeIgniter served an HTML 404 page)
 * - anything else: logged, then 500 in the envelope without internals.
 */
@Catch()
export class ReplyFilter implements ExceptionFilter {
  private readonly logger = new Logger('Unhandled');

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    const req = host.switchToHttp().getRequest();
    if (res.headersSent) return;

    let reply: Reply;
    if (exception instanceof ReplyException) {
      reply = exception.reply;
    } else if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const message = status === Http.NOT_FOUND ? '404 - File Not Found' : exception.message;
      reply = new EnvelopeReply(false, null, message, status, status);
    } else {
      const error = exception instanceof Error ? exception : new Error(String(exception));
      this.logger.error(`${req?.method} ${req?.originalUrl}: ${error.message}`, error.stack);
      reply = new EnvelopeReply(false, null, 'Something went wrong; try again', Http.INTERNAL_SERVER_ERROR, Http.INTERNAL_SERVER_ERROR);
    }
    res.status(reply.httpStatus).json(reply.body());
  }
}
