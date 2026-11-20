import { Controller, Injectable } from '@nestjs/common';
import { saveRecord } from '../../common/database/crud';
import { Db, legacyPaginateLoose, Row } from '../../common/database/db.service';
import { StoreTagModel, TagModel } from '../../common/database/models';
import { Models } from '../../common/database/models.service';
import { UploadStorage } from '../../common/files/upload-storage.service';
import { requireJsonBody, requireMethod } from '../../common/http/legacy';
import { LegacyRequest } from '../../common/http/legacy-request';
import { Legacy, LegacyRoute } from '../../common/http/legacy-route.decorator';
import { Http, Msg } from '../../common/http/messages';
import { R } from '../../common/http/reply';
import { empty } from '../../common/php/php';
import { LegacyValidator } from '../../common/validation/legacy-validator';
import { listReply } from './sub-category.controller';

@Injectable()
export class TagService {
  constructor(private readonly models: Models, private readonly db: Db) {}

  get model() {
    return this.models.of(TagModel);
  }

  /** TagModel::getServiceList() */
  list(limit: unknown, offset: unknown, status: unknown, storeCategoryId: unknown, type: unknown): Promise<Row[]> {
    const qb = this.db.table('tag ps').select('ps.*');
    if (!empty(status)) qb.where('ps.status', status as string);
    if (!empty(type)) qb.where('ps.type', type as string);
    if (!empty(storeCategoryId)) qb.where('ps.store_category_id', storeCategoryId as string);
    qb.orderBy('ps.sort_order', 'asc');
    return legacyPaginateLoose(qb, limit, offset);
  }

  /**
   * Tags of one type, each with the link id to the given entity or 'NO'
   * (getCategoryTags / getProductTags / getStoreTags).
   */
  linkedTags(type: 'CATEGORY' | 'PRODUCT' | 'STORE', linkTable: string, linkColumn: string, alias: string, entityId: unknown): Promise<Row[]> {
    const qb = this.db.table('tag ps');
    if (!empty(entityId)) {
      qb.select(this.db.raw(`ps.*,IFNULL(w.id, 'NO') as ${alias}`));
      qb.joinRaw(`LEFT JOIN ${linkTable} w ON w.tag_id = ps.id AND w.${linkColumn} = ?`, [String(entityId)]);
    } else {
      qb.select(this.db.raw(`ps.*, 'NO' as ${alias}`));
    }
    return qb.where('ps.type', type).groupBy('ps.id');
  }

  /** TagModel::activeList(): reads the section table (as the PHP did). */
  activeSections(limit: unknown, offset: unknown): Promise<Row[]> {
    const qb = this.db.table('section ps').select('ps.*').where('ps.status', 'YES').orderBy('ps.sort_order', 'asc');
    return legacyPaginateLoose(qb, limit, offset);
  }

  async replaceStoreTags(storeId: unknown, tagIds: unknown | null): Promise<void> {
    const links = this.models.of(StoreTagModel);
    await links.deleteWhere((qb) => qb.where('store_id', (storeId ?? null) as string));
    if (tagIds === null) return;
    for (const tagId of String(tagIds).split(',')) {
      await links.insert({ tag_id: tagId, store_id: storeId });
    }
  }
}

/** Controllers/Tag.php */
@Controller('Tag')
export class TagController {
  constructor(
    private readonly service: TagService,
    private readonly validator: LegacyValidator,
    private readonly storage: UploadStorage,
  ) {}

  @LegacyRoute('update')
  async update(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req);
    const data: Row = {};
    if (!empty(input.name)) data.name = input.name;
    if (!empty(input.sort_order)) data.sort_order = input.sort_order;
    if (!empty(input.type)) data.type = input.type;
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
    return listReply(
      await this.service.list(req.getVar('limit'), req.getVar('offset'), req.getVar('status'), req.getVar('sCatId'), req.getVar('type')),
    );
  }

  @LegacyRoute('productTags')
  async productTags(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(await this.service.linkedTags('PRODUCT', 'product_tag', 'product_id', 'productTagId', req.getVar('productId')));
  }

  @LegacyRoute('categoryTags')
  async categoryTags(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(await this.service.linkedTags('CATEGORY', 'category_tag', 'category_id', 'categoryTagId', req.getVar('categoryId')));
  }

  @LegacyRoute('storeTags')
  async storeTags(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(await this.service.linkedTags('STORE', 'store_tag', 'store_id', 'storeTagId', req.getVar('storeId')));
  }

  @LegacyRoute('updateStoreTags')
  async updateStoreTags(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req);
    const data: Row = {};
    if (!empty(input.storeId)) data.store_id = input.storeId;
    if (!empty(input.tagIds)) await this.service.replaceStoreTags(input.storeId, input.tagIds);
    return R.saved(data);
  }

  @LegacyRoute('clearStoreTags')
  async clearStoreTags(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req);
    const data: Row = {};
    if (!empty(input.storeId)) data.store_id = input.storeId;
    await this.service.replaceStoreTags(input.storeId, null);
    return R.saved(data);
  }

  @LegacyRoute('activeList')
  async activeList(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(await this.service.activeSections(req.getVar('limit'), req.getVar('offset')));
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
    const stored = await this.storage.store(file!, 'images/tag/', `${id}.png`);
    return R.saved(await this.service.model.update(id, { image_path: this.storage.publicPath(stored) }));
  }
}
