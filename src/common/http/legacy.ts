import { LegacyRequest } from './legacy-request';
import { Http, LegacyMethod, Msg } from './messages';
import { EnvelopeReply, ReplyException } from './reply';

/**
 * BaseController::checkRequestMethod(): 405 with the legacy message when the
 * method is wrong. (The PHP version also refreshed the FCM OAuth token as a
 * side effect; NotificationsService handles tokens on its own now.)
 */
export function requireMethod(req: LegacyRequest, method: LegacyMethod): void {
  if (req.method() !== method) {
    throw new ReplyException(
      new EnvelopeReply(false, null, `Method not allowed. Try to send ${method} Request`, Http.METHOD_NOT_ALLOWED, Http.METHOD_NOT_ALLOWED),
    );
  }
}

/**
 * The usual legacy write-endpoint opening:
 * `if ($this->checkRequestMethod('post') && $this->request->getJSON()) {...} else { 400 Required fields are missing }`.
 * Returns the JSON body (json_decode(..., true)), or throws the 400 reply.
 */
export function requireJsonBody(req: LegacyRequest, method: LegacyMethod = 'post', elseCode: number = Http.BAD_REQUEST, elseMessage: string = Msg.ERROR_FORM_FIELDS_REQUIRED): Record<string, any> {
  requireMethod(req, method);
  if (!req.hasJson()) {
    throw new ReplyException(new EnvelopeReply(false, null, elseMessage, elseCode, elseCode));
  }
  return req.input();
}

/** Ends the request with publisResult(...) from anywhere (PHP: return/die after publisResult). */
export function fail(status: unknown, result: unknown, message: unknown, code: number, statusCode: number = code): never {
  throw new ReplyException(new EnvelopeReply(status, result, message, code, statusCode));
}
