import { Injectable, Logger } from '@nestjs/common';
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { round } from '../../common/php/php';
import { AppConfig } from '../../config/app-config';
import { ApiError } from '../nutrition/core/api-error';
import { NutritionDb } from '../nutrition/core/nutrition-db';
import { NotificationsService } from '../notifications/notifications.service';
import { RazorpayService } from '../notifications/razorpay.service';
import * as Schedule from './schedule';

type Row = Record<string, any>;
type Line = Row & { product_id: number; price_id: number; quantity: number; line_total: number };

const num = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};
const int = (v: unknown): number => Math.trunc(num(v));
const mbSubstr = (s: string, n: number) => [...s].slice(0, n).join('');
const uuid = () => randomUUID();
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const nowDb = () => NutritionDb.now();
const errorName = (e: unknown) => (e instanceof Error ? e.constructor.name : typeof e);

function problem(field: string, code: string, message: string) {
  return { field, code, message, legacy: `${field} ${message}` };
}

/* ───────────── Pricing ───────────── */

export type Pack = Row & { sellable: boolean; available: boolean; unavailableReason: string | null };

@Injectable()
export class PricingService {
  constructor(private readonly db: NutritionDb) {}

  /** Packs by price id, with whether they can be sold and delivered now. */
  async packs(priceIds: number[]): Promise<Map<number, Pack>> {
    const out = new Map<number, Pack>();
    if (!priceIds.length) return out;
    const rows = await this.db.rows(
      `SELECT pp.id AS price_id, pp.product_id, pp.store_id, pp.quantity AS pack, pp.price, pp.offer, pp.offer_price,
        pp.c_gst, pp.s_gst, pp.gsp_percentage, pp.status AS pack_status,
        p.product_name, p.image_path, p.status AS product_status,
        s.name AS store_name, s.status AS store_status,
        (SELECT MAX(sp.status = 'YES' AND sp.product_availability = 'YES') FROM store_product sp
          WHERE sp.store_id = pp.store_id AND sp.product_id = pp.product_id) AS listed,
        (SELECT MAX(sp.status = 'YES' AND sp.product_availability = 'YES' AND sp.stock_availability = 'YES') FROM store_product sp
          WHERE sp.store_id = pp.store_id AND sp.product_id = pp.product_id) AS in_stock
       FROM product_price pp
       JOIN product_nutrition p ON p.id = pp.product_id
       LEFT JOIN store s ON s.id = pp.store_id
       WHERE pp.id IN ${NutritionDb.in(priceIds)}`,
      priceIds,
    );
    for (const r of rows) {
      let reason: string | null = null;
      if (r.product_status !== 'ACTIVE' || r.pack_status !== 'YES') reason = 'This product is no longer sold';
      else if (r.store_status !== 'YES') reason = 'This store is not taking orders';
      else if (!int(r.listed)) reason = 'This product is not available at this store';
      const sellable = reason === null;
      if (sellable && !int(r.in_stock)) reason = 'This product is out of stock';
      out.set(int(r.price_id), { ...r, sellable, available: reason === null, unavailableReason: reason });
    }
    return out;
  }

  static unitPrice(pack: Row): number {
    return num(pack.offer) > 0 ? num(pack.offer_price) : num(pack.price);
  }

  static pricePerItem(pack: Row): number {
    const unit = PricingService.unitPrice(pack);
    return round(unit + (unit * (num(pack.c_gst) + num(pack.s_gst))) / 100, 2);
  }

  static line(pack: Row, quantity: number): Line {
    const unit = PricingService.unitPrice(pack);
    const tax = (quantity * unit * (num(pack.c_gst) + num(pack.s_gst))) / 100;
    return {
      product_id: int(pack.product_id),
      price_id: int(pack.price_id),
      product_name: String(pack.product_name ?? ''),
      pack: String(pack.pack ?? ''),
      quantity,
      mrp: round(num(pack.price), 2),
      unit_price: round(unit, 2),
      c_gst: num(pack.c_gst),
      s_gst: num(pack.s_gst),
      item_cost: quantity * unit,
      mrp_cost: quantity * num(pack.price),
      tax,
      line_total: round(quantity * unit + tax, 2),
      app_share: (quantity * unit * num(pack.gsp_percentage)) / 100,
    };
  }

  /** The amount charged for the lines, rounded to whole rupees. */
  static total(lines: Row[]): number {
    let s = 0;
    for (const l of lines) s += l.item_cost !== undefined && l.item_cost !== null ? l.item_cost + l.tax : num(l.line_total);
    return round(s);
  }
}

/* ───────────── Deliveries ───────────── */

const REASONS: Record<string, string> = {
  CUSTOMER: 'Skipped by you',
  PAUSED: 'Subscription paused',
  HOLIDAY: 'No delivery on this holiday',
  SUBSCRIPTION_CANCELLED: 'Subscription cancelled',
  ORDER_CANCELLED: 'The order for this day was cancelled',
  PRODUCTS_UNAVAILABLE: 'The products were not available on this day',
  OUT_OF_STOCK: 'The products were out of stock on this day',
  ADDRESS_UNAVAILABLE: 'The delivery address was removed',
  INSUFFICIENT_WALLET_BALANCE: 'Not enough wallet balance to pay for this day',
  MISSED_SCHEDULE: 'This day could not be scheduled in time',
  PAYMENT_MISSING: 'The plan payment was not found',
};

export function reasonText(code: string | null, reason: string | null): string | null {
  if (code === null) return reason;
  if (code === 'CUSTOMER' && reason) return reason;
  const text = REASONS[code] ?? code;
  return code === 'HOLIDAY' && reason ? `${text}: ${reason}` : text;
}

export const openPaymentStatus = (sub: Row): string => ((sub.payment_method ?? '') === 'ONLINE' ? 'PAID' : 'PENDING');
export const isPlan = (sub: Row | null): boolean => !!sub && sub.plan_deliveries !== undefined && sub.plan_deliveries !== null;
export const alternateFrom = (sub: Row): string | null => ((sub.schedule_type ?? '') === 'ALTERNATE_DAYS' ? sub.start_date : null);

@Injectable()
export class DeliveriesService {
  constructor(
    private readonly db: NutritionDb,
    private readonly pricing: PricingService,
  ) {}

  /** Copies the status of each day's order (delivered, cancelled...) onto the delivery. */
  async syncFromOrders(subscriptionId: string | null = null, userId: number | null = null): Promise<number> {
    const status = "CASE o.order_status WHEN 4 THEN 'DELIVERED' WHEN 6 THEN 'CANCELLED' WHEN 2 THEN 'OUT_FOR_DELIVERY' WHEN 3 THEN 'OUT_FOR_DELIVERY' ELSE 'CONFIRMED' END";
    const payment = `CASE WHEN o.order_status = 4 THEN 'PAID'
      WHEN o.order_status = 6 THEN IF(o.payment_type = 'COD', 'NOT_REQUIRED', 'REFUNDED')
      WHEN o.payment_type = 'COD' THEN 'PENDING' ELSE 'PAID' END`;
    const binds: unknown[] = [nowDb()];
    let where = '';
    if (subscriptionId !== null) {
      where = 'AND d.subscription_id = ?';
      binds.push(subscriptionId);
    }
    if (userId !== null) {
      where += ' AND d.subscription_id IN (SELECT id FROM subscriptions WHERE user_id = ?)';
      binds.push(userId);
    }
    const changed = await this.db.exec(
      `UPDATE subscription_deliveries d JOIN user_order o ON o.id = d.order_id
       SET d.reason_code = IF(o.order_status = 6, 'ORDER_CANCELLED', d.reason_code),
           d.status = ${status}, d.payment_status = ${payment}, d.updated_at = ?
       WHERE d.status IN ('CONFIRMED', 'OUT_FOR_DELIVERY') ${where}
         AND (d.status <> ${status} OR d.payment_status <> ${payment})`,
      binds,
    );
    if (changed > 0) {
      await this.db.exec(
        `UPDATE subscription_deliveries d JOIN subscriptions s ON s.id = d.subscription_id
         SET d.payment_status = 'NOT_REQUIRED', d.updated_at = ?
         WHERE s.payment_method = 'ONLINE' AND d.status = 'CANCELLED' AND d.reason_code = 'ORDER_CANCELLED' AND d.payment_status = 'REFUNDED'
           AND NOT EXISTS (SELECT 1 FROM wallet_transaction w WHERE w.user_id = s.user_id AND w.type = 'CREDIT'
             AND w.reason REGEXP CONCAT('^Cancelled Order ID : ?', d.order_id, '([^0-9]|$)'))`,
        [nowDb()],
      );
    }
    return changed;
  }

  async holidays(storeId: number, from: string, to: string): Promise<string[]> {
    const rows = await this.db.rows('SELECT DISTINCT holiday_date FROM subscription_holidays WHERE holiday_date BETWEEN ? AND ? AND store_id IN (0, ?)', [from, to, storeId]);
    return rows.map((r) => String(r.holiday_date));
  }

  async weekdays(subscriptionId: string): Promise<number[]> {
    const rows = await this.db.rows('SELECT day_of_week FROM subscription_delivery_days WHERE subscription_id = ? ORDER BY day_of_week', [subscriptionId]);
    return rows.map((r) => int(r.day_of_week));
  }

  /** Today's prices for a pay-per-delivery subscription's items. */
  async currentLines(subscriptionId: string): Promise<Line[]> {
    const items = await this.db.rows('SELECT price_id, quantity FROM subscription_items WHERE subscription_id = ? ORDER BY created_at, price_id', [subscriptionId]);
    const packs = await this.pricing.packs(items.map((i) => int(i.price_id)));
    const lines: Line[] = [];
    for (const it of items) {
      const pack = packs.get(int(it.price_id));
      if (pack && pack.sellable) lines.push(PricingService.line(pack, int(it.quantity)));
    }
    return lines;
  }

  /** Creates the missing SCHEDULED deliveries from..to. */
  async generate(sub: Row, weekdays: number[], from0: string, to0: string, lines: Row[]): Promise<number> {
    if (!lines.length || !weekdays.length || ['CANCELLED', 'COMPLETED'].includes(sub.status)) return 0;
    const from = from0 > sub.start_date ? from0 : sub.start_date;
    const to = to0 < sub.end_date ? to0 : sub.end_date;
    if (from > to) return 0;
    const existing = new Set(
      (await this.db.rows('SELECT delivery_date FROM subscription_deliveries WHERE subscription_id = ? AND delivery_date BETWEEN ? AND ?', [sub.id, from, to])).map((r) =>
        String(r.delivery_date),
      ),
    );
    const days = Schedule.dates(from, to, weekdays, await this.holidays(int(sub.store_id), from, to), sub.pause_start, sub.pause_end, alternateFrom(sub));
    const total = PricingService.total(lines);
    const pay = openPaymentStatus(sub);
    let created = 0;
    for (const date of days) {
      if (existing.has(date)) continue;
      const id = uuid();
      const now = nowDb();
      const inserted = await this.db.exec(
        `INSERT IGNORE INTO subscription_deliveries (id, subscription_id, delivery_date, status, payment_status, total_amount, created_at, updated_at)
         VALUES (?, ?, ?, 'SCHEDULED', ?, ?, ?, ?)`,
        [id, sub.id, date, pay, total, now, now],
      );
      if (inserted === 1) {
        await this.insertItems(id, lines);
        created++;
      }
    }
    return created;
  }

  async replaceItems(deliveryId: string, lines: Row[]): Promise<number> {
    await this.db.exec('DELETE FROM subscription_delivery_items WHERE delivery_id = ?', [deliveryId]);
    await this.insertItems(deliveryId, lines);
    const total = PricingService.total(lines);
    await this.db.exec('UPDATE subscription_deliveries SET total_amount = ?, updated_at = ? WHERE id = ?', [total, nowDb(), deliveryId]);
    return total;
  }

  private async insertItems(deliveryId: string, lines: Row[]): Promise<void> {
    const now = nowDb();
    for (const l of lines) {
      await this.db.insert('subscription_delivery_items', {
        id: uuid(),
        delivery_id: deliveryId,
        product_id: l.product_id,
        price_id: l.price_id,
        product_name: mbSubstr(String(l.product_name), 250),
        pack: mbSubstr(String(l.pack), 100),
        quantity: l.quantity,
        mrp: l.mrp,
        unit_price: l.unit_price,
        c_gst: l.c_gst,
        s_gst: l.s_gst,
        line_total: l.line_total,
        created_at: now,
      });
    }
  }

  async itemsFor(deliveryIds: string[]): Promise<Map<string, Row[]>> {
    const out = new Map<string, Row[]>();
    if (!deliveryIds.length) return out;
    const rows = await this.db.rows(
      `SELECT di.*, p.image_path FROM subscription_delivery_items di
       LEFT JOIN product_nutrition p ON p.id = di.product_id
       WHERE di.delivery_id IN ${NutritionDb.in(deliveryIds)} ORDER BY di.created_at, di.price_id`,
      deliveryIds,
    );
    for (const r of rows) {
      out.set(r.delivery_id, [
        ...(out.get(r.delivery_id) ?? []),
        {
          productId: int(r.product_id),
          priceId: int(r.price_id),
          name: r.product_name,
          pack: r.pack,
          imagePath: r.image_path ?? null,
          quantity: int(r.quantity),
          unitPrice: num(r.unit_price),
          mrp: num(r.mrp),
          gstPercent: num(r.c_gst) + num(r.s_gst),
          lineTotal: num(r.line_total),
        },
      ]);
    }
    return out;
  }

  static present(d: Row, items: Row[], sub: Row, slot: Row | null, cutoff: string, now?: number) {
    const changeable = Schedule.isChangeable(d.delivery_date, cutoff, now);
    const open = ['ACTIVE', 'PAUSED'].includes(sub.status);
    const paused = Schedule.inPause(d.delivery_date, sub.pause_start ?? null, sub.pause_end ?? null);
    return {
      id: d.id,
      date: d.delivery_date,
      weekday: Schedule.weekday(d.delivery_date),
      dayName: Schedule.dayName(d.delivery_date),
      status: d.status,
      paymentMethod: sub.payment_method,
      paymentStatus: d.payment_status,
      totalAmount: num(d.total_amount),
      totalQuantity: sum(items.map((i) => num(i.quantity))),
      items: items as Row[] | null,
      timeSlot: slot,
      orderId: d.order_id !== null && d.order_id !== undefined ? int(d.order_id) : null,
      reasonCode: d.reason_code,
      reason: reasonText(d.reason_code, d.reason),
      changeDeadline: Schedule.deadline(d.delivery_date, cutoff),
      canModify: open && changeable && ['SCHEDULED', 'SKIPPED'].includes(d.status),
      canSkip: open && changeable && d.status === 'SCHEDULED',
      canUnskip: open && changeable && d.status === 'SKIPPED' && ['CUSTOMER', 'PAUSED'].includes(d.reason_code) && !paused,
      projected: false,
    };
  }

  /** Future plan days that have no delivery row yet, shown as they will be. */
  async projected(sub: Row, weekdays: number[], from0: string, to0: string, known: string[], amount: number, quantity: number, slot: Row | null, cutoff: string, now?: number) {
    if (!['ACTIVE', 'PAUSED'].includes(sub.status)) return [];
    const from = [from0, sub.start_date, Schedule.firstChangeable(cutoff, now)].sort().pop() as string;
    const to = to0 < sub.end_date ? to0 : sub.end_date;
    if (from > to) return [];
    const knownSet = new Set(known);
    const out: Array<ReturnType<typeof DeliveriesService.present>> = [];
    for (const date of Schedule.dates(from, to, weekdays, await this.holidays(int(sub.store_id), from, to), sub.pause_start, sub.pause_end, alternateFrom(sub))) {
      if (knownSet.has(date)) continue;
      out.push({
        id: null,
        date,
        weekday: Schedule.weekday(date),
        dayName: Schedule.dayName(date),
        status: 'SCHEDULED',
        paymentMethod: sub.payment_method,
        paymentStatus: openPaymentStatus(sub),
        totalAmount: amount,
        totalQuantity: quantity,
        items: null,
        timeSlot: slot,
        orderId: null,
        reasonCode: null,
        reason: null,
        changeDeadline: Schedule.deadline(date, cutoff),
        canModify: true,
        canSkip: true,
        canUnskip: false,
        projected: true,
      });
    }
    return out;
  }
}

/* ───────────── Gateway (Razorpay, or the fake one for local tests) ───────────── */

@Injectable()
export class GatewayService {
  private readonly logger = new Logger('Razorpay');

  constructor(
    private readonly config: AppConfig,
    private readonly razorpay: RazorpayService,
  ) {}

  isFake(): boolean {
    if (this.config.subscription.paymentGateway.toLowerCase() !== 'fake') return false;
    if (process.env.NODE_ENV === 'production') throw new Error('The fake payment gateway cannot run in production');
    return true;
  }

  keyId(): string {
    return this.isFake() ? 'rzp_test_fake' : this.config.razorpay.keyId;
  }

  private secret(): string {
    const secret = this.isFake() ? this.config.razorpay.fakeSecret || 'fake_secret' : this.config.razorpay.keySecret;
    if (secret === '') throw ApiError.badGateway('Online payment is not set up');
    return secret;
  }

  private api() {
    if (this.keyId() === '') throw ApiError.badGateway('Online payment is not set up');
    return this.razorpay.api(this.keyId(), this.secret());
  }

  private failure(what: string, e: unknown): ApiError {
    if (e instanceof ApiError) return e;
    this.logger.error(`${what} failed: ${errorName(e)}: ${e instanceof Error ? e.message : JSON.stringify(e)}`);
    return ApiError.badGateway('The payment service is not responding; please try again');
  }

  async createOrder(paise: number, receipt: string, notes: Record<string, string>): Promise<{ id: string; amount: number; currency: string }> {
    if (this.isFake()) return { id: `order_fake_${randomBytes(7).toString('hex')}`, amount: paise, currency: 'INR' };
    try {
      const o: any = await this.api().orders.create({ amount: paise, currency: 'INR', receipt: mbSubstr(receipt, 40), notes, payment_capture: true } as any);
      return { id: String(o.id), amount: int(o.amount), currency: String(o.currency) };
    } catch (e) {
      throw this.failure('Creating the payment', e);
    }
  }

  signature(orderId: string, paymentId: string): string {
    return createHmac('sha256', this.secret()).update(`${orderId}|${paymentId}`).digest('hex');
  }

  signatureOk(orderId: string, paymentId: string, signature: string | null): boolean {
    const expected = Buffer.from(this.signature(orderId, paymentId));
    const given = Buffer.from(signature ?? '');
    return expected.length === given.length && timingSafeEqual(expected, given);
  }

  /** The captured payment for this order and amount (capturing an authorized one), or null. */
  async paidPayment(orderId: string, paymentId: string | null, paise: number): Promise<{ id: string } | null> {
    if (this.isFake()) return paymentId !== null ? { id: paymentId } : null;
    try {
      const api = this.api();
      const list: any[] = paymentId !== null ? [await api.payments.fetch(paymentId)] : (((await api.orders.fetchPayments(orderId)) as any)?.items ?? []);
      for (let p of list) {
        if (String(p.order_id) !== orderId || int(p.amount) !== paise) continue;
        if (String(p.status) === 'authorized') p = await api.payments.capture(String(p.id), paise, 'INR');
        if (String(p.status) === 'captured') return { id: String(p.id) };
      }
      return null;
    } catch (e) {
      throw this.failure('Checking the payment', e);
    }
  }

  async refund(paymentId: string, paise: number, notes: Record<string, string>): Promise<{ id: string; status: string }> {
    if (this.isFake()) {
      if (this.config.razorpay.fakeRefundFail) throw new Error('Fake refund failure');
      return { id: `rfnd_fake_${randomBytes(7).toString('hex')}`, status: 'processed' };
    }
    try {
      const r: any = await this.api().payments.refund(paymentId, { amount: paise, notes } as any);
      return { id: String(r.id), status: String(r.status) };
    } catch (e) {
      throw this.failure('Refunding the payment', e);
    }
  }
}

/* ───────────── Notifier ───────────── */

@Injectable()
export class NotifierService {
  private readonly logger = new Logger('SubscriptionNotifier');

  constructor(
    private readonly db: NutritionDb,
    private readonly config: AppConfig,
    private readonly notifications: NotificationsService,
  ) {}

  async subscriptionRequest(sub: Row): Promise<void> {
    const name = await this.customerName(int(sub.user_id));
    const body = `New subscription request${name ? ` from ${name}` : ''}: ${int(sub.plan_deliveries)} deliveries from ${Schedule.dayLabel(sub.start_date)}. Accept or reject it in Subscriptions.`;
    await this.toStore(int(sub.store_id), 'EatProtein Subscriptions', body, { type: 'SUBSCRIPTION_REQUEST', subscriptionId: sub.id });
  }

  async subscriptionAccepted(sub: Row): Promise<void> {
    const store = (await this.storeName(int(sub.store_id))) || 'The store';
    const body = `${store} accepted your subscription. Your first delivery is on ${Schedule.dayLabel(sub.start_date)}.`;
    await this.toCustomer(int(sub.user_id), 'Subscription accepted', body, { type: 'SUBSCRIPTION_ACCEPTED', subscriptionId: sub.id });
  }

  async subscriptionRejected(sub: Row, reason: string | null): Promise<void> {
    const store = (await this.storeName(int(sub.store_id))) || 'The store';
    const body = `${store} could not accept your subscription${reason ? ` (${reason})` : ''}. Your full payment is being refunded.`;
    await this.toCustomer(int(sub.user_id), 'Subscription not accepted', body, { type: 'SUBSCRIPTION_REJECTED', subscriptionId: sub.id });
  }

  async orderCreated(orderId: number, storeId: number, userId: number, date: string): Promise<void> {
    const data = { type: 'SUBSCRIPTION_ORDER', orderId: String(orderId) };
    await this.toStore(storeId, 'EatProtein Orders', `New subscription order for ${date}`, data);
    await this.toCustomer(userId, 'EatProtein Subscription', `Your delivery for ${date} is confirmed`, data);
  }

  private async toStore(storeId: number, title: string, body: string, data: Record<string, string>): Promise<void> {
    if (!this.config.subscription.notifications) return;
    const r = await this.db.row("SELECT notification_token FROM user WHERE organization_id = ? AND notification_token <> '' ORDER BY id LIMIT 1", [storeId]);
    if (r) await this.send(r.notification_token, title, body, data);
  }

  private async toCustomer(userId: number, title: string, body: string, data: Record<string, string>): Promise<void> {
    if (!this.config.subscription.notifications) return;
    const r = await this.db.row("SELECT notification_token FROM user WHERE id = ? AND notification_token <> ''", [userId]);
    if (r) await this.send(r.notification_token, title, body, data);
  }

  private async storeName(storeId: number): Promise<string | null> {
    return (await this.db.row('SELECT name FROM store WHERE id = ?', [storeId]))?.name ?? null;
  }

  private async customerName(userId: number): Promise<string | null> {
    const r = await this.db.row('SELECT name FROM user WHERE id = ?', [userId]);
    return r && String(r.name ?? '').trim() !== '' ? String(r.name).trim() : null;
  }

  private async send(token: string, title: string, body: string, data: Record<string, string>): Promise<void> {
    try {
      await this.notifications.send(token, title, body, data);
    } catch (e) {
      this.logger.error(`Subscription notification failed (${data.type ?? ''} ${data.subscriptionId ?? data.orderId ?? ''}): ${errorName(e)}`);
    }
  }
}

/* ───────────── Plans (prepaid N-delivery plans, payment and refunds) ───────────── */

export const COUNTING = ['SCHEDULED', 'CONFIRMED', 'OUT_FOR_DELIVERY', 'DELIVERED'];
const HORIZON_DAYS = 1100;
const counts = (row: Row) => COUNTING.includes(row.status) || (row.status === 'CANCELLED' && row.payment_status === 'REFUNDED');

export function firstDates(from: string, weekdays: number[], altFrom: string | null, n: number, holidays: string[]): string[] {
  const out: string[] = [];
  const skip = new Set(holidays);
  const last = Schedule.addDays(from, HORIZON_DAYS);
  for (let d = from; d <= last && out.length < n; d = Schedule.addDays(d, 1)) {
    if (Schedule.isPlanDay(d, weekdays, altFrom) && !skip.has(d)) out.push(d);
  }
  return out;
}

export function paymentShape(p: Row) {
  return {
    status: p.status,
    amount: num(p.amount),
    razorpayOrderId: p.gateway_order_id,
    razorpayPaymentId: p.gateway_payment_id,
    paidAt: NutritionDb.iso(p.paid_at),
    refund:
      p.refund_status === null || p.refund_status === undefined
        ? null
        : { status: p.refund_status, amountRefunded: num(p.refunded_amount), amountPending: num(p.refund_due), razorpayRefundId: p.gateway_refund_id },
  };
}

@Injectable()
export class PlansService {
  constructor(
    private readonly db: NutritionDb,
    private readonly config: AppConfig,
    private readonly pricing: PricingService,
    private readonly deliveries: DeliveriesService,
    private readonly gateway: GatewayService,
    private readonly notifier: NotifierService,
  ) {}

  /** Moves a plan's end date so it holds exactly the paid number of deliveries. */
  async refreshEnd(subscriptionId: string, now?: number): Promise<string | null> {
    const s = await this.db.row('SELECT * FROM subscriptions WHERE id = ?', [subscriptionId]);
    if (!s || !isPlan(s) || ['CANCELLED', 'COMPLETED'].includes(s.status)) return s?.end_date ?? null;
    const first = Schedule.firstChangeable(this.config.subscription.cutoffTime, now);
    const rows = new Map<string, Row>();
    for (const r of await this.db.rows('SELECT delivery_date, status, payment_status FROM subscription_deliveries WHERE subscription_id = ?', [subscriptionId])) {
      rows.set(String(r.delivery_date), r);
    }
    const weekdays = await this.deliveries.weekdays(subscriptionId);
    const alt = alternateFrom(s);
    const horizon = Schedule.addDays(s.start_date, HORIZON_DAYS);
    const holidays = new Set(await this.deliveries.holidays(int(s.store_id), s.start_date, horizon));
    const n = int(s.plan_deliveries);
    let count = 0;
    let end = horizon;
    for (let d = s.start_date as string; d <= horizon; d = Schedule.addDays(d, 1)) {
      const row = rows.get(d);
      if (row) {
        if (counts(row)) count++;
      } else if (d >= first && Schedule.isPlanDay(d, weekdays, alt) && !holidays.has(d) && !Schedule.inPause(d, s.pause_start, s.pause_end)) {
        count++;
      }
      if (count >= n) {
        end = d;
        break;
      }
    }
    if (end !== s.end_date) await this.db.exec('UPDATE subscriptions SET end_date = ?, updated_at = ? WHERE id = ?', [end, nowDb(), subscriptionId]);
    return end;
  }

  /** The plan's price-locked lines, or none when any pack is no longer sold. */
  async lockedLines(sub: Row): Promise<Line[]> {
    const locked: Line[] = NutritionDb.decode(String(sub.locked_lines ?? '')) || [];
    const packs = await this.pricing.packs(locked.map((l) => int(l.price_id)));
    const out: Line[] = [];
    for (const l of locked) {
      const pack = packs.get(int(l.price_id));
      if (!pack || !pack.sellable) return [];
      out.push(l);
    }
    return out;
  }

  async usage(sub: Row) {
    const used = int(
      (
        await this.db.row(
          `SELECT COUNT(*) AS n FROM subscription_deliveries WHERE subscription_id = ?
           AND (status IN ('CONFIRMED', 'OUT_FOR_DELIVERY', 'DELIVERED') OR (status = 'CANCELLED' AND payment_status = 'REFUNDED'))`,
          [sub.id],
        )
      )?.n,
    );
    const delivered = int((await this.db.row("SELECT COUNT(*) AS n FROM subscription_deliveries WHERE subscription_id = ? AND status = 'DELIVERED'", [sub.id]))?.n);
    const n = int(sub.plan_deliveries);
    return { planDeliveries: n, deliveriesDelivered: delivered, deliveriesUsed: used, deliveriesLeft: Math.max(0, n - used) };
  }

  async info(sub: Row) {
    const p = await this.db.row("SELECT * FROM subscription_payments WHERE subscription_id = ? AND kind = 'PLAN' ORDER BY created_at DESC LIMIT 1", [sub.id]);
    return { ...(await this.usage(sub)), pricePerDelivery: num(sub.price_per_delivery), planAmount: num(sub.plan_amount), payment: p ? paymentShape(p) : null };
  }

  newOrder(subscriptionId: string, userId: number, amount: number, description: string) {
    return this.gateway.createOrder(Math.trunc(round(amount * 100)), subscriptionId, {
      subscription_id: subscriptionId,
      user_id: String(userId),
      plan: mbSubstr(description, 200),
    });
  }

  async savePayment(subscriptionId: string, order: { id: string }, amount: number): Promise<void> {
    const ts = nowDb();
    await this.db.insert('subscription_payments', {
      id: uuid(),
      subscription_id: subscriptionId,
      kind: 'PLAN',
      gateway: 'RAZORPAY',
      gateway_order_id: order.id,
      amount,
      currency: 'INR',
      status: 'CREATED',
      created_at: ts,
      updated_at: ts,
    });
  }

  /** What the app passes to Razorpay Checkout. */
  checkout(sub: Row, payment: Row) {
    return {
      razorpayOrderId: payment.gateway_order_id,
      keyId: this.gateway.keyId(),
      amount: Math.trunc(round(num(payment.amount) * 100)),
      amountRupees: num(payment.amount),
      currency: payment.currency,
      name: this.config.subscription.merchantName,
      description: `${int(sub.plan_deliveries)} deliveries subscription`,
    };
  }

  async pendingCheckout(userId: number, id: string) {
    const s = await this.db.row('SELECT * FROM subscriptions WHERE id = ? AND user_id = ?', [id, userId]);
    if (!s || !isPlan(s)) throw ApiError.notFound('Subscription not found');
    if (s.status !== 'PENDING_PAYMENT') {
      throw ApiError.conflict(
        s.status === 'CANCELLED' ? 'This subscription was cancelled' : 'This subscription is already paid',
        s.status === 'CANCELLED' ? 'SUBSCRIPTION_CLOSED' : 'ALREADY_PAID',
      );
    }
    let p = await this.db.row("SELECT * FROM subscription_payments WHERE subscription_id = ? AND kind = 'PLAN' AND status = 'CREATED' ORDER BY created_at DESC LIMIT 1", [id]);
    if (!p) {
      const order = await this.newOrder(id, userId, num(s.plan_amount), `${int(s.plan_deliveries)} deliveries`);
      await this.savePayment(id, order, num(s.plan_amount));
      p = await this.db.row('SELECT * FROM subscription_payments WHERE gateway_order_id = ?', [order.id]);
    }
    return this.checkout(s, p as Row);
  }

  /** POST :id/payment/confirm: verifies the Razorpay payment and sends the plan to the store. */
  async confirm(userId: number, id: string, dto: { razorpayOrderId: string | null; razorpayPaymentId: string | null; razorpaySignature: string | null }, now?: number) {
    const s = await this.db.row('SELECT * FROM subscriptions WHERE id = ? AND user_id = ?', [id, userId]);
    if (!s || !isPlan(s)) throw ApiError.notFound('Subscription not found');
    const p =
      dto.razorpayOrderId !== null
        ? await this.db.row('SELECT * FROM subscription_payments WHERE subscription_id = ? AND gateway_order_id = ?', [id, dto.razorpayOrderId])
        : await this.db.row("SELECT * FROM subscription_payments WHERE subscription_id = ? AND kind = 'PLAN' ORDER BY (status = 'PAID') DESC, created_at DESC LIMIT 1", [id]);
    if (!p) {
      throw ApiError.validation([{ field: 'razorpayOrderId', code: 'NOT_FOUND', message: 'This payment does not belong to this subscription.', legacy: 'razorpayOrderId not found' }]);
    }
    if (p.status === 'PAID') return;
    if (dto.razorpayPaymentId !== null && !this.gateway.signatureOk(p.gateway_order_id, dto.razorpayPaymentId, dto.razorpaySignature)) {
      throw ApiError.badRequest('The payment could not be verified', null, 'PAYMENT_NOT_VERIFIED');
    }
    if (dto.razorpayPaymentId === null && this.gateway.isFake()) throw ApiError.conflict('We have not received the payment yet', 'PAYMENT_NOT_COMPLETED');
    const paid = await this.gateway.paidPayment(p.gateway_order_id, dto.razorpayPaymentId, Math.trunc(round(num(p.amount) * 100)));
    if (!paid) throw ApiError.conflict('We have not received the payment yet. If money was taken, it will be confirmed automatically.', 'PAYMENT_NOT_COMPLETED');
    const refund = await this.markPaid(p.id, paid.id, now);
    if (refund) await this.processRefund(p.id);
  }

  /** Records a captured payment; returns true when it must be refunded (plan closed or paid twice). */
  async markPaid(paymentRowId: string, gatewayPaymentId: string, _now?: number): Promise<boolean> {
    const result = await this.db.transaction(async () => {
      const p = await this.db.row('SELECT * FROM subscription_payments WHERE id = ? FOR UPDATE', [paymentRowId]);
      if (!p || p.status === 'PAID') return null;
      const s = (await this.db.row('SELECT * FROM subscriptions WHERE id = ? FOR UPDATE', [p.subscription_id])) as Row;
      const ts = nowDb();
      const other = await this.db.row("SELECT id FROM subscription_payments WHERE subscription_id = ? AND status = 'PAID' AND id <> ?", [s.id, paymentRowId]);
      const refundAll = s.status !== 'PENDING_PAYMENT' || other !== null;
      await this.db.exec(
        `UPDATE subscription_payments SET status = 'PAID', gateway_payment_id = ?, paid_at = ?, updated_at = ?,
         refund_due = ?, refund_status = ? WHERE id = ?`,
        [gatewayPaymentId, ts, ts, refundAll ? p.amount : 0, refundAll ? 'PENDING' : null, paymentRowId],
      );
      if (refundAll) return 'REFUND';
      await this.db.exec("UPDATE subscriptions SET status = 'PENDING_ACCEPTANCE', updated_at = ? WHERE id = ?", [ts, s.id]);
      return s.id as string;
    });
    if (result === null || result === 'REFUND') return result === 'REFUND';
    await this.notifier.subscriptionRequest((await this.db.row('SELECT * FROM subscriptions WHERE id = ?', [result])) as Row);
    return false;
  }

  /** Books the refund for the unused deliveries; returns the payment row to refund. */
  async scheduleRefund(sub: Row): Promise<string | null> {
    const p = await this.db.row("SELECT * FROM subscription_payments WHERE subscription_id = ? AND kind = 'PLAN' AND status = 'PAID' FOR UPDATE", [sub.id]);
    if (!p) return null;
    const left = (await this.usage(sub)).deliveriesLeft;
    const due = Math.min(round(left * num(sub.price_per_delivery), 2), round(num(p.amount) - num(p.refunded_amount) - num(p.refund_due), 2));
    if (due <= 0) return null;
    await this.db.exec("UPDATE subscription_payments SET refund_due = refund_due + ?, refund_status = 'PENDING', updated_at = ? WHERE id = ?", [due, nowDb(), p.id]);
    return p.id;
  }

  /** Sends the booked refund to Razorpay (one worker per payment). */
  async processRefund(paymentRowId: string): Promise<void> {
    const lock = `eatprotein_sub_refund_${paymentRowId}`;
    await this.db.withSession(async () => {
      const got = await this.db.row('SELECT GET_LOCK(?, 5) AS ok', [lock]);
      if (!got || int(got.ok) !== 1) return;
      try {
        const p = await this.db.row('SELECT * FROM subscription_payments WHERE id = ?', [paymentRowId]);
        if (!p || num(p.refund_due) <= 0 || !['PENDING', 'FAILED'].includes(p.refund_status) || !p.gateway_payment_id) return;
        const due = num(p.refund_due);
        let r: { id: string };
        try {
          r = await this.gateway.refund(p.gateway_payment_id, Math.trunc(round(due * 100)), { subscription_id: p.subscription_id });
        } catch (e) {
          await this.db.exec(
            "UPDATE subscription_payments SET refund_status = 'FAILED', refund_attempts = refund_attempts + 1, last_error = ?, updated_at = ? WHERE id = ?",
            [mbSubstr(e instanceof Error ? e.message : String(e), 250), nowDb(), paymentRowId],
          );
          return;
        }
        await this.db.exec(
          `UPDATE subscription_payments SET refunded_amount = refunded_amount + ?, refund_due = refund_due - ?, refund_status = 'DONE',
           gateway_refund_id = ?, refund_attempts = refund_attempts + 1, last_error = NULL, updated_at = ? WHERE id = ?`,
          [due, due, r.id, nowDb(), paymentRowId],
        );
      } finally {
        await this.db.row('SELECT RELEASE_LOCK(?) AS ok', [lock]);
      }
    });
  }

  async retryRefunds(): Promise<number> {
    const max = Math.trunc(this.config.subscription.refundAttempts);
    const ids = (
      await this.db.rows("SELECT id FROM subscription_payments WHERE refund_status IN ('PENDING', 'FAILED') AND refund_due > 0 AND refund_attempts < ? LIMIT 100", [max])
    ).map((r) => r.id as string);
    let done = 0;
    for (const id of ids) {
      await this.processRefund(id);
      if ((await this.db.row('SELECT refund_status FROM subscription_payments WHERE id = ?', [id]))?.refund_status === 'DONE') done++;
    }
    return done;
  }

  /** Activates plans paid without the app confirming, and cancels ones never paid. */
  async expirePending(now?: number) {
    const hours = Math.max(1, Math.trunc(this.config.subscription.paymentWindowHours));
    const before = new Date(((now ?? Math.floor(Date.now() / 1000)) - hours * 3600) * 1000).toISOString().slice(0, 19).replace('T', ' ');
    const out = { paymentsActivated: 0, unpaidCancelled: 0 };
    for (const s of await this.db.rows("SELECT * FROM subscriptions WHERE status = 'PENDING_PAYMENT' AND created_at < ? LIMIT 200", [before])) {
      let paidNow: boolean | null = false;
      if (!this.gateway.isFake()) {
        for (const p of await this.db.rows("SELECT * FROM subscription_payments WHERE subscription_id = ? AND status = 'CREATED'", [s.id])) {
          let paid: { id: string } | null;
          try {
            paid = await this.gateway.paidPayment(p.gateway_order_id, null, Math.trunc(round(num(p.amount) * 100)));
          } catch {
            paid = null;
            paidNow = null;
          }
          if (paid) {
            await this.markPaid(p.id, paid.id, now);
            paidNow = true;
            break;
          }
        }
      }
      if (paidNow === true) {
        out.paymentsActivated++;
        continue;
      }
      if (paidNow === null) continue;
      const ts = nowDb();
      out.unpaidCancelled += await this.db.exec(
        "UPDATE subscriptions SET status = 'CANCELLED', cancel_reason = 'Payment not completed', cancelled_by = 'SYSTEM', cancelled_at = ?, updated_at = ? WHERE id = ? AND status = 'PENDING_PAYMENT'",
        [ts, ts, s.id],
      );
    }
    return out;
  }
}

/* ───────────── Orders (one legacy order per delivery day) ───────────── */

const ZERO = '0000-00-00 00:00:00';

@Injectable()
export class SubscriptionOrdersService {
  constructor(
    private readonly db: NutritionDb,
    private readonly pricing: PricingService,
    private readonly deliveries: DeliveriesService,
    private readonly notifier: NotifierService,
  ) {}

  /** Turns a SCHEDULED delivery past its cutoff into a normal store order. */
  async createFor(deliveryId: string, now?: number): Promise<Row> {
    const out: Row = await this.db.transaction(async () => {
      const d = await this.db.row('SELECT * FROM subscription_deliveries WHERE id = ? FOR UPDATE', [deliveryId]);
      if (!d || d.status !== 'SCHEDULED' || d.order_id !== null) return { result: 'NOTHING' };
      const sub = await this.db.row('SELECT * FROM subscriptions WHERE id = ?', [d.subscription_id]);
      if (!sub || ['CANCELLED', 'COMPLETED'].includes(sub.status)) {
        await this.close(deliveryId, 'CANCELLED', 'SUBSCRIPTION_CANCELLED');
        return { result: 'CANCELLED' };
      }
      const date: string = d.delivery_date;
      if (date < Schedule.today(now)) return this.fail(deliveryId, 'MISSED_SCHEDULE');
      const address = await this.db.row("SELECT * FROM user_address WHERE id = ? AND user_id = ? AND status = 'ACTIVE'", [sub.delivery_address_id, sub.user_id]);
      if (!address) return this.fail(deliveryId, 'ADDRESS_UNAVAILABLE');
      const slot = await this.db.row('SELECT start_time, end_time FROM subscription_time_slots WHERE id = ?', [sub.delivery_time_slot_id]);
      const planned = await this.db.rows('SELECT price_id, quantity FROM subscription_delivery_items WHERE delivery_id = ?', [deliveryId]);
      const packs = await this.pricing.packs(planned.map((p) => int(p.price_id)));
      const online = sub.payment_method === 'ONLINE';
      let lines: Row[] = [];
      let anySellable = false;
      if (online) {
        const locked = new Map<number, Row>();
        for (const l of NutritionDb.decode<Row[]>(String(sub.locked_lines ?? '')) || []) locked.set(int(l.price_id), l);
        for (const p of planned) {
          const pack = packs.get(int(p.price_id));
          const l = locked.get(int(p.price_id));
          if (pack && pack.sellable) anySellable = true;
          if (!pack || !l || !pack.available || int(pack.store_id) !== int(sub.store_id)) {
            lines = [];
            break;
          }
          lines.push({ ...l, _pack: { price: l.pack_price, offer_price: l.pack_offer_price } });
        }
      } else {
        for (const p of planned) {
          const pack = packs.get(int(p.price_id));
          if (pack && pack.sellable) anySellable = true;
          if (pack && pack.available && int(pack.store_id) === int(sub.store_id)) lines.push({ ...PricingService.line(pack, int(p.quantity)), _pack: pack });
        }
      }
      if (!lines.length) return this.fail(deliveryId, anySellable ? 'OUT_OF_STOCK' : 'PRODUCTS_UNAVAILABLE');
      const t = totals(lines);
      const prepaid = sub.payment_method === 'PREPAID';
      let wallet: Row | null = null;
      let planPayment: Row | null = null;
      if (online) {
        planPayment = await this.db.row("SELECT gateway_payment_id FROM subscription_payments WHERE subscription_id = ? AND kind = 'PLAN' AND status = 'PAID' LIMIT 1", [sub.id]);
        if (!planPayment) return this.fail(deliveryId, 'PAYMENT_MISSING');
      }
      if (prepaid) {
        wallet = await this.db.row('SELECT id, available_total FROM user_wallet WHERE user_id = ? ORDER BY id LIMIT 1 FOR UPDATE', [sub.user_id]);
        if (!wallet || num(wallet.available_total) < t.totalRoundoff) return this.fail(deliveryId, 'INSUFFICIENT_WALLET_BALANCE');
      }
      const ist = Schedule.istDateTime(now);
      const userId = int(sub.user_id);
      const storeId = int(sub.store_id);
      const payMode = online ? 'ONLINE' : prepaid ? 'WALLET' : 'COD';
      const orderId = await this.db.insert('user_order', {
        user_id: userId,
        total_items: lines.length,
        cart_total: t.cartTotal,
        items_cost: t.itemsCost,
        offer_price: t.offer,
        item_total: t.itemTotal,
        total_tax: t.tax,
        total_roundoff: t.totalRoundoff,
        address_id: int(sub.delivery_address_id),
        payment_type: payMode,
        order_status: 0,
        created_at: ist,
        updated_at: ist,
        deleted_at: ZERO,
        notes: mbSubstr(`Subscription delivery for ${date} (subscription ${sub.id})`, 250),
        coupon_applied: 'NO',
        coupon_percentage: 0,
        coupon_amount: 0,
        coupon_type: '',
        coupon_code: '',
        delivery_charge: 0,
        slot_date: date,
        slot_start_time: slot?.start_time ?? '00:00:00',
        slot_end_time: slot?.end_time ?? '00:00:00',
        dated: date,
        app_amount: 0,
      });
      await this.db.insert('order_address', {
        order_id: orderId,
        address: String(address.address ?? ''),
        landmark: String(address.flat_apartment ?? ''),
        latitude: num(address.latitude),
        longitude: num(address.longitude),
        created_at: ist,
        updated_at: ist,
        deleted_at: ZERO,
      });
      await this.db.insert('store_order', {
        order_id: orderId,
        store_id: storeId,
        tax: t.tax,
        store_price: t.totalRoundoff,
        items_price: t.itemTotal,
        offer_price: t.offer,
        total_price: t.itemTotal,
        accepted_manager_id: 0,
        assigned_boy_id: 0,
        status: 0,
        dated: date,
        created_at: ist,
        updated_at: ist,
        deleted_at: ZERO,
      });
      await this.db.insert('order_log', {
        order_id: orderId,
        store_id: storeId,
        status: 0,
        status_text: 'Order Placed',
        updated_by: userId,
        notes: `Subscription delivery for ${date}.`,
        created_at: ist,
        updated_at: ist,
        deleted_at: ZERO,
      });
      for (const l of lines) {
        await this.db.insert('order_item', {
          product_id: l.product_id,
          price_id: l.price_id,
          name: mbSubstr(String(l.product_name), 250),
          quantity: l.quantity,
          size: '',
          measure: mbSubstr(String(l.pack), 250),
          price: num(l._pack.price),
          c_gst: l.c_gst,
          s_gst: l.s_gst,
          total_tax: round(l.tax, 2),
          offer_price: num(l._pack.offer_price),
          item_total: round(l.item_cost + l.tax, 2),
          order_id: orderId,
          store_id: storeId,
          app_share: round(l.app_share, 2),
          f_share: 0,
          store_amount: 0,
          created_at: ist,
          updated_at: ist,
          deleted_at: ZERO,
        });
      }
      await this.db.insert('order_payment', {
        order_id: orderId,
        pay_mode: payMode,
        pay_partner: online ? 'RAZORPAY' : prepaid ? 'WALLET' : 'APP_COD',
        amount: t.totalRoundoff,
        ref_id: online ? String(planPayment?.gateway_payment_id ?? '') : prepaid ? `SUB-${deliveryId}` : 'APP_COD',
        notes: online ? 'subscription_prepaid_plan' : prepaid ? 'subscription_wallet_payment' : 'subscription_cod_payment',
        created_at: ist,
        updated_at: ist,
        deleted_at: ZERO,
        status: '',
      });
      if (prepaid && wallet) {
        await this.db.exec('UPDATE user_wallet SET available_total = ?, updated_at = ? WHERE id = ?', [String(round(num(wallet.available_total) - t.totalRoundoff, 2)), ist, wallet.id]);
        await this.db.insert('wallet_transaction', {
          wallet_id: int(wallet.id),
          user_id: userId,
          amount: String(t.totalRoundoff),
          reason: `Order Placed ${orderId}`,
          ref_id: `Order Placed ${orderId}`,
          note: `Subscription delivery for ${date}`,
          type: 'DEBIT',
          created_at: ist,
          updated_at: ist,
          deleted_at: ZERO,
        });
      }
      await this.deliveries.replaceItems(
        deliveryId,
        lines.map(({ _pack, ...l }) => l),
      );
      await this.db.exec(
        "UPDATE subscription_deliveries SET order_id = ?, status = 'CONFIRMED', payment_status = ?, total_amount = ?, reason_code = NULL, reason = NULL, updated_at = ? WHERE id = ?",
        [orderId, online || prepaid ? 'PAID' : 'PENDING', t.totalRoundoff, nowDb(), deliveryId],
      );
      return { result: 'CREATED', orderId, storeId, userId, date, dropped: planned.length - lines.length };
    });
    if (out.result === 'CREATED') await this.notifier.orderCreated(out.orderId, out.storeId, out.userId, out.date);
    return out;
  }

  private async fail(deliveryId: string, code: string) {
    await this.close(deliveryId, 'FAILED', code);
    return { result: 'FAILED', reasonCode: code };
  }

  private async close(deliveryId: string, status: string, code: string): Promise<void> {
    await this.db.exec("UPDATE subscription_deliveries SET status = ?, payment_status = 'NOT_REQUIRED', reason_code = ?, updated_at = ? WHERE id = ?", [status, code, nowDb(), deliveryId]);
  }
}

function totals(lines: Row[]) {
  let itemTotal = 0;
  let itemsCost = 0;
  let tax = 0;
  for (const l of lines) {
    itemTotal += l.item_cost;
    itemsCost += l.mrp_cost;
    tax += l.tax;
  }
  return {
    itemTotal: round(itemTotal, 2),
    itemsCost: round(itemsCost, 2),
    offer: round(itemsCost - itemTotal, 2),
    tax: round(tax, 2),
    cartTotal: round(itemTotal + tax, 2),
    totalRoundoff: PricingService.total(lines),
  };
}

/* ───────────── Subscriptions (customer side) ───────────── */

export const slotShape = (r: Row) => ({
  id: r.id,
  label: r.label,
  startTime: String(r.start_time).slice(0, 5),
  endTime: String(r.end_time).slice(0, 5),
  isActive: !!int(r.is_active),
});

const addressShape = (r: Row) => ({
  id: int(r.id),
  name: r.name,
  phone: r.phone,
  flatApartment: r.flat_apartment,
  address: r.address,
  landmark: r.landmark,
  area: r.area,
  city: r.city,
  pincode: r.pincode,
  type: r.type,
  isActive: r.status === 'ACTIVE',
});

const weekdayCodes = (days: number[]) => days.map(Schedule.weekdayCode);
const scheduleOf = (dates: string[]) => dates.map((d) => ({ date: d, weekday: Schedule.weekday(d), dayName: Schedule.dayName(d) }));
const ACTIVE_STATUSES = ['SCHEDULED', 'CONFIRMED', 'OUT_FOR_DELIVERY'];
const DELIVERY_COUNTS = () => Object.fromEntries(['SCHEDULED', 'CONFIRMED', 'OUT_FOR_DELIVERY', 'DELIVERED', 'SKIPPED', 'CANCELLED', 'FAILED'].map((k) => [k, 0])) as Record<string, number>;

type CreateDto = ReturnType<import('./subscription-dto').SubscriptionDto['create']>;

@Injectable()
export class SubscriptionsService {
  constructor(
    private readonly db: NutritionDb,
    private readonly config: AppConfig,
    private readonly pricing: PricingService,
    private readonly deliveries: DeliveriesService,
    private readonly plans: PlansService,
  ) {}

  private get cutoff(): string {
    return this.config.subscription.cutoffTime;
  }

  private cutoffText(): string {
    return Schedule.cutoffText(this.cutoff);
  }

  /** POST preview */
  async preview(userId: number, dto: CreateDto, now?: number) {
    return this.planSummary(dto, await this.plan(userId, dto, now));
  }

  /** POST / : the plan is saved as PENDING_PAYMENT with a Razorpay order to pay. */
  async create(userId: number, dto: CreateDto, now?: number) {
    const plan = await this.plan(userId, dto, now);
    const id = uuid();
    const names = plan.items.map((i) => i.name).join(', ');
    const order = await this.plans.newOrder(id, userId, plan.planAmount, `${dto.planDeliveries} deliveries: ${names}`);
    const dates = plan.dates;
    await this.db.transaction(async () => {
      const ts = nowDb();
      await this.db.insert('subscriptions', {
        id,
        user_id: userId,
        store_id: plan.store.id,
        status: 'PENDING_PAYMENT',
        start_date: dto.startDate,
        end_date: dates[dates.length - 1],
        schedule_type: dto.scheduleType,
        plan_deliveries: dto.planDeliveries,
        price_per_delivery: plan.perDelivery,
        plan_amount: plan.planAmount,
        locked_lines: JSON.stringify(plan.lines),
        delivery_address_id: dto.deliveryAddressId,
        delivery_time_slot_id: dto.deliveryTimeSlotId,
        payment_method: 'ONLINE',
        created_at: ts,
        updated_at: ts,
      });
      await this.saveItems(id, plan.lines);
      await this.saveDays(id, dto.deliveryDays);
      await this.plans.savePayment(id, order, plan.planAmount);
    });
    const s = (await this.db.row('SELECT * FROM subscriptions WHERE id = ?', [id])) as Row;
    const payment = (await this.db.row('SELECT * FROM subscription_payments WHERE gateway_order_id = ?', [order.id])) as Row;
    return { ...(await this.details(userId, id, now)), schedule: scheduleOf(dates), payment: this.plans.checkout(s, payment), warnings: plan.warnings };
  }

  private planSummary(dto: CreateDto, plan: Awaited<ReturnType<SubscriptionsService['plan']>>) {
    const dates = plan.dates;
    return {
      store: plan.store,
      items: plan.items,
      scheduleType: dto.scheduleType,
      deliveryDays: weekdayCodes(dto.deliveryDays),
      planDeliveries: dto.planDeliveries,
      pricePerDelivery: plan.perDelivery,
      planAmount: plan.planAmount,
      totalScheduledDeliveries: dates.length,
      firstDelivery: dates[0] ?? null,
      lastDelivery: dates.length ? dates[dates.length - 1] : null,
      schedule: scheduleOf(dates),
      timeSlot: plan.slot,
      address: plan.address,
      paymentMethod: 'ONLINE',
      changeCutoff: this.cutoffText(),
      skipRule: 'A skipped day, vacation day or store holiday moves to the end, so you get every delivery you paid for.',
      warnings: plan.warnings,
    };
  }

  private async scheduledCount(s: Row, items: Row[], now?: number): Promise<number> {
    const known: string[] = [];
    let count = 0;
    for (const r of await this.db.rows('SELECT delivery_date, status FROM subscription_deliveries WHERE subscription_id = ?', [s.id])) {
      known.push(String(r.delivery_date));
      if (COUNTING.includes(r.status)) count++;
    }
    if (items.some((i) => i.available)) {
      count += (await this.deliveries.projected(s, await this.deliveries.weekdays(s.id), s.start_date, s.end_date, known, 0, 0, null, this.cutoff, now)).length;
    }
    return count;
  }

  private async plan(userId: number, dto: CreateDto, now?: number) {
    let problems: ReturnType<typeof problem>[] = [];
    const first = Schedule.firstChangeable(this.cutoff, now);
    if (dto.startDate < first) problems.push(problem('startDate', 'TOO_EARLY', `The earliest start date is ${first}: orders for a day close at ${this.cutoffText()}.`));
    const checked = await this.checkItems(dto.items);
    problems = [...problems, ...checked.problems];
    const slot = await this.activeSlot(dto.deliveryTimeSlotId);
    if (!slot) problems.push(problem('deliveryTimeSlotId', 'NOT_FOUND', 'Choose one of the available delivery time slots.'));
    const address = await this.ownAddress(userId, dto.deliveryAddressId);
    if (!address) problems.push(problem('deliveryAddressId', 'NOT_FOUND', 'Choose one of your saved addresses.'));
    let dates: string[] = [];
    if (!problems.length) {
      const from = dto.startDate;
      const alt = dto.scheduleType === 'ALTERNATE_DAYS' ? from : null;
      const holidays = await this.deliveries.holidays(checked.store.id, from, Schedule.addDays(from, 1100));
      dates = firstDates(from, dto.deliveryDays, alt, dto.planDeliveries, holidays);
      if (dates.length < dto.planDeliveries) problems.push(problem('deliveryDays', 'NO_DELIVERIES', 'There are not enough delivery days for this plan.'));
    }
    if (problems.length) throw ApiError.validation(problems);
    const perDelivery = PricingService.total(checked.lines);
    const planAmount = round(perDelivery * dto.planDeliveries, 2);
    return { store: checked.store, lines: checked.lines, items: checked.items, slot, address, dates, perDelivery, planAmount, warnings: checked.warnings };
  }

  async checkItems(items: Array<{ priceId: number; productId: number | null; quantity: number }>) {
    const packs = await this.pricing.packs(items.map((i) => i.priceId));
    const problems: ReturnType<typeof problem>[] = [];
    const warnings: Row[] = [];
    const lines: Line[] = [];
    const shown: Row[] = [];
    const stores = new Map<number, string | null>();
    items.forEach((item, i) => {
      const pack = packs.get(item.priceId);
      if (!pack) {
        problems.push(problem(`items.${i}.priceId`, 'NOT_FOUND', 'This product pack was not found.'));
        return;
      }
      if (item.productId !== null && item.productId !== int(pack.product_id)) {
        problems.push(problem(`items.${i}.productId`, 'MISMATCH', 'This pack belongs to another product.'));
        return;
      }
      if (!pack.sellable) {
        problems.push(problem(`items.${i}.priceId`, 'UNAVAILABLE', `${pack.unavailableReason}.`));
        return;
      }
      if (!pack.available) {
        warnings.push({ code: 'OUT_OF_STOCK', priceId: item.priceId, message: `${pack.product_name} is out of stock right now; it is delivered only on days it is in stock.` });
      }
      stores.set(int(pack.store_id), pack.store_name);
      lines.push({ ...PricingService.line(pack, item.quantity), pack_price: num(pack.price), pack_offer_price: num(pack.offer_price) });
      shown.push(itemShape(pack, item.quantity));
    });
    if (stores.size > 1) problems.push(problem('items', 'MIXED_STORES', 'All products in one subscription must come from the same store.'));
    const storeId = stores.size ? [...stores.keys()][0] : 0;
    return { store: { id: storeId, name: stores.get(storeId) ?? null }, lines, items: shown, problems, warnings };
  }

  /** GET my */
  async mine(userId: number, q: { status: string | null; page: number; limit: number }, now?: number) {
    await this.deliveries.syncFromOrders(null, userId);
    return this.page('WHERE user_id = ?', [userId], q, now);
  }

  /** GET store */
  async forStore(storeId: number, q: { status: string | null; page: number; limit: number }, now?: number) {
    const out = await this.page('WHERE store_id = ? AND status <> ?', [storeId, 'PENDING_PAYMENT'], q, now);
    const ids = out.items.map((i) => i.id as string);
    const list = ids.length ? ids : [''];
    const subs = await this.db.rows(`SELECT id, user_id, delivery_address_id FROM subscriptions WHERE id IN ${NutritionDb.in(list)}`, list);
    const byId = new Map(subs.map((s) => [s.id, s]));
    const items: Row[] = [];
    for (const item of out.items) items.push({ ...item, ...(await this.customerOf(byId.get(item.id) as Row)) });
    return { ...out, items };
  }

  async storeDetails(storeId: number, id: string, now?: number) {
    const s = await this.db.row("SELECT * FROM subscriptions WHERE id = ? AND store_id = ? AND status <> 'PENDING_PAYMENT'", [id, storeId]);
    if (!s) throw ApiError.notFound('Subscription not found');
    return { ...(await this.details(int(s.user_id), id, now)), ...(await this.customerOf(s)) } as Row;
  }

  private async customerOf(s: Row) {
    const u = await this.db.row('SELECT id, name, phone FROM user WHERE id = ?', [s.user_id]);
    const a = await this.db.row('SELECT * FROM user_address WHERE id = ? AND user_id = ?', [s.delivery_address_id, s.user_id]);
    return { customer: u ? { id: int(u.id), name: u.name, phone: u.phone } : null, address: a ? addressShape(a) : null };
  }

  private async page(where0: string, binds0: unknown[], q: { status: string | null; page: number; limit: number }, now?: number) {
    let where = where0;
    const binds = [...binds0];
    if (q.status) {
      where += ' AND status = ?';
      binds.push(q.status);
    }
    const total = int((await this.db.row(`SELECT COUNT(*) AS n FROM subscriptions ${where}`, binds))?.n);
    const rows = await this.db.rows(
      `SELECT * FROM subscriptions ${where} ORDER BY FIELD(status, 'PENDING_PAYMENT', 'PENDING_ACCEPTANCE', 'ACTIVE', 'PAUSED', 'COMPLETED', 'CANCELLED'), created_at DESC LIMIT ? OFFSET ?`,
      [...binds, q.limit, (q.page - 1) * q.limit],
    );
    const ids = rows.map((r) => r.id as string);
    const items = await this.itemsOf(ids);
    const days = await this.daysOf(ids);
    const slots = await this.slotsById([...new Set(rows.map((r) => r.delivery_time_slot_id as string))]);
    const next = await this.nextDeliveries(ids, now);
    const stores = await this.storeNames(rows.map((r) => int(r.store_id)));
    const list = rows.map((s) => ({
      ...this.shape(s, items.get(s.id) ?? [], days.get(s.id) ?? [], slots.get(s.delivery_time_slot_id) ?? null, stores.get(int(s.store_id)) ?? null),
      nextDelivery: next.get(s.id) ?? null,
    }));
    return { items: list as Row[], page: q.page, limit: q.limit, total, totalPages: Math.ceil(total / q.limit) };
  }

  /** GET :id */
  async details(userId: number, id: string, now?: number): Promise<Row> {
    await this.deliveries.syncFromOrders(id);
    const s = await this.own(userId, id);
    const slot = (await this.slotsById([s.delivery_time_slot_id])).get(s.delivery_time_slot_id) ?? null;
    const out: Row = this.shape(
      s,
      (await this.itemsOf([id])).get(id) ?? [],
      (await this.daysOf([id])).get(id) ?? [],
      slot,
      (await this.storeNames([int(s.store_id)])).get(int(s.store_id)) ?? null,
    );
    const address = await this.db.row('SELECT * FROM user_address WHERE id = ? AND user_id = ?', [s.delivery_address_id, userId]);
    out.address = address ? addressShape(address) : null;
    const todayDate = Schedule.today(now);
    const upcoming = await this.list(s, todayDate, Schedule.addDays(todayDate, 30), null, now);
    out.totalScheduledDeliveries = isPlan(s) ? int(s.plan_deliveries) : await this.scheduledCount(s, out.items, now);
    if (isPlan(s)) out.plan = await this.plans.info(s);
    out.checkout = null;
    if (s.status === 'PENDING_PAYMENT' && isPlan(s)) {
      try {
        out.checkout = await this.plans.pendingCheckout(userId, id);
      } catch (e) {
        new Logger('Subscriptions').error(`Subscription checkout for details failed: ${errorName(e)}`);
      }
    }
    out.nextDelivery = upcoming.find((d) => ACTIVE_STATUSES.includes(d.status)) ?? null;
    out.upcomingDeliveries = upcoming.slice(0, 7);
    out.summary = await this.summary(id);
    return out;
  }

  /** GET :id/deliveries */
  async deliveriesList(userId: number, id: string, q: { from: string; to: string; status: string | null; page: number; limit: number }, now?: number) {
    await this.deliveries.syncFromOrders(id);
    const s = await this.own(userId, id);
    const all = await this.list(s, q.from, q.to, q.status, now);
    const total = all.length;
    return {
      subscriptionId: id,
      from: q.from,
      to: q.to,
      items: all.slice((q.page - 1) * q.limit, (q.page - 1) * q.limit + q.limit),
      page: q.page,
      limit: q.limit,
      total,
      totalPages: Math.ceil(total / q.limit),
    };
  }

  /** GET :id/calendar */
  async calendar(userId: number, id: string, q: { month: string | null; from: string; to: string }, now?: number) {
    await this.deliveries.syncFromOrders(id);
    const s = await this.own(userId, id);
    const brief = (i: Row) => ({ name: i.name, pack: i.pack, quantity: i.quantity, lineTotal: i.lineTotal });
    const planned = ((await this.itemsOf([id])).get(id) ?? []).filter((i) => i.available).map(brief);
    const days = (await this.list(s, q.from, q.to, null, now)).map((d) => ({
      date: d.date,
      weekday: d.weekday,
      dayName: d.dayName,
      status: d.status,
      paymentStatus: d.paymentStatus,
      items: d.items === null ? planned : d.items.map(brief),
      quantity: d.totalQuantity,
      amount: d.totalAmount,
      timeSlot: d.timeSlot,
      reason: d.reason,
      changeDeadline: d.changeDeadline,
      canModify: d.canModify,
      canSkip: d.canSkip,
      canUnskip: d.canUnskip,
      projected: d.projected,
    }));
    const count = DELIVERY_COUNTS();
    let toPay = 0;
    let paid = 0;
    for (const d of days) {
      count[d.status]++;
      if (ACTIVE_STATUSES.includes(d.status)) toPay += d.amount;
      if (d.status === 'DELIVERED') paid += d.amount;
    }
    const holidays = await this.db.rows(
      'SELECT holiday_date AS date, reason FROM subscription_holidays WHERE holiday_date BETWEEN ? AND ? AND store_id IN (0, ?) ORDER BY holiday_date',
      [q.from, q.to, int(s.store_id)],
    );
    return {
      subscriptionId: id,
      month: q.month,
      startDate: q.from,
      endDate: q.to,
      status: s.status,
      deliveryDays: weekdayCodes(await this.deliveries.weekdays(id)),
      days,
      holidays,
      summary: { counts: count, upcomingAmount: round(toPay, 2), deliveredAmount: round(paid, 2) },
    };
  }

  /** GET tomorrow: the next changeable day across all the user's subscriptions. */
  async tomorrow(userId: number, now?: number) {
    await this.deliveries.syncFromOrders(null, userId);
    const date = Schedule.firstChangeable(this.cutoff, now);
    const subs = await this.db.rows("SELECT * FROM subscriptions WHERE user_id = ? AND status IN ('ACTIVE', 'PAUSED') ORDER BY created_at", [userId]);
    const stores = new Map<number, Row>();
    const names = await this.storeNames(subs.map((s) => int(s.store_id)));
    let total = 0;
    for (const s of subs) {
      const day: Row | undefined = (await this.list(s, date, date, null, now))[0];
      if (!day) continue;
      if (day.items === null) day.items = ((await this.itemsOf([s.id])).get(s.id) ?? []).filter((i) => i.available);
      const entry: Row = { subscriptionId: s.id, ...day };
      if (isPlan(s)) entry.deliveriesLeft = (await this.plans.usage(s)).deliveriesLeft;
      const key = int(s.store_id);
      if (!stores.has(key)) stores.set(key, { store: { id: key, name: names.get(key) ?? null }, deliveries: [], totalAmount: 0 });
      const group = stores.get(key) as Row;
      group.deliveries.push(entry);
      if (ACTIVE_STATUSES.includes(day.status)) {
        group.totalAmount += day.totalAmount;
        total += day.totalAmount;
      }
    }
    return {
      date,
      weekday: Schedule.weekday(date),
      dayName: Schedule.dayName(date),
      changeDeadline: Schedule.deadline(date, this.cutoff),
      canChange: Schedule.isChangeable(date, this.cutoff, now),
      stores: [...stores.values()],
      totalAmount: round(total, 2),
      nothingScheduled: !stores.size,
    };
  }

  async timeSlots() {
    return (await this.db.rows('SELECT * FROM subscription_time_slots WHERE is_active = 1 ORDER BY sort_order, start_time')).map(slotShape);
  }

  /** PUT :id */
  async update(userId: number, id: string, dto0: Row, now?: number) {
    let warnings: Row[] = [];
    await this.db.transaction(async () => {
      const dto = { ...dto0 };
      const s = await this.own(userId, id, true);
      this.assertOpen(s);
      let problems: ReturnType<typeof problem>[] = [];
      const set: Row = {};
      const first = Schedule.firstChangeable(this.cutoff, now);
      let lines: Line[] | null = null;
      const plan = isPlan(s);
      const has = (k: string) => dto[k] !== undefined && dto[k] !== null;
      if (plan && has('items')) {
        problems.push(problem('items', 'PLAN_FIXED', "The products and quantity of a paid plan can't change. Cancel it (unused deliveries are refunded) and subscribe again."));
        delete dto.items;
      }
      if (plan && has('endDate')) {
        problems.push(problem('endDate', 'PLAN_FIXED', 'A plan ends after its paid deliveries; the end date is worked out for you.'));
        delete dto.endDate;
      }
      if (has('scheduleType') && dto.scheduleType !== s.schedule_type) set.schedule_type = dto.scheduleType;
      if (has('items')) {
        const checked = await this.checkItems(dto.items);
        lines = checked.lines;
        warnings = checked.warnings;
        problems = [...problems, ...checked.problems];
        if (!checked.problems.length) set.store_id = checked.store.id;
      }
      if (has('deliveryTimeSlotId')) {
        if (!(await this.activeSlot(dto.deliveryTimeSlotId))) problems.push(problem('deliveryTimeSlotId', 'NOT_FOUND', 'Choose one of the available delivery time slots.'));
        else set.delivery_time_slot_id = dto.deliveryTimeSlotId;
      }
      if (has('deliveryAddressId')) {
        if (!(await this.ownAddress(userId, dto.deliveryAddressId))) problems.push(problem('deliveryAddressId', 'NOT_FOUND', 'Choose one of your saved addresses.'));
        else set.delivery_address_id = dto.deliveryAddressId;
      }
      let start: string = s.start_date;
      if (has('startDate') && dto.startDate !== s.start_date) {
        const ordered = await this.db.row('SELECT 1 AS x FROM subscription_deliveries WHERE subscription_id = ? AND order_id IS NOT NULL LIMIT 1', [id]);
        if (s.start_date < first || ordered) {
          problems.push(
            problem('startDate', 'ALREADY_STARTED', `Your first delivery (${s.start_date}) can no longer be changed, so the start date is fixed. You can still change the end date.`),
          );
        } else if (dto.startDate < first) {
          problems.push(problem('startDate', 'TOO_EARLY', `The earliest start date is ${first}: orders for a day close at ${this.cutoffText()}.`));
        } else {
          start = set.start_date = dto.startDate;
        }
      }
      const maxDays = Math.trunc(this.config.subscription.maxPeriodDays);
      const end: string = dto.endDate ?? s.end_date;
      const dayBefore = Schedule.addDays(first, -1);
      const earliest = start > dayBefore ? start : dayBefore;
      if (plan) {
        // a plan's end date follows its deliveries
      } else if (has('endDate') && dto.endDate < earliest) {
        problems.push(problem('endDate', 'TOO_EARLY', `The end date can't be before ${earliest}.`));
      } else if (end < start) {
        problems.push(problem('endDate', 'INVALID_RANGE', `The subscription ends on ${end}; send an end date on or after the new start date.`));
      } else if ((has('endDate') || set.start_date !== undefined) && end > Schedule.addDays(start, maxDays - 1)) {
        problems.push(problem('endDate', 'OUT_OF_RANGE', `A subscription can run for at most ${maxDays} days.`));
      } else if (has('endDate')) {
        set.end_date = dto.endDate;
      }
      if (problems.length) throw ApiError.validation(problems);
      if (Object.keys(set).length) await this.db.db.knex('subscriptions').where('id', id).update({ ...set, updated_at: nowDb() });
      if (lines !== null) await this.saveItems(id, lines);
      if (has('deliveryDays')) await this.saveDays(id, dto.deliveryDays);
      if (lines !== null || has('deliveryDays') || set.start_date !== undefined || set.end_date !== undefined || set.schedule_type !== undefined) {
        await this.pruneOutsidePlan(id, first);
        await this.db.exec("DELETE FROM subscription_deliveries WHERE subscription_id = ? AND delivery_date >= ? AND status = 'SCHEDULED' AND order_id IS NULL", [id, first]);
        await this.generateWindow(id, now);
        if (plan) await this.pruneOutsidePlan(id, first);
      }
    });
    return { ...(await this.details(userId, id, now)), warnings };
  }

  /** PATCH :id/pause */
  async pause(userId: number, id: string, dto: { pauseStart: string | null; pauseEnd: string | null }, now?: number) {
    await this.db.transaction(async () => {
      const s = await this.own(userId, id, true);
      this.assertOpen(s);
      const first = Schedule.firstChangeable(this.cutoff, now);
      const start = dto.pauseStart ?? first;
      const end = dto.pauseEnd;
      const problems: ReturnType<typeof problem>[] = [];
      if (start < first) problems.push(problem('pauseStart', 'TOO_EARLY', `The earliest day you can pause from is ${first}: orders for a day close at ${this.cutoffText()}.`));
      if (start > s.end_date) problems.push(problem('pauseStart', 'OUT_OF_RANGE', `The subscription ends on ${s.end_date}.`));
      if (end !== null && end < start) problems.push(problem('pauseEnd', 'INVALID_RANGE', 'The pause must end on or after the day it starts.'));
      if (end !== null && end > s.end_date) {
        problems.push(problem('pauseEnd', 'OUT_OF_RANGE', `The subscription ends on ${s.end_date}; leave pauseEnd empty to pause until you resume.`));
      }
      if (problems.length) throw ApiError.validation(problems);
      await this.restorePaused(id, first, start, end);
      await this.db.exec("UPDATE subscriptions SET status = 'PAUSED', pause_start = ?, pause_end = ?, updated_at = ? WHERE id = ?", [start, end, nowDb(), id]);
      const binds: unknown[] = [nowDb(), id, start];
      let until = '';
      if (end !== null) {
        until = 'AND delivery_date <= ?';
        binds.push(end);
      }
      await this.db.exec(
        `UPDATE subscription_deliveries SET status = 'SKIPPED', payment_status = 'NOT_REQUIRED', reason_code = 'PAUSED', reason = NULL, updated_at = ?
         WHERE subscription_id = ? AND delivery_date >= ? ${until} AND status = 'SCHEDULED' AND order_id IS NULL`,
        binds,
      );
      await this.generateWindow(id, now);
    });
    return this.details(userId, id, now);
  }

  /** PATCH :id/resume */
  async resume(userId: number, id: string, now?: number) {
    await this.db.transaction(async () => {
      const s = await this.own(userId, id, true);
      if (s.status !== 'PAUSED') throw ApiError.conflict('Only a paused subscription can be resumed', 'NOT_PAUSED');
      const first = Schedule.firstChangeable(this.cutoff, now);
      if (s.end_date < first) throw ApiError.conflict(`This subscription ends on ${s.end_date}, so there is nothing left to resume`, 'ALREADY_ENDED');
      await this.restorePaused(id, first, null, null);
      await this.db.exec("UPDATE subscriptions SET status = 'ACTIVE', pause_start = NULL, pause_end = NULL, updated_at = ? WHERE id = ?", [nowDb(), id]);
      await this.generateWindow(id, now);
    });
    return this.details(userId, id, now);
  }

  /** POST :id/skip */
  async skip(userId: number, id: string, dto: { deliveryDate: string; reason: string | null }, now?: number) {
    return this.db.transaction(async () => {
      const s = await this.own(userId, id, true);
      this.assertOpen(s);
      const date = dto.deliveryDate;
      this.assertChangeable(date, now);
      let d = await this.deliveryOn(id, date);
      if (!d) {
        await this.assertDeliveryDay(s, date);
        await this.deliveries.generate(s, await this.deliveries.weekdays(id), date, date, await this.linesFor(s));
        d = await this.deliveryOn(id, date);
        if (!d) throw ApiError.conflict('This day has nothing to deliver', 'NOTHING_TO_SKIP');
      }
      if (d.status === 'SKIPPED') throw ApiError.conflict(`The delivery on ${date} is already skipped`, 'ALREADY_SKIPPED');
      if (d.status !== 'SCHEDULED') {
        throw ApiError.conflict(`The delivery on ${date} can't be skipped: it is ${String(d.status).replace(/_/g, ' ').toLowerCase()}`, 'NOT_SKIPPABLE');
      }
      await this.db.exec("UPDATE subscription_deliveries SET status = 'SKIPPED', payment_status = 'NOT_REQUIRED', reason_code = 'CUSTOMER', reason = ?, updated_at = ? WHERE id = ?", [
        dto.reason,
        nowDb(),
        d.id,
      ]);
      if (isPlan(s)) await this.generateWindow(id, now);
      return this.deliveryShape(s, d.id, now);
    });
  }

  /** POST :id/unskip */
  async unskip(userId: number, id: string, dto: { deliveryDate: string }, now?: number) {
    return this.db.transaction(async () => {
      const s = await this.own(userId, id, true);
      this.assertOpen(s);
      const date = dto.deliveryDate;
      this.assertChangeable(date, now);
      const d = await this.deliveryOn(id, date);
      if (!d || d.status !== 'SKIPPED') throw ApiError.conflict(`There is no skipped delivery on ${date}`, 'NOT_SKIPPED');
      if (d.reason_code === 'HOLIDAY') throw ApiError.conflict(`${date} is a holiday: there are no deliveries that day`, 'HOLIDAY');
      if (Schedule.inPause(date, s.pause_start, s.pause_end)) throw ApiError.conflict(`${date} is inside your pause; resume the subscription or change the pause first`, 'IN_PAUSE');
      const lines = await this.linesFor(s);
      if (!lines.length) throw ApiError.conflict('The products of this subscription are no longer sold', 'PRODUCTS_UNAVAILABLE');
      await this.deliveries.replaceItems(d.id, lines);
      await this.db.exec("UPDATE subscription_deliveries SET status = 'SCHEDULED', payment_status = ?, reason_code = NULL, reason = NULL, updated_at = ? WHERE id = ?", [
        openPaymentStatus(s),
        nowDb(),
        d.id,
      ]);
      if (isPlan(s)) await this.generateWindow(id, now);
      return this.deliveryShape(s, d.id, now);
    });
  }

  /** PATCH :id/cancel: unused plan deliveries are refunded. */
  async cancel(userId: number, id: string, reason: string | null, now?: number) {
    const refundPayment = await this.db.transaction(async () => {
      const s = await this.own(userId, id, true);
      if (!['PENDING_PAYMENT', 'PENDING_ACCEPTANCE'].includes(s.status)) this.assertOpen(s);
      const ts = nowDb();
      await this.db.exec("UPDATE subscriptions SET status = 'CANCELLED', cancel_reason = ?, cancelled_by = 'CUSTOMER', cancelled_at = ?, updated_at = ? WHERE id = ?", [
        reason,
        ts,
        ts,
        id,
      ]);
      await this.db.exec(
        `UPDATE subscription_deliveries SET status = 'CANCELLED', payment_status = 'NOT_REQUIRED', reason_code = 'SUBSCRIPTION_CANCELLED', updated_at = ?
         WHERE subscription_id = ? AND status = 'SCHEDULED' AND order_id IS NULL`,
        [ts, id],
      );
      return isPlan(s) ? this.plans.scheduleRefund(s) : null;
    });
    if (refundPayment) await this.plans.processRefund(refundPayment);
    const out = await this.details(userId, id, now);
    out.stillToBeDelivered = (
      await this.db.rows("SELECT delivery_date, order_id, status FROM subscription_deliveries WHERE subscription_id = ? AND status IN ('CONFIRMED', 'OUT_FOR_DELIVERY') ORDER BY delivery_date", [id])
    ).map((d) => ({ date: d.delivery_date, orderId: int(d.order_id), status: d.status }));
    return out;
  }

  /** Creates the deliveries of the next scheduleDays days (plans also move their end date). */
  async generateWindow(id: string, now?: number): Promise<number> {
    let s = await this.db.row('SELECT * FROM subscriptions WHERE id = ?', [id]);
    if (!s || ['PENDING_PAYMENT', 'PENDING_ACCEPTANCE'].includes(s.status)) return 0;
    const from = Schedule.firstChangeable(this.cutoff, now);
    const to = Schedule.addDays(from, Math.max(1, Math.trunc(this.config.subscription.scheduleDays)) - 1);
    if (isPlan(s)) {
      const end = await this.plans.refreshEnd(id, now);
      await this.db.exec(
        "DELETE FROM subscription_deliveries WHERE subscription_id = ? AND delivery_date > ? AND delivery_date >= ? AND order_id IS NULL AND status = 'SCHEDULED'",
        [id, end, from],
      );
      s = (await this.db.row('SELECT * FROM subscriptions WHERE id = ?', [id])) as Row;
      return this.deliveries.generate(s, await this.deliveries.weekdays(id), from, to, await this.plans.lockedLines(s));
    }
    const lines = await this.deliveries.currentLines(id);
    for (const l of lines) {
      const perItem = l.quantity > 0 ? round(l.line_total / l.quantity, 2) : 0;
      await this.db.exec('UPDATE subscription_items SET price_per_item = ?, updated_at = ? WHERE subscription_id = ? AND price_id = ? AND price_per_item <> ?', [
        perItem,
        nowDb(),
        id,
        l.price_id,
        perItem,
      ]);
    }
    return this.deliveries.generate(s, await this.deliveries.weekdays(id), from, to, lines);
  }

  private async own(userId: number, id: string, lock = false): Promise<Row> {
    const s = await this.db.row(`SELECT * FROM subscriptions WHERE id = ? AND user_id = ?${lock ? ' FOR UPDATE' : ''}`, [id, userId]);
    if (!s) throw ApiError.notFound('Subscription not found');
    return s;
  }

  linesFor(s: Row): Promise<Line[]> {
    return isPlan(s) ? this.plans.lockedLines(s) : this.deliveries.currentLines(s.id);
  }

  private assertOpen(s: Row): void {
    if (s.status === 'PENDING_PAYMENT') throw ApiError.conflict('Complete the payment to start this subscription first', 'PAYMENT_PENDING');
    if (s.status === 'PENDING_ACCEPTANCE') {
      throw ApiError.conflict('The store has not accepted this subscription yet. You can change it once it is accepted.', 'AWAITING_STORE');
    }
    if (!['ACTIVE', 'PAUSED'].includes(s.status)) {
      throw ApiError.conflict(`This subscription is ${String(s.status).toLowerCase()} and can no longer be changed`, 'SUBSCRIPTION_CLOSED');
    }
  }

  private assertChangeable(date: string, now?: number): void {
    if (!Schedule.isChangeable(date, this.cutoff, now)) {
      throw ApiError.conflict(`Changes for ${date} closed at ${this.cutoffText()} (${Schedule.deadline(date, this.cutoff)})`, 'CUTOFF_PASSED');
    }
  }

  private async assertDeliveryDay(s: Row, date: string): Promise<void> {
    let why: string | null = null;
    const alt = alternateFrom(s);
    if (date < s.start_date || date > s.end_date) why = `it is outside the subscription period (${s.start_date} to ${s.end_date})`;
    else if (!Schedule.isPlanDay(date, await this.deliveries.weekdays(s.id), alt)) why = alt ? 'it is not one of your alternate delivery days' : `${Schedule.dayName(date)} is not one of your delivery days`;
    else if ((await this.deliveries.holidays(int(s.store_id), date, date)).length) why = 'it is a holiday';
    else if (Schedule.inPause(date, s.pause_start, s.pause_end)) why = 'your subscription is paused that day';
    if (why) throw ApiError.unprocessable(`There is no delivery on ${date}: ${why}`, { code: 'NOT_A_DELIVERY_DATE' });
  }

  private async pruneOutsidePlan(id: string, from: string): Promise<void> {
    const s = (await this.db.row('SELECT start_date, end_date, schedule_type FROM subscriptions WHERE id = ?', [id])) as Row;
    const days = await this.deliveries.weekdays(id);
    const alt = s.schedule_type === 'ALTERNATE_DAYS';
    await this.db.exec(
      `DELETE FROM subscription_deliveries
       WHERE subscription_id = ? AND delivery_date >= ? AND order_id IS NULL AND status IN ('SCHEDULED', 'SKIPPED')
         AND (delivery_date < ? OR delivery_date > ? OR (DAYOFWEEK(delivery_date) - 1) NOT IN ${NutritionDb.in(days)}${alt ? ' OR MOD(DATEDIFF(delivery_date, ?), 2) <> 0' : ''})`,
      [id, from, s.start_date, s.end_date, ...days, ...(alt ? [s.start_date] : [])],
    );
  }

  private async restorePaused(id: string, from: string, keepStart: string | null, keepEnd: string | null): Promise<void> {
    const rows = await this.db.rows(
      "SELECT id, delivery_date FROM subscription_deliveries WHERE subscription_id = ? AND delivery_date >= ? AND status = 'SKIPPED' AND reason_code = 'PAUSED' AND order_id IS NULL",
      [id, from],
    );
    const sub = (await this.db.row('SELECT * FROM subscriptions WHERE id = ?', [id])) as Row;
    const lines = rows.length ? await this.linesFor(sub) : [];
    for (const r of rows) {
      if (keepStart !== null && Schedule.inPause(r.delivery_date, keepStart, keepEnd)) continue;
      if (!lines.length) continue;
      await this.deliveries.replaceItems(r.id, lines);
      await this.db.exec("UPDATE subscription_deliveries SET status = 'SCHEDULED', payment_status = ?, reason_code = NULL, reason = NULL, updated_at = ? WHERE id = ?", [
        openPaymentStatus(sub),
        nowDb(),
        r.id,
      ]);
    }
  }

  private deliveryOn(id: string, date: string) {
    return this.db.row('SELECT * FROM subscription_deliveries WHERE subscription_id = ? AND delivery_date = ? FOR UPDATE', [id, date]);
  }

  private async deliveryShape(s0: Row, deliveryId: string, now?: number) {
    const d = (await this.db.row('SELECT * FROM subscription_deliveries WHERE id = ?', [deliveryId])) as Row;
    const s = (await this.db.row('SELECT * FROM subscriptions WHERE id = ?', [s0.id])) as Row;
    const slot = (await this.slotsById([s.delivery_time_slot_id])).get(s.delivery_time_slot_id) ?? null;
    return DeliveriesService.present(d, (await this.deliveries.itemsFor([deliveryId])).get(deliveryId) ?? [], s, slot, this.cutoff, now);
  }

  /** Stored deliveries from..to, plus projected future plan days. */
  private async list(s: Row, from: string, to: string, status: string | null, now?: number) {
    const binds: unknown[] = [s.id, from, to];
    let filter = '';
    if (status) {
      filter = 'AND status = ?';
      binds.push(status);
    }
    const rows = await this.db.rows(`SELECT * FROM subscription_deliveries WHERE subscription_id = ? AND delivery_date BETWEEN ? AND ? ${filter} ORDER BY delivery_date`, binds);
    const slot = (await this.slotsById([s.delivery_time_slot_id])).get(s.delivery_time_slot_id) ?? null;
    const items = await this.deliveries.itemsFor(rows.map((r) => r.id));
    let out = rows.map((d) => DeliveriesService.present(d, items.get(d.id) ?? [], s, slot, this.cutoff, now));
    if (status === null || status === 'SCHEDULED') {
      const known = (await this.db.rows('SELECT delivery_date FROM subscription_deliveries WHERE subscription_id = ? AND delivery_date BETWEEN ? AND ?', [s.id, from, to])).map((r) =>
        String(r.delivery_date),
      );
      const own = (await this.itemsOf([s.id])).get(s.id) ?? [];
      let amount = round(sum(own.map((i) => (i.available ? i.pricePerItem * i.quantity : 0))));
      let qty = sum(own.map((i) => (i.available ? i.quantity : 0)));
      if (isPlan(s)) {
        const locked = await this.plans.lockedLines(s);
        amount = locked.length ? num(s.price_per_delivery) : 0;
        qty = sum(locked.map((l) => num(l.quantity)));
      }
      if (qty > 0) {
        out = [...out, ...(await this.deliveries.projected(s, await this.deliveries.weekdays(s.id), from, to, known, amount, qty, slot, this.cutoff, now))];
        out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
      }
    }
    return out;
  }

  private async nextDeliveries(ids: string[], now?: number): Promise<Map<string, Row>> {
    const out = new Map<string, Row>();
    if (!ids.length) return out;
    const rows = await this.db.rows(
      `SELECT d.subscription_id, d.delivery_date, d.status, d.total_amount, (SELECT COALESCE(SUM(quantity), 0) FROM subscription_delivery_items i WHERE i.delivery_id = d.id) AS quantity
       FROM subscription_deliveries d
       WHERE d.subscription_id IN ${NutritionDb.in(ids)} AND d.delivery_date >= ? AND d.status IN ('SCHEDULED', 'CONFIRMED', 'OUT_FOR_DELIVERY')
       ORDER BY d.delivery_date`,
      [...ids, Schedule.today(now)],
    );
    for (const r of rows) {
      if (out.has(r.subscription_id)) continue;
      out.set(r.subscription_id, {
        date: r.delivery_date,
        dayName: Schedule.dayName(r.delivery_date),
        status: r.status,
        quantity: int(r.quantity),
        amount: num(r.total_amount),
      });
    }
    return out;
  }

  private async summary(id: string) {
    const rows = await this.db.rows(
      'SELECT status, payment_status, COUNT(*) AS n, SUM(total_amount) AS amount FROM subscription_deliveries WHERE subscription_id = ? GROUP BY status, payment_status',
      [id],
    );
    const countsByStatus = DELIVERY_COUNTS();
    let paid = 0;
    let due = 0;
    for (const r of rows) {
      countsByStatus[r.status] = (countsByStatus[r.status] ?? 0) + int(r.n);
      if (r.payment_status === 'PAID') paid += num(r.amount);
      if (r.payment_status === 'PENDING' && ['CONFIRMED', 'OUT_FOR_DELIVERY'].includes(r.status)) due += num(r.amount);
    }
    return { counts: countsByStatus, amountPaid: round(paid, 2), amountDueOnDelivery: round(due, 2) };
  }

  private async saveItems(id: string, lines: Line[]): Promise<void> {
    await this.db.exec('DELETE FROM subscription_items WHERE subscription_id = ?', [id]);
    const ts = nowDb();
    for (const l of lines) {
      await this.db.insert('subscription_items', {
        id: uuid(),
        subscription_id: id,
        product_id: l.product_id,
        price_id: l.price_id,
        quantity: l.quantity,
        price_per_item: round(l.line_total / l.quantity, 2),
        created_at: ts,
        updated_at: ts,
      });
    }
  }

  private async saveDays(id: string, days: number[]): Promise<void> {
    await this.db.exec('DELETE FROM subscription_delivery_days WHERE subscription_id = ?', [id]);
    for (const dow of days) await this.db.insert('subscription_delivery_days', { id: uuid(), subscription_id: id, day_of_week: dow });
  }

  private async itemsOf(ids: string[]): Promise<Map<string, Row[]>> {
    const out = new Map<string, Row[]>();
    if (!ids.length) return out;
    const rows = await this.db.rows(`SELECT subscription_id, price_id, quantity FROM subscription_items WHERE subscription_id IN ${NutritionDb.in(ids)} ORDER BY created_at, price_id`, ids);
    const packs = await this.pricing.packs([...new Set(rows.map((r) => int(r.price_id)))]);
    for (const r of rows) {
      const pack = packs.get(int(r.price_id));
      const item = pack
        ? itemShape(pack, int(r.quantity))
        : {
            productId: null,
            priceId: int(r.price_id),
            name: null,
            pack: null,
            imagePath: null,
            quantity: int(r.quantity),
            mrp: null,
            unitPrice: null,
            gstPercent: null,
            pricePerItem: null,
            lineTotal: null,
            available: false,
            unavailableReason: 'This product pack was removed',
          };
      out.set(r.subscription_id, [...(out.get(r.subscription_id) ?? []), item]);
    }
    return out;
  }

  private async daysOf(ids: string[]): Promise<Map<string, number[]>> {
    const out = new Map<string, number[]>();
    if (!ids.length) return out;
    for (const r of await this.db.rows(`SELECT subscription_id, day_of_week FROM subscription_delivery_days WHERE subscription_id IN ${NutritionDb.in(ids)} ORDER BY day_of_week`, ids)) {
      out.set(r.subscription_id, [...(out.get(r.subscription_id) ?? []), int(r.day_of_week)]);
    }
    return out;
  }

  private async slotsById(ids0: Array<string | null>): Promise<Map<string, ReturnType<typeof slotShape>>> {
    const ids = ids0.filter((i): i is string => !!i);
    const out = new Map<string, ReturnType<typeof slotShape>>();
    if (!ids.length) return out;
    for (const r of await this.db.rows(`SELECT * FROM subscription_time_slots WHERE id IN ${NutritionDb.in(ids)}`, ids)) out.set(r.id, slotShape(r));
    return out;
  }

  private async activeSlot(id: string) {
    const r = await this.db.row('SELECT * FROM subscription_time_slots WHERE id = ? AND is_active = 1', [id]);
    return r ? slotShape(r) : null;
  }

  private async ownAddress(userId: number, addressId: number) {
    const r = await this.db.row("SELECT * FROM user_address WHERE id = ? AND user_id = ? AND status = 'ACTIVE'", [addressId, userId]);
    return r ? addressShape(r) : null;
  }

  private async storeNames(ids0: number[]): Promise<Map<number, string>> {
    const ids = [...new Set(ids0.filter((i) => !!i))];
    const out = new Map<number, string>();
    if (!ids.length) return out;
    for (const r of await this.db.rows(`SELECT id, name FROM store WHERE id IN ${NutritionDb.in(ids)}`, ids)) out.set(int(r.id), r.name);
    return out;
  }

  private shape(s: Row, items: Row[], days: number[], slot: Row | null, storeName: string | null) {
    const plan = isPlan(s);
    return {
      id: s.id,
      status: s.status,
      startDate: s.start_date,
      endDate: s.end_date,
      store: { id: int(s.store_id), name: storeName },
      items,
      totalQuantity: sum(items.map((i) => num(i.quantity))),
      perDeliveryAmount: plan ? num(s.price_per_delivery) : round(sum(items.map((i) => (i.available ? i.pricePerItem * i.quantity : 0)))),
      scheduleType: s.schedule_type ?? 'SELECTED_DAYS',
      planDeliveries: plan ? int(s.plan_deliveries) : null,
      planAmount: plan ? num(s.plan_amount) : null,
      deliveryDays: weekdayCodes(days),
      deliveryDayNames: days.map((d) => Schedule.DAY_NAMES[d]),
      timeSlot: slot,
      deliveryAddressId: int(s.delivery_address_id),
      paymentMethod: s.payment_method,
      pause: s.pause_start !== null && s.pause_start !== undefined ? { start: s.pause_start, end: s.pause_end } : null,
      acceptedAt: NutritionDb.iso(s.accepted_at ?? null),
      cancelReason: s.cancel_reason,
      cancelledBy: s.cancelled_by ?? null,
      cancelledAt: NutritionDb.iso(s.cancelled_at),
      changeCutoff: this.cutoffText(),
      createdAt: NutritionDb.iso(s.created_at),
      updatedAt: NutritionDb.iso(s.updated_at),
    } as Row;
  }
}

function itemShape(pack: Row, quantity: number) {
  const line = PricingService.line(pack, quantity);
  return {
    productId: int(pack.product_id),
    priceId: int(pack.price_id),
    name: pack.product_name,
    pack: pack.pack,
    imagePath: pack.image_path,
    quantity,
    mrp: line.mrp,
    unitPrice: line.unit_price,
    gstPercent: line.c_gst + line.s_gst,
    pricePerItem: PricingService.pricePerItem(pack),
    lineTotal: line.line_total,
    available: pack.available,
    unavailableReason: pack.unavailableReason,
  };
}

/* ───────────── Store side ───────────── */

@Injectable()
export class StoreSubscriptionsService {
  constructor(
    private readonly db: NutritionDb,
    private readonly config: AppConfig,
    private readonly subscriptions: SubscriptionsService,
    private readonly plans: PlansService,
    private readonly notifier: NotifierService,
  ) {}

  async assertStore(storeId: number): Promise<void> {
    if (!(await this.db.row('SELECT id FROM store WHERE id = ?', [storeId]))) throw ApiError.notFound('No store with this storeId');
  }

  async counts(storeId: number) {
    const out: Record<string, number> = { PENDING_ACCEPTANCE: 0, ACTIVE: 0, PAUSED: 0, COMPLETED: 0, CANCELLED: 0 };
    for (const r of await this.db.rows("SELECT status, COUNT(*) AS n FROM subscriptions WHERE store_id = ? AND status <> 'PENDING_PAYMENT' GROUP BY status", [storeId])) {
      out[r.status] = int(r.n);
    }
    return { waitingForAcceptance: out.PENDING_ACCEPTANCE, byStatus: out };
  }

  async accept(storeId: number, id: string, now?: number) {
    await this.db.transaction(async () => {
      const s = await this.waiting(storeId, id);
      const first = Schedule.firstChangeable(this.config.subscription.cutoffTime, now);
      const start = s.start_date > first ? s.start_date : first;
      const ts = nowDb();
      await this.db.exec("UPDATE subscriptions SET status = 'ACTIVE', start_date = ?, end_date = GREATEST(end_date, ?), accepted_at = ?, updated_at = ? WHERE id = ?", [
        start,
        start,
        ts,
        ts,
        id,
      ]);
      await this.subscriptions.generateWindow(id, now);
    });
    const out = await this.subscriptions.storeDetails(storeId, id, now);
    const sub = (await this.db.row('SELECT * FROM subscriptions WHERE id = ?', [id])) as Row;
    sub.start_date = out.nextDelivery?.date ?? sub.start_date;
    await this.notifier.subscriptionAccepted(sub);
    return out;
  }

  async reject(storeId: number, id: string, reason: string | null, now?: number) {
    const refundPayment = await this.db.transaction(async () => {
      const s = await this.waiting(storeId, id);
      const ts = nowDb();
      await this.db.exec("UPDATE subscriptions SET status = 'CANCELLED', cancel_reason = ?, cancelled_by = 'STORE', cancelled_at = ?, updated_at = ? WHERE id = ?", [
        reason ?? 'Not accepted by the store',
        ts,
        ts,
        id,
      ]);
      return this.plans.scheduleRefund(s);
    });
    if (refundPayment) await this.plans.processRefund(refundPayment);
    await this.notifier.subscriptionRejected((await this.db.row('SELECT * FROM subscriptions WHERE id = ?', [id])) as Row, reason);
    return this.subscriptions.storeDetails(storeId, id, now);
  }

  private async waiting(storeId: number, id: string): Promise<Row> {
    const s = await this.db.row('SELECT * FROM subscriptions WHERE id = ? AND store_id = ? FOR UPDATE', [id, storeId]);
    if (!s || s.status === 'PENDING_PAYMENT') throw ApiError.notFound('Subscription not found');
    if (s.status !== 'PENDING_ACCEPTANCE') {
      const what = ({ ACTIVE: 'already accepted', PAUSED: 'already accepted', CANCELLED: 'cancelled', COMPLETED: 'completed' } as Record<string, string>)[s.status] ?? String(s.status).toLowerCase();
      throw ApiError.conflict(`This subscription is ${what}`, 'NOT_WAITING');
    }
    return s;
  }
}

/* ───────────── Staff admin: time slots, holidays, delivery sheet ───────────── */

const isDuplicate = (e: unknown) => /duplicate/i.test(e instanceof Error ? e.message : String(e));

@Injectable()
export class SubscriptionAdminService {
  constructor(
    private readonly db: NutritionDb,
    private readonly config: AppConfig,
    private readonly subscriptions: SubscriptionsService,
    private readonly deliveries: DeliveriesService,
    private readonly plans: PlansService,
  ) {}

  async timeSlots() {
    return (await this.db.rows('SELECT * FROM subscription_time_slots ORDER BY sort_order, start_time')).map(slotShape);
  }

  async createTimeSlot(dto: Row) {
    const id = uuid();
    const ts = nowDb();
    try {
      await this.db.insert('subscription_time_slots', {
        id,
        label: dto.label,
        start_time: `${dto.startTime}:00`,
        end_time: `${dto.endTime}:00`,
        is_active: 'isActive' in dto ? (dto.isActive ? 1 : 0) : 1,
        sort_order: dto.sortOrder ?? 0,
        created_at: ts,
        updated_at: ts,
      });
    } catch (e) {
      if (isDuplicate(e)) throw ApiError.conflict('A slot with these times already exists', 'DUPLICATE');
      throw e;
    }
    return slotShape((await this.db.row('SELECT * FROM subscription_time_slots WHERE id = ?', [id])) as Row);
  }

  async updateTimeSlot(id: string, dto: Row) {
    const r = await this.db.row('SELECT * FROM subscription_time_slots WHERE id = ?', [id]);
    if (!r) throw ApiError.notFound('Time slot not found');
    const start = dto.startTime != null ? `${dto.startTime}:00` : r.start_time;
    const end = dto.endTime != null ? `${dto.endTime}:00` : r.end_time;
    if (end <= start) throw ApiError.field('endTime', 'INVALID_RANGE', 'must be after startTime');
    const set: Row = { start_time: start, end_time: end, updated_at: nowDb() };
    if (dto.label != null) set.label = dto.label;
    if ('isActive' in dto) set.is_active = dto.isActive ? 1 : 0;
    if (dto.sortOrder != null) set.sort_order = dto.sortOrder;
    try {
      await this.db.db.knex('subscription_time_slots').where('id', id).update(set);
    } catch (e) {
      if (isDuplicate(e)) throw ApiError.conflict('A slot with these times already exists', 'DUPLICATE');
      throw e;
    }
    return slotShape((await this.db.row('SELECT * FROM subscription_time_slots WHERE id = ?', [id])) as Row);
  }

  async holidays(from: string) {
    return (await this.db.rows('SELECT * FROM subscription_holidays WHERE holiday_date >= ? ORDER BY holiday_date, store_id', [from])).map((r) => ({
      id: r.id,
      date: r.holiday_date,
      storeId: int(r.store_id),
      reason: r.reason,
    }));
  }

  /** POST admin/holidays: skips that day's scheduled deliveries (plans move them to the end). */
  async addHoliday(dto: { date: string; storeId: number; reason: string }) {
    const cutoff = this.config.subscription.cutoffTime;
    if (!Schedule.isChangeable(dto.date, cutoff)) {
      throw ApiError.conflict(`Orders for ${dto.date} are already created; add the holiday before ${Schedule.deadline(dto.date, cutoff)}`, 'CUTOFF_PASSED');
    }
    const id = uuid();
    const skipped = await this.db.transaction(async () => {
      try {
        await this.db.insert('subscription_holidays', { id, holiday_date: dto.date, store_id: dto.storeId, reason: dto.reason, created_at: nowDb() });
      } catch (e) {
        if (isDuplicate(e)) throw ApiError.conflict('This holiday is already added', 'DUPLICATE');
        throw e;
      }
      const binds: unknown[] = [dto.reason || null, nowDb(), dto.date];
      let store = '';
      if (dto.storeId > 0) {
        store = 'AND s.store_id = ?';
        binds.push(dto.storeId);
      }
      const n = await this.db.exec(
        `UPDATE subscription_deliveries d JOIN subscriptions s ON s.id = d.subscription_id
         SET d.status = 'SKIPPED', d.payment_status = 'NOT_REQUIRED', d.reason_code = 'HOLIDAY', d.reason = ?, d.updated_at = ?
         WHERE d.delivery_date = ? AND d.status = 'SCHEDULED' AND d.order_id IS NULL ${store}`,
        binds,
      );
      await this.refreshPlans(dto.storeId);
      return n;
    });
    return { id, date: dto.date, storeId: dto.storeId, reason: dto.reason, deliveriesSkipped: skipped };
  }

  async removeHoliday(id: string) {
    const h = await this.db.row('SELECT * FROM subscription_holidays WHERE id = ?', [id]);
    if (!h) throw ApiError.notFound('Holiday not found');
    const cutoff = this.config.subscription.cutoffTime;
    let restored = 0;
    await this.db.transaction(async () => {
      await this.db.exec('DELETE FROM subscription_holidays WHERE id = ?', [h.id]);
      if (!Schedule.isChangeable(h.holiday_date, cutoff)) return;
      const binds: unknown[] = [h.holiday_date];
      let store = '';
      if (int(h.store_id) > 0) {
        store = 'AND s.store_id = ?';
        binds.push(int(h.store_id));
      }
      const rows = await this.db.rows(
        `SELECT d.id, d.subscription_id, s.pause_start, s.pause_end FROM subscription_deliveries d JOIN subscriptions s ON s.id = d.subscription_id
         WHERE d.delivery_date = ? AND d.status = 'SKIPPED' AND d.reason_code = 'HOLIDAY' AND s.status IN ('ACTIVE', 'PAUSED') ${store}`,
        binds,
      );
      for (const r of rows) {
        const storeRow = await this.db.row('SELECT store_id FROM subscriptions WHERE id = ?', [r.subscription_id]);
        if ((await this.deliveries.holidays(int(storeRow?.store_id), h.holiday_date, h.holiday_date)).length) continue;
        if (Schedule.inPause(h.holiday_date, r.pause_start, r.pause_end)) continue;
        const sub = (await this.db.row('SELECT * FROM subscriptions WHERE id = ?', [r.subscription_id])) as Row;
        const lines = isPlan(sub) ? await this.plans.lockedLines(sub) : await this.deliveries.currentLines(r.subscription_id);
        if (!lines.length) continue;
        await this.deliveries.replaceItems(r.id, lines);
        restored += await this.db.exec("UPDATE subscription_deliveries SET status = 'SCHEDULED', payment_status = ?, reason_code = NULL, reason = NULL, updated_at = ? WHERE id = ?", [
          openPaymentStatus(sub),
          nowDb(),
          r.id,
        ]);
      }
      await this.refreshPlans(int(h.store_id));
    });
    return { id: h.id, deleted: true, deliveriesRestored: restored };
  }

  private async refreshPlans(storeId: number): Promise<void> {
    const binds: unknown[] = [];
    let store = '';
    if (storeId > 0) {
      store = 'AND store_id = ?';
      binds.push(storeId);
    }
    for (const r of await this.db.rows(`SELECT id FROM subscriptions WHERE plan_deliveries IS NOT NULL AND status IN ('ACTIVE', 'PAUSED') ${store}`, binds)) {
      await this.subscriptions.generateWindow(r.id);
    }
  }

  /** GET admin/deliveries: the day's delivery sheet. */
  async deliveriesSheet(q: { date: string; storeId: number | null; status: string | null; page: number; limit: number }) {
    await this.deliveries.syncFromOrders();
    let where = 'WHERE d.delivery_date = ?';
    const binds: unknown[] = [q.date];
    if (q.storeId) {
      where += ' AND s.store_id = ?';
      binds.push(q.storeId);
    }
    if (q.status) {
      where += ' AND d.status = ?';
      binds.push(q.status);
    }
    const from = `FROM subscription_deliveries d JOIN subscriptions s ON s.id = d.subscription_id
      LEFT JOIN user u ON u.id = s.user_id
      LEFT JOIN user_address a ON a.id = s.delivery_address_id
      LEFT JOIN subscription_time_slots t ON t.id = s.delivery_time_slot_id
      LEFT JOIN store st ON st.id = s.store_id ${where}`;
    const total = int((await this.db.row(`SELECT COUNT(*) AS n ${from}`, binds))?.n);
    const totalsRow = await this.db.row(
      `SELECT COALESCE(SUM(CASE WHEN s.payment_method = 'COD' AND d.payment_status = 'PENDING' AND d.status IN ('CONFIRMED', 'OUT_FOR_DELIVERY') THEN d.total_amount END), 0) AS cod_to_collect,
        COALESCE(SUM(CASE WHEN s.payment_method = 'COD' AND d.payment_status = 'PAID' THEN d.total_amount END), 0) AS cod_collected ${from}`,
      binds,
    );
    const rows = await this.db.rows(
      `SELECT d.*, s.user_id, s.store_id, s.payment_method, s.status AS subscription_status, u.name AS customer_name, u.phone AS customer_phone,
        a.flat_apartment, a.address, a.landmark, a.latitude, a.longitude, t.label AS slot_label, t.start_time, st.name AS store_name
       ${from} ORDER BY t.start_time, st.name, d.id LIMIT ? OFFSET ?`,
      [...binds, q.limit, (q.page - 1) * q.limit],
    );
    const items = await this.deliveries.itemsFor(rows.map((r) => r.id));
    return {
      date: q.date,
      codToCollect: num(totalsRow?.cod_to_collect),
      codCollected: num(totalsRow?.cod_collected),
      items: rows.map((r) => ({
        deliveryId: r.id,
        subscriptionId: r.subscription_id,
        orderId: r.order_id !== null ? int(r.order_id) : null,
        status: r.status,
        paymentMethod: r.payment_method,
        paymentStatus: r.payment_status,
        amount: num(r.total_amount),
        reason: reasonText(r.reason_code, r.reason),
        store: { id: int(r.store_id), name: r.store_name },
        timeSlot: r.slot_label,
        customer: { id: int(r.user_id), name: r.customer_name, phone: r.customer_phone },
        address: {
          flatApartment: r.flat_apartment,
          address: r.address,
          landmark: r.landmark,
          latitude: r.latitude !== null ? num(r.latitude) : null,
          longitude: r.longitude !== null ? num(r.longitude) : null,
        },
        items: items.get(r.id) ?? [],
      })),
      page: q.page,
      limit: q.limit,
      total,
      totalPages: Math.ceil(total / q.limit),
    };
  }
}

/* ───────────── Scheduler (cron: subscriptions:schedule) ───────────── */

const SCHEDULER_LOCK = 'eatprotein_subscription_scheduler';

@Injectable()
export class SchedulerService {
  private readonly logger = new Logger('SubscriptionScheduler');

  constructor(
    private readonly db: NutritionDb,
    private readonly config: AppConfig,
    private readonly deliveries: DeliveriesService,
    private readonly subscriptions: SubscriptionsService,
    private readonly orders: SubscriptionOrdersService,
    private readonly plans: PlansService,
  ) {}

  /** One run: sync statuses, end pauses, generate days, create orders past cutoff, complete, expire unpaid, retry refunds. */
  async run(now?: number): Promise<Row> {
    return this.db.withSession(async () => {
      const got = await this.db.row('SELECT GET_LOCK(?, 0) AS ok', [SCHEDULER_LOCK]);
      if (!got || int(got.ok) !== 1) return { ran: false, message: 'Another scheduler run is in progress' };
      try {
        const cfg = this.config.subscription;
        const todayDate = Schedule.today(now);
        const first = Schedule.firstChangeable(cfg.cutoffTime, now);
        const report: Row = { ran: true, today: todayDate, firstChangeableDate: first };
        report.statusesSynced = await this.deliveries.syncFromOrders();
        report.pausesEnded = await this.db.exec(
          "UPDATE subscriptions SET status = 'ACTIVE', pause_start = NULL, pause_end = NULL, updated_at = ? WHERE status = 'PAUSED' AND pause_end IS NOT NULL AND pause_end < ?",
          [nowDb(), todayDate],
        );
        report.deliveriesGenerated = await this.generateAll(first, now);
        Object.assign(report, await this.createOrders(first, Math.trunc(cfg.ordersPerRun), now));
        report.subscriptionsCompleted = await this.db.exec(
          `UPDATE subscriptions s SET s.status = 'COMPLETED', s.updated_at = ?
           WHERE s.status IN ('ACTIVE', 'PAUSED') AND s.end_date < ?
             AND NOT EXISTS (SELECT 1 FROM subscription_deliveries d WHERE d.subscription_id = s.id AND d.status IN ('SCHEDULED', 'CONFIRMED', 'OUT_FOR_DELIVERY'))`,
          [nowDb(), todayDate],
        );
        Object.assign(report, await this.plans.expirePending(now));
        report.refundsCompleted = await this.plans.retryRefunds();
        return report;
      } finally {
        await this.db.row('SELECT RELEASE_LOCK(?) AS ok', [SCHEDULER_LOCK]);
      }
    });
  }

  private async generateAll(first: string, now?: number): Promise<number> {
    let created = 0;
    let after = '';
    let ids: string[];
    do {
      ids = (
        await this.db.rows(
          "SELECT id FROM subscriptions WHERE status IN ('ACTIVE', 'PAUSED') AND (end_date >= ? OR plan_deliveries IS NOT NULL) AND id > ? ORDER BY id LIMIT 200",
          [first, after],
        )
      ).map((r) => r.id as string);
      for (const id of ids) {
        try {
          created += await this.db.transaction(async () => {
            await this.db.row('SELECT id FROM subscriptions WHERE id = ? FOR UPDATE', [id]);
            return this.subscriptions.generateWindow(id, now);
          });
        } catch (e) {
          this.logger.error(`Subscription scheduler: generating ${id} failed: ${errorName(e)}: ${e instanceof Error ? e.message : e}`);
        }
      }
      if (ids.length) after = ids[ids.length - 1];
    } while (ids.length === 200);
    return created;
  }

  private async createOrders(first: string, limit: number, now?: number) {
    const out = { ordersCreated: 0, deliveriesFailed: 0, deliveriesCancelled: 0, failures: [] as Array<{ deliveryId: string; reasonCode: string }> };
    const ids = (
      await this.db.rows("SELECT id FROM subscription_deliveries WHERE status = 'SCHEDULED' AND order_id IS NULL AND delivery_date < ? ORDER BY delivery_date, id LIMIT ?", [
        first,
        Math.max(1, limit),
      ])
    ).map((r) => r.id as string);
    for (const id of ids) {
      let r: Row;
      try {
        r = await this.orders.createFor(id, now);
      } catch (e) {
        this.logger.error(`Subscription scheduler: order for delivery ${id} failed: ${errorName(e)}: ${e instanceof Error ? e.message : e}`);
        out.failures.push({ deliveryId: id, reasonCode: 'ERROR' });
        continue;
      }
      if (r.result === 'CREATED') out.ordersCreated++;
      else if (r.result === 'FAILED') {
        out.deliveriesFailed++;
        out.failures.push({ deliveryId: id, reasonCode: r.reasonCode });
      } else if (r.result === 'CANCELLED') out.deliveriesCancelled++;
    }
    return out;
  }
}
