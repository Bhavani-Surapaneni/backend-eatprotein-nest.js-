import { Controller, Injectable } from '@nestjs/common';
import { saveRecord } from '../../common/database/crud';
import { Db, legacyPaginateLoose, Row } from '../../common/database/db.service';
import { distanceBindings, distanceSql } from '../../common/database/geo';
import { BannerModel, SectionModel } from '../../common/database/models';
import { Models } from '../../common/database/models.service';
import { UploadStorage } from '../../common/files/upload-storage.service';
import { requireJsonBody, requireMethod } from '../../common/http/legacy';
import { LegacyRequest } from '../../common/http/legacy-request';
import { Legacy, LegacyRoute } from '../../common/http/legacy-route.decorator';
import { Http, Msg } from '../../common/http/messages';
import { R } from '../../common/http/reply';
import { empty } from '../../common/php/php';
import { listReply } from './sub-category.controller';

@Injectable()
export class BannerService {
  constructor(private readonly models: Models, private readonly db: Db) {}

  get model() {
    return this.models.of(BannerModel);
  }

  /** BannerModel::getBannerList() (admin list). */
  list(limit: unknown, offset: unknown, status: unknown, type: unknown, option: unknown): Promise<Row[]> {
    const qb = this.db.table('banner b');
    let select = 'b.*';
    if (!empty(status)) qb.where('b.status', status as string);
    if (!empty(option)) qb.where('b.option_key', option as string);
    if (!empty(type)) {
      qb.where('b.type', type as string);
      if (type === 'HOME') {
        qb.leftJoin('tag as t', 't.id', 'b.option_value');
        select += ',t.name as tagName';
      } else if (type === 'CATEGORY') {
        qb.leftJoin('store as s', 's.id', 'b.option_value');
        select += ',s.id as storeId,s.delivery_time,s.name as storeName,s.image_path as storeImagePath';
      }
    }
    qb.select(this.db.raw(select));
    return legacyPaginateLoose(qb, limit, offset);
  }

  /**
   * BannerModel::getAppBannerList(): active banners for the app.
   * CATEGORY: store banners within each banner's radius of the user.
   * HOME: home banners, then LOCATION banners within radius.
   * Any other type: nothing (the PHP returned an empty list).
   */
  async appList(limit: unknown, offset: unknown, type: unknown, option: unknown, latitude: unknown, longitude: unknown): Promise<Row[]> {
    if (type !== 'CATEGORY' && type !== 'HOME') return [];
    const qb = this.db.table('banner b').where('b.status', 'ACTIVE');
    if (!empty(option)) qb.where('b.option_key', option as string);
    qb.where('b.type', type);
    if (type === 'HOME') {
      qb.leftJoin('tag as t', 't.id', 'b.option_value').select(this.db.raw('b.*,t.name as tagName'));
    } else {
      qb.leftJoin('store as s', 's.id', 'b.option_value')
        .select(
          this.db.raw(
            `b.*,s.id as storeId,s.delivery_time,s.name as storeName,s.image_path as storeImagePath,${distanceSql('b.latitude', 'b.longitude')} as distance`,
            distanceBindings(latitude, longitude),
          ),
        )
        .havingRaw('b.radius >= distance');
    }
    legacyPaginateLoose(qb, limit, offset);
    const rows: Row[] = await qb;
    if (type === 'CATEGORY') return rows;
    return [...rows, ...(await this.locationBanners(latitude, longitude))];
  }

  /** BannerModel::getLocationBannerList() */
  locationBanners(latitude: unknown, longitude: unknown): Promise<Row[]> {
    return this.db
      .table('banner b')
      .select(this.db.raw(`b.*,${distanceSql('b.latitude', 'b.longitude')} as distance`, distanceBindings(latitude, longitude)))
      .where('b.status', 'ACTIVE')
      .where('b.type', 'LOCATION')
      .havingRaw('b.radius >= distance');
  }
}

/** Controllers/Banner.php */
@Controller('Banner')
export class BannerController {
  constructor(private readonly service: BannerService, private readonly storage: UploadStorage) {}

  @LegacyRoute('update')
  async update(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req);
    const data: Row = {};
    for (const key of ['name', 'description', 'web_url', 'type', 'status']) {
      if (!empty(input[key])) data[key] = input[key];
    }
    data.id = await saveRecord(this.service.model, input.id, data);
    return R.saved(data);
  }

  /** Multipart: file + id/name/type/option/optionValue/latitude/longitude/radius. Creates the banner when id is empty. */
  @LegacyRoute('createBanner')
  async createBanner(@Legacy() req: LegacyRequest) {
    let id = req.getVar('id');
    const file = req.getFile('file');
    if (!file) throw new Error('Banner/createBanner: no file uploaded');
    const stored = await this.storage.store(file, 'images/banner/', `${id ?? ''}.jpg`);
    const data: Row = { image_path: this.storage.publicPath(stored) };
    if (empty(id)) id = await this.service.model.insert(data);
    data.name = req.getVar('name');
    data.type = req.getVar('type');
    data.option_key = req.getVar('option');
    data.option_value = req.getVar('optionValue');
    data.latitude = req.getVar('latitude') ?? 0;
    data.longitude = req.getVar('longitude') ?? 0;
    data.radius = req.getVar('radius') ?? 0;
    return R.saved(await this.service.model.update(id, data));
  }

  @LegacyRoute('list')
  async list(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(
      await this.service.list(req.getVar('limit'), req.getVar('offset'), req.getVar('status'), req.getVar('type'), req.getVar('option')),
    );
  }

  @LegacyRoute('appBanners')
  async appBanners(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const list = await this.service.appList(
      req.getVar('limit'),
      req.getVar('offset'),
      req.getVar('type'),
      req.getVar('option'),
      req.getVar('latitude') ?? 0,
      req.getVar('longitude') ?? 0,
    );
    return listReply(list);
  }

  @LegacyRoute('delete')
  async delete(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'delete');
    const id = req.getVar('id');
    if (empty(id)) return R.fieldsRequired();
    const record = await this.service.model.find(id, { withDeleted: true });
    if (empty(record)) return R.result(true, null, Msg.NO_RECORDS, Http.NO_CONTENT);
    await this.service.model.delete(id);
    return R.deleted();
  }

  @LegacyRoute('imageUpload')
  async imageUpload(@Legacy() req: LegacyRequest) {
    let id = req.getVar('id');
    const file = req.getFile('file');
    if (!file) throw new Error('Banner/imageUpload: no file uploaded');
    const stored = await this.storage.store(file, 'images/banner/', `${id ?? ''}.jpg`);
    const data: Row = { image_path: this.storage.publicPath(stored) };
    if (empty(id)) id = await this.service.model.insert(data);
    data.name = req.getVar('name');
    return R.saved(await this.service.model.update(id, data));
  }
}

@Injectable()
export class SectionService {
  constructor(private readonly models: Models, private readonly db: Db) {}

  get model() {
    return this.models.of(SectionModel);
  }

  /** SectionModel::getServiceList(): sections with their active categories. */
  async list(limit: unknown, offset: unknown, status: unknown, storeId: unknown): Promise<Row[]> {
    const qb = this.db.table('section ps').select('ps.*');
    if (!empty(status)) qb.where('ps.status', status as string);
    if (!empty(storeId)) qb.where('ps.store_id', storeId as string);
    qb.orderBy('ps.sort_order', 'asc');
    legacyPaginateLoose(qb, limit, offset);
    const sections: Row[] = await qb;
    const out: Row[] = [];
    for (const s of sections) {
      const categories = await this.db
        .table('category cc')
        .select('cc.id', 'cc.name', 'cc.image_path')
        .where('cc.status', 'YES')
        .where('cc.section_id', s.id);
      out.push({
        id: s.id,
        name: s.name,
        image_path: s.image_path,
        icon_path: s.icon_path,
        status: s.status,
        sub_categories: s.sub_categories,
        categories,
      });
    }
    return out;
  }

  activeList(limit: unknown, offset: unknown, storeId: unknown): Promise<Row[]> {
    const qb = this.db.table('section ps').select('ps.*');
    if (!empty(storeId)) qb.where('ps.store_id', storeId as string);
    qb.where('ps.status', 'YES').orderBy('ps.sort_order', 'asc');
    return legacyPaginateLoose(qb, limit, offset);
  }
}

/** Controllers/Section.php */
@Controller('Section')
export class SectionController {
  constructor(private readonly service: SectionService, private readonly storage: UploadStorage) {}

  @LegacyRoute('update')
  async update(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req);
    const data: Row = {};
    if (!empty(input.name)) data.name = input.name;
    if (!empty(input.sort_order)) data.sort_order = input.sort_order;
    if (!empty(input.sub_categories)) data.sub_categories = input.sub_categories;
    if (!empty(input.storeId)) data.store_id = input.storeId;
    if (!empty(input.status)) data.status = input.status;
    data.id = await saveRecord(this.service.model, input.id, data);
    return R.saved(data);
  }

  @LegacyRoute('updateOrder')
  async updateOrder(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req);
    await this.service.model.updateBatch(Array.isArray(input) ? input : Object.values(input), 'id');
    return R.saved(input);
  }

  @LegacyRoute('list')
  async list(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(await this.service.list(req.getVar('limit'), req.getVar('offset'), req.getVar('status'), req.getVar('storeId')));
  }

  @LegacyRoute('activeList')
  async activeList(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(await this.service.activeList(req.getVar('limit'), req.getVar('offset'), req.getVar('storeId')));
  }

  @LegacyRoute('delete')
  async delete(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'delete');
    const id = req.getVar('id');
    if (empty(id)) return R.fieldsRequired();
    const record = await this.service.model.find(id, { withDeleted: true });
    if (empty(record)) return R.result(true, null, Msg.NO_RECORDS, Http.NO_CONTENT);
    await this.service.model.update(id, { status: 'DISABLED' });
    await this.service.model.delete(id);
    return R.deleted();
  }

  @LegacyRoute('imageUpload')
  async imageUpload(@Legacy() req: LegacyRequest) {
    const id = req.getVar('id');
    const file = req.getFile('file');
    if (!file) throw new Error('Section/imageUpload: no file uploaded');
    const stored = await this.storage.store(file, 'images/section/', `${id ?? ''}.jpg`);
    return R.saved(await this.service.model.update(id, { image_path: this.storage.publicPath(stored) }));
  }
}
