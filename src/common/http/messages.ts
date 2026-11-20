/** Message strings and status codes from the PHP BaseController. Clients match on some of these texts, so they are copied verbatim (typos included). */
export const Msg = {
  API_KEY_MISSING: 'Unauthorized Request',
  API_KEY_MISMATCH: 'INVALID API KEY',
  ERROR_FORM_FIELDS_REQUIRED: 'Required fields are missing',
  RECORD_CREATED_UPDATED_SUCCESS: 'Record Created / Updated Successfully',
  RECORD_RETRIVED_SUCCESS: 'Records Retrieved Successfully',
  RECORD_DELETED_SUCCESS: 'Record Deleted Successfully',
  USER_LOGIN_SUCCESS: 'Login Success',
  NO_RECORDS: 'Sorry!! No data found.',
} as const;

export const Http = {
  OK: 200,
  CREATED: 201,
  NO_CONTENT: 204,
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  PAYMENT_REQUIRED: 402,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
  NOT_ACCEPTABLE: 406,
  CONFLICT: 409,
  GONE: 410,
  UNPROCESSABLE_ENTITY: 422,
  TOO_MANY_REQUESTS: 429,
  INTERNAL_SERVER_ERROR: 500,
  NOT_IMPLEMENTED: 501,
  BAD_GATEWAY: 502,
  SERVICE_UNAVAILABLE: 503,
} as const;

/** The request-method names the legacy code compares against (`getMethod()` is lower case in CodeIgniter 4.1). */
export type LegacyMethod = 'get' | 'post' | 'put' | 'delete' | 'patch';
