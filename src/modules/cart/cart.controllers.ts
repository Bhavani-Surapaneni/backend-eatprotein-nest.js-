import { Controller } from '@nestjs/common';
import { saveRecord } from '../../common/database/crud';
import { Db, legacyPaginate, Row } from '../../common/database/db.service';
import { OrderRatingModel, ProductRatingModel, PromoCodeModel, WishlistModel } from '../../common/database/models';
import { Models } from '../../common/database/models.service';
import { UploadStorage } from '../../common/files/upload-storage.service';
import { requireJsonBody, requireMethod } from '../../common/http/legacy';
import { LegacyRequest } from '../../common/http/legacy-request';
import { Legacy, LegacyRoute } from '../../common/http/legacy-route.decorator';
import { Http, Msg } from '../../common/http/messages';
import { R } from '../../common/http/reply';
import { empty } from '../../common/php/php';
import { LegacyValidator } from '../../common/validation/legacy-validator';
import { listReply } from '../catalog/sub-category.controller';
import { CartService } from './cart.service';

/** Controllers/Cart.php */
@Controller('Cart')
export class CartController {
  constructor(private readonly service: CartService) {}

  /** Adds a product price to the cart, or updates the existing line for the same user/product/price. */
  @LegacyRoute('update')
  async update(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req);
    const data: Row = {};
    const fields: Array<[string, string]> = [
      ['storeid', 'store_id'],
      ['productId', 'product_id'],
      ['priceId', 'price_id'],
      ['userId', 'user_id'],
      ['quantity', 'quantity'],
      ['slotDate', 'selected_date'],
      ['slot', 'selected_slot'],
    ];
    for (const [key, column] of fields) if (!empty(input[key])) data[column] = input[key];
    const existing = await this.service.cart.first((qb) =>
      qb.where('product_id', input.productId ?? null).where('price_id', input.priceId ?? null).where('user_id', input.userId ?? null),
    );
    if (!empty(existing)) {
      await this.service.cart.update(existing!.id, data);
      data.id = String(existing!.id);
      data.itemTotal = await this.service.itemTotal(existing!.id);
    } else {
      const id = await this.service.cart.insert(data);
      data.id = id === false ? '' : String(id);
      data.itemTotal = await this.service.itemTotal(id);
    }
    return R.saved(data);
  }

  @LegacyRoute('getPackageCharges')
  async getPackageCharges(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(
      await this.service.packageCharges(req.getVar('userId'), req.getVar('storeId'), req.getVar('couponId'), req.getVar('couponType')),
    );
  }

  @LegacyRoute('list')
  async list(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(await this.service.list(req.getVar('limit'), req.getVar('offset'), req.getVar('userId')));
  }

  /** { count, price (checkout totals), stores } of the user's cart. */
  @LegacyRoute('cartCount')
  async cartCount(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const userId = req.getVar('userId');
    const storeId = req.getVar('storeId') ?? '';
    const count = await this.service.count(userId);
    const price = await this.service.checkoutTotals(userId, '', '', storeId);
    const stores = await this.service.cartStore(userId);
    if (!empty(count)) return R.ok({ count, price, stores });
    return R.result(false, null, Msg.NO_RECORDS, Http.OK, Http.NO_CONTENT);
  }

  @LegacyRoute('cartCountStore')
  async cartCountStore(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(await this.service.cartStore(req.getVar('userId')));
  }

  @LegacyRoute('cartTotal')
  async cartTotal(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(await this.service.cartTotal(req.getVar('userId')));
  }

  @LegacyRoute('cartTotalWithoutCoupon')
  async cartTotalWithoutCoupon(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const totals = await this.service.checkoutTotals(req.getVar('userId'), req.getVar('cId'), req.getVar('cType'), req.getVar('storeId'));
    if (!empty(totals) && !empty(totals!.totalItems)) return R.ok(totals);
    return R.result(false, null, Msg.NO_RECORDS, Http.OK, Http.NO_CONTENT);
  }

  @LegacyRoute('refBonus')
  async refBonus(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return R.ok(await this.service.referredBy(req.getVar('id')));
  }

  @LegacyRoute('couponList')
  async couponList(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(await this.service.coupons(req.getVar('limit'), req.getVar('offset'), req.getVar('userId')));
  }

  @LegacyRoute('promoCodeList')
  async promoCodeList(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(await this.service.promoCodes(req.getVar('userId') ?? '', req.getVar('storeId') ?? '', req.getVar('location') ?? ''));
  }

  @LegacyRoute('checkPromoCode')
  async checkPromoCode(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(await this.service.promoCode(req.getVar('code'), req.getVar('userId')));
  }

  @LegacyRoute('delete')
  async delete(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const id = req.getVar('id');
    if (empty(id)) return R.result(false, 'Required fields are missing in Request.', Msg.ERROR_FORM_FIELDS_REQUIRED, Http.BAD_REQUEST);
    const record = await this.service.cart.find(id, { withDeleted: true });
    if (empty(record)) return R.result(true, 'Error in deletng cart item.', Msg.NO_RECORDS, Http.NO_CONTENT);
    await this.service.cart.delete(id);
    return R.result(true, 'Cart item deleted success.', Msg.RECORD_DELETED_SUCCESS, Http.OK);
  }

  @LegacyRoute('clearUserCart')
  async clearUserCart(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const userId = req.getVar('userId');
    if (empty(userId)) return R.result(false, 'Required fields are missing in Request.', Msg.ERROR_FORM_FIELDS_REQUIRED, Http.BAD_REQUEST);
    await this.service.cart.deleteWhere((qb) => qb.where('user_id', userId));
    return R.result(true, 'Cart item deleted success.', Msg.RECORD_DELETED_SUCCESS, Http.OK);
  }

  /** Unfinished in PHP: read its parameters and replied with an empty 200. */
  @LegacyRoute('getDeliveryCharges')
  getDeliveryCharges(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return R.raw(undefined);
  }
}

/** Controllers/Wishlist.php (store wish list, table store_wishlist). */
@Controller('Wishlist')
export class WishlistController {
  constructor(private readonly models: Models, private readonly db: Db) {}

  private get model() {
    return this.models.of(WishlistModel);
  }

  /** productId is the store id. */
  @LegacyRoute('update')
  async update(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req);
    const data: Row = {};
    if (!empty(input.productId)) data.store_id = input.productId;
    if (!empty(input.userId)) data.user_id = input.userId;
    if (!empty(input.id)) {
      await this.model.update(input.id, data);
      data.id = String(input.id);
    } else {
      const id = await this.model.insert(data);
      data.id = id === false ? '' : String(id);
    }
    return R.saved(data);
  }

  @LegacyRoute('list')
  async list(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const qb = this.db.table('store_wishlist uc').select('uc.id');
    const userId = req.getVar('userId');
    if (!empty(userId)) qb.where('uc.user_id', userId);
    return listReply(await legacyPaginate(qb, req.getVar('limit'), req.getVar('offset')));
  }

  @LegacyRoute('delete')
  async delete(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const id = req.getVar('id');
    if (empty(id)) return R.fieldsRequired();
    const record = await this.model.find(id, { withDeleted: true });
    if (empty(record)) return R.result(true, null, Msg.NO_RECORDS, Http.NO_CONTENT);
    await this.model.delete(id);
    return R.deleted();
  }

  /** Filters on store_wishlist.product_id as the PHP did. */
  @LegacyRoute('deleteWishlist')
  async deleteWishlist(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const productId = req.getVar('productId');
    if (empty(productId)) return R.fieldsRequired();
    const rows = await this.model.findAll((qb) => qb.where('user_id', req.getVar('userId') ?? null).where('product_id', productId), { withDeleted: true });
    if (empty(rows)) return R.result(true, null, Msg.NO_RECORDS, Http.NO_CONTENT);
    await this.model.delete(rows[0].id);
    return R.deleted();
  }
}

/** Controllers/Ratings.php */
@Controller('Ratings')
export class RatingsController {
  constructor(private readonly models: Models) {}

  /** Saves a product rating (one per user/order/product/price) and refreshes the store product's average. */
  @LegacyRoute('updateProductRating')
  async updateProductRating(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req);
    const model = this.models.of(ProductRatingModel);
    const data: Row = {};
    const fields: Array<[string, string]> = [
      ['storeId', 'store_id'],
      ['orderId', 'order_id'],
      ['productId', 'product_id'],
      ['priceId', 'price_id'],
      ['userId', 'user_id'],
      ['rating', 'rating'],
    ];
    for (const [key, column] of fields) if (!empty(input[key])) data[column] = input[key];
    let record: Row | null = null;
    if (!empty(input.userId) && !empty(input.orderId) && !empty(input.productId)) {
      record = await model.first((qb) =>
        qb.where('user_id', input.userId).where('order_id', input.orderId).where('product_id', input.productId).where('price_id', input.priceId ?? null),
      );
    }
    if (record) {
      await model.update(record.id, data);
      data.id = record.id;
    } else {
      data.id = await model.insert(data);
    }
    await this.models.rawWrite(
      'UPDATE store_product SET avg_rating = (SELECT AVG(rating) FROM product_rating WHERE product_id=? and price_id=? and store_id=?) where store_id=? AND product_id=?',
      [input.productId ?? null, input.priceId ?? null, input.storeId ?? null, input.storeId ?? null, input.productId ?? null],
    );
    return R.saved(data);
  }

  /** Saves an order rating (one per user/order) and refreshes the store's and delivery boy's averages. */
  @LegacyRoute('updateOrderRating')
  async updateOrderRating(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req);
    const model = this.models.of(OrderRatingModel);
    const data: Row = {};
    const fields: Array<[string, string]> = [
      ['storeId', 'store_id'],
      ['orderId', 'order_id'],
      ['dbId', 'db_id'],
      ['userId', 'user_id'],
      ['dbRating', 'db_rating'],
      ['storeRating', 'store_rating'],
      ['comments', 'comments'],
    ];
    for (const [key, column] of fields) if (!empty(input[key])) data[column] = input[key];
    let record: Row | null = null;
    if (!empty(input.userId) && !empty(input.orderId)) {
      record = await model.first((qb) => qb.where('user_id', input.userId).where('order_id', input.orderId));
    }
    if (record) {
      await model.update(record.id, data);
      data.id = record.id;
    } else {
      data.id = await model.insert(data);
    }
    const storeId = input.storeId ?? 0;
    const dbId = input.dbId ?? 0;
    await this.models.rawWrite('UPDATE store SET avg_rating = ( SELECT AVG(store_rating) FROM order_rating WHERE store_id = ?) where id = ?', [storeId, storeId]);
    await this.models.rawWrite('UPDATE user SET db_rating = ( SELECT AVG(db_rating) FROM `order_rating` WHERE db_id = ?) where id = ?', [dbId, dbId]);
    return R.saved(data);
  }
}

/** Controllers/PromoCode.php */
@Controller('PromoCode')
export class PromoCodeController {
  constructor(
    private readonly models: Models,
    private readonly db: Db,
    private readonly validator: LegacyValidator,
    private readonly storage: UploadStorage,
  ) {}

  private get model() {
    return this.models.of(PromoCodeModel);
  }

  @LegacyRoute('update')
  async update(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req);
    const data: Row = {};
    const fields: Array<[string, string]> = [
      ['uniqueUser', 'unique_user'],
      ['type', 'type'],
      ['limitApply', 'limit_apply'],
      ['terms', 'terms'],
      ['limitCount', 'limit_count'],
      ['maxLimit', 'max_limit'],
      ['startDate', 'start_date'],
      ['endDate', 'end_date'],
      ['daysLimit', 'days_limit'],
      ['latitude', 'latitude'],
      ['longitude', 'longitude'],
      ['radius', 'radius'],
      ['minOrderValue', 'min_order_value'],
      ['claims', 'number_of_claims'],
      ['name', 'name'],
      ['storeId', 'store_id'],
      ['code', 'code'],
      ['location', 'location'],
      ['offerPercentage', 'offer_percentage'],
      ['description', 'description'],
    ];
    for (const [key, column] of fields) if (!empty(input[key])) data[column] = input[key];
    data.id = await saveRecord(this.model, input.id, data);
    return R.saved(data);
  }

  @LegacyRoute('delete')
  async delete(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'delete');
    const id = req.getVar('id');
    if (empty(id)) return R.fieldsRequired();
    const record = await this.model.find(id, { withDeleted: true });
    if (empty(record)) return R.result(true, null, Msg.NO_RECORDS, Http.NO_CONTENT);
    await this.model.delete(id);
    return R.deleted();
  }

  /** One promo code (the first row when no id). */
  @LegacyRoute('config')
  async config(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const qb = this.db.table('promocode ps').select('ps.*');
    const id = req.getVar('id');
    if (!empty(id)) qb.where('ps.id', id);
    const rows: Row[] = await qb.limit(1);
    return listReply(rows[0] ?? null);
  }

  @LegacyRoute('list')
  async list(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const qb = this.db.table('promocode cc').select('cc.*');
    const type = req.getVar('type');
    if (!empty(type)) qb.where('cc.type', type);
    legacyPaginate(qb, req.getVar('limit'), req.getVar('offset'));
    return listReply(await qb.orderBy('cc.id', 'desc'));
  }

  @LegacyRoute('listByStore')
  async listByStore(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const qb = this.db.table('promocode cc').select('cc.*');
    const type = req.getVar('type');
    const storeId = req.getVar('storeId');
    if (!empty(type)) qb.where('cc.type', type);
    if (!empty(storeId)) qb.where('cc.store_id', storeId);
    legacyPaginate(qb, req.getVar('limit'), req.getVar('offset'));
    return listReply(await qb.orderBy('cc.id', 'desc'));
  }

  @LegacyRoute('imageUpload')
  async imageUpload(@Legacy() req: LegacyRequest) {
    const id = req.getVar('id');
    const file = req.getFile('file');
    if (!this.validator.validateUpload(file, { mimeIn: ['image/jpg', 'image/jpeg', 'image/png'], maxSizeKb: 1024 })) {
      return R.fieldsRequired();
    }
    const stored = await this.storage.store(file!, 'images/promocodes/', `${id ?? ''}.jpg`);
    return R.saved(await this.model.update(id, { image_path: this.storage.publicPath(stored) }));
  }
}
