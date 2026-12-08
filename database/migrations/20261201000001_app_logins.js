/**
 * What each login may do. app_rw (the API) reads and writes rows; app_ro
 * (reports) only reads; neither can create, change or drop tables. Tables
 * added by later migrations get the same rights through the default privileges.
 */
const SCHEMAS = ['catalog', 'store', 'customer', 'commerce', 'promo', 'subscription', 'nutrition', 'cms'];
const SEARCH_PATH = [...SCHEMAS, 'public'].join(', ');

exports.up = async (knex) => {
  const db = knex.client.database();
  for (const s of SCHEMAS) {
    await knex.raw(`
      GRANT USAGE ON SCHEMA ${s} TO app_rw, app_ro;
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${s} TO app_rw;
      GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA ${s} TO app_rw;
      GRANT SELECT ON ALL TABLES IN SCHEMA ${s} TO app_ro;
      ALTER DEFAULT PRIVILEGES IN SCHEMA ${s} GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_rw;
      ALTER DEFAULT PRIVILEGES IN SCHEMA ${s} GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO app_rw;
      ALTER DEFAULT PRIVILEGES IN SCHEMA ${s} GRANT SELECT ON TABLES TO app_ro;
    `);
  }
  // Unqualified table names ("products", "user") resolve for every login.
  await knex.raw(`ALTER DATABASE ${db} SET search_path = ${SEARCH_PATH}`);
};

exports.down = async (knex) => {
  for (const s of SCHEMAS) {
    await knex.raw(`REVOKE ALL ON ALL TABLES IN SCHEMA ${s} FROM app_rw, app_ro; REVOKE USAGE ON SCHEMA ${s} FROM app_rw, app_ro;`);
  }
};
