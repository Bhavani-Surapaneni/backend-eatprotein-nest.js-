import { Inject, Injectable, OnApplicationShutdown } from '@nestjs/common';
import type { Knex } from 'knex';

export const KNEX = Symbol('KNEX');

export type Row = Record<string, any>;

/**
 * Database access shared by every module. Wraps one Knex pool configured to
 * return rows exactly as PHP's mysqli did (every value a string, NULL as null)
 * so JSON responses keep their types.
 */
@Injectable()
export class Db implements OnApplicationShutdown {
  constructor(@Inject(KNEX) readonly knex: Knex) {}

  /** `$db->table('user u')`: a query builder for a table, with an optional alias. */
  table(name: string): Knex.QueryBuilder {
    const [table, alias] = name.trim().split(/\s+(?:as\s+)?/i);
    return alias ? this.knex({ [alias]: table }) : this.knex(table);
  }

  raw(sql: string, bindings: readonly unknown[] = []): Knex.Raw {
    return this.knex.raw(sql, bindings as any);
  }

  /** `$db->query($sql, $binds)->getResult()`: rows of a SELECT. */
  async query<T = Row>(sql: string, bindings: readonly unknown[] = []): Promise<T[]> {
    const [rows] = await this.knex.raw(sql, bindings as any);
    return Array.isArray(rows) ? (rows as T[]) : [];
  }

  /** First row of a SELECT, or null (`getRow()`). */
  async queryRow<T = Row>(sql: string, bindings: readonly unknown[] = []): Promise<T | null> {
    const rows = await this.query<T>(sql, bindings);
    return rows[0] ?? null;
  }

  /** Runs INSERT / UPDATE / DELETE and returns { affectedRows, insertId } (changed rows, like mysqli). */
  async exec(sql: string, bindings: readonly unknown[] = []): Promise<{ affectedRows: number; insertId: number }> {
    const [result] = await this.knex.raw(sql, bindings as any);
    return { affectedRows: Number(result?.affectedRows ?? 0), insertId: Number(result?.insertId ?? 0) };
  }

  /** `IN (?, ?, ?)` placeholders for a list; an empty list matches nothing. */
  static in(values: readonly unknown[]): string {
    return values.length ? `(${values.map(() => '?').join(',')})` : '(NULL)';
  }

  /**
   * CodeIgniter countAllResults(): COUNT(*) of the builder's query. With
   * GROUP BY or DISTINCT it counts the rows of the grouped query, as CI did.
   */
  async countAllResults(qb: Knex.QueryBuilder): Promise<number> {
    const statements = (qb as any)._statements as Array<{ grouping: string }>;
    const grouped = statements.some((s) => s.grouping === 'group') || (qb as any)._single?.distinct || statements.some((s: any) => s.distinct);
    const base = qb.clone().clearOrder().clear('limit').clear('offset');
    if (grouped) {
      const [row] = await this.knex.count({ numrows: '*' }).from(base.as('CI_count_all_results'));
      return Number((row as Row)?.numrows ?? 0);
    }
    const [row] = await base.clearSelect().count({ numrows: '*' });
    return Number((row as Row)?.numrows ?? 0);
  }

  transaction<T>(work: (trx: Knex.Transaction) => Promise<T>): Promise<T> {
    return this.knex.transaction(work);
  }

  async onApplicationShutdown(): Promise<void> {
    await this.knex.destroy();
  }
}

/** CodeIgniter's like() escaping: %, _ and ! are escaped with "!" and the query adds ESCAPE '!'. */
export function escapeLike(value: unknown): string {
  return String(value ?? '').replace(/[!%_]/g, (c) => `!${c}`);
}

/** `$builder->like($column, $value)` (both sides), as a raw where clause for a Knex builder. */
export function likeBoth(qb: Knex.QueryBuilder, column: string, value: unknown, side: 'both' | 'before' | 'after' = 'both'): Knex.QueryBuilder {
  const escaped = escapeLike(value);
  const pattern = side === 'both' ? `%${escaped}%` : side === 'before' ? `%${escaped}` : `${escaped}%`;
  return qb.whereRaw(`${column} LIKE ? ESCAPE '!'`, [pattern]);
}

/**
 * The `$match` argument of CodeIgniter 4.1 `like()` is typed `string`: a missing
 * request value (null) threw a TypeError, so PHP answered 500. Kept.
 */
export function likeMatch(value: unknown): unknown {
  if (value === null || value === undefined) {
    throw new TypeError('CodeIgniter\\Database\\BaseBuilder::like(): Argument #2 ($match) must be of type string, null given');
  }
  return value;
}

const isEmpty = (v: unknown) => v === undefined || v === null || v === '' || v === '0' || v === 0 || v === false;

/** CodeIgniter limit($limit, $offset): LIMIT n, plus OFFSET when the offset is not empty. */
function applyLimit(qb: Knex.QueryBuilder, limit: unknown, offset: unknown): void {
  qb.limit(parseInt(String(limit), 10) || 0);
  if (!isEmpty(offset)) qb.offset(parseInt(String(offset), 10) || 0);
}

/**
 * `if (!empty($limit) && !empty($offset)) $builder->limit($limit, $offset);`
 * The most common legacy rule: with offset 0 (the first page) there is no limit at all.
 */
export function legacyPaginate(qb: Knex.QueryBuilder, limit: unknown, offset: unknown): Knex.QueryBuilder {
  if (!isEmpty(limit) && !isEmpty(offset)) applyLimit(qb, limit, offset);
  return qb;
}

/**
 * `if (!empty($limit) && (!empty($offset) || $offset == 0)) $builder->limit($limit, $offset);`
 * The newer rule: offset 0 / missing still applies the limit (PHP 8: null == 0 and "0" == 0, but "" != 0).
 */
export function legacyPaginateLoose(qb: Knex.QueryBuilder, limit: unknown, offset: unknown): Knex.QueryBuilder {
  const offsetIsZero = offset === null || offset === undefined || offset === false || offset === 0 || offset === '0' || (typeof offset === 'string' && /^\s*0*\.?0*\s*$/.test(offset) && offset.trim() !== '');
  if (!isEmpty(limit) && (!isEmpty(offset) || offsetIsZero)) applyLimit(qb, limit, offset);
  return qb;
}
