import { Injectable } from '@nestjs/common';
import { Db, legacyPaginate, legacyPaginateLoose, Row } from '../../common/database/db.service';
import {
  DbPaymentModel,
  FoPaymentModel,
  OrderModel,
  OrderStoreModel,
  StoreModel,
  StorePaymentModel,
  UserModel,
  UserWalletModel,
  WalletLogModel,
} from '../../common/database/models';
import { Models } from '../../common/database/models.service';
import { empty, phpAdd, phpCompare, phpMul, phpNumber, phpStr, phpSub, sqlNumber } from '../../common/php/php';
import { CartService } from '../cart/cart.service';

const ITEM_TOTAL_CGST =
  '(CASE WHEN pp.offer>0 THEN ((pp.offer_price*uc.quantity)+(uc.quantity*(pp.offer_price*pp.c_gst/100))) ELSE ((pp.price*uc.quantity)+(uc.quantity*(pp.price*pp.c_gst/100))) END)';
const ITEM_TOTAL_GST =
  '(CASE WHEN pp.offer>0 THEN ((pp.offer_price*uc.quantity)+(uc.quantity*(pp.offer_price*pp.c_gst/100))+(uc.quantity*(pp.offer_price*pp.s_gst/100))) ELSE ((pp.price*uc.quantity)+(uc.quantity*(pp.price*pp.c_gst/100))+(uc.quantity*(pp.price*pp.s_gst/100))) END)';
const ITEM_COST = '(CASE WHEN pp.offer>0 THEN ((pp.offer_price*uc.quantity)) ELSE ((pp.price*uc.quantity)) END)';
const GST_TOTAL =
  '(CASE WHEN pp.offer>0 THEN ((uc.quantity*(pp.offer_price*pp.c_gst/100))+(uc.quantity*(pp.offer_price*pp.s_gst/100))) ELSE ((uc.quantity*(pp.price*pp.c_gst/100))+(uc.quantity*(pp.price*pp.s_gst/100))) END)';

/** A computed amount written the way PHP bound a float (14 significant digits). */
const amount = (n: number) => phpStr(n);

/** Orders data access and payment-share bookkeeping (Models/OrderModel.php + Order controller helpers). */
@Injectable()
export class OrderService {
  constructor(private readonly models: Models, private readonly db: Db, private readonly cart: CartService) {}

  get orders() {
    return this.models.of(OrderModel);
  }
  get storeOrders() {
    return this.models.of(OrderStoreModel);
  }

  /** OrderModel::userInprogressOrderCount(): open orders (status 0–3), or "" without a user. */
  async inProgressCount(userId: unknown): Promise<number | string> {
    if (empty(userId)) return '';
    return this.db.countAllResults(this.db.table('user_order uc').where('uc.user_id', userId as string).whereIn('uc.order_status', ['1', '2', '3', '0']));
  }

  /** OrderModel::getList() */
  list(filters: Record<string, unknown>, limit: unknown, offset: unknown): Promise<Row[]> {
    const { userId, status, fromDate, toDate, area, storeId, frId } = filters;
    const qb = this.db
      .table('user_order uc')
      .leftJoin('order_address as oa', 'oa.order_id', 'uc.id')
      .leftJoin('store_order as so', 'so.order_id', 'uc.id')
      .leftJoin('store as s', 's.id', 'so.store_id')
      .leftJoin('user as u', 'u.id', 'uc.user_id');
    if (!empty(userId)) qb.joinRaw('LEFT JOIN order_rating orate ON orate.order_id = uc.id AND orate.user_id=?', [String(userId)]);
    else qb.leftJoin('order_rating as orate', 'orate.order_id', 'uc.id');
    qb.select(
      this.db.raw(
        'uc.*, oa.address,s.name as storeName,u.name as customerName,s.location_name as deliveryLocation,s.city as deliveryCity,s.id as storeId,orate.id as ratingId,orate.store_rating,orate.db_rating',
      ),
    );
    if (!empty(userId)) qb.where('uc.user_id', userId as string);
    if (!empty(frId)) qb.where('s.franchise_id', frId as string);
    if (!empty(area)) qb.where('s.location_name', area as string);
    if (!empty(storeId)) qb.where('s.id', storeId as string);
    if (!empty(status) || String(status ?? '') === '0') qb.where('uc.order_status', status as string);
    if (!empty(fromDate) && !empty(toDate)) {
      qb.whereRaw("DATE_FORMAT(uc.dated,'%Y-%m-%d') >= ?", [fromDate as string]).whereRaw("DATE_FORMAT(uc.dated,'%Y-%m-%d') <= ?", [toDate as string]);
    } else if (!empty(fromDate)) {
      qb.where('uc.dated', fromDate as string);
    }
    legacyPaginateLoose(qb, limit, offset);
    return qb.orderBy('uc.created_at', 'desc').groupBy('uc.id');
  }

  /** OrderStoreModel::getList(): a store's (or delivery boy's) orders. */
  storeOrderList(filters: Record<string, unknown>, limit: unknown, offset: unknown): Promise<Row[]> {
    const { storeId, assignedId, status, startDate, endDate } = filters;
    const qb = this.db
      .table('store_order uc')
      .leftJoin('store as s', 's.id', 'uc.store_id')
      .leftJoin('order_address as oa', 'oa.order_id', 'uc.order_id')
      .leftJoin('user_order as o', 'o.id', 'uc.order_id')
      .leftJoin('user as u', 'u.id', 'o.user_id')
      .leftJoin('user as dboy', 'dboy.id', 'uc.assigned_boy_id')
      .select(
        this.db.raw(
          'oa.landmark,u.name as customerName,s.name as store_name,o.payment_type,u.phone,uc.*, dboy.name as dbName,dboy.phone as dbPhone,dboy.db_latitude,dboy.db_longitude,o.coupon_applied,o.coupon_amount,o.coupon_type,o.coupon_code',
        ),
      );
    if (!empty(storeId)) qb.where('uc.store_id', storeId as string);
    if (!empty(assignedId)) qb.where('uc.assigned_boy_id', assignedId as string);
    if (!empty(startDate) && !empty(endDate)) {
      qb.whereRaw("DATE_FORMAT(uc.dated,'%Y-%m-%d') >= ?", [startDate as string]).whereRaw("DATE_FORMAT(uc.dated,'%Y-%m-%d') <= ?", [endDate as string]);
    }
    if (!empty(status) || String(status ?? '') === '0') qb.where('uc.status', status as string);
    legacyPaginate(qb, limit, offset);
    return qb.orderBy('uc.created_at', 'desc').groupBy('uc.id');
  }

  /** OrderModel::getOrdersCount(): a store's orders in a status over a date range, as a string ("0" → 0). */
  async ordersCount(storeId: unknown, range: unknown, startDate: unknown, endDate: unknown, status: string): Promise<string | number> {
    const qb = this.db.table('store_order so');
    const ranges: Record<string, string> = {
      today: 'date(so.dated)= CURDATE()',
      yesterday: 'date(so.dated)= CURDATE()-1',
      lastweek: 'YEARWEEK(so.dated)=YEARWEEK(NOW())-1',
      lastmonth: 'MONTH(so.dated)=MONTH(curdate())-1',
      threemonth: 'MONTH(so.dated)=MONTH(curdate())-3',
      sixmonth: 'MONTH(so.dated)=MONTH(curdate())-6',
      year: 'MONTH(so.dated)=MONTH(curdate())-12',
    };
    const key = String(range ?? '');
    if (ranges[key]) qb.whereRaw(ranges[key]);
    else if (key === 'custom' && !empty(startDate) && !empty(endDate)) {
      qb.whereRaw("DATE_FORMAT(so.dated,'%Y-%m-%d') >= ?", [startDate as string]).whereRaw("DATE_FORMAT(so.dated,'%Y-%m-%d') <= ?", [endDate as string]);
    }
    qb.where('so.status', status);
    if (!empty(storeId)) qb.where('so.store_id', storeId as string);
    const n = await this.db.countAllResults(qb);
    return n ? String(n) : 0;
  }

  /** Items and status log of one store's part of an order. */
  private async storeParts(stores: Row[], orderId: unknown): Promise<Row[]> {
    const out: Row[] = [];
    for (const store of stores) {
      const items = await this.db.table('order_item uc').where('uc.order_id', orderId as string).where('uc.store_id', store.store_id);
      const logQb = this.db.table('order_log uc').select('uc.*');
      if (!empty(orderId)) logQb.where('uc.order_id', orderId as string);
      if (!empty(store.store_id)) logQb.where('uc.store_id', store.store_id);
      out.push({ store, items, logs: await logQb });
    }
    return out;
  }

  /** OrderModel::getOrderInfo(): { info, address, storeItems, payment } ([] when there are no orders at all). */
  async orderInfo(orderId: unknown): Promise<Row | Row[]> {
    if (!(await this.hasRows('user_order'))) return [];
    const qb = this.db.table('user_order uc').leftJoin('user as u', 'u.id', 'uc.user_id').select(this.db.raw('u.name as customerName,u.phone,uc.*'));
    if (!empty(orderId)) qb.where('uc.id', orderId as string);
    const infoRows: Row[] = await qb.orderBy('uc.created_at', 'desc').groupBy('uc.id').limit(1);
    const addressRows: Row[] = await this.db.table('order_address uc').where('uc.order_id', (orderId ?? null) as string).limit(1);
    const stores: Row[] = await this.db
      .table('store_order uc')
      .leftJoin('store as oa', 'oa.id', 'uc.store_id')
      .leftJoin('user as u', 'u.id', 'uc.assigned_boy_id')
      .where('uc.order_id', (orderId ?? null) as string)
      .select(
        this.db.raw(
          'oa.name,oa.name,oa.latitude,oa.longitude,oa.location_name as city,u.name as dbName,u.phone as dbPhone,u.db_latitude,u.db_longitude,u.image_path,uc.*',
        ),
      );
    const payment: Row[] = await this.db.table('order_payment uc').where('uc.order_id', (orderId ?? null) as string);
    return {
      info: infoRows[0] ?? null,
      address: addressRows[0] ?? ((await this.hasRows('order_address')) ? null : []),
      storeItems: await this.storeParts(stores, orderId),
      payment,
    };
  }

  /** OrderModel::getStoresOrderItems(): one store's part of an order with items and log ([] when none). */
  async storeOrderItems(orderId: unknown, storeId: unknown): Promise<Row | Row[]> {
    const stores: Row[] = await this.db
      .table('store_order uc')
      .leftJoin('store as oa', 'oa.id', 'uc.store_id')
      .leftJoin('user_order as o', 'o.id', 'uc.order_id')
      .leftJoin('user as u', 'u.id', 'o.user_id')
      .leftJoin('user as dboy', 'dboy.id', 'uc.assigned_boy_id')
      .where('uc.order_id', (orderId ?? null) as string)
      .where('uc.store_id', (storeId ?? null) as string)
      .select(
        this.db.raw(
          'oa.name,oa.latitude,oa.longitude,oa.location_name as city,uc.*,u.id as userId,u.name as customerName,u.phone,o.payment_type,dboy.name as dbName,dboy.phone as dbPhone,dboy.db_latitude,dboy.db_longitude',
        ),
      );
    const parts = await this.storeParts(stores, orderId);
    return parts[0] ?? [];
  }

  /** OrderModel::getCartList(): cart lines with totals, tax and app share. */
  cartLines(userId: unknown): Promise<Row[]> {
    const qb = this.db
      .table('user_cart uc')
      .leftJoin('product_nutrition as p', 'p.id', 'uc.product_id')
      .leftJoin('product_price as pp', 'pp.id', 'uc.price_id')
      .leftJoin('store as s', 's.id', 'uc.store_id')
      .select(
        this.db.raw(
          `pp.product_id as prodId,pp.id as priceId,uc.id as cartId,uc.store_id,p.id as productId,uc.price_id,uc.quantity as cartQuantity,${ITEM_TOTAL_GST} as itemTotal,${ITEM_COST} as itemCost, (pp.price*uc.quantity) as itemQtyPrice,
p.product_name as name,p.description,p.image_path,pp.quantity as productQuantity,pp.price,pp.offer,pp.offer_price,pp.c_gst,pp.s_gst,${GST_TOTAL} as taxTotal,pp.measure,pp.qty,pp.max_quantity,pp.max_measure,p.subcategory_id,p.category_id,(CASE WHEN pp.offer>0 THEN ((uc.quantity*(pp.offer_price*(pp.gsp_percentage/100)))) ELSE ((uc.quantity*(pp.price*(pp.gsp_percentage/100)))) END) as appShare,0 as fShare`,
        ),
      );
    if (!empty(userId)) qb.where('uc.user_id', userId as string);
    return qb;
  }

  /** OrderModel::getCartStores(): distinct store ids in the user's cart. */
  cartStoreIds(userId: unknown): Promise<Row[]> {
    const qb = this.db.table('user_cart uc').distinct('uc.store_id');
    if (!empty(userId)) qb.where('uc.user_id', userId as string);
    return qb;
  }

  /** OrderModel::getCartTotal(): one store's cart totals. */
  async storeCartTotal(userId: unknown, storeId: unknown): Promise<Row | null> {
    const qb = this.db
      .table('user_cart uc')
      .leftJoin('product_price as pp', 'pp.id', 'uc.price_id')
      .select(
        this.db.raw(
          `count(uc.id) as totalItems,SUM(${ITEM_TOTAL_CGST}) as cartTotal, SUM((pp.price*uc.quantity)) as itemTotal,SUM(pp.price*uc.quantity) as itemsCost,(SUM(pp.price*uc.quantity) - SUM(${ITEM_COST})) as offerPrice,SUM(${GST_TOTAL}) as taxTotal,ROUND(SUM(${ITEM_COST})) as totalRoundoff`,
        ),
      );
    if (!empty(userId)) qb.where('uc.user_id', userId as string);
    if (!empty(storeId)) qb.where('uc.store_id', storeId as string);
    const rows: Row[] = await qb;
    return rows[0] ?? null;
  }

  /** OrderModel::getOrderStores() */
  orderStores(orderId: unknown): Promise<Row[]> {
    const qb = this.db.table('store_order uc').distinct('uc.store_id', 'uc.id', 'uc.assigned_boy_id');
    if (!empty(orderId)) qb.where('uc.order_id', orderId as string);
    return qb;
  }

  /** OrderModel::getUserTokens(): device token of a user, or of the user of a store ("" when none). */
  async userToken(userId: unknown, storeId: unknown): Promise<Row | ''> {
    const qb = this.db.table('user u').select('u.phone', 'u.id', 'u.organization_id', 'u.notification_token', 'u.os_type');
    if (!empty(userId)) qb.whereRaw('(u.id = ?)', [String(userId)]);
    if (!empty(storeId)) qb.whereRaw('(u.organization_id = ?)', [String(storeId)]);
    const rows: Row[] = await qb.limit(1);
    return rows[0] ?? '';
  }

  /** OrderModel::getAdminTokens(): the first admin's device token ("" when none). */
  async adminToken(): Promise<Row | ''> {
    const rows: Row[] = await this.db.table('user u').whereRaw("(u.role_id = '1')").select('u.phone', 'u.id', 'u.organization_id', 'u.notification_token', 'u.os_type').limit(1);
    return rows[0] ?? '';
  }

  /** OrderModel::getRefBonus(): referral settings with expiry days, or null. */
  async referralSettings(): Promise<Row | null> {
    const rows: Row[] = await this.db.table('coupons_util u').select('u.referral_percentage', 'u.referred_percentage', 'u.max_limit', 'u.expire_days').limit(1);
    return rows[0] ?? null;
  }

  /** Order::deductWallet(): debits the user's wallet and logs it (no wallet → nothing). */
  async debitWallet(amountValue: unknown, userId: unknown, reason: string): Promise<void> {
    const wallets = this.models.of(UserWalletModel);
    const rows = await wallets.findAll((qb) => qb.where('user_id', (userId ?? null) as string));
    if (!rows.length) return;
    await wallets.update(rows[0].id, { available_total: amount(phpSub(rows[0].available_total, amountValue)) });
    await this.models.of(WalletLogModel).insert({
      wallet_id: rows[0].id,
      type: 'DEBIT',
      user_id: userId,
      amount: amountValue,
      reason,
      ref_id: reason,
      note: '',
    });
  }

  /** Order::updateWallet(): credits the user's wallet (creating it) and logs it. */
  async creditWallet(amountValue: unknown, userId: unknown, reason: string): Promise<void> {
    const wallets = this.models.of(UserWalletModel);
    const rows = await wallets.findAll((qb) => qb.where('user_id', (userId ?? null) as string));
    let walletId: unknown;
    if (rows.length) {
      await wallets.update(rows[0].id, { available_total: amount(phpAdd(rows[0].available_total, amountValue)) });
      walletId = rows[0].id;
    } else {
      walletId = await wallets.insert({ user_id: userId, available_total: amountValue });
    }
    await this.models.of(WalletLogModel).insert({
      wallet_id: walletId,
      type: 'CREDIT',
      user_id: userId,
      amount: amountValue,
      reason,
      ref_id: reason,
      note: 'Order / Partial Order cancelled.',
    });
  }

  /**
   * Order::updateAppFoShare(): records how an order's money splits between
   * app, franchise owner (FO) and store, in payment_fo.
   */
  async recordPaymentShare(userId: unknown, storeId: unknown, couponId: unknown, couponType: unknown, orderId: unknown, storeOrderId: unknown): Promise<void> {
    const order = (await this.orders.find(orderId as string)) ?? {};
    const storeOrder = empty(storeOrderId) ? {} : ((await this.storeOrders.find(storeOrderId as string)) ?? {});
    const config: Row = (await this.cart.packageCharges(userId, storeId, couponId, couponType)) ?? {};
    const store: Row = (await this.models.of(StoreModel).find(storeId as string)) ?? {};
    const franchiseOwner = empty(store.franchise_id) ? null : await this.models.of(UserModel).find(store.franchise_id);

    const data: Row = {};
    data.total_app_share =
      phpCompare(order.delivery_charge, 0) > 0 ? amount(phpAdd(config.totalAppShare, order.delivery_charge)) : config.totalAppShare ?? null;
    data.delivery_charges = order.delivery_charge ?? null;
    data.actual_db_charge = store.delivery_charge ?? null;
    data.coupon_cost = order.coupon_amount ?? null;
    data.package_charge = config.packageCharge ?? null;
    data.platform_fee = config.platFormFee ?? null;
    const foChargesCost =
      phpNumber(data.total_app_share) - phpNumber(data.platform_fee) - phpNumber(data.package_charge) - phpNumber(data.coupon_cost) - phpNumber(data.actual_db_charge);
    let foId: unknown = 0;
    let foAmount = 0;
    if (!empty(franchiseOwner) && !empty(store.franchise_id)) {
      foId = store.franchise_id;
      foAmount = foChargesCost * (phpNumber(franchiseOwner!.fo_share) / 100);
    }
    data.final_app_amount = amount(foChargesCost - foAmount);
    data.fo_id = foId;
    data.order_id = orderId;
    data.dated = order.dated ?? null;
    data.order_amount = order.total_roundoff ?? null;
    data.fo_payment = amount(foAmount);
    data.app_payment = config.appShare ?? null;
    data.store_id = storeId;
    data.store_payment = amount(phpSub(phpSub(phpAdd(storeOrder.store_price, storeOrder.tax), config.appShare), config.couponCost));
    data.db_id = '';
    await this.models.of(FoPaymentModel).insert(data);
  }

  /** Order::updateAppPaymentShare(): on delivery, marks the order's share processed and adds it to the store and delivery-boy day totals. */
  async settleDeliveredOrder(orderId: unknown, storeId: unknown, deliveryBoyId: unknown): Promise<void> {
    const fo = this.models.of(FoPaymentModel);
    const share = await fo.first((qb) => qb.where('order_id', (orderId ?? null) as string));
    if (!share) return;
    await fo.update(share.id, { status: 'ORDER_PROCESSED', db_id: deliveryBoyId });

    const storePayments = this.models.of(StorePaymentModel);
    const day = await storePayments.first((qb) => qb.where('store_id', (storeId ?? null) as string).where('dated', share.dated ?? null));
    if (day) {
      await storePayments.update(day.id, {
        orders_count: amount(phpAdd(day.orders_count, 1)),
        orders_amount: amount(phpAdd(day.orders_amount, share.order_amount)),
        fo_payment: 0,
        app_payment: amount(phpAdd(day.app_payment, share.total_app_share)),
        store_payment: amount(phpAdd(day.store_payment, share.store_payment)),
      });
    } else {
      await storePayments.insert({
        store_id: storeId,
        dated: share.dated,
        orders_count: 1,
        orders_amount: share.order_amount,
        fo_payment: 0,
        app_payment: share.total_app_share,
        store_payment: share.store_payment,
      });
    }

    const boyPayments = this.models.of(DbPaymentModel);
    const boyDay = await boyPayments.first((qb) => qb.where('db_id', (deliveryBoyId ?? null) as string).where('dated', share.dated ?? null));
    if (boyDay) {
      await boyPayments.update(boyDay.id, {
        orders_count: amount(phpAdd(boyDay.orders_count, 1)),
        orders_amount: amount(phpAdd(boyDay.orders_amount, share.order_amount)),
        fo_payment: 0,
        // PHP added the share to orders_amount here (not app_payment); kept.
        app_payment: amount(phpAdd(boyDay.orders_amount, share.total_app_share)),
        store_payment: amount(phpAdd(boyDay.store_payment, share.store_payment)),
        delivery_charges: amount(phpAdd(boyDay.delivery_charges, share.actual_db_charge)),
      });
    } else {
      await boyPayments.insert({
        db_id: deliveryBoyId,
        dated: share.dated,
        orders_count: 1,
        orders_amount: share.order_amount,
        fo_payment: 0,
        app_payment: share.total_app_share,
        store_payment: share.store_payment,
        delivery_charges: share.actual_db_charge,
      });
    }
  }

  /**
   * OrderModel::getCartTotalWithoutCoupon() — the older 3-argument variant
   * used only by Order/orderCouponTest (delivery charge defaults to 15).
   */
  async legacyCheckoutTotals(userId: unknown, couponId: unknown, couponType: unknown): Promise<Row | null> {
    const refId = await this.cart.referredBy(userId);
    let coupon: Row | null = null;
    if (!empty(couponId) && couponType === 'coupon') coupon = await this.cart.couponById(couponId);
    else if (!empty(couponId) && couponType === 'promo') {
      const rows: Row[] = await this.db
        .table('promocode uc')
        .leftJoin('user_promocode as up', 'up.promo_id', 'uc.id')
        .whereRaw("(CASE WHEN uc.unique_user='YES' THEN NOT EXISTS(SELECT * from user_promocode WHERE (promo_id=uc.id and user_id=?)) ELSE uc.unique_user='NO' END)", [
          (userId ?? null) as string | null,
        ])
        .select('uc.*')
        .where('uc.code', couponId as string)
        .limit(1);
      coupon = rows[0] ?? null;
    }
    let deliveryCharge: unknown = await this.cart.deliveryCharges(userId);
    if (empty(deliveryCharge)) deliveryCharge = 15;
    const dc = sqlNumber(deliveryCharge);
    const qb = this.db.table('user_cart uc').leftJoin('product_price as pp', 'pp.id', 'uc.price_id');
    const common = `count(uc.id) as totalItems,SUM(${ITEM_TOTAL_CGST}) as cartTotal, SUM(${ITEM_COST}) as itemTotal,SUM(pp.price*uc.quantity) as itemsCost,(SUM(pp.price*uc.quantity) - SUM(${ITEM_COST})) as offerPrice`;
    if (coupon && (couponType === 'coupon' || couponType === 'promo')) {
      const isCoupon = couponType === 'coupon';
      const pct = sqlNumber(isCoupon ? coupon.percentage : coupon.offer_percentage);
      const maxLimit = sqlNumber(coupon.max_limit);
      const totalRound = `ROUND(SUM(${ITEM_TOTAL_GST}))`;
      const itemsRound = `ROUND(SUM(${ITEM_COST}))`;
      const withCoupon = `ROUND(SUM((CASE WHEN pp.offer>0 THEN (((pp.offer_price-(pp.offer_price* (${pct}/100)))*uc.quantity)) ELSE (((pp.price - (pp.price* (${pct}/100)) )*uc.quantity)) END)))`;
      const totalWithCoupon = `ROUND(SUM(${ITEM_TOTAL_GST})) - (${totalRound} * (${pct}/100))`;
      const discountedTax = `SUM((CASE WHEN pp.offer>0 THEN ((uc.quantity*((pp.offer_price-(pp.offer_price* (${pct}/100)))*pp.c_gst/100))+(uc.quantity*((pp.offer_price-(pp.offer_price* (${pct}/100)))*pp.s_gst/100))) ELSE ((uc.quantity*((pp.price-(pp.price* (${pct}/100)))*pp.c_gst/100))+(uc.quantity*((pp.price-(pp.price* (${pct}/100)))*pp.s_gst/100))) END)) as taxTotal`;
      const discount = `ROUND((${itemsRound} * (${pct}/100)))`;
      const head = isCoupon ? `'COUPON' as cType,? as refById` : `'PROMO' as cType,0 as refById`;
      qb.select(
        this.db.raw(
          `${head},'YES' as cApplied,${dc} as deliveryCharge,(CASE WHEN ${discount} >= ${maxLimit} THEN ${discount} else ${discount} END) as cAmount,${pct} as cPercent,0 as cRPercent,${common},${discountedTax}, ROUND(${totalWithCoupon}+${dc}) as totalRoundoff,ROUND(${withCoupon}) as totalWithCoupon`,
          isCoupon ? [phpStr(refId)] : [],
        ),
      );
    } else {
      qb.select(
        this.db.raw(
          `'NA' as cType,0 as refById,'NO' as cApplied,0 as cAmount,0 as cPercent,0 as cRPercent,count(uc.id) as totalItems,${dc} as deliveryCharge,SUM(${ITEM_TOTAL_CGST}) as cartTotal, SUM(${ITEM_COST}) as itemTotal,SUM(pp.price*uc.quantity) as itemsCost,(SUM(pp.price*uc.quantity) - SUM(${ITEM_COST})) as offerPrice,SUM(${GST_TOTAL}) as taxTotal, ROUND(SUM(${ITEM_TOTAL_GST})+${dc}) as totalRoundoff`,
        ),
      );
    }
    if (!empty(userId)) qb.where('uc.user_id', userId as string);
    const rows: Row[] = await qb;
    return rows[0] ?? null;
  }

  private async hasRows(table: string): Promise<boolean> {
    return (await this.db.table(table).select(this.db.raw('1')).limit(1)).length > 0;
  }
}

/** amount × 100 for Razorpay, as PHP computed and printed it. */
export function toPaise(rupees: unknown): number {
  return Number(phpStr(phpMul(rupees, 100)));
}
