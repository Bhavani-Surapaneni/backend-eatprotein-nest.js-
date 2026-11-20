import { Injectable } from '@nestjs/common';
import { legacyPaginate, Row } from '../../common/database/db.service';
import { CategoryModel, CategoryTagModel } from '../../common/database/models';
import { Models } from '../../common/database/models.service';
import { empty } from '../../common/php/php';

@Injectable()
export class CategoryService {
  constructor(private readonly models: Models) {}

  private get categories() {
    return this.models.of(CategoryModel);
  }

  /** CategoryModel::getList(): every category (optionally by status), by sort_order. */
  async list(limit: unknown, offset: unknown, status: unknown): Promise<Row[]> {
    const qb = this.categories.builder('cc').select('cc.*');
    if (!empty(status)) qb.where('cc.status', status as string);
    qb.orderBy('cc.sort_order', 'asc');
    legacyPaginate(qb, limit, offset);
    return qb;
  }

  /** Insert when no id is given, else update. Returns the id (input id as sent, or the new id). */
  async save(id: unknown, data: Row): Promise<unknown> {
    if (!empty(id)) {
      await this.categories.update(id as string, data);
      return id;
    }
    return this.categories.insert(data);
  }

  updateOrder(rows: Row[]): Promise<number> {
    return this.categories.updateBatch(rows, 'id');
  }

  find(id: unknown, withDeleted = false): Promise<Row | null> {
    return this.categories.find(id as string, { withDeleted });
  }

  delete(id: unknown): Promise<boolean> {
    return this.categories.delete(id as string);
  }

  setImage(id: unknown, imagePath: string): Promise<boolean> {
    return this.categories.update(id as string, { image_path: imagePath });
  }

  /** Replaces a category's tags with the comma-separated tag ids. */
  async replaceTags(categoryId: unknown, tagIds: unknown): Promise<void> {
    const tags = this.models.of(CategoryTagModel);
    await tags.deleteWhere((qb) => qb.where('category_id', (categoryId ?? null) as string));
    for (const tagId of String(tagIds).split(',')) {
      await tags.insert({ tag_id: tagId, category_id: categoryId });
    }
  }
}
