import { Controller } from '@nestjs/common';
import { unlink } from 'node:fs/promises';
import * as path from 'node:path';
import { AppConfig } from '../../config/app-config';
import { saveRecord } from '../../common/database/crud';
import { Db, legacyPaginateLoose, Row } from '../../common/database/db.service';
import { PriceShareModel } from '../../common/database/models';
import { Models } from '../../common/database/models.service';
import { UploadStorage } from '../../common/files/upload-storage.service';
import { requireJsonBody, requireMethod } from '../../common/http/legacy';
import { LegacyRequest } from '../../common/http/legacy-request';
import { Legacy, LegacyRoute } from '../../common/http/legacy-route.decorator';
import { Http, Msg } from '../../common/http/messages';
import { ListReply, R } from '../../common/http/reply';
import { at, empty, phpNumber, phpSub, round } from '../../common/php/php';
import { LegacyValidator } from '../../common/validation/legacy-validator';
import { listReply } from '../catalog/sub-category.controller';
import { ProductService } from './product.service';

const NUTRITION_FIELDS = ['cal_grm', 'cal_percent', 'fat_grm', 'fat_percent', 'carbs_grm', 'carbs_percent', 'protein_grm', 'protein_percent'];

/** A paged list reply with `itemCount` (publisResultList). */
function pagedReply(list: unknown, itemCount: unknown, emptyMessage: string = Msg.NO_RECORDS, emptyStatus: number = Http.NO_CONTENT) {
  if (!empty(list)) return R.list(true, list, Msg.RECORD_RETRIVED_SUCCESS, Http.OK, itemCount);
  return new ListReply(true, null, emptyMessage, Http.OK, emptyStatus, itemCount);
}

/** Controllers/Product.php */
@Controller('Product')
export class ProductController {
  constructor(
    private readonly service: ProductService,
    private readonly validator: LegacyValidator,
    private readonly storage: UploadStorage,
    private readonly config: AppConfig,
  ) {}

  /** Creates (name must be unique) or updates a product; nutrition fields default to "0". */
  @LegacyRoute('update')
  async update(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req);
    if (empty(input.id)) {
      const errors = await this.validator.validate(input, 'productRules');
      if (Object.keys(errors).length > 0) return R.result(false, errors, Msg.ERROR_FORM_FIELDS_REQUIRED, Http.BAD_REQUEST);
    }
    const data: Row = {};
    if (!empty(input.name)) data.product_name = input.name;
    if (!empty(input.categoryId)) data.category_id = input.categoryId;
    if (!empty(input.subCategoryId)) data.subcategory_id = input.subCategoryId;
    if (!empty(input.description)) data.description = input.description;
    for (const field of NUTRITION_FIELDS) data[field] = !empty(input[field]) ? input[field] : '0';
    if (!empty(input.summary)) data.summary = input.summary;
    if (!empty(input.created_by)) data.created_by = input.created_by;
    data.id = await saveRecord(this.service.products, input.id, data);
    await this.service.syncProductsTable(data.id);
    return R.saved(data);
  }

  @LegacyRoute('list')
  async list(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const [limit, offset, catId, subCategoryId] = ['limit', 'offset', 'categoryId', 'subCategoryId'].map((k) => req.getVar(k));
    const itemCount = await this.service.itemsCount(limit, catId, subCategoryId, req.getVar('keyword') ?? '');
    return pagedReply(await this.service.list(limit, offset, catId, subCategoryId), itemCount);
  }

  /** Turns every product of a store on or off (GET ?storeId&status). */
  @LegacyRoute('updateProductStatus')
  async updateProductStatus(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    await this.service.setStoreProductsStatus(req.getVar('storeId'), req.getVar('status'));
    return R.saved('Success');
  }

  @LegacyRoute('count')
  async count(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return R.ok(await this.service.count(req.getVar('categoryId') ?? ''));
  }

  @LegacyRoute('productInfo')
  async productInfo(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(await this.service.info(req.getVar('id')));
  }

  @LegacyRoute('deleteTags')
  async deleteTags(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const productId = req.getVar('productId');
    if (empty(productId)) return R.fieldsRequired();
    await this.service.productTags.deleteWhere((qb) => qb.where('product_id', productId));
    return R.deleted();
  }

  /** Deletes a product and its prices. */
  @LegacyRoute('delete')
  async delete(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'delete');
    const id = req.getVar('id');
    if (empty(id)) return R.fieldsRequired();
    const record = await this.service.products.find(id, { withDeleted: true });
    if (empty(record)) return R.result(true, null, Msg.NO_RECORDS, Http.NO_CONTENT);
    await this.service.prices.deleteWhere((qb) => qb.where('product_id', id));
    await this.service.products.delete(id);
    return R.deleted();
  }

  /** Deletes a product image row and its file (a missing file failed with a 500 in PHP too). */
  @LegacyRoute('imageDelete')
  async imageDelete(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'delete');
    const id = req.getVar('id');
    const record = empty(id) ? null : await this.service.images.find(id, { withDeleted: true });
    if (empty(record)) return R.result(false, null, Msg.NO_RECORDS, Http.BAD_REQUEST);
    await unlink(path.join(this.config.publicRoot, String(record!.image_path ?? '')));
    await this.service.images.deleteWhere((qb) => qb.where('id', id));
    return R.result(true, record, Msg.RECORD_DELETED_SUCCESS, Http.OK);
  }

  @LegacyRoute('productImages')
  async productImages(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(await this.service.imagesOf(req.getVar('id')));
  }

  @LegacyRoute('updateTags')
  async updateTags(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req);
    const data: Row = {};
    if (!empty(input.productId)) data.product_id = input.productId;
    if (!empty(input.tagIds)) await this.service.replaceTags(input.productId, input.tagIds);
    return R.saved(data);
  }

  /** Adds or updates a product in a store; a new store product copies the template store's prices. */
  @LegacyRoute('updateStoreProduct')
  async updateStoreProduct(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req);
    const productId = input.productId ?? input.product_id ?? null;
    const storeId = input.storeId ?? input.store_id ?? null;
    if (empty(storeId) || empty(productId)) return R.fieldsRequired();
    const data: Row = { store_id: storeId, category_id: input.categoryId ?? null, product_id: productId };
    if (!empty(input.status)) {
      data.status = input.status;
      data.product_availability = input.status;
    }
    if (!empty(input.id)) {
      await this.service.storeProducts.update(input.id, data);
      data.id = input.id;
    } else {
      const id = await this.service.storeProducts.insert(data);
      data.id = id;
      if (id) await this.service.copyTemplatePrices(storeId, productId);
    }
    return R.saved(data);
  }

  @LegacyRoute('itemList')
  async itemList(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(
      await this.service.storeItems(
        req.getVar('limit'),
        req.getVar('offset'),
        req.getVar('sectionId'),
        req.getVar('userId'),
        req.getVar('storeId'),
        req.getVar('tagIds'),
      ),
    );
  }

  @LegacyRoute('newItemList')
  async newItemList(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const limit = !empty(req.getVar('limit')) ? req.getVar('limit') : '';
    const offset = !empty(req.getVar('offset')) ? req.getVar('offset') : 0;
    return listReply(
      await this.service.storeItemsPage(limit, offset, req.getVar('sectionId'), req.getVar('userId'), req.getVar('storeId'), req.getVar('tagIds')),
    );
  }

  @LegacyRoute('storeProducts')
  async storeProducts(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(await this.service.storeCatalog(req.getVar('categoryId'), req.getVar('storeId')));
  }

  @LegacyRoute('newStoreProducts')
  async newStoreProducts(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const limit = !empty(req.getVar('limit')) ? req.getVar('limit') : '';
    const offset = !empty(req.getVar('offset')) ? req.getVar('offset') : 0;
    return listReply(await this.service.storeCatalogPage(req.getVar('categoryId'), req.getVar('storeId'), limit, offset));
  }

  @LegacyRoute('storeEnabledProducts')
  async storeEnabledProducts(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(await this.service.storeEnabled(req.getVar('categoryId'), req.getVar('storeId')));
  }

  @LegacyRoute('newStoreEnabledProducts')
  async newStoreEnabledProducts(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const limit = !empty(req.getVar('limit')) ? req.getVar('limit') : '';
    const offset = !empty(req.getVar('offset')) ? req.getVar('offset') : 0;
    return listReply(await this.service.storeEnabledPage(req.getVar('categoryId'), req.getVar('storeId'), limit, offset));
  }

  @LegacyRoute('storeProductList')
  async storeProductList(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(await this.service.storePriceList(req.getVar('categoryId'), req.getVar('storeId')));
  }

  @LegacyRoute('newStoreProductList')
  async newStoreProductList(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const limit = !empty(req.getVar('limit')) ? req.getVar('limit') : '';
    const offset = !empty(req.getVar('offset')) ? req.getVar('offset') : 0;
    return listReply(await this.service.storePriceListPage(req.getVar('categoryId'), req.getVar('storeId'), limit, offset));
  }

  @LegacyRoute('searchStoreProductList')
  async searchStoreProductList(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const limit = !empty(req.getVar('limit')) ? req.getVar('limit') : '';
    const offset = !empty(req.getVar('offset')) ? req.getVar('offset') : 0;
    return listReply(await this.service.storePriceListPage(req.getVar('categoryId'), req.getVar('storeId'), limit, offset, req.getVar('keyword')));
  }

  /** Empty results still say "Records Retrieved Successfully" with status 200 here. */
  @LegacyRoute('adminSearchList')
  async adminSearchList(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const [limit, offset, catId, subCategoryId] = ['limit', 'offset', 'categoryId', 'subCategoryId'].map((k) => req.getVar(k));
    const keyword = req.getVar('keyword') ?? '';
    const itemCount = await this.service.itemsCount(limit, catId, subCategoryId, keyword);
    const list = await this.service.adminSearch(limit, offset, keyword, req.getVar('storeId'));
    return pagedReply(list, itemCount, Msg.RECORD_RETRIVED_SUCCESS, Http.OK);
  }

  @LegacyRoute('searchList')
  async searchList(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const [limit, offset, catId, subCategoryId] = ['limit', 'offset', 'categoryId', 'subCategoryId'].map((k) => req.getVar(k));
    const keyword = req.getVar('keyword') ?? '';
    const itemCount = await this.service.itemsCount(limit, catId, subCategoryId, keyword);
    const list = await this.service.search(limit, offset, keyword, req.getVar('userId'), req.getVar('storeId'));
    return pagedReply(list, itemCount, Msg.RECORD_RETRIVED_SUCCESS, Http.OK);
  }

  @LegacyRoute('searchStoreList')
  async searchStoreList(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(await this.service.searchStores(req.getVar('keyword'), req.getVar('latitude'), req.getVar('longitude')));
  }

  @LegacyRoute('productStoresByTags')
  async productStoresByTags(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(await this.service.storesByTag(req.getVar('tagId'), req.getVar('latitude'), req.getVar('longitude')));
  }

  /** Adds a product image (multipart: id, file) and returns the new image row. */
  @LegacyRoute('imageUpload')
  async imageUpload(@Legacy() req: LegacyRequest) {
    const id = req.getVar('id');
    const file = req.getFile('file');
    if (!file) throw new Error('Product/imageUpload: no file uploaded');
    const stored = await this.storage.store(file, 'images/product/', `${id ?? ''}.jpg`);
    const imageId = await this.service.images.insert({ image_path: this.storage.publicPath(stored), product_id: id });
    // A failed insert returned false and CodeIgniter's find(false) returned every image.
    return R.saved(imageId === false ? await this.service.images.findAll() : await this.service.images.find(imageId));
  }

  @LegacyRoute('imageNxUpload')
  async imageNxUpload(@Legacy() req: LegacyRequest) {
    const id = req.getVar('id');
    const file = req.getFile('file');
    if (!file) throw new Error('Product/imageNxUpload: no file uploaded');
    const stored = await this.storage.store(file, 'images/nxproduct/', `${id ?? ''}.jpg`);
    return R.saved(await this.service.products.update(id, { image_path: this.storage.publicPath(stored) }));
  }
}

/** Controllers/ProductPrice.php */
@Controller('ProductPrice')
export class ProductPriceController {
  constructor(private readonly service: ProductService, private readonly validator: LegacyValidator, private readonly storage: UploadStorage) {}

  /**
   * Saves a price. offer_price = price − round(price × offer%) (0 without an
   * offer); the store's price range is refreshed afterwards.
   */
  @LegacyRoute('update')
  async update(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req);
    const data: Row = {};
    if (!empty(input.productId)) data.product_id = input.productId;
    if (!empty(input.gsp_percentage)) data.gsp_percentage = input.gsp_percentage;
    if (!empty(input.storeId)) data.store_id = input.storeId;
    if (!empty(input.price)) data.price = input.price;
    if (!empty(input.quantity)) data.quantity = input.quantity;
    if (!empty(input.measure)) data.measure = input.measure;
    if (!empty(input.qty)) data.qty = input.qty;
    if (!empty(input.offer)) {
      data.offer = input.offer;
      const percent = (phpNumber(input.offer) / 100) * phpNumber(input.price);
      // PHP read $data['price'] here even when no price was sent (null → 0).
      data.offer_price = phpSub(at(data, 'price'), round(percent, 0));
    } else {
      data.offer = 0;
      data.offer_price = 0;
    }
    data.c_gst = !empty(input.c_gst) ? input.c_gst : 0;
    data.s_gst = !empty(input.s_gst) ? input.s_gst : 0;
    if (!empty(input.minQnty)) data.min_quantity = input.minQnty;
    if (!empty(input.maxQnty)) data.max_quantity = input.maxQnty;
    if (!empty(input.minMeasure)) data.min_measure = input.minMeasure;
    if (!empty(input.maxMeasure)) data.max_measure = input.maxMeasure;
    if (!empty(input.status)) data.status = input.status;
    if (!empty(input.purchase_price)) data.purchase_price = input.purchase_price;
    if (!empty(input.mrp)) data.mrp = input.mrp;
    data.id = await saveRecord(this.service.prices, input.id, data);
    if (!empty(input.storeId)) await this.service.refreshStorePriceRange(input.storeId);
    return R.saved(data);
  }

  /** PriceModel::getList(): prices of a product and/or store (limit/offset were ignored). */
  @LegacyRoute('list')
  async list(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(await this.service.priceList(req.getVar('productId'), req.getVar('storeId')));
  }

  @LegacyRoute('delete')
  async delete(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'delete');
    const id = req.getVar('id');
    if (empty(id)) return R.fieldsRequired();
    const record = await this.service.prices.find(id, { withDeleted: true });
    if (empty(record)) return R.result(true, null, Msg.NO_RECORDS, Http.NO_CONTENT);
    await this.service.prices.delete(id);
    return R.deleted();
  }

  @LegacyRoute('imageUpload')
  async imageUpload(@Legacy() req: LegacyRequest) {
    const id = req.getVar('id');
    const file = req.getFile('file');
    if (!this.validator.validateUpload(file, { mimeIn: ['image/jpg', 'image/jpeg', 'image/png'], maxSizeKb: 1024 })) {
      return R.fieldsRequired();
    }
    const stored = await this.storage.store(file!, 'images/product/', `${id ?? ''}.jpg`);
    return R.saved(await this.service.prices.update(id, { image_path: this.storage.publicPath(stored) }));
  }

  @LegacyRoute('setStatus')
  async setStatus(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const id = req.getVar('id');
    if (empty(id)) return R.fieldsRequired();
    await this.service.db.table('product_price').where('id', id).update({ status: req.getVar('status') ?? null });
    return R.saved(null);
  }
}

/** Controllers/PriceShare.php (price_share_config). */
@Controller('PriceShare')
export class PriceShareController {
  constructor(private readonly models: Models, private readonly db: Db) {}

  private get model() {
    return this.models.of(PriceShareModel);
  }

  @LegacyRoute('update')
  async update(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req);
    const data: Row = {};
    if (!empty(input.appAmount)) data.app_amount = input.appAmount;
    if (!empty(input.customerCashback)) data.customer_cashback = input.customerCashback;
    if (!empty(input.referrerBonus)) {
      // PHP read $input['referrerBbonus'] (typo), so referrer_bonus is always saved as null. Kept as is.
      data.referrer_bonus = at(input, 'referrerBbonus');
    }
    if (!empty(input.deliveryCharge)) data.delivery_charge = input.deliveryCharge;
    if (!empty(input.bagCharge)) data.bag_charge = input.bagCharge;
    if (!empty(input.offer)) data.offer = input.offer;
    data.id = await saveRecord(this.model, input.id, data);
    return R.saved(data);
  }

  @LegacyRoute('list')
  async list(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const qb = this.db.table('price_share_config ps').select('ps.*');
    return listReply(await legacyPaginateLoose(qb, req.getVar('limit'), req.getVar('offset')));
  }

  /** The first price-share config row. */
  @LegacyRoute('config')
  async config(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const rows: Row[] = await this.db.table('price_share_config ps').select('ps.*').limit(1);
    return listReply(rows[0] ?? null);
  }

  @LegacyRoute('delete')
  async delete(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'delete');
    const id = req.getVar('id');
    if (empty(id)) return R.fieldsRequired();
    const record = await this.model.find(id, { withDeleted: true });
    if (empty(record)) return R.result(true, null, Msg.NO_RECORDS, Http.NO_CONTENT);
    await this.model.update(id, { status: 'DISABLED' });
    await this.model.delete(id);
    return R.deleted();
  }
}

