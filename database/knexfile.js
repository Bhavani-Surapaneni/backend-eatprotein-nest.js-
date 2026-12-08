/**
 * Migrations: npx knex --knexfile database/knexfile.js migrate:latest
 * Uses the migration login (DATABASE_MIGRATION_URL, owns the schema); the API
 * itself connects with a login that can read and write rows but not change tables.
 */
module.exports = {
  client: 'pg',
  connection: process.env.DATABASE_MIGRATION_URL || process.env.DATABASE_URL,
  searchPath: ['catalog', 'store', 'customer', 'commerce', 'promo', 'subscription', 'nutrition', 'cms', 'public'],
  // knex looks for its bookkeeping table in the first search_path schema unless told.
  migrations: { directory: './migrations', tableName: 'knex_migrations', schemaName: 'public' },
  pool: { min: 0, max: 2 },
};
