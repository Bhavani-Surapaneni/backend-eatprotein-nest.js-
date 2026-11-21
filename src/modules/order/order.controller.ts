import { Controller, Header, Logger } from '@nestjs/common';
import { AppConfig } from '../../config/app-config';
import { Row } from '../../common/database/db.service';
import {
  CartModel,
  CouponModel,
  CouponUsageModel,
  OrderAddressModel,
  OrderItemModel,
  OrderLogModel,
  OrderPayModel,
  PromoCodeModel,
  StoreModel,
  UserPromoCodeModel,
} from '../../common/database/models';
import { Models } from '../../common/database/models.service';
import { requireJsonBody, requireMethod } from '../../common/http/legacy';
import { LegacyRequest } from '../../common/http/legacy-request';
import { Legacy, LegacyRoute } from '../../common/http/legacy-route.decorator';
import { Http, Msg } from '../../common/http/messages';
import { R } from '../../common/http/reply';
import { phpDate, strtotime } from '../../common/php/date';
import { at, empty, floatval, phpAdd, phpStr } from '../../common/php/php';
import { listReply } from '../catalog/sub-category.controller';
import { CartService } from '../cart/cart.service';
import { MailService } from '../notifications/mail.service';
import { NotificationsService } from '../notifications/notifications.service';
import { RazorpayService } from '../notifications/razorpay.service';
import { UserService } from '../user/user.service';
import { OrderService, toPaise } from './order.service';

const TITLE = 'EatProtein Orders';

interface EmailItem {
  product_name: string;
  quantity: number;
  price: number;
  offer_price: number;
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');

/**
 * Controllers/Order.php.
 * Not ported (test endpoints): updateOrderShare (wrote a payment row with
 * fixed test values) and sendMailTest (always failed: missing argument).
 */
@Controller('Order')
export class OrderController {
  private readonly logger = new Logger('Order');

  constructor(
    private readonly service: OrderService,
    private readonly cart: CartService,
    private readonly users: UserService,
    private readonly models: Models,
    private readonly notifications: NotificationsService,
    private readonly mail: MailService,
    private readonly razorpay: RazorpayService,
    private readonly config: AppConfig,
  ) {}

  /** POST { userId }: the cart lines that would be ordered. */
  @LegacyRoute('cartTotal')
  async cartTotal(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req);
    return R.saved(await this.service.cartLines(at(input, 'userId')));
  }

  /**
   * Places the user's cart as an order: totals (with coupon/promo), address,
   * one store order per store, payments (wallet debit / Razorpay capture),
   * items, payment-share row, then clears the cart, notifies and emails.
   */
  @LegacyRoute('placeOrder')
  async placeOrder(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req);
    const userId = at(input, 'userId');
    const data: Row = {};
    const addressData: Row = {};
    const cId = !empty(input.cId) ? input.cId : '';
    const cType = !empty(input.cType) ? input.cType : '';
    const storeId = !empty(input.storeId) ? input.storeId : '1';
    if (!empty(input.userId)) data.user_id = input.userId;

    const price: Row = (await this.cart.checkoutTotals(userId, cId, cType, storeId)) ?? {};
    data.total_items = price.totalItems ?? null;
    data.cart_total = price.cartTotal ?? null;
    data.items_cost = price.itemsCost ?? null;
    data.offer_price = price.offerPrice ?? null;
    data.item_total = price.itemTotal ?? null;
    data.total_tax = price.taxTotal ?? null;
    data.total_roundoff = price.totalRoundoff ?? null;
    data.coupon_applied = price.cApplied ?? null;
    data.coupon_percentage = price.cPercent ?? null;
    data.coupon_amount = price.cAmount ?? null;
    data.refer_id = price.refById ?? null;
    data.refer_percent = price.cRPercent ?? null;
    data.delivery_charge = price.deliveryCharge ?? null;
    if (!empty(price.cType)) {
      data.coupon_type = price.cType;
      data.coupon_code = at(input, 'cId');
    } else if (!empty(input.cType)) {
      data.coupon_type = input.cType;
    }
    const totalRoundoff = price.totalRoundoff ?? null;

    let address: Row | null = null;
    if (!empty(input.addressId)) {
      data.address_id = input.addressId;
      address = await this.users.address(input.addressId);
      addressData.address = address?.address ?? null;
      addressData.landmark = address?.flat_apartment ?? null;
      addressData.latitude = address?.latitude ?? null;
      addressData.longitude = address?.longitude ?? null;
    }
    if (!empty(input.paymentType)) data.payment_type = input.paymentType;
    if (!empty(input.status)) data.status = input.status;

    const orderId = await this.service.orders.insert(data);
    data.id = orderId;

    await this.applyCouponUsage(data, input, userId, cId, orderId);

    addressData.order_id = orderId;
    await this.models.of(OrderAddressModel).insert(addressData);

    const emailStores: Record<string, { name: string; location_name: string }> = {};
    const emailItems: Record<string, EmailItem[]> = {};
    let storeOrderId: unknown = '';
    for (const cartStore of await this.service.cartStoreIds(userId)) {
      const storePrice: Row = (await this.service.storeCartTotal(userId, cartStore.store_id)) ?? {};
      storeOrderId = await this.service.storeOrders.insert({
        order_id: orderId,
        store_id: cartStore.store_id,
        store_price: storePrice.totalRoundoff ?? null,
        items_price: storePrice.itemTotal ?? null,
        offer_price: storePrice.offerPrice ?? null,
        total_price: storePrice.itemTotal ?? null,
        tax: storePrice.taxTotal ?? null,
      });
      await this.models.of(OrderLogModel).insert({
        order_id: orderId,
        store_id: cartStore.store_id,
        status: '0',
        status_text: 'Order Placed',
        updated_by: userId,
        notes: 'Order placed by user.',
      });
      const storeUser = await this.service.userToken('', cartStore.store_id);
      if (storeUser) await this.notifications.send(storeUser.notification_token, TITLE, 'New Order Request');
      const store = (await this.models.of(StoreModel).find(cartStore.store_id)) ?? {};
      emailStores[String(cartStore.store_id)] = { name: store.name ?? '', location_name: store.location_name ?? '' };
    }

    const payData: Row = { order_id: orderId };
    const payments = Array.isArray(input.orderPay) ? input.orderPay : input.orderPay && typeof input.orderPay === 'object' ? Object.values(input.orderPay) : [];
    for (const pay of payments as Row[]) {
      if (!empty(pay.refId)) payData.ref_id = pay.refId;
      if (!empty(pay.payPartner)) payData.pay_partner = pay.payPartner;
      if (!empty(pay.amount)) payData.amount = pay.amount;
      if (!empty(pay.notes)) payData.notes = pay.notes;
      if (!empty(pay.paymentType)) {
        payData.pay_mode = pay.paymentType;
        if (pay.paymentType === 'WALLET') await this.service.debitWallet(pay.amount, userId, `Order Placed ${phpStr(orderId)}`);
        // A failed capture failed the request, after the order rows above were written (as in PHP).
        if (pay.paymentType === 'ONLINE') await this.razorpay.capture(String(pay.refId ?? ''), toPaise(totalRoundoff));
      }
      await this.models.of(OrderPayModel).insert(payData);
    }

    const itemData: Row = {};
    for (const line of await this.service.cartLines(userId)) {
      Object.assign(itemData, {
        order_id: orderId,
        store_id: line.store_id,
        name: line.name,
        product_id: line.prodId,
        price_id: line.priceId,
        quantity: line.cartQuantity,
        measure: line.productQuantity,
        total_price: line.itemTotal,
        price: line.price,
        c_gst: line.c_gst,
        s_gst: line.s_gst,
        total_tax: line.taxTotal,
        offer_price: line.offer_price,
        item_total: line.itemTotal,
        app_share: line.appShare,
        f_share: 0,
      });
      await this.models.of(OrderItemModel).insert(itemData);
      (emailItems[String(line.store_id)] ??= []).push({
        product_name: line.name ?? '',
        quantity: floatval(line.cartQuantity ?? 0),
        price: floatval(line.price ?? 0),
        offer_price: floatval(line.offer_price ?? 0),
      });
    }

    await this.service.recordPaymentShare(userId, storeId, cId, cType, orderId, storeOrderId);
    await this.models.of(CartModel).deleteWhere((qb) => qb.where('user_id', (userId ?? null) as string));

    const customerToken = await this.service.userToken(userId, '');
    if (customerToken) await this.notifications.send(customerToken.notification_token, TITLE, 'Your order placed successfuly');

    const customer = address ?? {};
    const customerAddress = [String(customer.flat_apartment ?? '').trim(), String(addressData.address ?? '').trim()].filter((v) => v !== '').join(', ');
    for (const [storeKey, items] of Object.entries(emailItems)) {
      const store = emailStores[storeKey] ?? { name: '', location_name: '' };
      await this.sendOrderEmail(store.name, store.location_name, items, String(customer.name ?? ''), String(customer.phone ?? ''), String(customer.email ?? ''), customerAddress, orderId);
    }
    return R.saved(data);
  }

  /** Coupon bookkeeping after an order: FIRST (referral reward), COUPON (used up) or PROMO (usage counted). */
  private async applyCouponUsage(data: Row, input: Row, userId: unknown, cId: unknown, orderId: unknown): Promise<void> {
    if (data.coupon_applied !== 'YES') return;
    if (data.coupon_type === 'FIRST') {
      const settings = await this.service.referralSettings();
      const expireDays = settings?.expire_days ?? '';
      const expires = phpDate('Y-m-d', strtotime(`+${expireDays} days`) || 0);
      await this.models.of(CouponModel).insert({
        refer_id: userId,
        user_id: data.refer_id,
        percentage: data.refer_percent,
        max_limit: settings?.max_limit ?? null,
        expire_date: expires,
        order_id: orderId,
      });
      await this.models.of(CouponUsageModel).insert({ user_id: userId, coupon_code: data.refer_id, phone: await this.cart.userPhone(userId) });
    } else if (data.coupon_type === 'COUPON') {
      await this.models.of(CouponModel).deleteWhere((qb) => qb.where('id', (cId ?? null) as string));
    } else if (data.coupon_type === 'PROMO' && !empty(input.cId)) {
      const promos = this.models.of(PromoCodeModel);
      const promo = await promos.first((qb) => qb.where('code', input.cId));
      if (promo) {
        await promos.updateWhere((qb) => qb.where('id', promo.id), { used_count: phpStr(phpAdd(promo.used_count, 1)) });
        await this.models.of(UserPromoCodeModel).insert({ user_id: userId, promo_id: promo.id, user_phone: await this.cart.userPhone(userId) });
      }
    }
  }

  /** Order::sendMail(): "New Order Received" to the support list (failures are logged, never fatal). */
  private async sendOrderEmail(
    storeName: string,
    locationName: string,
    items: EmailItem[],
    customerName: string,
    customerPhone: string,
    customerEmail: string,
    customerAddress: string,
    orderId: unknown,
  ): Promise<void> {
    let rows = '';
    let total = 0;
    for (const item of items) {
      const price = item.offer_price > 0 ? item.offer_price : item.price;
      const lineTotal = item.quantity * price;
      total += lineTotal;
      rows += `\n<tr>\n<td>${item.product_name}</td>\n<td>${phpStr(item.quantity)}</td>\n<td>₹${phpStr(price)}</td>\n<td>₹${phpStr(lineTotal)}</td>\n</tr>\n`;
    }
    const html = `
<h2>New Order Received</h2>
<p><b>Order ID:</b> #${escapeHtml(phpStr(orderId))}</p>
<p><b>Store:</b> ${storeName}</p>
<p><b>Location:</b> ${locationName}</p>
<h3>Customer Details:</h3>
<p><b>Name:</b> ${customerName}</p>
<p><b>Phone:</b> ${customerPhone}</p>
<p><b>Email:</b> ${customerEmail}</p>
<p><b>Delivery Address:</b> ${customerAddress}</p>
<h3>Ordered Items:</h3>
<table border='1' cellpadding='10' cellspacing='0'>
<tr><th>Product</th><th>Quantity</th><th>Price</th><th>Subtotal</th></tr>
${rows}
</table>
<h3>Total Amount: ₹${phpStr(total)}</h3>
`;
    try {
      await this.mail.sendHtml(this.config.mail.orderRecipients, `New Order Received - #${phpStr(orderId)}`, html);
    } catch (error) {
      this.logger.error(`Order email failed for order ${orderId}: ${(error as Error).message}`);
    }
  }

  /** Debug output kept as plain text: "<expiry date> MAX LIMIT <expire_days>". */
  @LegacyRoute('getRefBouns')
  @Header('Content-Type', 'text/html; charset=UTF-8')
  async getRefBouns(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const settings = await this.service.referralSettings();
    // PHP read $refPercent->expire_days on null when there was no row: a 500. Kept.
    if (!settings) throw new Error('Attempt to read property "expire_days" on null');
    const days = settings.expire_days ?? '';
    return `${phpDate('Y-m-d', strtotime(`+${days} days`) || 0)} MAX LIMIT ${days}`;
  }

  /** The older totals calculation (delivery charge 15 by default); storeId was read from cType. */
  @LegacyRoute('orderCouponTest')
  async orderCouponTest(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const totals = await this.service.legacyCheckoutTotals(req.getVar('userId'), req.getVar('cId'), req.getVar('cType'));
    return R.result(true, totals, 'Retrived Successfully.', Http.OK);
  }

  /** GET ?orderId&userId&cancelBy: cancels every store part; non-COD orders are refunded to the wallet. */
  @LegacyRoute('cancelOrder')
  async cancelOrder(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const orderId = req.getVar('orderId');
    const userId = req.getVar('userId');
    const cancelBy = req.getVar('cancelBy');
    const update = { order_status: '6' };
    await this.service.orders.update(orderId, update);
    for (const part of await this.service.orderStores(orderId)) {
      await this.service.storeOrders.update(part.id, { status: 6 });
      await this.models.of(OrderLogModel).insert({
        order_id: orderId,
        store_id: part.store_id,
        status: '6',
        status_text: 'Order cancelled.',
        updated_by: cancelBy,
        notes: 'Order Cancelled.',
      });
      const storeUser = await this.service.userToken('', part.store_id);
      if (storeUser && String(userId ?? '') === String(cancelBy ?? '')) await this.notifications.send(storeUser.notification_token, TITLE, 'Order cancelled');
    }
    const order = await this.service.orders.find(orderId);
    if (String(order?.payment_type ?? '') !== 'COD') {
      await this.service.creditWallet(order?.total_roundoff ?? null, userId, `Cancelled Order ID :${phpStr(orderId)}`);
    }
    const customer = await this.service.userToken(userId, '');
    const message = String(userId ?? '') === String(cancelBy ?? '') ? 'Your order cancelled.' : 'Regret for the inconvenience. Your order was canceled by Store.';
    if (customer) await this.notifications.send(customer.notification_token, TITLE, message);
    const admin = await this.service.adminToken();
    if (admin) await this.notifications.send(admin.notification_token, TITLE, 'Order cancelled.');
    return R.result(true, update, 'Order Canceled Successfully.', Http.OK);
  }

  /** GET ?orderId&storeId&userId&cancelBy: cancels one store's part (non-COD: its price back to the wallet). */
  @LegacyRoute('cancelStoreOrder')
  async cancelStoreOrder(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const orderId = req.getVar('orderId');
    const storeId = req.getVar('storeId');
    const userId = req.getVar('userId');
    const cancelBy = req.getVar('cancelBy');
    const update = { status: '6' };
    const parts = await this.service.storeOrders.findAll((qb) => qb.where('order_id', orderId ?? null).where('store_id', storeId ?? null));
    await this.service.storeOrders.update(parts[0]?.id ?? null, update);
    await this.models.of(OrderLogModel).insert({
      order_id: orderId,
      store_id: storeId,
      status: '6',
      status_text: 'Store Order cancelled.',
      updated_by: cancelBy,
      notes: 'Store Order Cancelled.',
    });
    const order = await this.service.orders.find(orderId);
    if (String(order?.payment_type ?? '') !== 'COD') {
      await this.service.creditWallet(parts[0]?.store_price ?? null, userId, `Cancelled Order ID : ${phpStr(orderId)} , Store ID: ${phpStr(storeId)}`);
    }
    return R.result(true, update, 'Order Canceled Successfully.', Http.OK);
  }

  /**
   * POST { orderId, userId, status, dbId?, updatedBy?, statusText?, notes? }:
   * moves every store part to the status (2 = assigned to a delivery boy,
   * 1 = accepted, 4 = delivered → payment shares settled) and notifies.
   */
  @LegacyRoute('updateOrder')
  async updateOrder(@Legacy() req: LegacyRequest) {
    const input = requireJsonBody(req);
    const orderId = at(input, 'orderId');
    const dbId = input.dbId ?? 0;
    const updatedBy = input.updatedBy ?? 0;
    const userId = at(input, 'userId');
    const status = at(input, 'status');
    const statusText = input.statusText ?? '';
    const notes = input.notes ?? '';
    const statusKey = phpStr(status);
    const update = { order_status: status };
    await this.service.orders.update(orderId, update);
    for (const part of await this.service.orderStores(orderId)) {
      const partUpdate: Row = { status };
      if (!empty(dbId) && statusKey === '2') partUpdate.assigned_boy_id = dbId;
      if (!empty(updatedBy) && statusKey === '1') partUpdate.accepted_manager_id = updatedBy;
      await this.service.storeOrders.update(part.id, partUpdate);
      await this.models.of(OrderLogModel).insert({
        order_id: orderId,
        store_id: part.store_id,
        status,
        status_text: statusText,
        updated_by: updatedBy,
        notes,
      });
      if (statusKey === '4') await this.service.settleDeliveredOrder(orderId, part.store_id, part.assigned_boy_id);
    }
    if (!empty(dbId) && statusKey === '2') {
      const boy = await this.service.userToken(dbId, '');
      if (boy) await this.notifications.send(boy.notification_token, TITLE, 'New order assigned to you.');
    }
    const customer = await this.service.userToken(userId, '');
    if (customer) await this.notifications.send(customer.notification_token, TITLE, String(statusText));
    return R.result(true, update, 'Order Updated Successfully.', Http.OK);
  }

  @LegacyRoute('list')
  async list(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const filters = {
      userId: req.getVar('userId'),
      status: req.getVar('status'),
      fromDate: req.getVar('fromDate') ?? '',
      toDate: req.getVar('toDate') ?? '',
      area: req.getVar('area') ?? '',
      storeId: req.getVar('storeId') ?? '',
      frId: req.getVar('frId') ?? '',
    };
    return listReply(await this.service.list(filters, req.getVar('limit'), req.getVar('offset')));
  }

  @LegacyRoute('storeOrdersCount')
  async storeOrdersCount(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const args = [req.getVar('storeId'), req.getVar('range'), req.getVar('startDate'), req.getVar('endDate')] as const;
    const count = (status: string) => this.service.ordersCount(...args, status);
    return R.ok({
      received: await count('0'),
      accepted: await count('1'),
      shipped: await count('3'),
      delivered: await count('4'),
      cancelled: await count('6'),
    });
  }

  @LegacyRoute('storeOrders')
  async storeOrders(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const filters = {
      storeId: req.getVar('storeId'),
      assignedId: req.getVar('assignedId'),
      status: req.getVar('status'),
      startDate: req.getVar('startDate'),
      endDate: req.getVar('endDate'),
    };
    return listReply(await this.service.storeOrderList(filters, req.getVar('limit'), req.getVar('offset')));
  }

  @LegacyRoute('orderInfo')
  async orderInfo(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    const info = await this.service.orderInfo(req.getVar('orderId'));
    if (!empty(info)) return R.ok(info);
    return R.result(false, null, Msg.NO_RECORDS, Http.OK, Http.NO_CONTENT);
  }

  @LegacyRoute('getStoresOrderItems')
  async getStoresOrderItems(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return listReply(await this.service.storeOrderItems(req.getVar('orderId'), req.getVar('storeId')));
  }

  @LegacyRoute('userInprogressOrderCount')
  async userInprogressOrderCount(@Legacy() req: LegacyRequest) {
    requireMethod(req, 'get');
    return R.result(true, await this.service.inProgressCount(req.getVar('userId')), 'Order Info.', Http.OK);
  }
}

