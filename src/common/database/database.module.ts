import { Global, Module } from '@nestjs/common';
import knex, { Knex } from 'knex';
import { AppConfig } from '../../config/app-config';
import { Db, KNEX } from './db.service';
import { Models } from './models.service';

/**
 * MySQL (default): mysql2 settings that make rows look like PHP mysqli rows:
 * - every column comes back as a string (NULL stays null), the text-protocol
 *   behaviour the JSON responses were built on;
 * - affectedRows counts changed rows, not matched rows (no FOUND_ROWS flag),
 *   because some code branches on "0 rows changed".
 *
 * PostgreSQL (DB_CLIENT=pg): NOT READY. The queries are still MySQL SQL
 * (IFNULL, DATE_FORMAT, insertId, camelCase aliases that pg lowercases, ...);
 * only switch once that port is done and checked against a real database.
 */
export function knexConfig(config: AppConfig): Knex.Config {
  if (config.db.client === 'pg') {
    return {
      client: 'pg',
      connection: config.db.url
        ? { connectionString: config.db.url, ssl: config.db.ssl ? { rejectUnauthorized: false } : false }
        : {
            host: config.db.host,
            port: config.db.port,
            user: config.db.user,
            password: config.db.password,
            database: config.db.database,
          },
      pool: { min: 0, max: config.db.poolMax },
      debug: config.db.debug,
    };
  }
  return {
    client: 'mysql2',
    connection: {
      host: config.db.host,
      port: config.db.port,
      user: config.db.user,
      password: config.db.password,
      database: config.db.database,
      charset: 'utf8mb4',
      flags: ['-FOUND_ROWS'],
      dateStrings: true,
      supportBigNumbers: true,
      bigNumberStrings: true,
      typeCast: (field: any, _next: () => unknown) => field.string(),
    } as any,
    pool: { min: 0, max: config.db.poolMax },
    debug: config.db.debug,
  };
}

@Global()
@Module({
  providers: [
    {
      provide: KNEX,
      inject: [AppConfig],
      useFactory: (config: AppConfig) => knex(knexConfig(config)),
    },
    Db,
    Models,
  ],
  exports: [Db, KNEX, Models],
})
export class DatabaseModule {}
