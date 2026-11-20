/**
 * Jest-only stand-in for @nestjs/common (NestJS 12 ships ESM only, which
 * Jest's CommonJS runtime cannot load). Unit tests construct services by hand,
 * so decorators are no-ops; Logger and the HTTP exceptions behave enough like
 * the real ones for the code under test. Real HTTP behaviour is covered by
 * running the built app (see README "Testing").
 */
const decorator = () => () => undefined;
class Logger {
  constructor(context) { this.context = context; }
  log() {} warn() {} debug() {} verbose() {}
  error() {}
}
class HttpException extends Error {
  constructor(response, status) { super(typeof response === 'string' ? response : 'Http Exception'); this.status = status; }
  getStatus() { return this.status; }
}
class NotFoundException extends HttpException { constructor(m = 'Not Found') { super(m, 404); } }
const names = ['Injectable', 'Global', 'Module', 'Controller', 'Catch', 'Get', 'Post', 'Put', 'Patch', 'Delete', 'All', 'Header', 'Param', 'Res', 'Inject', 'SetMetadata'];
const out = { Logger, HttpException, NotFoundException, RequestMethod: { ALL: -1 }, applyDecorators: decorator, createParamDecorator: decorator };
for (const n of names) out[n] = decorator;
module.exports = out;
