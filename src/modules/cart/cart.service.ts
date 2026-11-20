import { Injectable } from '@nestjs/common';
import type { Knex } from 'knex';
import { Db, legacyPaginate, Row } from '../../common/database/db.service';
import { CartModel } from '../../common/database/models';
import { Models } from '../../common/database/models.service';
import { empty, phpCompare, phpStr, phpSub, sqlNumber } from '../../common/php/php';

/*
 * SQL fragments copied from Models/CartModel.php. They are kept textually
 * identical (including two branches whose SQL is invalid and always failed),
 * because MySQL derives the decimal scale of every amount from this text.
 */
const ITEM_TOTAL_CGST =
  '(CASE WHEN pp.offer>0 THEN ((pp.offer_price*uc.quantity)+(uc.quantity*(pp.offer_price*pp.c_gst/100))) ELSE ((pp.price*uc.quantity)+(uc.quantity*(pp.price*pp.c_gst/100))) END)';
const ITEM_TOTAL_GST =
  '(CASE WHEN pp.offer>0 THEN ((pp.offer_price*uc.quantity)+(uc.quantity*(pp.offer_price*pp.c_gst/100))+(uc.quantity*(pp.offer_price*pp.s_gst/100))) ELSE ((pp.price*uc.quantity)+(uc.quantity*(pp.price*pp.c_gst/100))+(uc.quantity*(pp.price*pp.s_gst/100))) END)';
const ITEM_COST = '(CASE WHEN pp.offer>0 THEN ((pp.offer_price*uc.quantity)) ELSE ((pp.price*uc.quantity)) END)';
const CGST_TOTAL = '(CASE WHEN pp.offer>0 THEN ((uc.quantity*(pp.offer_price*pp.c_gst/100))) ELSE ((uc.quantity*(pp.price*pp.c_gst/100))) END)';
const GST_TOTAL =
  '(CASE WHEN pp.offer>0 THEN ((uc.quantity*(pp.offer_price*pp.c_gst/100))+(uc.quantity*(pp.offer_price*pp.s_gst/100))) ELSE ((uc.quantity*(pp.price*pp.c_gst/100))+(uc.quantity*(pp.price*pp.s_gst/100))) END)';
const APP_SHARE_ROUND =
  'ROUND(SUM((CASE WHEN pp.offer>0 THEN ((uc.quantity*(pp.offer_price*(pp.gsp_percentage/100)))) ELSE ((uc.quantity*(pp.price*(pp.gsp_percentage/100)))) END)))';

/** The promo-code eligibility rule: a unique-user code not yet used by this user id or phone. */
const PROMO_ELIGIBLE =
  "(CASE WHEN uc.unique_user='YES' THEN NOT EXISTS(SELECT * from user_promocode WHERE (promo_id=uc.id and user_id=?) OR (user_phone=? AND promo_id=uc.id)) ELSE uc.unique_user='NO' END)";

/** Cart, coupons, promo codes and cart totals (Models/CartModel.php). */
@Injectable()
export class CartService {
  constructor(private readonly models: Models, private readonly db: Db) {}

  get cart() {
    return this.models.of(CartModel);
  }

  /** CartModel::getList(): the user's cart lines with prices, tax and store. */
  list(limit: unknown, offset: unknown, userId: unknown): Promise<Row[]> {
    const qb = this.db
      .table('user_cart uc')
      .leftJoin('product_nutrition as p', 'p.id', 'uc.product_id')
      .leftJoin('product_price as pp', 'pp.id', 'uc.price_id')
      .leftJoin('store as s', 's.id', 'uc.store_id')
      .joinRaw('LEFT JOIN product_image pi ON pi.id = (select max(id) from product_image p2 where p2.product_id=pi.product_id) AND pi.product_id = p.id')
      .select(
        this.db.raw(
          `s.time_slot,s.name as storeName,s.id as storeId,s.image_path as storeImage,uc.selected_date,uc.selected_slot,uc.id as cartId,p.id as productId,uc.price_id,uc.quantity as cartQuantity,${ITEM_TOTAL_GST} as itemTotal,${ITEM_COST} as itemCost, (pp.price*uc.quantity) as itemQtyPrice,
p.product_name as name,p.description,p.image_path,pp.quantity as productQuantity,pp.price,pp.offer,pp.offer_price,pp.c_gst,pp.s_gst,${GST_TOTAL} as taxTotal,pp.measure,pp.qty,pp.max_quantity,pp.max_measure,p.subcategory_id,p.category_id, IFNULL(pi.image_path,'') as productImage`,
        ),
      );
    if (!empty(userId)) qb.where('uc.user_id', userId as string);
    return legacyPaginate(qb, limit, offset);
  }

  /** CartModel::getItem(): one cart line's total (with CGST) as a string, "0" when missing. */
  async itemTotal(cartId: unknown): Promise<string> {
    const qb = this.db
      .table('user_cart uc')
      .leftJoin('product_nutrition as p', 'p.id', 'uc.product_id')
      .leftJoin('product_price as pp', 'pp.id', 'uc.price_id')
      .select(this.db.raw(`${ITEM_TOTAL_CGST} as itemTotal`));
    if (!empty(cartId)) qb.where('uc.id', cartId as string);
    const rows: Row[] = await qb.limit(1);
    return rows.length ? phpStr(rows[0].itemTotal) : '0';
  }

  /** CartModel::getCount(): number of cart lines as a string, or the number 0 / "" when none. */
  async count(userId: unknown): Promise<string | number> {
    if (empty(userId)) return '';
    const n = await this.db.countAllResults(this.db.table('user_cart uc').where('uc.user_id', userId as string));
    return n ? String(n) : 0;
  }

  /** CartModel::getStoreCount(): the store of the user's cart (first row), [] or "". */
  async cartStore(userId: unknown): Promise<Row | Row[] | string> {
    if (empty(userId)) return '';
    const rows: Row[] = await this.db
      .table('user_cart uc')
      .distinct(this.db.raw('uc.store_id, s.name as storeName,s.delivery_time,s.city as storeCity'))
      .leftJoin('store as s', 's.id', 'uc.store_id')
      .where('uc.user_id', userId as string);
    return rows.length ? rows[0] : [];
  }

  /** CartModel::getCouponList() */
  coupons(limit: unknown, offset: unknown, userId: unknown): Promise<Row[]> {
    const qb = this.db.table('user_coupon uc').select('uc.*');
    if (!empty(userId)) qb.where('uc.user_id', userId as string);
    return legacyPaginate(qb, limit, offset);
  }

  /** CartModel::getCoupon(): the user's first coupon, or null. */
  async userCoupon(userId: unknown): Promise<Row | null> {
    const qb = this.db.table('user_coupon uc').select('uc.*');
    if (!empty(userId)) qb.where('uc.user_id', userId as string);
    const rows: Row[] = await qb.limit(1);
    return rows[0] ?? null;
  }

  /** CartModel::getCouponById() */
  async couponById(id: unknown): Promise<Row | null> {
    const qb = this.db.table('user_coupon uc').select('uc.*');
    if (!empty(id)) qb.where('uc.id', id as string);
    const rows: Row[] = await qb.limit(1);
    return rows[0] ?? null;
  }

  /** CartModel::getOrderUserPhone(): the user's phone, or "". */
  async userPhone(userId: unknown): Promise<string> {
    const rows: Row[] = await this.db.table('user u').whereRaw('(u.id = ?)', [String(userId ?? '')]).select('u.phone').limit(1);
    return rows.length ? rows[0].phone : '';
  }

  /** CartModel::getRefUser(): the user's refer_by, or "". */
  async referredBy(userId: unknown): Promise<string> {
    const rows: Row[] = await this.db.table('user u').whereRaw('(u.id = ?)', [String(userId ?? '')]).select('u.refer_by').limit(1);
    return rows.length ? rows[0].refer_by : '';
  }

  private async promoQuery(userId: unknown): Promise<Knex.QueryBuilder> {
    const phone = await this.userPhone(userId);
    return this.db
      .table('promocode uc')
      .leftJoin('user_promocode as up', 'up.promo_id', 'uc.id')
      .whereRaw(PROMO_ELIGIBLE, [(userId ?? null) as string | null, phone])
      .select('uc.*');
  }

  /** CartModel::getPromoCode(): the promo code if this user may still use it, or null. */
  async promoCode(code: unknown, userId: unknown): Promise<Row | null> {
    const qb = await this.promoQuery(userId);
    if (!empty(code)) qb.where('uc.code', code as string);
    const rows: Row[] = await qb.limit(1);
    return rows[0] ?? null;
  }

  /** CartModel::getPromoCodeList(): codes for everyone, then the store's, then the location's (null when none). */
  async promoCodes(userId: unknown, storeId: unknown, location: unknown): Promise<Row[] | null> {
    const all = await (await this.promoQuery(userId)).where('uc.type', 'ALL').groupBy('uc.id');
    let store: Row[] = [];
    if (!empty(storeId)) {
      store = await (await this.promoQuery(userId))
        .where('uc.store_id', storeId as string)
        .where('uc.type', 'STORE')
        .whereRaw('uc.end_date >= CURRENT_DATE')
        .groupBy('uc.id');
    }
    let local: Row[] = [];
    if (!empty(location)) {
      local = await (await this.promoQuery(userId))
        .where('uc.location', location as string)
        .where('uc.type', 'LOCATION')
        .whereRaw('uc.end_date >= CURRENT_DATE')
        .groupBy('uc.id');
    }
    const result = [...all, ...store, ...local];
    return result.length ? result : null;
  }

  /** CartModel::getCartStores(): sum of the delivery charges of the stores in the user's cart. */
  async deliveryCharges(userId: unknown): Promise<string | null> {
    const row = await this.db.queryRow(
      'SELECT SUM(delivery_charge) as deliveryCharges FROM store WHERE id IN (SELECT DISTINCT s.id FROM `user_cart` uc, store s WHERE uc.store_id=s.id AND uc.user_id=? GROUP BY s.id)',
      [userId ?? null],
    );
    return row?.deliveryCharges ?? null;
  }

  /** CartModel::getCartBaseTotal(): items total without tax, for one store. */
  async baseTotal(userId: unknown, storeId: unknown): Promise<string | null> {
    const qb = this.db
      .table('user_cart uc')
      .leftJoin('product_price as pp', 'pp.id', 'uc.price_id')
      .select(this.db.raw('(SUM((CASE WHEN pp.offer>0 THEN (pp.offer_price*uc.quantity) ELSE (pp.price*uc.quantity) END))) as cartBaseTotal'));
    if (!empty(userId)) qb.where('uc.user_id', userId as string);
    if (!empty(storeId)) qb.where('uc.store_id', storeId as string);
    const rows: Row[] = await qb;
    return rows[0]?.cartBaseTotal ?? null;
  }

  /** CartModel::freeDelveryLimit(): the store's free-delivery minimum. */
  async freeDeliveryLimit(storeId: unknown): Promise<string | null> {
    const row = await this.db.queryRow('SELECT SUM(free_delivery_min) as freeDelveryLimit FROM store WHERE id = ?', [storeId ?? null]);
    return row?.freeDelveryLimit ?? null;
  }

  private async couponFor(couponId: unknown, couponType: unknown, userId: unknown): Promise<Row | null> {
    if (!empty(couponId) && couponType === 'coupon') return this.couponById(couponId);
    if (!empty(couponId) && couponType === 'promo') return this.promoCode(couponId, userId);
    return null;
  }

  /**
   * CartModel::getCartTotal(): totals with the user's own coupon applied when
   * they have one.
   */
  async cartTotal(userId: unknown): Promise<Row | null> {
    const refId = await this.referredBy(userId);
    const coupon = await this.userCoupon(userId);
    const qb = this.db.table('user_cart uc').leftJoin('product_price as pp', 'pp.id', 'uc.price_id');
    const common = `count(uc.id) as totalItems,SUM(${ITEM_TOTAL_CGST}) as cartTotal, SUM(${ITEM_COST}) as itemTotal,SUM(pp.price*uc.quantity) as itemsCost,(SUM(pp.price*uc.quantity) - SUM(${ITEM_COST})) as offerPrice,SUM(${CGST_TOTAL}) as taxTotal`;
    if (!empty(coupon)) {
      const pct = sqlNumber(coupon!.percentage);
      const totalRound = `(SUM(${ITEM_TOTAL_CGST}))`;
      qb.select(
        this.db.raw(
          `'COUPON' as cType,? as refById,'YES' as cApplied,((${totalRound} * (${pct}/100))) as cAmount,${pct} as cPercent,0 as cRPercent,${common},(${totalRound} - ROUND((${totalRound} * (${pct}/100)))) as totalRoundoff`,
          [phpStr(refId)],
        ),
      );
    } else {
      qb.select(
        this.db.raw(
          `'NA' as cType,? as refById,'NO' as cApplied,0 as cAmount,0 as cPercent,0 as cRPercent,${common},ROUND(SUM(${ITEM_TOTAL_CGST})) as totalRoundoff`,
          [phpStr(refId)],
        ),
      );
    }
    if (!empty(userId)) qb.where('uc.user_id', userId as string);
    const rows: Row[] = await qb;
    return rows[0] ?? null;
  }

  /**
   * CartModel::getPackageCharges(): how a cart's amount splits between store,
   * app, packaging and platform fee. The "coupon" branch has invalid SQL in
   * PHP ("- $deliveryCharge - )") and always failed; it is kept that way.
   */
  async packageCharges(userId: unknown, storeId: unknown, couponId: unknown, couponType: unknown): Promise<Row | null> {
    let deliveryCharge: unknown = 0;
    let cartBaseTotal: unknown = 0;
    let freeDeliveryLimit: unknown = 100000;
    if (!empty(storeId)) {
      deliveryCharge = await this.deliveryCharges(userId);
      cartBaseTotal = await this.baseTotal(userId, storeId);
      freeDeliveryLimit = await this.freeDeliveryLimit(storeId);
    }
    if (!empty(cartBaseTotal) && phpCompare(cartBaseTotal, freeDeliveryLimit) < 0) deliveryCharge = 0;
    if (empty(deliveryCharge)) deliveryCharge = 0;
    const coupon = await this.couponFor(couponId, couponType, userId);

    const dc = sqlNumber(deliveryCharge);
    const dcText = phpStr(deliveryCharge);
    const totalStore = `SUM(${ITEM_TOTAL_GST})`;
    const qb = this.db.table('user_cart uc').leftJoin('product_price as pp', 'pp.id', 'uc.price_id');
    if (!empty(coupon) && couponType === 'coupon') {
      const itemsRound = 'ROUND(SUM((CASE WHEN pp.offer>0 THEN ((uc.quantity*(pp.offer_price))) ELSE ((uc.quantity*(pp.price))) END)))';
      const a = APP_SHARE_ROUND;
      qb.select(
        this.db.raw(
          `${totalStore} as storePayment,${itemsRound} as itemsCost, ${a} as appShare,${a} * 3/100 as packageCharge, ${a} * 2/100 as platFormFee,? as deliveryCharge , (${a} - (${a} * 3/100) - (${a} * 2/100) - ${dc} - ) as totalAppAmount,(${a} + (${a} * 3/100) + (${a} * 2/100) + ${dc} ) as totalAppShare,pp.gsp_percentage`,
          [dcText],
        ),
      );
    } else if (!empty(coupon) && couponType === 'promo') {
      const pct = sqlNumber(coupon!.offer_percentage);
      const itemsRound = 'ROUND(SUM((CASE WHEN pp.offer>0 THEN ((uc.quantity*(pp.offer_price))) ELSE ((uc.quantity*(pp.price))) END)))';
      const withCoupon = `ROUND(SUM((CASE WHEN pp.offer>0 THEN (((pp.offer_price-(pp.offer_price* (${pct}/100)))*uc.quantity)) ELSE (((pp.price - (pp.price* (${pct}/100)) )*uc.quantity)) END)))`;
      const a = APP_SHARE_ROUND;
      qb.select(
        this.db.raw(
          `${totalStore} as storePayment,${itemsRound} as itemsCost,${withCoupon} as itemCostWithCoupon, ${a}-(${itemsRound}-${withCoupon}) as appShare,(${itemsRound}-${withCoupon}) as couponCost,${a} * 3/100 as packageCharge, ${a} * 2/100 as platFormFee,? as deliveryCharge , (${a} - (${a} * 3/100) - (${a} * 2/100)- ${dc} - (${itemsRound}-${withCoupon})) as totalAppAmount,(${a} + (${a} * 3/100) + (${a} * 2/100) + ${dc} ) as totalAppShare,pp.gsp_percentage`,
          [dcText],
        ),
      );
    } else {
      const itemsRound = 'SUM((CASE WHEN pp.offer>0 THEN ((uc.quantity*(pp.offer_price))) ELSE ((uc.quantity*(pp.price))) END))';
      const a = 'SUM((CASE WHEN pp.offer>0 THEN ((uc.quantity*(pp.price*(pp.gsp_percentage/100)))) ELSE ((uc.quantity*(pp.price*(pp.gsp_percentage/100)))) END))';
      qb.select(
        this.db.raw(
          `${totalStore} as storePayment,${itemsRound} as itemsCost,0 as itemCostWithCoupon, ${a} as appShare, 0 as couponCost,${a} * 3/100 as packageCharge, ${a} * 2/100 as platFormFee,? as deliveryCharge , (${a} - (${a} * 3/100) - (${a} * 2/100)- ${dc} ) as totalAppAmount,(${a} + (${a} * 3/100) + (${a} * 2/100) + ${dc} ) as totalAppShare,pp.gsp_percentage`,
          [dcText],
        ),
      );
    }
    qb.where('uc.user_id', (userId ?? null) as string);
    const rows: Row[] = await qb;
    return rows[0] ?? null;
  }

  /**
   * CartModel::getCartTotalWithoutCoupon(): the checkout summary — totals,
   * tax, delivery charge (free above the store's minimum, with the nudge
   * message), and the coupon or promo discount (capped at max_limit). The
   * "coupon" branch has invalid SQL in PHP (a CASE without THEN) and always
   * failed; kept that way.
   */
  async checkoutTotals(userId: unknown, couponId: unknown, couponType: unknown, storeId: unknown): Promise<Row | null> {
    const refId = await this.referredBy(userId);
    const coupon = await this.couponFor(couponId, couponType, userId);
    let deliveryCharge: unknown = 0;
    let cartBaseTotal: unknown = 0;
    let freeDeliveryLimit: unknown = 100000;
    if (!empty(storeId)) {
      deliveryCharge = await this.deliveryCharges(userId);
      cartBaseTotal = await this.baseTotal(userId, storeId);
      freeDeliveryLimit = await this.freeDeliveryLimit(storeId);
    }
    const actualDeliveryCharge = deliveryCharge;
    if (empty(deliveryCharge)) deliveryCharge = 0;
    if (empty(freeDeliveryLimit)) freeDeliveryLimit = 0;
    let freeDeliveryText = '';
    if (!empty(cartBaseTotal) && phpCompare(cartBaseTotal, freeDeliveryLimit) > 0) {
      deliveryCharge = 0;
      freeDeliveryText = 'You have unlocked the FREE Delivery';
    } else if (!empty(cartBaseTotal) && phpCompare(cartBaseTotal, freeDeliveryLimit) < 0) {
      const remain = phpSub(freeDeliveryLimit, cartBaseTotal);
      freeDeliveryText = `Add items worth ₹${phpStr(remain)} more & get FREE delivery.`;
    }

    const dc = sqlNumber(deliveryCharge);
    const head = [phpStr(freeDeliveryLimit), phpStr(actualDeliveryCharge)];
    const totalsNoCoupon = `count(uc.id) as totalItems`;
    const cartTotal = `SUM(${ITEM_TOTAL_CGST}) as cartTotal, SUM(${ITEM_COST}) as itemTotal,SUM(pp.price*uc.quantity) as itemsCost,(SUM(pp.price*uc.quantity) - SUM(${ITEM_COST})) as offerPrice`;
    const appShare = 'ROUND(SUM((CASE WHEN pp.offer>0 THEN ((uc.quantity*(pp.offer_price*(pp.gsp_percentage/100)))) ELSE ((uc.quantity*(pp.price*(pp.gsp_percentage/100)))) END))) as appShare';
    const qb = this.db.table('user_cart uc').leftJoin('product_price as pp', 'pp.id', 'uc.price_id');

    if (!empty(coupon) && (couponType === 'coupon' || couponType === 'promo')) {
      const isCoupon = couponType === 'coupon';
      const pct = sqlNumber(isCoupon ? coupon!.percentage : coupon!.offer_percentage);
      const maxLimit = sqlNumber(coupon!.max_limit);
      const totalRound = `ROUND(SUM(${ITEM_TOTAL_GST}))`;
      const itemsRound = `ROUND(SUM(${ITEM_COST}))`;
      const withCoupon = `ROUND(SUM((CASE WHEN pp.offer>0 THEN (((pp.offer_price-(pp.offer_price* (${pct}/100)))*uc.quantity)) ELSE (((pp.price - (pp.price* (${pct}/100)) )*uc.quantity)) END)))`;
      const totalWithCoupon = `ROUND(SUM(${ITEM_TOTAL_GST})) - (${totalRound} * (${pct}/100))`;
      const discountedTax = `SUM((CASE WHEN pp.offer>0 THEN ((uc.quantity*((pp.offer_price-(pp.offer_price* (${pct}/100)))*pp.c_gst/100))+(uc.quantity*((pp.offer_price-(pp.offer_price* (${pct}/100)))*pp.s_gst/100))) ELSE ((uc.quantity*((pp.price-(pp.price* (${pct}/100)))*pp.c_gst/100))+(uc.quantity*((pp.price-(pp.price* (${pct}/100)))*pp.s_gst/100))) END)) as taxTotal`;
      // PHP: the coupon branch wrote ">= max_limit max_limit else" (no THEN) — invalid SQL, kept.
      const cAmount = isCoupon
        ? `(CASE WHEN ROUND((${itemsRound} * (${pct}/100))) >= ${maxLimit} ${maxLimit} else ROUND((${itemsRound} * (${pct}/100))) END) as cAmount`
        : `(CASE WHEN ROUND((${itemsRound} * (${pct}/100))) >= ${maxLimit} THEN ${maxLimit} else ROUND((${itemsRound} * (${pct}/100))) END) as cAmount`;
      const typeColumns = isCoupon ? `'COUPON' as cType,? as refById` : `'PROMO' as cType,0 as refById`;
      const bindings = isCoupon ? [...head, phpStr(refId), freeDeliveryText] : [...head, freeDeliveryText];
      qb.select(
        this.db.raw(
          `? as freeDeliveryLimit, ? as actualDeliveryCharge, ${typeColumns},'YES' as cApplied,? as freeDeliveryMsg,${dc} as deliveryCharge,${cAmount},${pct} as cPercent,0 as cRPercent,${totalsNoCoupon},${cartTotal},${discountedTax}, ROUND(${totalWithCoupon}+${dc}) as totalRoundoff,ROUND(${withCoupon}) as totalWithCoupon${isCoupon ? '' : `,${appShare}`}`,
          bindings,
        ),
      );
    } else {
      qb.select(
        this.db.raw(
          `? as freeDeliveryLimit,? as actualDeliveryCharge,? as freeDeliveryMsg,'NA' as cType,0 as refById,'NO' as cApplied,0 as cAmount,0 as cPercent,0 as cRPercent,${totalsNoCoupon},${dc} as deliveryCharge,${cartTotal},SUM(${GST_TOTAL}) as taxTotal, ROUND(SUM(${ITEM_TOTAL_GST})+${dc}) as totalRoundoff,${appShare}`,
          [...head, freeDeliveryText],
        ),
      );
    }
    if (!empty(userId)) qb.where('uc.user_id', userId as string);
    const rows: Row[] = await qb;
    return rows[0] ?? null;
  }

  /** CartModel::isFirstOrder() */
  async isFirstOrder(userId: unknown): Promise<boolean> {
    if (empty(userId)) return true;
    const n = await this.db.countAllResults(this.db.table('user_order uc').where('uc.user_id', userId as string));
    return n === 0;
  }

  /** CartModel::isCouponApplied(): has this user's phone used the new-user coupon? */
  async isCouponApplied(userId: unknown): Promise<boolean> {
    if (empty(userId)) return false;
    const phone = await this.userPhone(userId);
    const n = await this.db.countAllResults(this.db.table('new_user_coupon_usage uc').where('uc.phone', phone));
    return n > 0;
  }

  /** CartModel::getRefBonus(): the referral percentages (first coupons_util row) or null. */
  async referralBonus(): Promise<Row | null> {
    const rows: Row[] = await this.db.table('coupons_util u').select('u.referral_percentage', 'u.referred_percentage', 'u.max_limit').limit(1);
    return rows[0] ?? null;
  }
}
