import { Logger } from '@nestjs/common';
import type { Knex } from 'knex';
import { nowDateTime } from '../php/date';
import { Db, Row } from './db.service';

/** A legacy CodeIgniter model's settings ($table, $allowedFields, ...). */
export interface ModelDefinition {
  readonly table: string;
  readonly primaryKey: string;
  readonly allowedFields: readonly string[];
  readonly useTimestamps: boolean;
  readonly useSoftDeletes: boolean;
  readonly createdField: string;
  readonly updatedField: string;
  readonly deletedField: string;
  readonly protectFields: boolean;
  /** $beforeInsert / $beforeUpdate callbacks (run after field protection and timestamps). */
  readonly beforeWrite?: (row: Row) => Row | Promise<Row>;
}

export function defineModel(def: Partial<ModelDefinition> & Pick<ModelDefinition, 'table' | 'allowedFields'>): ModelDefinition {
  return {
    primaryKey: 'id',
    useTimestamps: true,
    useSoftDeletes: false,
    createdField: 'created_at',
    updatedField: 'updated_at',
    deletedField: 'deleted_at',
    protectFields: true,
    ...def,
  };
}

/** CodeIgniter's DataException (an uncaught 500 in the PHP API). */
export class DataException extends Error {
  static emptyDataset(type: 'insert' | 'update') {
    return new DataException(`There is no data to ${type}.`);
  }
}

type Id = string | number;
type Where = (qb: Knex.QueryBuilder) => void;

function isEmptyData(data: unknown): boolean {
  return data === null || data === undefined || (typeof data === 'object' && Object.keys(data as object).length === 0);
}

/**
 * CodeIgniter 4.1.3 `Model` behaviour, for the legacy tables:
 * - insert/update keep only $allowedFields and throw when nothing is left;
 * - created_at / updated_at are filled with the app-time "Y-m-d H:i:s" unless given;
 * - soft-delete models hide deleted rows from find/first/findAll/count and
 *   delete() sets deleted_at (and updated_at);
 * - update(id) with an empty id updates every row matched by `where` (as CI did).
 */
export class CiModel {
  private static readonly logger = new Logger('LegacyModel');

  /**
   * @param silentErrors CodeIgniter with DBDebug off: a failed write returns
   *        false instead of throwing (the error is logged here).
   */
  constructor(readonly db: Db, readonly def: ModelDefinition, private readonly silentErrors = false) {}

  /** Runs a write; with silentErrors a database error becomes `false` (logged), as CodeIgniter did in production. */
  private async guard<T>(operation: string, work: () => Promise<T>): Promise<T | false> {
    if (!this.silentErrors) return work();
    try {
      return await work();
    } catch (error) {
      if (error instanceof DataException) throw error;
      CiModel.logger.error(`${operation} on ${this.def.table} failed (returned false as CodeIgniter did): ${(error as Error).message}`);
      return false;
    }
  }

  get table(): string {
    return this.def.table;
  }

  /** A fresh query builder on the model's table (`$model->builder()`). */
  builder(alias?: string): Knex.QueryBuilder {
    return this.db.table(alias ? `${this.def.table} ${alias}` : this.def.table);
  }

  /** doProtectFields(): drop keys that are not in $allowedFields. */
  protect(data: Row): Row {
    if (!this.def.protectFields) return { ...data };
    const out: Row = {};
    for (const [key, value] of Object.entries(data)) {
      if (this.def.allowedFields.includes(key)) out[key] = normalizeValue(value);
    }
    return out;
  }

  /** `$model->insert($data)`: the new row's id (false when the write failed, in silent mode). */
  async insert(data: Row, trx?: Knex.Transaction): Promise<number | false> {
    if (isEmptyData(data)) throw DataException.emptyDataset('insert');
    const row = this.protect(data);
    if (isEmptyData(row)) throw DataException.emptyDataset('insert');
    this.stampInsert(row);
    const finalRow = this.def.beforeWrite ? await this.def.beforeWrite(row) : row;
    return this.guard('insert', async () => {
      const qb = trx ? trx(this.def.table) : this.builder();
      const [id] = await qb.insert(finalRow);
      return Number(id);
    });
  }

  /** `$model->insertBatch($rows)`: number of rows written. */
  async insertBatch(rows: Row[], trx?: Knex.Transaction): Promise<number> {
    if (!rows.length) return 0;
    const prepared = rows.map((r) => {
      const row = this.protect(r);
      this.stampInsert(row);
      return row;
    });
    const qb = trx ? trx(this.def.table) : this.builder();
    await qb.insert(prepared);
    return prepared.length;
  }

  /**
   * `$model->update($id, $data)`.
   * Deliberate difference: CodeIgniter updated EVERY row when $id was null
   * (e.g. a request body with "id": null); here that is refused with an error.
   * Use updateWhere() for a conditional bulk update.
   */
  async update(id: Id | Id[] | null | undefined, data: Row, trx?: Knex.Transaction): Promise<boolean> {
    if (id === null || id === undefined || (Array.isArray(id) && id.length === 0)) {
      throw new DataException(`Refusing to update every row of ${this.def.table}: no id given`);
    }
    const ids = Array.isArray(id) ? id : [id];
    return this.updateWhere((qb) => qb.whereIn(`${this.def.table}.${this.def.primaryKey}`, ids), data, trx);
  }

  /** `$model->where(...)->update(null, $data)` / `->set(...)->update()`. */
  async updateWhere(where: Where, data: Row, trx?: Knex.Transaction): Promise<boolean> {
    if (isEmptyData(data)) throw DataException.emptyDataset('update');
    const row = this.protect(data);
    if (isEmptyData(row)) throw DataException.emptyDataset('update');
    if (this.def.useTimestamps && this.def.updatedField && !(this.def.updatedField in row)) {
      row[this.def.updatedField] = nowDateTime();
    }
    const finalRow = this.def.beforeWrite ? await this.def.beforeWrite(row) : row;
    return this.guard('update', async () => {
      const qb = trx ? trx(this.def.table) : this.builder();
      where(qb);
      await qb.update(finalRow);
      return true as const;
    });
  }

  /**
   * `$model->updateBatch($rows, $index)`: each row updated by its `$index`
   * value (allowed fields only, index kept, updated_at stamped). Runs in one
   * transaction.
   */
  async updateBatch(rows: Row[], index: string): Promise<number> {
    if (!rows.length) return 0;
    await this.db.transaction(async (trx) => {
      for (const source of rows) {
        const key = source[index];
        const row = this.protect(source);
        delete row[index];
        if (this.def.useTimestamps && this.def.updatedField && !(this.def.updatedField in row)) {
          row[this.def.updatedField] = nowDateTime();
        }
        if (isEmptyData(row) || key === undefined || key === null) continue;
        await trx(this.def.table).where(index, key).update(row);
      }
    });
    return rows.length;
  }

  /** `$model->delete($id, $purge)`: soft delete when the model uses it. */
  async delete(id: Id | Id[] | null | undefined, purge = false): Promise<boolean> {
    const ids = id === null || id === undefined || id === '' || id === 0 ? null : Array.isArray(id) ? id : [id];
    return this.deleteWhere((qb) => {
      if (ids) qb.whereIn(this.def.primaryKey, ids);
    }, purge, !ids);
  }

  /** `$model->where(...)->delete()`. */
  async deleteWhere(where: Where, purge = false, requireWhere = false): Promise<boolean> {
    const qb = this.builder();
    where(qb);
    if (this.def.useSoftDeletes && !purge) {
      if (requireWhere && !hasWhere(qb)) {
        throw new Error('Deletes are not allowed unless they contain a "where" or "like" clause.');
      }
      const set: Row = { [this.def.deletedField]: nowDateTime() };
      if (this.def.useTimestamps && this.def.updatedField) set[this.def.updatedField] = nowDateTime();
      return this.guard('delete', async () => {
        await qb.update(set);
        return true as const;
      });
    }
    return this.guard('delete', async () => {
      await qb.delete();
      return true as const;
    });
  }

  /** `$model->find($id)`: one row or null (`withDeleted` includes soft-deleted rows). */
  async find(id: Id, options: { withDeleted?: boolean } = {}): Promise<Row | null> {
    const qb = this.builder();
    this.scope(qb, options.withDeleted);
    qb.where(`${this.def.table}.${this.def.primaryKey}`, id).limit(1);
    const rows: Row[] = await qb;
    return rows[0] ?? null;
  }

  /** `$model->find([$ids])`. */
  async findMany(ids: Id[], options: { withDeleted?: boolean } = {}): Promise<Row[]> {
    const qb = this.builder();
    this.scope(qb, options.withDeleted);
    return qb.whereIn(`${this.def.table}.${this.def.primaryKey}`, ids);
  }

  /** `$model->[where(...)->]findAll($limit, $offset)`. */
  async findAll(where?: Where, options: { limit?: number; offset?: number; withDeleted?: boolean } = {}): Promise<Row[]> {
    const qb = this.builder();
    this.scope(qb, options.withDeleted);
    where?.(qb);
    if (options.limit) qb.limit(options.limit);
    if (options.offset) qb.offset(options.offset);
    return qb;
  }

  /**
   * `$model->[where(...)->]first()`: the first row. Soft-delete models without
   * withDeleted filter deleted rows; with withDeleted they group by the primary
   * key and order by it, as CodeIgniter 4.1 does.
   */
  async first(where?: Where, options: { withDeleted?: boolean } = {}): Promise<Row | null> {
    const qb = this.builder();
    const withDeleted = options.withDeleted === true;
    if (this.def.useSoftDeletes && !withDeleted) qb.whereNull(`${this.def.table}.${this.def.deletedField}`);
    where?.(qb);
    const statements = (qb as any)._statements as Array<{ grouping: string }>;
    const grouped = statements.some((s) => s.grouping === 'group');
    const ordered = statements.some((s) => s.grouping === 'order');
    if (this.def.useSoftDeletes && withDeleted && !grouped) qb.groupBy(`${this.def.table}.${this.def.primaryKey}`);
    if ((grouped || (this.def.useSoftDeletes && withDeleted)) && !ordered) qb.orderBy(`${this.def.table}.${this.def.primaryKey}`, 'asc');
    const rows: Row[] = await qb.limit(1);
    return rows[0] ?? null;
  }

  /** `$model->[where(...)->]countAllResults()`. */
  async countAllResults(where?: Where, options: { withDeleted?: boolean } = {}): Promise<number> {
    const qb = this.builder();
    this.scope(qb, options.withDeleted);
    where?.(qb);
    const [row] = await qb.count({ numrows: '*' });
    return Number((row as Row)?.numrows ?? 0);
  }

  private scope(qb: Knex.QueryBuilder, withDeleted?: boolean): void {
    if (this.def.useSoftDeletes && !withDeleted) qb.whereNull(`${this.def.table}.${this.def.deletedField}`);
  }

  private stampInsert(row: Row): void {
    if (!this.def.useTimestamps) return;
    const now = nowDateTime();
    if (this.def.createdField && !(this.def.createdField in row)) row[this.def.createdField] = now;
    if (this.def.updatedField && !(this.def.updatedField in row)) row[this.def.updatedField] = now;
  }
}

/** PHP writes booleans as 1 / '' and arrays/objects can't be bound; mirror what mysqli received. */
function normalizeValue(value: unknown): unknown {
  if (value === undefined) return null;
  if (value === true) return 1;
  if (value === false) return '';
  if (value !== null && typeof value === 'object' && !(value instanceof Date) && !Buffer.isBuffer(value)) {
    return 'Array';
  }
  return value;
}

function hasWhere(qb: Knex.QueryBuilder): boolean {
  const statements = (qb as any)._statements as Array<{ grouping: string }>;
  return statements.some((s) => s.grouping === 'where');
}
