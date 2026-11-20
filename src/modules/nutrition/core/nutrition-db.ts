import { Injectable } from '@nestjs/common';
import type { Knex } from 'knex';
import { AsyncLocalStorage } from 'node:async_hooks';
import { Db, Row } from '../../../common/database/db.service';

const trxStore = new AsyncLocalStorage<Knex.Transaction>();
const sessionStore = new AsyncLocalStorage<unknown>();

/**
 * Database access for the nutrition and subscription tables
 * (Libraries/Nutrition/Db.php): bound SQL, UTC DATETIME(3) timestamps, JSON
 * columns, and transactions that every query inside `transaction()` joins
 * automatically (as the single CodeIgniter connection did).
 */
@Injectable()
export class NutritionDb {
  constructor(readonly db: Db) {}

  private get conn(): Knex | Knex.Transaction {
    return trxStore.getStore() ?? this.db.knex;
  }

  /** Current UTC time with milliseconds, as stored in DATETIME(3). */
  static now(): string {
    return new Date().toISOString().replace('T', ' ').replace('Z', '');
  }

  /** Stored UTC datetime → "2026-10-18T09:15:00.000Z" (null stays null). */
  static iso(value: string | null | undefined): string | null {
    if (value === null || value === undefined || value === '' || value.startsWith('0000')) return null;
    const text = value.length > 19 ? value : `${value}.000`;
    const date = new Date(`${text.replace(' ', 'T')}Z`);
    if (Number.isNaN(date.getTime())) return null;
    return date.toISOString();
  }

  /** ISO / any date text → stored UTC datetime. */
  static toDb(iso: string | null | undefined): string | null {
    if (iso === null || iso === undefined) return null;
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return null;
    return date.toISOString().replace('T', ' ').replace('Z', '');
  }

  static json(value: unknown): string | null {
    if (value === null || value === undefined) return null;
    return JSON.stringify(value);
  }

  static decode<T = any>(text: string | null | undefined): T | null {
    if (text === null || text === undefined || text === '') return null;
    try {
      return JSON.parse(text) as T;
    } catch {
      return null;
    }
  }

  static num(v: unknown): number | null {
    return v === null || v === undefined ? null : Number(v);
  }

  static int(v: unknown): number | null {
    return v === null || v === undefined ? null : Math.trunc(Number(v));
  }

  /** `IN (?, ?, ?)` placeholders; an empty list matches nothing. */
  static in(values: readonly unknown[]): string {
    return values.length ? `(${values.map(() => '?').join(',')})` : '(NULL)';
  }

  /** A raw query on the transaction, the pinned session connection, or the pool. */
  private raw(sql: string, binds: readonly unknown[]) {
    const query = this.conn.raw(sql, binds as any);
    const session = trxStore.getStore() ? undefined : sessionStore.getStore();
    return session ? query.connection(session) : query;
  }

  /**
   * Runs `work` on one dedicated connection (outside any transaction), for
   * session state such as GET_LOCK / RELEASE_LOCK that must stay on the
   * connection that took it.
   */
  async withSession<T>(work: () => Promise<T>): Promise<T> {
    if (trxStore.getStore() || sessionStore.getStore()) return work();
    const client = this.db.knex.client;
    const connection = await client.acquireConnection();
    try {
      return await sessionStore.run(connection, work);
    } finally {
      await client.releaseConnection(connection);
    }
  }

  async rows<T = Row>(sql: string, binds: readonly unknown[] = []): Promise<T[]> {
    const [rows] = await this.raw(sql, binds);
    return Array.isArray(rows) ? (rows as T[]) : [];
  }

  async row<T = Row>(sql: string, binds: readonly unknown[] = []): Promise<T | null> {
    const rows = await this.rows<T>(sql, binds);
    return rows[0] ?? null;
  }

  /** Runs a write; returns the number of rows changed (mysqli semantics: changed, not matched). */
  async exec(sql: string, binds: readonly unknown[] = []): Promise<number> {
    const [result] = await this.raw(sql, binds);
    return Number(result?.affectedRows ?? 0);
  }

  async insert(table: string, row: Row): Promise<number> {
    const session = trxStore.getStore() ? undefined : sessionStore.getStore();
    const query = this.conn(table).insert(row);
    const [id] = await (session ? query.connection(session) : query);
    return Number(id);
  }

  /** Multi-row insert (CodeIgniter insertBatch). */
  async insertMany(table: string, rows: Row[]): Promise<void> {
    if (rows.length) await this.conn(table).insert(rows);
  }

  /** Runs `work` in one transaction; nested calls join the outer one. */
  async transaction<T>(work: () => Promise<T>): Promise<T> {
    if (trxStore.getStore()) return work();
    return this.db.knex.transaction((trx) => trxStore.run(trx, work));
  }
}
