import { Injectable } from '@nestjs/common';
import type { Knex } from 'knex';
import { Db, legacyPaginate, legacyPaginateLoose, likeBoth, likeMatch, Row } from '../../common/database/db.service';
import { distanceBindings, distanceSql } from '../../common/database/geo';
import { StoreModel, StoreSectionCatModel, UserModel } from '../../common/database/models';
import { Models } from '../../common/database/models.service';
import { mktime, phpDate } from '../../common/php/date';
import { empty, explode, isset } from '../../common/php/php';

/** `if (!empty($limit) && !is_null($offset)) $builder->limit($limit, $offset);` (the "new" list endpoints). */
function paginateNew(qb: Knex.QueryBuilder, limit: unknown, offset: unknown): void {
  if (!empty(limit) && offset !== null && offset !== undefined) {
    qb.limit(parseInt(String(limit), 10) || 0);
    if (!empty(offset)) qb.offset(parseInt(String(offset), 10) || 0);
  }
}

/** Store data access (Models/StoreModel.php). */
@Injectable()
export class StoreService {
  constructor(private readonly models: Models, private readonly db: Db) {}

  get model() {
    return this.models.of(StoreModel);
  }

  get users() {
    return this.models.of(UserModel);
  }

  get sectionCats() {
    return this.models.of(StoreSectionCatModel);
  }


  private adminList(qb: Knex.QueryBuilder, frId: unknown, catId: unknown, cityName: unknown, areaName: unknown): void {
    qb.leftJoin('category as c', 'c.id', 'cc.section_id')
      .leftJoin('user as u', 'u.id', 'cc.franchise_id')
      .select(this.db.raw('cc.*,c.name as categoryName,u.name as frName'));
    if (!empty(frId)) qb.where('cc.franchise_id', frId as string);
    if (!empty(catId)) qb.where('cc.section_id', catId as string);
    if (!empty(cityName)) qb.where('cc.city', cityName as string);
    if (!empty(areaName)) qb.where('cc.location_name', areaName as string);
  }

  /** StoreModel::getList() (includes soft-deleted stores: plain query builder). */
  list(limit: unknown, offset: unknown, frId: unknown, catId: unknown, cityName: unknown, areaName: unknown): Promise<Row[]> {
    const qb = this.db.table('store cc');
    this.adminList(qb, frId, catId, cityName, areaName);
    return legacyPaginate(qb, limit, offset);
  }

  /** StoreModel::newGetList(): { total, result }. */
  async newList(limit: unknown, offset: unknown, frId: unknown, catId: unknown, cityName: unknown, areaName: unknown) {
    const qb = this.db.table('store cc');
    this.adminList(qb, frId, catId, cityName, areaName);
    paginateNew(qb, limit, offset);
    const total = await this.db.countAllResults(qb);
    const result = total > 0 ? await qb : [];
    return { total, result };
  }

  cityList(): Promise<Row[]> {
    return this.db.table('store cc').distinct(this.db.raw('cc.location_name as city'));
  }

  storeLocations(foId: unknown): Promise<Row[]> {
    const qb = this.db.table('store cc').distinct(this.db.raw('cc.location_name,cc.city,cc.latitude,cc.longitude'));
    if (!empty(foId)) qb.where('cc.franchise_id', foId as string);
    return qb.groupBy('cc.location_name').orderBy('cc.city', 'asc');
  }

  availableLocations(): Promise<Row[]> {
    return this.db.table('store cc').distinct('cc.city').groupBy('cc.city').orderBy('cc.city', 'asc');
  }

  /** StoreModel::getNearbyStore(): the first active store whose radius covers the point, or null. */
  async nearbyStore(latitude: unknown, longitude: unknown): Promise<Row | null> {
    const rows: Row[] = await this.db
      .table('store s')
      .select(
        this.db.raw(
          `s.*,${distanceSql('s.latitude', 's.longitude')} distance,'' as productName, '' as offerMax,'' as productImage`,
          distanceBindings(latitude, longitude),
        ),
      )
      .where('status', 'YES')
      .havingRaw('s.radius >= distance');
    return rows[0] ?? null;
  }

  private nearbyBase(latitude: unknown, longitude: unknown, tags: unknown, foId: unknown, categoryId: unknown, sectionId: unknown): Knex.QueryBuilder {
    const qb = this.db
      .table('store s')
      .leftJoin('user as u', 'u.id', 's.franchise_id')
      .leftJoin('category as c', 'c.id', 's.section_id')
      .leftJoin('store_tag as st', 'st.store_id', 's.id')
      .select(
        this.db.raw(
          `s.*,${distanceSql('s.latitude', 's.longitude')} as distance,'' as productName, '' as offerMax,'' as productImage,c.name as categoryName,u.name as frName`,
          distanceBindings(latitude, longitude),
        ),
      );
    if (!empty(tags)) qb.whereIn('st.tag_id', explode(',', tags));
    if (!empty(foId)) qb.where('s.franchise_id', foId as string);
    qb.where('s.status', 'YES');
    if (empty(categoryId) && !empty(sectionId)) qb.where('s.section_id', sectionId as string);
    return qb;
  }

  /** StoreModel::getNearbyStores() */
  nearbyStores(latitude: unknown, longitude: unknown, limit: unknown, offset: unknown, categoryId: unknown, sectionId: unknown, tags: unknown, foId: unknown): Promise<Row[]> {
    const qb = this.nearbyBase(latitude, longitude, tags, foId, categoryId, sectionId)
      .havingRaw('s.radius >= distance')
      .orderBy('serving_status', 'asc')
      .orderBy('distance', 'asc')
      .orderBy('avg_rating', 'desc');
    return legacyPaginateLoose(qb, limit, offset);
  }

  /** StoreModel::getNewNearbyStores(): { total, result }, one row per store. */
  async newNearbyStores(latitude: unknown, longitude: unknown, limit: unknown, offset: unknown, categoryId: unknown, sectionId: unknown, tags: unknown, foId: unknown) {
    const qb = this.nearbyBase(latitude, longitude, tags, foId, categoryId, sectionId)
      .groupBy('s.id')
      .havingRaw('s.radius >= distance')
      .orderBy('serving_status', 'asc')
      .orderBy('distance', 'asc')
      .orderBy('avg_rating', 'desc');
    const total = await this.db.countAllResults(qb);
    paginateNew(qb, limit, offset);
    return { total, result: await qb };
  }

  storesByEmployee(empId: unknown): Promise<Row[]> {
    const qb = this.db.table('store s').select('s.*');
    if (!empty(empId)) qb.where('s.created_by', empId as string);
    return qb;
  }

  /** StoreModel::servingStatus(): { status } of the store ('NO' when not found). */
  async servingStatus(storeId: unknown): Promise<Row | Row[]> {
    const qb = this.db.table('store s').select('s.*');
    if (!empty(storeId)) qb.where('s.id', storeId as string);
    const rows: Row[] = await qb;
    if (!(await this.tableHasRows('store'))) return [];
    return rows.length ? { status: rows[0].serving_status } : { status: 'NO' };
  }

  /** StoreModel::getStoreIds(): store ids enabled for a store category. */
  async storeIdsForCategory(categoryId: unknown): Promise<string[]> {
    const qb = this.db.table('section_store_id').select('store_id');
    if (!empty(categoryId)) qb.where('store_category_id', categoryId as string);
    const rows: Row[] = await qb.where('status', 'YES');
    return rows.map((r) => r.store_id);
  }

  /** StoreModel::getSearchStores() */
  searchStores(latitude: unknown, longitude: unknown, limit: unknown, offset: unknown, keyword: unknown): Promise<Row[]> {
    const qb = this.db
      .table('store s')
      .distinct(
        this.db.raw(
          `s.*,${distanceSql('s.latitude', 's.longitude')} as distance,'' as productName, '' as offerMax,'' as productImage`,
          distanceBindings(latitude, longitude),
        ),
      )
      .where('s.status', 'YES');
    likeBoth(qb, 's.name', likeMatch(keyword));
    qb.havingRaw('s.radius >= distance').orderBy('distance', 'asc');
    return legacyPaginateLoose(qb, limit, offset);
  }

  /** StoreModel::getAdminSearchStores() */
  adminSearch(keyword: unknown): Promise<Row[]> {
    const qb = this.db.table('store s').distinct('s.*');
    likeBoth(qb, 's.name', likeMatch(keyword));
    return qb.groupBy('s.id');
  }

  /** StoreModel::getnewAdminSearchStores(): { total, result }. */
  async newAdminSearch(keyword: unknown, limit: unknown, offset: unknown) {
    const qb = this.db.table('store s').distinct('s.*');
    likeBoth(qb, 's.name', likeMatch(keyword));
    qb.groupBy('s.id');
    paginateNew(qb, limit, offset);
    const total = await this.db.countAllResults(qb);
    return { total, result: total > 0 ? await qb : [] };
  }

  /** StoreModel::timeSlots(): fixed one-hour slots, 7 AM–noon and 3:30–8 PM, two hours apart. */
  timeSlots(): Row[] {
    const slots: Row[] = [];
    const add = (startH: number, startM: number, endH: number, endM: number) => {
      let start = mktime(startH, startM, 0, 5, 12, 2018);
      const end = mktime(endH, endM, 0, 5, 12, 2018);
      while (start <= end) {
        slots.push({ startTime: phpDate('g:i A', start), endTime: phpDate('g:i A', start + 3600) });
        start += 7200;
      }
    };
    add(7, 0, 12, 0);
    add(15, 30, 20, 0);
    return slots;
  }

  /** StoreModel::getWishList(): the user's wish-listed stores (all stores when no user). */
  async wishList(limit: unknown, offset: unknown, userId: unknown): Promise<Row[]> {
    const qb = this.db.table('store p');
    let select = 'p.*';
    if (!empty(userId)) {
      select += ', w.id as wishListId';
      qb.joinRaw('LEFT JOIN store_wishlist w ON w.store_id = p.id AND w.user_id = ?', [String(userId)]);
      const ids: Row[] = await this.db.table('store_wishlist uc').select('uc.store_id').where('uc.user_id', userId as string);
      if (!ids.length) return [];
      qb.whereIn('p.id', ids.map((r) => r.store_id));
    }
    qb.distinct(this.db.raw(select));
    return legacyPaginateLoose(qb, limit, offset);
  }

  /** StoreModel::getRecentList(): every store (the PHP ignored the user). */
  recentList(limit: unknown, offset: unknown): Promise<Row[]> {
    const qb = this.db.table('store p').distinct(this.db.raw("p.*, '' as distance"));
    return legacyPaginateLoose(qb, limit, offset);
  }

  /** StoreModel::getNearbyTopRated(): up to 15 serving stores with offers, best rated first. */
  topRated(latitude: unknown, longitude: unknown): Promise<Row[]> {
    return this.db
      .table('store s')
      .select(
        this.db.raw(
          `s.*,${distanceSql('s.latitude', 's.longitude')} as distance,'' as productName, '' as offerMax,'' as productImage`,
          distanceBindings(latitude, longitude),
        ),
      )
      .where('s.status', 'YES')
      .whereRaw('s.max_offer > 0')
      .where('s.serving_status', 'YES')
      .havingRaw('s.radius >= distance')
      .orderBy('s.avg_rating', 'desc')
      .limit(15);
  }

  /** StoreModel::spTags(): up to 15 tags of the store's products. */
  productTags(storeId: unknown): Promise<Row[]> {
    const qb = this.db
      .table('store_product sp')
      .leftJoin('product_tag as pt', 'pt.product_id', 'sp.product_id')
      .leftJoin('tag as t', 't.id', 'pt.tag_id')
      .select('t.id', 't.name');
    if (!empty(storeId)) qb.where('sp.store_id', storeId as string);
    return qb.whereNotNull('t.name').groupBy('t.name').limit(15);
  }

  /** StoreModel::getStoreSettlements(): per store and pay mode, for one day. */
  settlements(date: unknown): Promise<Row[]> {
    const qb = this.db
      .table('store_order so')
      .select(
        this.db.raw(
          'count(so.id) as order_count,so.store_id as store_id,s.name as store_name,s.location_name as store_location,format(SUM(so.tax),2) as total_tax,SUM(so.total_price) as total_order,so.dated as order_date,op.pay_mode',
        ),
      )
      .join('store as s', 'so.store_id', 's.id')
      .join('order_payment as op', 'so.id', 'op.order_id');
    if (!empty(date)) qb.where('so.dated', date as string);
    return qb.groupByRaw('so.store_id,op.pay_mode');
  }

  /** StoreModel::getStoresByMarketingExe(): { total, result }. */
  async byMarketingExecutive(limit: unknown, offset: unknown, executiveId: unknown) {
    const qb = this.db
      .table('store cc')
      .join('user as u', 'u.id', 'cc.created_by')
      .join('category as c', 'c.id', 'cc.section_id')
      .select(this.db.raw('cc.*,c.name as categoryName,u.name as executive_name'));
    if (!empty(executiveId)) qb.where('cc.created_by', executiveId as string);
    paginateNew(qb, limit, offset);
    const total = await this.db.countAllResults(qb);
    return { total, result: total > 0 ? await qb : [] };
  }

  /** StoreModel::getStoreAmount(): processed store payments (optionally for one day). */
  async storeAmount(storeId: unknown, date: unknown = ''): Promise<string | null> {
    const qb = this.db.table('payment_fo fo').select(this.db.raw('ROUND(SUM(fo.store_payment)) as total_store_amount'));
    if (!empty(storeId)) qb.where('fo.store_id', storeId as string);
    if (!empty(date)) qb.where('fo.dated', date as string);
    const rows: Row[] = await qb.where('fo.status', 'ORDER_PROCESSED');
    return rows[0]?.total_store_amount ?? null;
  }

  private async tableHasRows(table: string): Promise<boolean> {
    const rows = await this.db.table(table).select(this.db.raw('1')).limit(1);
    return rows.length > 0;
  }
}

/** Default for a missing JSON field in `isset($input['x']) ? $input['x'] : $default`. */
export function inputOr(input: Row, key: string, fallback: unknown): unknown {
  return isset(input[key]) ? input[key] : fallback;
}
