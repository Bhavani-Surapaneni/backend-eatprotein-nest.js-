import { Global, Module } from '@nestjs/common';
import knex, { Knex } from 'knex';
import { AppConfig } from '../../config/app-config';
import { Db, KNEX } from './db.service';
import { Models } from './models.service';

/**
 * PostgreSQL via DATABASE_URL (production) or individual DB_* env vars (local/legacy).
 * pg returns proper typed values; dates come back as strings via pg's string parsers
 * so date handling stays compatible with the PHP MySQLi behaviour the code was built on.
 */
export function knexConfig(config: AppConfig): Knex.Config {
  const connection = config.db.url
    ? { connectionString: config.db.url, ssl: config.db.ssl ? { rejectUnauthorized: false } : false }
    : {
        host: config.db.host,
        port: config.db.port,
        user: config.db.user,
        password: config.db.password,
        database: config.db.database,
      };
  return {
    client: 'pg',
    connection,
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
