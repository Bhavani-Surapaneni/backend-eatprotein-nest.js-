/**
 * Copies every row from MySQL (eatprotein_local) into the PostgreSQL schema,
 * then checks row counts and money totals table by table.
 *
 *   node --env-file=.env database/tools/copy_mysql_to_pg.js [mysqlDatabase]
 *
 * MySQL: DB_HOST, DB_PORT, DB_USER, DB_PASSWORD from .env (database from the
 * argument, default eatprotein_local). PostgreSQL: DATABASE_MIGRATION_URL.
 * Re-runnable: each target table is emptied first. Tables load parents first
 * (foreign keys), ids are kept and identity sequences are moved past them.
 * "0000-00-00" dates become NULL; a row that breaks a rule is reported, not skipped.
 */
const mysql = require('mysql2/promise');
const { Client } = require('pg');

const SOURCE_DB = process.argv[2] || 'eatprotein_local';
const BATCH = 500;
const VIEWS = new Set(['products']);

const isZeroDate = (v) => typeof v === 'string' && /^0000-00-00/.test(v);

async function main() {
  const my = await mysql.createConnection({
    host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 3306), user: process.env.DB_USER,
    password: process.env.DB_PASSWORD, database: SOURCE_DB, dateStrings: true, supportBigNumbers: true,
    bigNumberStrings: true, charset: 'utf8mb4',
  });
  const pg = new Client({ connectionString: process.env.DATABASE_MIGRATION_URL });
  await pg.connect();

  // Target columns (generated columns are computed by PostgreSQL, never copied).
  const { rows: cols } = await pg.query(`
    SELECT table_schema, table_name, column_name, data_type, is_nullable, is_generated, ordinal_position
    FROM information_schema.columns
    WHERE table_schema IN ('catalog','store','customer','commerce','promo','subscription','nutrition','cms')
    ORDER BY table_name, ordinal_position`);
  const tables = {};
  for (const c of cols) {
    const t = (tables[c.table_name] ||= { schema: c.table_schema, cols: [] });
    if (c.is_generated !== 'ALWAYS') t.cols.push(c);
  }
  for (const v of VIEWS) delete tables[v];

  // Parents before children.
  const { rows: fks } = await pg.query(`
    SELECT tc.table_name AS child, ccu.table_name AS parent
    FROM information_schema.table_constraints tc
    JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name = tc.constraint_name
    WHERE tc.constraint_type = 'FOREIGN KEY'`);
  const order = [];
  const visit = (t, seen = new Set()) => {
    if (order.includes(t) || seen.has(t)) return;
    seen.add(t);
    for (const f of fks.filter((f) => f.child === t && f.parent !== t)) visit(f.parent, seen);
    order.push(t);
  };
  Object.keys(tables).sort().forEach((t) => visit(t));

  const qi = (n) => `"${n.replace(/"/g, '""')}"`;
  await pg.query('BEGIN');
  await pg.query(`TRUNCATE ${order.map((t) => `${tables[t].schema}.${qi(t)}`).join(', ')} RESTART IDENTITY CASCADE`);

  const report = [];
  for (const t of order) {
    const { schema, cols: tc } = tables[t];
    const [srcCols] = await my.query('SELECT COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?', [SOURCE_DB, t]);
    const have = new Set(srcCols.map((r) => r.c));
    const use = tc.filter((c) => have.has(c.column_name));
    const [rows] = await my.query(`SELECT ${use.map((c) => '`' + c.column_name + '`').join(', ')} FROM \`${t}\``);
    let zeroDates = 0;
    for (let i = 0; i < rows.length; i += BATCH) {
      const chunk = rows.slice(i, i + BATCH);
      const values = [];
      const tuples = chunk.map((r) => '(' + use.map((c) => {
        let v = r[c.column_name];
        if (isZeroDate(v)) { v = null; zeroDates++; }
        if (v !== null && c.data_type === 'jsonb' && typeof v !== 'string') v = JSON.stringify(v);
        values.push(v);
        return '$' + values.length;
      }).join(', ') + ')');
      try {
        await pg.query(`INSERT INTO ${schema}.${qi(t)} (${use.map((c) => qi(c.column_name)).join(', ')}) OVERRIDING SYSTEM VALUE VALUES ${tuples.join(', ')}`, values);
      } catch (e) {
        await pg.query('ROLLBACK');
        throw new Error(`${t} rows ${i + 1}-${i + chunk.length}: ${e.message}${e.detail ? ' (' + e.detail + ')' : ''}`);
      }
    }
    // Identity sequences continue after the copied ids.
    const id = tc.find((c) => c.column_name === 'id');
    if (id) {
      const { rows: seq } = await pg.query('SELECT pg_get_serial_sequence($1, $2) AS s', [`${schema}.${qi(t)}`, 'id']);
      if (seq[0].s) await pg.query(`SELECT setval('${seq[0].s}', GREATEST((SELECT MAX(id) FROM ${schema}.${qi(t)}), 1), (SELECT MAX(id) IS NOT NULL FROM ${schema}.${qi(t)}))`);
    }
    report.push({ t, schema, rows: rows.length, zeroDates, use });
  }
  await pg.query('COMMIT');

  // Check: row counts and money totals must match MySQL exactly (to the paisa).
  let problems = 0;
  for (const r of report) {
    const { rows: [pgCount] } = await pg.query(`SELECT count(*)::int AS n FROM ${r.schema}.${qi(r.t)}`);
    const money = r.use.filter((c) => c.data_type === 'numeric').map((c) => c.column_name);
    const diffs = [];
    const fractions = [];
    for (const m of money) {
      // Money is stored to the paisa now; MySQL kept float fractions (33.3333). Each MySQL
      // value, as the app showed it, is rounded half-up to the paisa in exact decimal
      // arithmetic (PostgreSQL's), and the totals must then match exactly.
      const [vals] = await my.query(`SELECT \`${m}\` AS v FROM \`${r.t}\` WHERE \`${m}\` IS NOT NULL`);
      const shown = vals.map((x) => String(x.v));
      const { rows: [a] } = await pg.query(
        `SELECT COALESCE(SUM(ROUND(v::numeric, 2)), 0)::text AS s, COUNT(*) FILTER (WHERE v::numeric <> ROUND(v::numeric, 2)) AS frac
         FROM unnest($1::text[]) AS v`, [shown]);
      if (Number(a.frac)) fractions.push(`${m}: ${a.frac} values had fractions of a paisa`);
      const { rows: [b] } = await pg.query(`SELECT COALESCE(SUM(${qi(m)}), 0)::text AS s FROM ${r.schema}.${qi(r.t)}`);
      if (a.s !== b.s) diffs.push(`${m}: MySQL ${a.s} vs PostgreSQL ${b.s}`);
    }
    const ok = pgCount.n === r.rows && !diffs.length;
    if (!ok) problems++;
    console.log(`${ok ? 'OK ' : 'BAD'} ${r.schema}.${r.t}: ${r.rows} rows${pgCount.n !== r.rows ? ' (PostgreSQL has ' + pgCount.n + ')' : ''}`
      + `${money.length ? ', ' + money.length + ' money columns match' : ''}${r.zeroDates ? ', ' + r.zeroDates + ' zero dates -> NULL' : ''}`
      + (diffs.length ? '\n    ' + diffs.join('\n    ') : '')
      + (fractions.length ? '\n    rounded to the paisa: ' + fractions.join('; ') : ''));
  }
  console.log(`\n${report.length} tables, ${report.reduce((s, r) => s + r.rows, 0)} rows copied; ${problems ? problems + ' tables do NOT match' : 'all counts and money totals match'}.`);
  await my.end();
  await pg.end();
  process.exitCode = problems ? 1 : 0;
}

main().catch((e) => { console.error('Copy failed: ' + e.message); process.exit(1); });
