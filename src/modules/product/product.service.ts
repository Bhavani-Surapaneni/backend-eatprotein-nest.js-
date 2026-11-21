import { Injectable, Logger } from '@nestjs/common';
import type { Knex } from 'knex';
import { Db, likeBoth, likeMatch, Row } from '../../common/database/db.service';
import { distanceBindings, distanceSql } from '../../common/database/geo';
import { PriceModel, ProductImageModel, ProductModel, ProductTagModel, StoreProductModel } from '../../common/database/models';
import { Models } from '../../common/database/models.service';
import { empty, explode } from '../../common/php/php';

/** The latest image of a product, joined as `pi` (the legacy MAX(id) sub-select). */
const LATEST_IMAGE = (alias: string) =>
  `LEFT JOIN product_image pi ON pi.product_id = ${alias} AND pi.id = (SELECT MAX(id) FROM product_image WHERE product_id = ${alias})`;

/** `if (!empty($limit) && isset($offset))` / `!is_null($offset)`: LIMIT n [OFFSET m]. */
function limitIfSet(qb: Knex.QueryBuilder, limit: unknown, offset: unknown): void {
  if (!empty(limit) && offset !== null && offset !== undefined) {
    qb.limit(parseInt(String(limit), 10) || 0);
    if (!empty(offset)) qb.offset(parseInt(String(offset), 10) || 0);
  }
}

/** Product data access (Models/ProductModel.php and its helpers). */
@Injectable()
export class ProductService {
  private readonly logger = new Logger(ProductService.name);

  constructor(private readonly models: Models, readonly db: Db) {}

  get products() {
    return this.models.of(ProductModel);
  }
  get prices() {
    return this.models.of(PriceModel);
  }
  get images() {
    return this.models.of(ProductImageModel);
  }
  get productTags() {
    return this.models.of(ProductTagModel);
  }
  get storeProducts() {
    return this.models.of(StoreProductModel);
  }

  /** `$builder->countAllResults(false)` then `get()` when there are rows. */
  private async countThenGet(qb: Knex.QueryBuilder): Promise<{ total: number; rows: Row[] }> {
    const total = await this.db.countAllResults(qb);
    return { total, rows: total > 0 ? await qb : [] };
  }

  /** Keeps the denormalised `products` table (when it exists) in step with product_nutrition. */
  async syncProductsTable(productId: unknown): Promise<void> {
    if (empty(productId) || !(await this.db.knex.schema.hasTable('products'))) return;
    try {
      const rows: Row[] = await this.db
        .table('product_nutrition p')
        .select(
          this.db.raw(
            'p.id, p.product_name, p.category_id, c.name as category, p.subcategory_id, s.name as subcategory, p.description, p.image_path, p.status, p.created_at, p.updated_at, p.deleted_at',
          ),
        )
        .leftJoin('category as c', 'c.id', 'p.category_id')
        .leftJoin('sub_category as s', 's.id', 'p.subcategory_id')
        .where('p.id', productId as string);
      const row = rows[0];
      if (!row || (!empty(row.deleted_at) && row.deleted_at !== '0000-00-00 00:00:00')) {
        await this.db.table('products').where('id', productId as string).delete();
        return;
      }
      delete row.deleted_at;
      const columns = Object.keys(row);
      await this.db.exec(
        `REPLACE INTO products (${columns.map((c) => `\`${c}\``).join(',')}) VALUES (${columns.map(() => '?').join(',')})`,
        columns.map((c) => row[c]),
      );
    } catch (error) {
      this.logger.error(`products table sync failed for product ${productId}: ${(error as Error).message}`);
    }
  }

  /** ProductModel::getList() */
  async list(limit: unknown, offset: unknown, catId: unknown, subCategoryId: unknown): Promise<Row[]> {
    const qb = this.db
      .table('product_nutrition p')
      .joinRaw(LATEST_IMAGE('p.id'))
      .select(this.db.raw("p.*, IFNULL(pi.image_path,'') as productImage"));
    if (!empty(catId)) qb.where('p.category_id', catId as string);
    if (!empty(subCategoryId)) qb.where('p.subcategory_id', subCategoryId as string);
    qb.groupBy('p.id').orderBy('p.updated_at', 'desc');
    limitIfSet(qb, limit, offset);
    return (await this.countThenGet(qb)).rows;
  }

  /** ProductModel::getItemsCount(): { totalFilterCount, pageCount }. */
  async itemsCount(limit: unknown, categoryId: unknown, subCategoryId: unknown, keyword: unknown) {
    const qb = this.db.table('product_nutrition p').distinct('p.id');
    if (!empty(categoryId)) qb.where('p.category_id', categoryId as string);
    if (!empty(subCategoryId)) qb.where('p.subcategory_id', subCategoryId as string);
    if (!empty(keyword)) likeBoth(qb, 'p.product_name', keyword, 'after');
    const total = await this.db.countAllResults(qb);
    const perPage = Number(limit);
    const pageCount = typeof limit === 'number' || (typeof limit === 'string' && limit.trim() !== '' && !Number.isNaN(perPage)) ? (perPage > 0 ? Math.ceil(total / perPage) : 1) : 1;
    return { totalFilterCount: total, pageCount };
  }

  /** ProductModel::adminSearchList() */
  async adminSearch(limit: unknown, offset: unknown, keyword: unknown, storeId: unknown): Promise<Row[]> {
    const qb = this.db
      .table('store_product sp')
      .leftJoin('product_nutrition as pn', 'pn.id', 'sp.product_id')
      .joinRaw(LATEST_IMAGE('pn.id'))
      .distinct(this.db.raw("pn.*, sp.stock_availability, IFNULL(pi.image_path,'') as productImage"));
    if (!empty(storeId)) qb.where('sp.store_id', storeId as string);
    if (!empty(keyword)) likeBoth(qb, 'pn.product_name', keyword, 'after');
    qb.groupBy('sp.id');
    limitIfSet(qb, limit, offset);
    return (await this.countThenGet(qb)).rows;
  }

  /** ProductModel::getSearchList(): [{ item, prices }]. */
  async search(limit: unknown, offset: unknown, keyword: unknown, userId: unknown, storeId: unknown): Promise<Row[]> {
    const qb = this.db
      .table('store_product sp')
      .leftJoin('product_nutrition as pn', 'pn.id', 'sp.product_id')
      .joinRaw(LATEST_IMAGE('pn.id'))
      .distinct(this.db.raw("pn.*, sp.stock_availability, IFNULL(pi.image_path,'') as productImage"));
    if (!empty(storeId)) qb.where('sp.store_id', storeId as string);
    if (!empty(keyword)) likeBoth(qb, 'pn.product_name', keyword, 'after');
    qb.groupBy('sp.id');
    limitIfSet(qb, limit, offset);
    const { rows } = await this.countThenGet(qb);
    const out: Row[] = [];
    for (const item of rows) out.push({ item, prices: await this.storePrices(item.id, userId, 'NO', storeId) });
    return out;
  }

  /** All products with this store's on/off state and price count (storeProducts / newStoreProducts). */
  private storeCatalogQuery(subCategoryId: unknown, storeId: unknown): Knex.QueryBuilder {
    const qb = this.db
      .table('product_nutrition cc')
      .select(
        this.db.raw(
          "cc.*, IFNULL(c.id,'NO') as storeProductId, IFNULL(c.status,'NO') as storeProductStatus, IFNULL(pi.image_path,'') as productImage, COUNT(pp.id) as pricesCount",
        ),
      )
      .joinRaw('LEFT JOIN store_product c ON c.product_id = cc.id AND c.store_id = ?', [String(storeId ?? '')])
      .joinRaw(LATEST_IMAGE('cc.id'))
      .joinRaw('LEFT JOIN product_price pp ON pp.product_id = c.product_id AND pp.store_id = ?', [String(storeId ?? '')]);
    if (!empty(subCategoryId)) qb.where('cc.subcategory_id', subCategoryId as string);
    return qb.groupBy('cc.id');
  }

  /** ProductModel::storeProducts() (the PHP accepted limit/offset but never applied them). */
  async storeCatalog(subCategoryId: unknown, storeId: unknown): Promise<Row[]> {
    return (await this.countThenGet(this.storeCatalogQuery(subCategoryId, storeId))).rows;
  }

  async storeCatalogPage(subCategoryId: unknown, storeId: unknown, limit: unknown, offset: unknown) {
    const qb = this.storeCatalogQuery(subCategoryId, storeId);
    limitIfSet(qb, limit, offset);
    const { total, rows } = await this.countThenGet(qb);
    return { total, result: rows };
  }

  private enabledQuery(subCategoryId: unknown, storeId: unknown): Knex.QueryBuilder {
    const qb = this.db
      .table('store_product cc')
      .select(
        this.db.raw(
          "c.*, IFNULL(cc.id,'NO') as storeProductId, IFNULL(cc.status,'NO') as storeProductStatus, IFNULL(pi.image_path,'') as productImage, COUNT(pp.id) as pricesCount",
        ),
      )
      .leftJoin('product_nutrition as c', 'c.id', 'cc.product_id')
      .joinRaw(LATEST_IMAGE('cc.product_id'))
      .leftJoin('product_price as pp', 'pp.product_id', 'cc.product_id');
    if (!empty(subCategoryId)) qb.where('c.subcategory_id', subCategoryId as string);
    if (!empty(storeId)) qb.where('cc.store_id', storeId as string);
    return qb.groupBy('cc.id');
  }

  /** ProductModel::storeEnabledProducts() */
  async storeEnabled(subCategoryId: unknown, storeId: unknown): Promise<Row[]> {
    return (await this.countThenGet(this.enabledQuery(subCategoryId, storeId))).rows;
  }

  async storeEnabledPage(subCategoryId: unknown, storeId: unknown, limit: unknown, offset: unknown) {
    const qb = this.enabledQuery(subCategoryId, storeId);
    limitIfSet(qb, limit, offset);
    const { total, rows } = await this.countThenGet(qb);
    return { total, result: rows };
  }

  private priceListQuery(subCategoryId: unknown, storeId: unknown, keyword?: unknown): Knex.QueryBuilder {
    const qb = this.db
      .table('product_price pp')
      .select(this.db.raw('pp.*, c.product_name, sc.name as scName, pi.image_path, cc.avg_rating'))
      .leftJoin('product_nutrition as c', 'c.id', 'pp.product_id')
      .joinRaw(LATEST_IMAGE('c.id'))
      .leftJoin('store_product as cc', 'cc.product_id', 'pp.product_id')
      .leftJoin('sub_category as sc', 'sc.id', 'c.subcategory_id');
    if (!empty(subCategoryId)) qb.where('c.subcategory_id', subCategoryId as string);
    if (!empty(storeId)) qb.where('pp.store_id', storeId as string);
    if (!empty(keyword)) likeBoth(qb, 'c.product_name', keyword, 'after');
    return qb.groupBy('pp.id').orderBy('c.id');
  }

  /** ProductModel::storeProductList(): the store's prices with product details. */
  async storePriceList(subCategoryId: unknown, storeId: unknown): Promise<Row[]> {
    return (await this.countThenGet(this.priceListQuery(subCategoryId, storeId))).rows;
  }

  async storePriceListPage(subCategoryId: unknown, storeId: unknown, limit: unknown, offset: unknown, keyword?: unknown) {
    const qb = this.priceListQuery(subCategoryId, storeId, keyword);
    limitIfSet(qb, limit, offset);
    const { total, rows } = await this.countThenGet(qb);
    return { total, result: rows };
  }

  /** ProductModel::getSearchStoreList(): stores near the user selling a product matching the keyword. */
  async searchStores(keyword: unknown, latitude: unknown, longitude: unknown): Promise<Row[]> {
    const qb = this.db
      .table('store_product p')
      .leftJoin('store as s', 's.id', 'p.store_id')
      .leftJoin('product_nutrition as pn', 'pn.id', 'p.product_id')
      .joinRaw(LATEST_IMAGE('pn.id'))
      .distinct(
        this.db.raw(
          `p.id as productId, pn.product_name as productName, IFNULL(pi.image_path,'') as productImage, s.*, ${distanceSql('s.latitude', 's.longitude')} as distance`,
          distanceBindings(latitude, longitude),
        ),
      )
      .where('s.status', 'YES');
    likeBoth(qb, 'pn.product_name', likeMatch(keyword), 'after');
    qb.groupBy('p.id').havingRaw('s.radius >= distance').orderBy('distance', 'asc');
    return (await this.countThenGet(qb)).rows;
  }

  /** ProductModel::productStoresByTags() */
  async storesByTag(tagId: unknown, latitude: unknown, longitude: unknown): Promise<Row[]> {
    if (empty(tagId)) return [];
    const qb = this.db
      .table('store_product p')
      .leftJoin('store as s', 's.id', 'p.store_id')
      .leftJoin('product_nutrition as pn', 'pn.id', 'p.product_id')
      .joinRaw(LATEST_IMAGE('pn.id'))
      .leftJoin('product_tag as pt', 'pt.product_id', 'p.product_id')
      .distinct(
        this.db.raw(
          `p.id as productId, pn.product_name as productName, IFNULL(pi.image_path,'') as productImage, s.*, ${distanceSql('s.latitude', 's.longitude')} as distance`,
          distanceBindings(latitude, longitude),
        ),
      )
      .where('s.status', 'YES')
      .where('pt.tag_id', tagId as string)
      .groupBy('p.id')
      .havingRaw('s.radius >= distance')
      .orderBy('distance', 'asc');
    return (await this.countThenGet(qb)).rows;
  }

  /**
   * ProductModel::getStorePrices(): a product's prices, with the user's cart
   * quantity and line total when a user is given.
   */
  async storePrices(productId: unknown, userId: unknown, isOffer: unknown, storeId: unknown): Promise<Row[]> {
    const bindings: unknown[] = [];
    let sql: string;
    if (!empty(userId)) {
      sql = `SELECT p.*, uc.id as cartId, uc.quantity as cartQuantity,
        (CASE WHEN p.offer > 0
          THEN ((p.offer_price * uc.quantity) + (uc.quantity * (p.offer_price * p.c_gst / 100)))
          ELSE ((p.price * uc.quantity) + (uc.quantity * (p.price * p.c_gst / 100)))
        END) as itemTotal
        FROM product_price p
        LEFT JOIN user_cart uc ON uc.price_id = p.id AND uc.user_id = ?
        WHERE p.status = 'YES' AND p.product_id = ?`;
      bindings.push(String(userId), productId ?? null);
    } else {
      sql = 'SELECT p.*, null as cartId, 0 as cartQuantity, 0 as itemTotal FROM product_price p WHERE p.product_id = ?';
      bindings.push(productId ?? null);
    }
    if (isOffer === 'YES') {
      sql += ' AND p.offer > 0 AND p.store_id = ?';
      bindings.push(storeId ?? null);
    } else if (!empty(storeId)) {
      sql += ' AND p.store_id = ?';
      bindings.push(storeId);
    }
    return this.db.query(sql, bindings);
  }

  /** ProductModel::getCount(): number of products (optionally in a category) as a string. */
  async count(categoryId: unknown): Promise<string> {
    const qb = this.db.table('product_nutrition uc');
    if (!empty(categoryId)) qb.where('uc.category_id', categoryId as string);
    const n = await this.db.countAllResults(qb);
    return n ? String(n) : '0';
  }

  private catalogItemsQuery(sectionId: unknown, storeId: unknown, tagIds: unknown, orderColumn: string): Knex.QueryBuilder {
    const qb = this.db
      .table('store_product sp')
      .joinRaw('LEFT JOIN store_category sc ON sc.category_id = sp.category_id AND sc.store_id = ?', [String(storeId ?? '')])
      .leftJoin('product_nutrition as pn', 'pn.id', 'sp.product_id')
      .leftJoin('product_tag as pt', 'pt.product_id', 'sp.product_id')
      .joinRaw(LATEST_IMAGE('pn.id'))
      .distinct(this.db.raw("pn.*, sp.stock_availability, sp.product_availability, IFNULL(pi.image_path,'') as productImage"));
    if (!empty(storeId)) qb.where('sp.store_id', storeId as string);
    if (!empty(sectionId)) qb.where('sp.category_id', sectionId as string);
    if (!empty(tagIds)) qb.whereIn('pt.tag_id', explode(',', tagIds));
    return qb.where('sc.status', 'YES').where('sp.product_availability', 'YES').orderBy(orderColumn, 'asc');
  }

  /** ProductModel::getProductList(): [{ item, prices }] of a store's available products. */
  async storeItems(limit: unknown, offset: unknown, sectionId: unknown, userId: unknown, storeId: unknown, tagIds: unknown): Promise<Row[]> {
    const qb = this.catalogItemsQuery(sectionId, storeId, tagIds, 'sp.id');
    limitIfSet(qb, limit, offset);
    const { rows } = await this.countThenGet(qb);
    const out: Row[] = [];
    for (const item of rows) out.push({ item, prices: await this.storePrices(item.id, userId, 'NO', storeId) });
    return out;
  }

  /** ProductModel::getNewProductList(): { total, result: [{ item, prices }] }. */
  async storeItemsPage(limit: unknown, offset: unknown, sectionId: unknown, userId: unknown, storeId: unknown, tagIds: unknown) {
    const qb = this.catalogItemsQuery(sectionId, storeId, tagIds, 'sp.product_availability');
    limitIfSet(qb, limit, offset);
    const { total, rows } = await this.countThenGet(qb);
    const result: Row[] = [];
    for (const item of rows) result.push({ item, prices: await this.storePrices(item.id, userId, 'NO', storeId) });
    return { total, result };
  }

  /** ProductModel::getProductInfo() */
  async info(productId: unknown): Promise<Row[]> {
    const qb = this.db.table('product_nutrition p').select('p.*');
    if (!empty(productId)) qb.where('p.id', productId as string);
    return (await this.countThenGet(qb)).rows;
  }

  /** ProductImageModel::getList() */
  imagesOf(productId: unknown): Promise<Row[]> {
    const qb = this.db.table('product_image p').distinct('p.*');
    if (!empty(productId)) qb.where('p.product_id', productId as string);
    return qb.orderBy('p.id', 'asc');
  }

  /** PriceModel::getList() */
  priceList(productId: unknown, storeId: unknown): Promise<Row[]> {
    const qb = this.db.table('product_price cc').select('cc.*');
    if (!empty(productId)) qb.where('cc.product_id', productId as string);
    if (!empty(storeId)) qb.where('cc.store_id', storeId as string);
    return qb;
  }

  /** Copies store 62's prices of a product to a store that just started selling it. */
  async copyTemplatePrices(storeId: unknown, productId: unknown): Promise<void> {
    const prices = await this.priceList(productId, 62);
    for (const price of prices) {
      await this.prices.insert({ ...price, store_id: storeId });
    }
  }

  /** Refreshes the store's max offer and min/max price after a price change. */
  async refreshStorePriceRange(storeId: unknown): Promise<void> {
    await this.models.rawWrite(
      `UPDATE store SET max_offer = ( SELECT MAX(offer) FROM product_price WHERE store_id = ?),
        min_price = ( SELECT MIN(price) FROM product_price WHERE store_id = ?),
        max_price = ( SELECT MAX(price) FROM product_price WHERE store_id = ?) WHERE id = ?`,
      [storeId, storeId, storeId, storeId],
    );
  }

  /** Turns every product of a store on or off. */
  async setStoreProductsStatus(storeId: unknown, status: unknown): Promise<void> {
    await this.models.rawWrite('UPDATE store_product SET status = ?, product_availability = ? WHERE store_id = ?', [status ?? '', status ?? '', storeId ?? null]);
  }

  /** Replaces a product's tags with the comma-separated tag ids. */
  async replaceTags(productId: unknown, tagIds: unknown): Promise<void> {
    await this.productTags.deleteWhere((qb) => qb.where('product_id', (productId ?? null) as string));
    for (const tagId of explode(',', tagIds)) {
      await this.productTags.insert({ tag_id: tagId, product_id: productId });
    }
  }
}
