import { Http, Msg } from './messages';

/**
 * A response in one of the legacy JSON shapes. Controllers return a Reply and
 * the ReplyInterceptor writes it; code deep in a call stack throws a
 * ReplyException (the PHP code's `publisResult(...); die();`).
 */
export abstract class Reply {
  abstract readonly httpStatus: number;
  abstract body(): unknown;
}

/**
 * `publisResult($status, $result, $message, $responseCode, $statusCode)`:
 * { status, statusCode, responseCode, result, message }.
 * The HTTP status is `$responseCode`.
 */
export class EnvelopeReply extends Reply {
  constructor(
    readonly status: unknown,
    readonly result: unknown,
    readonly message: unknown,
    readonly responseCode: number,
    readonly statusCode: number = responseCode,
  ) {
    super();
  }

  get httpStatus(): number {
    return this.responseCode;
  }

  body() {
    return {
      status: this.status,
      statusCode: this.statusCode,
      responseCode: this.responseCode,
      result: this.result === undefined ? null : this.result,
      message: this.message,
    };
  }
}

/** `publisResultList(...)`: the envelope with `itemCount` after `statusCode`. */
export class ListReply extends Reply {
  constructor(
    readonly status: unknown,
    readonly result: unknown,
    readonly message: unknown,
    readonly responseCode: number,
    readonly statusCode: number,
    readonly itemCount: unknown,
  ) {
    super();
  }

  get httpStatus(): number {
    return this.responseCode;
  }

  body() {
    return {
      status: this.status,
      statusCode: this.statusCode,
      itemCount: this.itemCount,
      responseCode: this.responseCode,
      result: this.result === undefined ? null : this.result,
      message: this.message,
    };
  }
}

/** `publishResultDownload(...)`: the data itself, no envelope. */
export class RawReply extends Reply {
  constructor(readonly data: unknown, readonly httpStatus: number = Http.OK) {
    super();
  }

  body() {
    return this.data === undefined ? null : this.data;
  }
}

/**
 * Nutrition / subscription replies (NutritionController::reply): the envelope
 * plus `errorCode` and `errors`, both null on success.
 */
export class ApiReply extends Reply {
  constructor(
    readonly status: boolean,
    readonly result: unknown,
    readonly message: string,
    readonly code: number,
    readonly errorCode: string | null = null,
    readonly errors: unknown = null,
  ) {
    super();
  }

  get httpStatus(): number {
    return this.code;
  }

  body() {
    return {
      status: this.status,
      statusCode: this.code,
      responseCode: this.code,
      result: this.result === undefined ? null : this.result,
      message: this.message,
      errorCode: this.errorCode,
      errors: this.errors ?? null,
    };
  }
}

/** Shorthands for the replies the legacy controllers send most. */
export const R = {
  /** publisResult($status, $data, $message, $code, $code) */
  result(status: unknown, data: unknown, message: unknown, code: number, statusCode: number = code): EnvelopeReply {
    return new EnvelopeReply(status, data, message, code, statusCode);
  },
  ok(data: unknown, message: string = Msg.RECORD_RETRIVED_SUCCESS): EnvelopeReply {
    return new EnvelopeReply(true, data, message, Http.OK);
  },
  saved(data: unknown): EnvelopeReply {
    return new EnvelopeReply(true, data, Msg.RECORD_CREATED_UPDATED_SUCCESS, Http.OK);
  },
  deleted(data: unknown = null): EnvelopeReply {
    return new EnvelopeReply(true, data, Msg.RECORD_DELETED_SUCCESS, Http.OK);
  },
  /** The "no rows" reply most list endpoints send: 200 with status false (some send 404, see each controller). */
  noRecords(code: number = Http.OK, data: unknown = null): EnvelopeReply {
    return new EnvelopeReply(false, data, Msg.NO_RECORDS, code);
  },
  /** The usual "body missing or not JSON" reply. */
  fieldsRequired(code: number = Http.BAD_REQUEST, data: unknown = null): EnvelopeReply {
    return new EnvelopeReply(false, data, Msg.ERROR_FORM_FIELDS_REQUIRED, code);
  },
  list(status: unknown, data: unknown, message: unknown, code: number, itemCount: unknown): ListReply {
    return new ListReply(status, data, message, code, code, itemCount);
  },
  raw(data: unknown, code: number = Http.OK): RawReply {
    return new RawReply(data, code);
  },
};

/** Ends the request with a reply from anywhere in the call stack (PHP: publisResult + die()). */
export class ReplyException extends Error {
  constructor(readonly reply: Reply) {
    super('reply');
  }
}
