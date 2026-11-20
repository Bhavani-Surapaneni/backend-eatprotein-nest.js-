import { Injectable } from '@nestjs/common';
import { AppConfig } from '../../config/app-config';
import { ApiError, Problem } from '../nutrition/core/api-error';
import { Input, isAssoc } from '../nutrition/core/input';
import * as Schedule from './schedule';

/** Request parsing for the subscription routes (Libraries/Subscriptions/SubscriptionDto.php). */

export const STATUSES = ['PENDING_PAYMENT', 'PENDING_ACCEPTANCE', 'ACTIVE', 'PAUSED', 'CANCELLED', 'COMPLETED'];
export const SCHEDULE_TYPES = ['EVERY_DAY', 'ALTERNATE_DAYS', 'SELECTED_DAYS'];
export const DELIVERY_STATUSES = ['SCHEDULED', 'CONFIRMED', 'OUT_FOR_DELIVERY', 'DELIVERED', 'SKIPPED', 'CANCELLED', 'FAILED'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Body = Record<string, any>;

/** CodeIgniter's strip_tags, enough for a free-text reason. */
const stripTags = (s: string) => s.replace(/<\/?[^>]*>?/g, '');

@Injectable()
export class SubscriptionDto {
  constructor(private readonly config: AppConfig) {}

  private get cfg() {
    return this.config.subscription;
  }

  static isUuid(id: unknown): id is string {
    return typeof id === 'string' && UUID.test(id.toLowerCase());
  }

  static id(id: unknown): string {
    if (!SubscriptionDto.isUuid(id)) throw ApiError.notFound('Subscription not found');
    return id.toLowerCase();
  }

  create(body: unknown) {
    const input = new Input(body);
    input.rejectUnknown(['items', 'startDate', 'scheduleType', 'deliveryDays', 'planDeliveries', 'deliveryTimeSlotId', 'deliveryAddressId']);
    const out = {
      items: this.items(input, true),
      startDate: this.day(input, 'startDate', true),
      ...this.schedule(input, true),
      planDeliveries: this.planSize(input),
      deliveryTimeSlotId: this.uuid(input, 'deliveryTimeSlotId', true),
      deliveryAddressId: input.int('deliveryAddressId', { required: true, positive: true }),
    };
    this.done(input);
    return out as {
      items: Array<{ priceId: number; productId: number | null; quantity: number }>;
      startDate: string;
      scheduleType: string;
      deliveryDays: number[];
      planDeliveries: number;
      deliveryTimeSlotId: string;
      deliveryAddressId: number;
    };
  }

  confirmPayment(body: unknown) {
    const input = new Input(body ?? {});
    input.rejectUnknown(['razorpayOrderId', 'razorpayPaymentId', 'razorpaySignature']);
    const id = { max: 100, pattern: /^[A-Za-z0-9_]+$/, patternMessage: 'must be the id Razorpay returned' };
    const out = {
      razorpayOrderId: input.string('razorpayOrderId', id),
      razorpayPaymentId: input.string('razorpayPaymentId', id),
      razorpaySignature: input.string('razorpaySignature', { max: 200, pattern: /^[a-f0-9]+$/, patternMessage: 'must be the signature Razorpay returned' }),
    };
    if (input.sent('razorpayPaymentId') !== input.sent('razorpaySignature')) {
      input.fail(input.sent('razorpayPaymentId') ? 'razorpaySignature' : 'razorpayPaymentId', 'send razorpayPaymentId and razorpaySignature together', 'REQUIRED');
    }
    this.done(input);
    return out;
  }

  private schedule(input: Input, required: boolean): Body {
    const sentType = input.sent('scheduleType');
    const sentDays = input.sent('deliveryDays');
    if (!required && !sentType && !sentDays) return {};
    const type = input.oneOf('scheduleType', SCHEDULE_TYPES) ?? (sentDays ? 'SELECTED_DAYS' : 'EVERY_DAY');
    let days: number[] | null;
    if (type === 'SELECTED_DAYS') {
      days = this.weekdays(input, true);
    } else {
      if (sentDays) input.fail('deliveryDays', 'is only used with scheduleType SELECTED_DAYS', 'NOT_ALLOWED');
      days = [0, 1, 2, 3, 4, 5, 6];
    }
    return { scheduleType: type, deliveryDays: days };
  }

  private planSize(input: Input): number | null {
    const sizes = this.config.planSizes();
    const n = input.int('planDeliveries', { required: true, positive: true });
    if (n !== null && !sizes.includes(n)) {
      input.fail('planDeliveries', `must be one of ${sizes.join(', ')}`, 'INVALID_OPTION');
      return null;
    }
    return n;
  }

  update(body: unknown): Body {
    const input = new Input(body);
    input.rejectUnknown(['items', 'startDate', 'endDate', 'scheduleType', 'deliveryDays', 'deliveryTimeSlotId', 'deliveryAddressId']);
    const out: Body = {};
    if (input.sent('items')) out.items = this.items(input, true);
    Object.assign(out, this.schedule(input, false));
    if (input.sent('deliveryTimeSlotId')) out.deliveryTimeSlotId = this.uuid(input, 'deliveryTimeSlotId', true);
    if (input.sent('deliveryAddressId')) out.deliveryAddressId = input.int('deliveryAddressId', { required: true, positive: true });
    if (input.sent('startDate')) out.startDate = this.day(input, 'startDate', true);
    if (input.sent('endDate')) out.endDate = this.day(input, 'endDate', true);
    if (out.startDate && out.endDate && out.endDate < out.startDate) input.fail('endDate', 'must be on or after startDate', 'INVALID_RANGE');
    this.done(input);
    if (!Object.keys(out).length) {
      throw ApiError.badRequest('Send at least one field to change: startDate, scheduleType, deliveryDays, deliveryTimeSlotId or deliveryAddressId', null, 'NO_FIELDS');
    }
    return out;
  }

  pause(body: unknown) {
    const input = new Input(body);
    input.rejectUnknown(['pauseStart', 'pauseEnd']);
    const out = { pauseStart: this.day(input, 'pauseStart', false), pauseEnd: this.day(input, 'pauseEnd', false) };
    if (out.pauseStart && out.pauseEnd && out.pauseEnd < out.pauseStart) input.fail('pauseEnd', 'must be on or after pauseStart', 'INVALID_RANGE');
    this.done(input);
    return out;
  }

  skip(body: unknown, withReason = true) {
    const input = new Input(body);
    input.rejectUnknown(withReason ? ['deliveryDate', 'reason'] : ['deliveryDate']);
    const out = { deliveryDate: this.day(input, 'deliveryDate', true) as string, reason: withReason ? this.reason(input) : null };
    this.done(input);
    return out;
  }

  cancel(body: unknown): string | null {
    const input = new Input(body);
    input.rejectUnknown(['reason']);
    const reason = this.reason(input);
    this.done(input);
    return reason;
  }

  listQuery(query: Body) {
    const input = new Input(query);
    input.rejectUnknown(['status', 'page', 'limit']);
    const out = { status: input.oneOf('status', STATUSES), ...this.page(input, 10, 50) };
    this.done(input);
    return out;
  }

  deliveriesQuery(query: Body, todayDate: string) {
    const input = new Input(query);
    input.rejectUnknown(['from', 'to', 'status', 'page', 'limit']);
    const from = this.day(input, 'from', false) ?? todayDate;
    const max = Math.trunc(this.cfg.maxRangeDays);
    const to = this.day(input, 'to', false) ?? Schedule.addDays(from, 29);
    if (to < from) input.fail('to', 'must be on or after from', 'INVALID_RANGE');
    else if (to > Schedule.addDays(from, max - 1)) input.fail('to', `must be within ${max} days of from`, 'OUT_OF_RANGE');
    const out = { from, to, status: input.oneOf('status', DELIVERY_STATUSES), ...this.page(input, 20, 100) };
    this.done(input);
    return out;
  }

  calendarQuery(query: Body, todayDate: string): { month: string | null; from: string; to: string } {
    const input = new Input(query);
    input.rejectUnknown(['month', 'startDate', 'endDate']);
    const month = input.string('month', { pattern: /^\d{4}-(0[1-9]|1[0-2])$/, patternMessage: 'must be YYYY-MM' });
    const from = this.day(input, 'startDate', false);
    const to = this.day(input, 'endDate', false);
    let out: { month: null; from: string; to: string } | null = null;
    if (month !== null && (input.sent('startDate') || input.sent('endDate'))) {
      input.fail('month', 'send either month or startDate and endDate, not both', 'CONFLICT');
    } else if (input.sent('startDate') || input.sent('endDate')) {
      const max = Math.trunc(this.cfg.maxRangeDays);
      if (!input.sent('startDate')) input.fail('startDate', 'is required with endDate', 'REQUIRED');
      else if (!input.sent('endDate')) input.fail('endDate', 'is required with startDate', 'REQUIRED');
      else if (from !== null && to !== null) {
        if (to < from) input.fail('endDate', 'must be on or after startDate', 'INVALID_RANGE');
        else if (to > Schedule.addDays(from, max - 1)) input.fail('endDate', `must be within ${max} days of startDate`, 'OUT_OF_RANGE');
        else out = { month: null, from, to };
      }
    }
    this.done(input);
    if (out) return out;
    const m = month ?? todayDate.slice(0, 7);
    const [first, last] = Schedule.month(m);
    return { month: m, from: first, to: last };
  }

  adminDeliveries(query: Body, todayDate: string) {
    const input = new Input(query);
    input.rejectUnknown(['date', 'storeId', 'status', 'page', 'limit']);
    const out = {
      date: this.day(input, 'date', false) ?? todayDate,
      storeId: input.int('storeId', { query: true, positive: true }),
      status: input.oneOf('status', DELIVERY_STATUSES),
      ...this.page(input, 50, 200),
    };
    this.done(input);
    return out;
  }

  timeSlot(body: unknown, partial: boolean): Body {
    const input = new Input(body);
    input.rejectUnknown(['label', 'startTime', 'endTime', 'isActive', 'sortOrder']);
    const time = { pattern: /^([01]\d|2[0-3]):[0-5]\d$/, patternMessage: 'must be HH:MM (24-hour)' };
    const out: Body = {};
    const readers: Record<string, () => unknown> = {
      label: () => input.string('label', { required: !partial, notEmpty: true, max: 50 }),
      startTime: () => input.string('startTime', { required: !partial, ...time }),
      endTime: () => input.string('endTime', { required: !partial, ...time }),
      isActive: () => input.bool('isActive'),
      sortOrder: () => input.int('sortOrder', { min: 0, max: 1000 }),
    };
    for (const [field, read] of Object.entries(readers)) {
      if (!partial || input.sent(field)) {
        const v = read();
        if (input.sent(field)) out[field] = v;
      }
    }
    if (out.startTime != null && out.endTime != null && out.endTime <= out.startTime) input.fail('endTime', 'must be after startTime', 'INVALID_RANGE');
    this.done(input);
    if (!Object.keys(out).length) throw ApiError.badRequest('No fields to update', null, 'NO_FIELDS');
    return out;
  }

  holiday(body: unknown) {
    const input = new Input(body);
    input.rejectUnknown(['date', 'storeId', 'reason']);
    const out = {
      date: this.day(input, 'date', true) as string,
      storeId: input.int('storeId', { min: 0 }) ?? 0,
      reason: input.string('reason', { max: 200 }) ?? '',
    };
    this.done(input);
    return out;
  }

  holidayQuery(query: Body, todayDate: string): string {
    const input = new Input(query);
    input.rejectUnknown(['from']);
    const from = this.day(input, 'from', false);
    this.done(input);
    return from ?? todayDate;
  }

  private items(input: Input, required: boolean) {
    const max = Math.trunc(this.cfg.maxItems);
    const list = input.list('items', {
      required,
      min: 1,
      max,
      each: (item) => (isAssoc(item) && !(Array.isArray(item) || Object.keys(item).length === 0) ? null : 'each value must be an object'),
    });
    if (list === null) return null;
    const items: Array<{ priceId: number | null; productId: number | null; quantity: number | null }> = [];
    const seen = new Set<number>();
    list.forEach((item, i) => {
      const n = new Input(item, `items.${i}.`);
      n.rejectUnknown(['priceId', 'productId', 'quantity']);
      const priceId = n.int('priceId', { required: true, positive: true });
      const productId = n.int('productId', { positive: true });
      const quantity = n.int('quantity', { required: true, min: 1, max: Math.trunc(this.cfg.maxQuantity) });
      if (priceId !== null && seen.has(priceId)) n.fail('priceId', 'is already in the list; change its quantity instead', 'DUPLICATE');
      input.merge(n);
      if (priceId !== null) seen.add(priceId);
      items.push({ priceId, productId, quantity });
    });
    return items;
  }

  private weekdays(input: Input, required: boolean): number[] | null {
    const toNumber = (d: unknown): number | null => {
      if (typeof d === 'number' && Number.isInteger(d)) return d >= 0 && d <= 6 ? d : null;
      return Schedule.weekdayNumber(d);
    };
    const days = input.list('deliveryDays', {
      required,
      min: 1,
      max: 7,
      each: (d) => (toNumber(d) !== null ? null : 'each value must be a weekday: SUNDAY, MONDAY, TUESDAY, WEDNESDAY, THURSDAY, FRIDAY or SATURDAY'),
    });
    if (days === null) return null;
    const numbers = days.map(toNumber) as number[];
    if (new Set(numbers).size !== numbers.length) {
      input.fail('deliveryDays', 'each weekday can be chosen only once', 'DUPLICATE');
      return null;
    }
    return numbers.sort((a, b) => a - b);
  }

  private day(input: Input, key: string, required: boolean): string | null {
    const day = input.string(key, { required, pattern: /^\d{4}-\d{2}-\d{2}$/, patternMessage: 'must be YYYY-MM-DD' });
    if (day !== null && !Schedule.isDay(day)) {
      input.fail(key, 'is not a valid date', 'INVALID_FORMAT');
      return null;
    }
    return day;
  }

  private uuid(input: Input, key: string, required: boolean): string | null {
    const v = input.string(key, { required, pattern: UUID, patternMessage: 'must be a valid id' });
    return v === null ? null : v.toLowerCase();
  }

  private reason(input: Input): string | null {
    const r = input.string('reason', { max: 500 });
    return r === null || r.trim() === '' ? null : stripTags(r.trim());
  }

  private page(input: Input, defaultLimit: number, max: number) {
    return {
      page: input.int('page', { query: true, min: 1, default: 1 }) ?? 1,
      limit: input.int('limit', { query: true, min: 1, max, default: defaultLimit }) ?? defaultLimit,
    };
  }

  private done(input: Input): void {
    if (!input.errors().length) return;
    const problems: Problem[] = input.errors().map((p) => {
      const text = this.friendly(p.field, p.code);
      return text === null ? p : { ...p, message: text };
    });
    throw ApiError.validation(problems);
  }

  private friendly(field: string, code: string): string | null {
    if (code === 'UNKNOWN_FIELD') return `"${field}" is not a supported field.`;
    const base = field.replace(/^items\.\d+\./, '');
    const cfg = this.cfg;
    switch (base) {
      case 'quantity':
        return `Choose a quantity from 1 to ${Math.trunc(cfg.maxQuantity)}.`;
      case 'priceId':
        return code === 'DUPLICATE' ? 'This product pack is already in the list; change its quantity instead.' : 'Choose a product pack.';
      case 'productId':
        return 'Send the product id of the chosen pack, or leave it out.';
      case 'items':
        return `Add at least one product (up to ${Math.trunc(cfg.maxItems)}).`;
      case 'deliveryDays':
        if (code === 'DUPLICATE') return 'Choose each delivery day only once.';
        if (code === 'NOT_ALLOWED') return 'Delivery days are only chosen with "Selected days".';
        return 'Choose at least one delivery day: SUNDAY, MONDAY, TUESDAY, WEDNESDAY, THURSDAY, FRIDAY or SATURDAY.';
      case 'startDate':
        return code === 'REQUIRED' ? 'Choose a start date.' : 'Choose a valid start date (YYYY-MM-DD).';
      case 'endDate':
        if (code === 'INVALID_RANGE') return 'The end date must be on or after the start date.';
        if (code === 'OUT_OF_RANGE') return `Choose a range of at most ${Math.trunc(cfg.maxRangeDays)} days.`;
        if (code === 'REQUIRED') return 'Choose an end date.';
        return 'Choose a valid end date (YYYY-MM-DD).';
      case 'deliveryDate':
        return 'Choose a valid delivery date (YYYY-MM-DD).';
      case 'pauseStart':
        return 'Choose a valid pause start date (YYYY-MM-DD).';
      case 'pauseEnd':
        return code === 'INVALID_RANGE' ? 'The pause must end on or after the day it starts.' : 'Choose a valid pause end date (YYYY-MM-DD).';
      case 'deliveryTimeSlotId':
        return 'Choose a delivery time slot.';
      case 'deliveryAddressId':
        return 'Choose a delivery address.';
      case 'scheduleType':
        return 'Choose EVERY_DAY, ALTERNATE_DAYS or SELECTED_DAYS.';
      case 'planDeliveries':
        return `Choose a plan: ${this.config.planSizes().join(', ')} deliveries.`;
      case 'razorpayOrderId':
      case 'razorpayPaymentId':
      case 'razorpaySignature':
        return 'Send the payment details exactly as Razorpay returned them.';
      case 'reason':
        return 'Keep the reason under 500 characters.';
      case 'month':
        return code === 'CONFLICT' ? 'Send either a month or a start and end date, not both.' : 'Choose a month as YYYY-MM.';
      case 'from':
      case 'to':
      case 'date':
        return code === 'OUT_OF_RANGE'
          ? `Choose a range of at most ${Math.trunc(cfg.maxRangeDays)} days.`
          : code === 'INVALID_RANGE'
            ? '"to" must be on or after "from".'
            : 'Choose a valid date (YYYY-MM-DD).';
      case 'status':
        return 'Choose one of the listed statuses.';
      case 'page':
      case 'limit':
        return 'Use a positive page number and limit.';
    }
    return null;
  }
}
