/**
 * Index tuning from measurement (row counts after the data copy, and the
 * columns the API's queries filter and join on):
 * - add indexes on hot lookups that had none;
 * - drop indexes another index already covers, or that a 2-value column
 *   (status, deleted_at) makes useless: each one slows every write.
 * Tables under ~1,000 rows (store, store_tag, order_rating...) get none: a scan
 * of a few hundred rows is faster than an index lookup.
 * CONCURRENTLY: builds without locking the table, so it is safe on a live database.
 */
exports.config = { transaction: false };

const ADD = [
  // Order screens load the delivery address by order (10 queries, no index).
  'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_order_address_order ON commerce.order_address (order_id)',
  // Login and account lookups by phone and email. Email is matched case-insensitively
  // (MySQL's collation did that), so the index is on lower(email).
  'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_user_phone ON customer."user" (phone)',
  'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_user_email_lower ON customer."user" (lower(email))',
  // A store's product tags (5,700 rows, filtered by store).
  'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_product_tag_store ON catalog.product_tag (store_id, product_id)',
  // Admin order lists by status, newest first, across stores.
  'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_store_order_status_created ON commerce.store_order (status, created_at DESC)',
];

const DROP = [
  // Covered by idx_product_price_product_store (product_id, store_id).
  'DROP INDEX CONCURRENTLY IF EXISTS catalog.product_price_idx_product_id',
  // Exact duplicate of idx_store_product_product.
  'DROP INDEX CONCURRENTLY IF EXISTS store.store_product_idx_product_id',
  // Covered by idx_store_product_store_product (store_id, product_id).
  'DROP INDEX CONCURRENTLY IF EXISTS store.store_product_idx_store_id',
  // Two-value columns: the planner scans instead; the indexes only cost writes.
  'DROP INDEX CONCURRENTLY IF EXISTS store.idx_store_product_status',
  'DROP INDEX CONCURRENTLY IF EXISTS store.idx_store_product_deleted',
];

exports.up = async (knex) => {
  for (const sql of [...ADD, ...DROP]) await knex.raw(sql);
  await knex.raw('ANALYZE catalog.product_price, catalog.product_tag, store.store_product, commerce.order_address, commerce.store_order, customer."user"');
};

exports.down = async (knex) => {
  for (const name of ['commerce.idx_order_address_order', 'customer.idx_user_phone', 'customer.idx_user_email_lower',
    'catalog.idx_product_tag_store', 'commerce.idx_store_order_status_created']) {
    await knex.raw(`DROP INDEX CONCURRENTLY IF EXISTS ${name}`);
  }
  await knex.raw('CREATE INDEX CONCURRENTLY IF NOT EXISTS product_price_idx_product_id ON catalog.product_price (product_id)');
  await knex.raw('CREATE INDEX CONCURRENTLY IF NOT EXISTS store_product_idx_store_id ON store.store_product (store_id)');
  await knex.raw('CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_store_product_status ON store.store_product (status)');
  await knex.raw('CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_store_product_deleted ON store.store_product (deleted_at)');
};
