import { forField } from './messages';

/** {field, code, message} as sent in `errors`, plus the old text kept in `result`. */
export interface Problem {
  field: string;
  code: string;
  message: string;
  legacy?: string;
}

const CODES: Record<number, string> = {
  400: 'VALIDATION_FAILED',
  401: 'AUTH_REQUIRED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  422: 'UNPROCESSABLE',
  502: 'UPSTREAM_ERROR',
};

/**
 * An error reported to the client with its HTTP status (Libraries/Nutrition/ApiError.php).
 * `details` becomes the reply's `result`; `errorCode` is a stable code the app
 * switches on; `errors` lists bad fields for validation failures.
 */
export class ApiError extends Error {
  readonly errorCode: string;

  constructor(
    readonly status: number,
    message: string,
    readonly details: unknown = null,
    errorCode?: string | null,
    readonly errors: Array<{ field: string; code: string; message: string }> | null = null,
  ) {
    super(message);
    this.errorCode = errorCode ?? CODES[status] ?? 'SERVER_ERROR';
  }

  /** 400 VALIDATION_FAILED; `result` keeps the old list of strings for current app builds. */
  static validation(problems: Problem[]): ApiError {
    const errors = problems.map((p) => ({ field: p.field, code: p.code, message: p.message }));
    const legacy = problems.map((p) => p.legacy ?? `${p.field} ${p.message}`);
    const message = errors.length === 1 ? errors[0].message : 'Please check the highlighted fields.';
    return new ApiError(400, message, legacy, 'VALIDATION_FAILED', errors);
  }

  /** A 400 about one field, with its own code and message. */
  static field(field: string, code: string, legacy: string): ApiError {
    return ApiError.validation([{ field, code, message: forField(field, code) ?? legacy, legacy: `${field} ${legacy}` }]);
  }

  static badRequest(message: string, details: unknown = null, errorCode?: string | null): ApiError {
    return new ApiError(400, message, details, errorCode ?? 'BAD_REQUEST');
  }

  static unauthorized(message: string, errorCode?: string | null): ApiError {
    return new ApiError(401, message, null, errorCode);
  }

  static forbidden(message: string, errorCode?: string | null): ApiError {
    return new ApiError(403, message, null, errorCode);
  }

  static notFound(message: string, errorCode?: string | null): ApiError {
    return new ApiError(404, message, null, errorCode);
  }

  static conflict(message: string, errorCode?: string | null): ApiError {
    return new ApiError(409, message, null, errorCode);
  }

  /** 422; a `code` in the details (e.g. PROFILE_INCOMPLETE) becomes the errorCode. */
  static unprocessable(message: string, details: unknown = null): ApiError {
    const code = details && typeof details === 'object' && !Array.isArray(details) ? ((details as Record<string, unknown>).code as string | undefined) : undefined;
    return new ApiError(422, message, details, code ?? null);
  }

  static badGateway(message: string): ApiError {
    return new ApiError(502, message);
  }
}
