/**
 * PostgreSQL schema for EatProtein: 74 tables in schemas by business area, the
 * catalog.products view, indexes and checks. Generated from the live MySQL
 * schema by database/tools/mysql_to_pg.py (rules in database/README.md).
 * Later changes go in new migration files, never in this one.
 */
const fs = require('fs');
const path = require('path');

exports.up = async (knex) => {
  await knex.raw(fs.readFileSync(path.join(__dirname, '../postgres/001_schema.sql'), 'utf8'));
};

exports.down = async (knex) => {
  await knex.raw(`
    DROP VIEW IF EXISTS catalog.products;
    DROP SCHEMA IF EXISTS catalog, store, customer, commerce, promo, subscription, nutrition, cms CASCADE;
  `);
};
