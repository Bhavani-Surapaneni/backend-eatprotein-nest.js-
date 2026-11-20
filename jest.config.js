/** Unit tests live beside the code as *.spec.ts. */
module.exports = {
  moduleFileExtensions: ['js', 'json', 'ts'],
  rootDir: 'src',
  testRegex: '.*\.spec\.ts$',
  transform: { '^.+\.ts$': ['ts-jest', { tsconfig: 'tsconfig.json', isolatedModules: true }] },
  // NestJS 12 is ESM-only; unit tests use a CommonJS stand-in (decorators are no-ops).
  moduleNameMapper: { '^@nestjs/common$': '<rootDir>/../test/support/nestjs-common.cjs' },
  testEnvironment: 'node',
};
