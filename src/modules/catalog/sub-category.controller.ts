import { Controller, Injectable } from '@nestjs/common';
import { saveRecord } from '../../common/database/crud';
import { Db, Row } from '../../common/database/db.service';
import { SubCategoryModel } from '../../common/database/models';
import { Models } from '../../common/database/models.service';
import { UploadStorage } from '../../common/files/upload-storage.service';
import { requireJsonBody, requireMethod } from '../../common/http/legacy';
import { LegacyRequest } from '../../common/http/legacy-request';
import { Legacy, LegacyRoute } from '../../common/http/legacy-route.decorator';
import { Http, Msg } from '../../common/http/messages';
import { R } from '../../common/http/reply';
import { empty } from '../../common/php/php';
import { LegacyValidator } from '../../common/validation/legacy-validator';

@Injectable()
export class SubCategoryService {
  constructor(private readonly models: Models, private readonly db: Db) {}

  get model() {
    return this.models.of(SubCategoryModel);
  }

  /** SubCategoryModel::getCategories() */
  list(categoryId: unknown): Promise<Row[]> {
    const qb = this.db
      .table('sub_category cc')
      .select(this.db.raw('cc.id,cc.name,cc.image_path,cc.category_id,c.name as categoryName'))
      .leftJoin('category as c', 'c.id', 'cc.category_id');
    if (!empty(categoryId)) qb.where('cc.category_id', categoryId as string);
    return qb;
  }

  /** SubCategoryModel::getStoreCategories(): every sub-category with the store's on/off state. */
  storeCategories(categoryId: unknown, storeId: unknown): Promise<Row[]> {
    const qb = this.db
      .table('sub_category cc')
      .select(this.db.raw("cc.*,IFNULL(c.id, 'NO') as storeCategoryId, IFNULL(c.status, 'NO') as storeCategoryStatus"))
      .joinRaw('LEFT JOIN store_category c ON c.category_id=cc.id AND c.store_id=?', [String(storeId ?? '')]);
    if (!empty(categoryId)) qb.where('cc.category_id', categoryId as string);
    return qb.groupBy('cc.id');
  }

  /** SubCategoryModel::getEnabledStoreCategories(): the store's enabled sub-categories. */
  enabledStoreCategories(categoryId: unknown, storeId: unknown): Promise<Row[]> {
    const qb = this.db
      .table('store_category c')
      .select(this.db.raw("cc.*,IFNULL(c.id, 'NO') as storeCategoryId, IFNULL(c.status, 'NO') as storeCategoryStatus"))
      .joinRaw('LEFT JOIN sub_category cc ON cc.id=c.category_id AND c.store_id=?', [String(storeId ?? '')]);
    if (!empty(categoryId)) qb.where('cc.category_id', categoryId as string);
    return qb.whereRaw("c.status='YES'").groupBy('c.id');
  }
}

/** Controllers/SubCategory.php */
@Controller('SubCategory')
export class SubCategoryController {
  constructor(
    private readonly service: SubCategoryService,
    private readonly validator: LegacyValidator,
    private readonly storage: UploadStorage,
  ) {}

  @LegacyRoute('update')
  async update(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req);
    const data: Row = {};
    if (!empty(input.name)) data.name = input.name;
    if (!empty(input.categoryId)) data.category_id = input.categoryId;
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
    return listReply(await this.service.list(req.getVar('categoryId')));
  }

  @LegacyRoute('storeCategories')
  async storeCategories(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(await this.service.storeCategories(req.getVar('categoryId'), req.getVar('storeId')));
  }

  @LegacyRoute('storeEnabledCategories')
  async storeEnabledCategories(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(await this.service.enabledStoreCategories(req.getVar('categoryId'), req.getVar('storeId')));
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
    const id = req.getVar('id');
    const file = req.getFile('file');
    if (!this.validator.validateUpload(file, { mimeIn: ['image/jpg', 'image/jpeg', 'image/png'], maxSizeKb: 1024 })) {
      return R.fieldsRequired();
    }
    const stored = await this.storage.store(file!, 'images/subcategory/', `${id}.jpg`);
    return R.saved(await this.service.model.update(id, { image_path: this.storage.publicPath(stored) }));
  }
}

/** The common list reply: rows, or `true / null / "Sorry!! No data found."` with statusCode 204. */
export function listReply(list: unknown) {
  if (!empty(list)) return R.ok(list);
  return R.result(true, null, Msg.NO_RECORDS, Http.OK, Http.NO_CONTENT);
}
