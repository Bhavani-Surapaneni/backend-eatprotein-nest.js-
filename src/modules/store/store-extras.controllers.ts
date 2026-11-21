import { Controller } from '@nestjs/common';
import { saveRecord } from '../../common/database/crud';
import { Db, legacyPaginate, legacyPaginateLoose, Row } from '../../common/database/db.service';
import { StoreBannerModel, StoreCategoryModel, StoreRatingModel, StoreRecentModel, StoreSectionModel } from '../../common/database/models';
import { Models } from '../../common/database/models.service';
import { UploadStorage } from '../../common/files/upload-storage.service';
import { requireJsonBody, requireMethod } from '../../common/http/legacy';
import { LegacyRequest } from '../../common/http/legacy-request';
import { Legacy, LegacyRoute } from '../../common/http/legacy-route.decorator';
import { Http, Msg } from '../../common/http/messages';
import { R } from '../../common/http/reply';
import { empty } from '../../common/php/php';
import { listReply } from '../catalog/sub-category.controller';

/** The legacy delete: find (with deleted) → optional status update → delete; 204 when missing. */
async function legacyDelete(req: LegacyRequest, method: 'get' | 'delete', model: ReturnType<Models['of']>, disable?: Row) {
  requireMethod(req, method);
  const id = req.getVar('id');
  if (empty(id)) return R.fieldsRequired();
  const record = await model.find(id, { withDeleted: true });
  if (empty(record)) return R.result(true, null, Msg.NO_RECORDS, Http.NO_CONTENT);
  if (disable) await model.update(id, disable);
  await model.delete(id);
  return R.deleted();
}

/** Controllers/StoreBanner.php */
@Controller('StoreBanner')
export class StoreBannerController {
  constructor(private readonly models: Models, private readonly db: Db, private readonly storage: UploadStorage) {}

  private get model() {
    return this.models.of(StoreBannerModel);
  }

  @LegacyRoute('update')
  async update(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req);
    const data: Row = {};
    for (const key of ['name', 'description', 'web_url', 'type', 'status']) {
      if (!empty(input[key])) data[key] = input[key];
    }
    if (!empty(input.storeId)) data.store_id = input.storeId;
    data.id = await saveRecord(this.model, input.id, data);
    return R.saved(data);
  }

  @LegacyRoute('list')
  async list(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const qb = this.db.table('banner_store b').select('b.*');
    const storeId = req.getVar('storeId');
    const status = req.getVar('status');
    if (!empty(storeId)) qb.where('b.store_id', storeId);
    if (!empty(status)) qb.where('b.status', status);
    return listReply(await legacyPaginateLoose(qb, req.getVar('limit'), req.getVar('offset')));
  }

  @LegacyRoute('delete')
  delete(@Legacy() req: LegacyRequest) {
    return legacyDelete(req, 'delete', this.model, { status: 'DISABLED' });
  }

  @LegacyRoute('imageUpload')
  async imageUpload(@Legacy() req: LegacyRequest) {
    let id = req.getVar('id');
    const name = req.getVar('name');
    const storeId = req.getVar('storeId');
    const file = req.getFile('file');
    if (!file) throw new Error('StoreBanner/imageUpload: no file uploaded');
    const stored = await this.storage.store(file, 'images/storeBanner/', `${id ?? ''}.jpg`);
    const data: Row = { image_path: this.storage.publicPath(stored) };
    if (empty(id)) id = await this.model.insert(data);
    data.name = name;
    data.store_id = storeId;
    return R.saved(await this.model.update(id, data));
  }
}

/** Controllers/StoreCategory.php */
@Controller('StoreCategory')
export class StoreCategoryController {
  constructor(private readonly models: Models, private readonly db: Db, private readonly storage: UploadStorage) {}

  private get model() {
    return this.models.of(StoreCategoryModel);
  }

  @LegacyRoute('update')
  async update(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req);
    const data: Row = {};
    if (!empty(input.storeId)) data.store_id = input.storeId;
    if (!empty(input.categoryId)) data.category_id = input.categoryId;
    if (!empty(input.status)) data.status = input.status;
    data.id = await saveRecord(this.model, input.id, data);
    return R.saved(data);
  }

  /** StoreCategoryModel::getList() (query builder: includes soft-deleted rows). */
  @LegacyRoute('list')
  async list(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const qb = this.db.table('store_category cc').select('cc.*');
    const sectionId = req.getVar('sectionId');
    if (!empty(sectionId)) qb.where('cc.section_id', sectionId);
    legacyPaginate(qb, req.getVar('limit'), req.getVar('offset'));
    return listReply(await qb.orderBy('cc.sort_order', 'asc'));
  }

  /** The store's enabled sub-categories (first 100 rows: limit 100, offset 0 → no limit, as in PHP). */
  @LegacyRoute('storeCategorylist')
  async storeCategorylist(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const sectionId = req.getVar('sectionId');
    const storeId = req.getVar('storeId');
    const qb = this.db
      .table('store_category cc')
      .select(this.db.raw('cc.*,ssi.name,ssi.image_path,ssi.id as ssiId,ssi.status as sscStatus'))
      .joinRaw('LEFT JOIN sub_category ssi ON ssi.id = cc.category_id AND cc.store_id=?', [String(storeId ?? '')])
      .leftJoin('category as c', 'c.id', 'ssi.category_id');
    if (!empty(sectionId)) qb.where('cc.category_id', sectionId);
    if (!empty(storeId)) qb.where('cc.store_id', storeId);
    qb.where('cc.status', 'YES').orderBy('c.id', 'asc');
    return listReply(await qb);
  }

  @LegacyRoute('delete')
  delete(@Legacy() req: LegacyRequest) {
    return legacyDelete(req, 'delete', this.model, { status: 'DISABLED' });
  }

  @LegacyRoute('imageUpload')
  async imageUpload(@Legacy() req: LegacyRequest) {
    const id = req.getVar('id');
    const file = req.getFile('file');
    if (!file) throw new Error('StoreCategory/imageUpload: no file uploaded');
    const stored = await this.storage.store(file, 'images/category/', `${id ?? ''}.jpg`);
    return R.saved(await this.model.update(id, { image_path: this.storage.publicPath(stored) }));
  }
}

/** Controllers/StoreSection.php */
@Controller('StoreSection')
export class StoreSectionController {
  constructor(private readonly models: Models, private readonly db: Db, private readonly storage: UploadStorage) {}

  private get model() {
    return this.models.of(StoreSectionModel);
  }

  @LegacyRoute('update')
  async update(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req);
    const data: Row = {};
    for (const key of ['name', 'sort_order', 'sub_categories', 'status']) {
      if (!empty(input[key])) data[key] = input[key];
    }
    data.id = await saveRecord(this.model, input.id, data);
    return R.saved(data);
  }

  @LegacyRoute('updateOrder')
  async updateOrder(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req);
    await this.model.updateBatch(Array.isArray(input) ? input : Object.values(input), 'id');
    return R.saved(input);
  }

  /** StoreSectionModel::getServiceList(): sections with their active store categories. */
  @LegacyRoute('list')
  async list(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const qb = this.db.table('store_section ps').select('ps.*');
    const status = req.getVar('status');
    if (!empty(status)) qb.where('ps.status', status);
    qb.orderBy('ps.sort_order', 'asc');
    legacyPaginateLoose(qb, req.getVar('limit'), req.getVar('offset'));
    const sections: Row[] = await qb;
    const data: Row[] = [];
    for (const s of sections) {
      const categories = await this.db
        .table('store_category cc')
        .select('cc.id', 'cc.name', 'cc.image_path', 'cc.section_id')
        .where('cc.status', 'YES')
        .where('cc.section_id', s.id);
      data.push({ id: s.id, name: s.name, image_path: s.image_path, status: s.status, sub_categories: s.sub_categories, categories });
    }
    return listReply(data);
  }

  @LegacyRoute('activeList')
  async activeList(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const qb = this.db.table('store_section ps').select('ps.*').where('ps.status', 'YES').orderBy('ps.sort_order', 'asc');
    return listReply(await legacyPaginateLoose(qb, req.getVar('limit'), req.getVar('offset')));
  }

  @LegacyRoute('delete')
  delete(@Legacy() req: LegacyRequest) {
    return legacyDelete(req, 'delete', this.model, { status: 'DISABLED' });
  }

  @LegacyRoute('imageUpload')
  async imageUpload(@Legacy() req: LegacyRequest) {
    const id = req.getVar('id');
    const file = req.getFile('file');
    if (!file) throw new Error('StoreSection/imageUpload: no file uploaded');
    const stored = await this.storage.store(file, 'images/section/', `${id ?? ''}.png`);
    return R.saved(await this.model.update(id, { image_path: this.storage.publicPath(stored) }));
  }
}

/**
 * Controllers/StoreLike.php. In PHP this controller never worked:
 * StoreLikeModel.php declares `class WishlistModel`, so model('StoreLikeModel')
 * returned null and every call failed with a 500. Kept as a 500 for parity;
 * see the migration notes before enabling it.
 */
@Controller('StoreLike')
export class StoreLikeController {
  @LegacyRoute('update')
  update() {
    throw new Error('StoreLike: the PHP model class did not exist (StoreLikeModel.php declares WishlistModel)');
  }

  /** PHP checked for GET before touching the model, so other verbs got the usual 405. */
  @LegacyRoute('list')
  list(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return this.update();
  }

  @LegacyRoute('delete')
  delete(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    if (empty(req.getVar('id'))) return R.fieldsRequired();
    return this.update();
  }

  @LegacyRoute('deleteStoreLike')
  deleteStoreLike(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    if (empty(req.getVar('productId'))) return R.fieldsRequired();
    return this.update();
  }
}

/** Controllers/StoreRating.php */
@Controller('StoreRating')
export class StoreRatingController {
  constructor(private readonly models: Models) {}

  private get model() {
    return this.models.of(StoreRatingModel);
  }

  @LegacyRoute('update')
  async update(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req);
    const data: Row = {};
    if (!empty(input.storeId)) data.store_id = input.storeId;
    if (!empty(input.userId)) data.user_id = input.userId;
    if (!empty(input.id)) {
      await this.model.update(input.id, data);
      data.id = String(input.id);
    } else {
      data.id = String(await this.model.insert(data));
    }
    return R.saved(data);
  }

  /** StoreRatingModel has no getList(): CodeIgniter 4.1 throws "Call to undefined method", so PHP always answered 500. Kept. */
  @LegacyRoute('list')
  list(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    throw new Error('Call to undefined method StoreRatingModel::getList');
  }

  @LegacyRoute('delete')
  delete(@Legacy() req: LegacyRequest) {
    return legacyDelete(req, 'get', this.model);
  }
}

/** Controllers/StoreRecent.php (recently viewed stores, table user_recent_view). */
@Controller('StoreRecent')
export class StoreRecentController {
  constructor(private readonly models: Models) {}

  private get model() {
    return this.models.of(StoreRecentModel);
  }

  /** Records a view once per user and store (productId is the store id). */
  @LegacyRoute('update')
  async update(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req);
    const data: Row = {};
    if (!empty(input.productId)) data.store_id = input.productId;
    if (!empty(input.userId)) data.user_id = input.userId;
    const existing = await this.model.findAll((qb) => qb.where('user_id', input.userId ?? null).where('store_id', input.productId ?? null), {
      withDeleted: true,
    });
    if (empty(existing)) {
      if (!empty(input.id)) {
        await this.model.update(input.id, data);
        data.id = String(input.id);
      } else {
        data.id = String(await this.model.insert(data));
      }
    }
    return R.saved(data);
  }

  /** StoreRecentModel has no getList(): CodeIgniter 4.1 throws "Call to undefined method", so PHP always answered 500. Kept. */
  @LegacyRoute('list')
  list(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    throw new Error('Call to undefined method StoreRecentModel::getList');
  }

  @LegacyRoute('delete')
  delete(@Legacy() req: LegacyRequest) {
    return legacyDelete(req, 'get', this.model);
  }

  @LegacyRoute('deleteWishlist')
  async deleteWishlist(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const productId = req.getVar('productId');
    if (empty(productId)) return R.fieldsRequired();
    const rows = await this.model.findAll((qb) => qb.where('user_id', req.getVar('userId') ?? null).where('product_id', productId), {
      withDeleted: true,
    });
    if (empty(rows)) return R.result(true, null, Msg.NO_RECORDS, Http.NO_CONTENT);
    await this.model.delete(rows[0].id);
    return R.deleted();
  }
}
