/** Ported from tests/Unit/Subscriptions/ScheduleTest.php and GatewayTest.php. */
import { createHmac } from 'node:crypto';
import { AppConfig } from '../../config/app-config';
import { ApiError } from '../nutrition/core/api-error';
import { RazorpayService } from '../notifications/razorpay.service';
import * as Schedule from './schedule';
import { GatewayService } from './subscriptions.services';

const MON = 1;
const WED = 3;
const FRI = 5;
/** Unix time of an IST wall-clock time. */
const ist = (dateTime: string) => Date.parse(`${dateTime.replace(' ', 'T')}+05:30`) / 1000;

describe('Schedule', () => {
  it('uses the IST day', () => {
    expect(Schedule.today(ist('2026-11-14 00:00:00'))).toBe('2026-11-14');
    expect(Schedule.today(ist('2026-11-13 23:59:59'))).toBe('2026-11-13');
  });

  it('names weekdays', () => {
    expect(Schedule.dayOfWeek('2026-11-16')).toBe(MON);
    expect(Schedule.weekday('2026-11-16')).toBe('MONDAY');
    expect(Schedule.dayName('2026-11-16')).toBe('Monday');
    expect(Schedule.dayLabel('2026-11-12')).toBe('Thu, 12 Nov');
    expect(Schedule.weekdayNumber('monday')).toBe(1);
    expect(Schedule.weekdayNumber(' Sunday ')).toBe(0);
    expect(Schedule.weekdayNumber('MON')).toBeNull();
    expect(Schedule.weekdayNumber(5)).toBeNull();
    expect(Schedule.weekdayCode(6)).toBe('SATURDAY');
    const options = Schedule.weekdayOptions();
    expect(options).toHaveLength(7);
    expect(options[0]).toEqual({ value: 'SUNDAY', label: 'Sunday', dayOfWeek: 0 });
  });

  it('does day arithmetic', () => {
    expect(Schedule.addDays('2026-11-30', 1)).toBe('2026-12-01');
    expect(Schedule.addDays('2026-11-01', -1)).toBe('2026-10-31');
    expect(Schedule.daysBetween('2026-11-01', '2026-11-30')).toBe(29);
    expect(Schedule.daysBetween('2026-11-02', '2026-11-01')).toBe(-1);
    expect(Schedule.month('2028-02')).toEqual(['2028-02-01', '2028-02-29']);
    expect(Schedule.month('2026-02')).toEqual(['2026-02-01', '2026-02-28']);
  });

  it('validates days', () => {
    expect(Schedule.isDay('2026-11-16')).toBe(true);
    expect(Schedule.isDay('2026-11-31')).toBe(false);
    expect(Schedule.isDay('16-11-2026')).toBe(false);
    expect(Schedule.isDay(20261116)).toBe(false);
    expect(Schedule.isDay(null)).toBe(false);
  });

  it('closes changes the evening before', () => {
    expect(Schedule.deadline('2026-11-16', '22:00')).toBe('2026-11-15T22:00:00+05:30');
    expect(Schedule.isChangeable('2026-11-16', '22:00', ist('2026-11-15 21:59:59'))).toBe(true);
    expect(Schedule.isChangeable('2026-11-16', '22:00', ist('2026-11-15 22:00:00'))).toBe(false);
    expect(Schedule.cutoffText('22:00')).toBe('10:00 PM IST the day before');
  });

  it('finds the first changeable day', () => {
    expect(Schedule.firstChangeable('22:00', ist('2026-11-13 10:00:00'))).toBe('2026-11-14');
    expect(Schedule.firstChangeable('22:00', ist('2026-11-13 22:30:00'))).toBe('2026-11-15');
  });

  it('lists delivery dates, minus holidays and pauses', () => {
    const weekdays = [MON, WED, FRI];
    expect(Schedule.dates('2026-11-16', '2026-11-22', weekdays)).toEqual(['2026-11-16', '2026-11-18', '2026-11-20']);
    expect(Schedule.dates('2026-11-16', '2026-11-22', weekdays, ['2026-11-18'])).toEqual(['2026-11-16', '2026-11-20']);
    expect(Schedule.dates('2026-11-16', '2026-11-22', weekdays, [], '2026-11-19', null)).toEqual(['2026-11-16', '2026-11-18']);
    expect(Schedule.dates('2026-11-16', '2026-11-22', weekdays, [], '2026-11-17', '2026-11-18')).toEqual(['2026-11-16', '2026-11-20']);
    expect(Schedule.inPause('2026-11-16', null, null)).toBe(false);
    expect(Schedule.inPause('2026-11-18', '2026-11-17', '2026-11-18')).toBe(true);
    expect(Schedule.inPause('2026-11-19', '2026-11-17', '2026-11-18')).toBe(false);
    expect(Schedule.dates('2026-11-20', '2026-11-16', [MON])).toEqual([]);
  });

  it('alternate days ignore weekdays', () => {
    expect(Schedule.dates('2026-11-14', '2026-11-22', [], [], null, null, '2026-11-16')).toEqual(['2026-11-16', '2026-11-18', '2026-11-20', '2026-11-22']);
    expect(Schedule.isPlanDay('2026-11-17', [], '2026-11-16')).toBe(false);
    expect(Schedule.isPlanDay('2026-11-14', [], '2026-11-16')).toBe(false);
  });
});

describe('Gateway (fake mode)', () => {
  const config = (gateway: string, keySecret = '') =>
    ({
      subscription: { paymentGateway: gateway },
      razorpay: { keyId: '', keySecret, fakeSecret: 'unit_test_fake_secret', fakeRefundFail: false },
    }) as unknown as AppConfig;
  const gateway = (c: AppConfig) => new GatewayService(c, new RazorpayService(c));

  it('is on', () => {
    const g = gateway(config('fake'));
    expect(g.isFake()).toBe(true);
    expect(g.keyId()).toBe('rzp_test_fake');
  });

  it('signs order|payment with HMAC-SHA256', () => {
    const g = gateway(config('fake'));
    expect(g.signature('order_ABC', 'pay_XYZ')).toBe(createHmac('sha256', 'unit_test_fake_secret').update('order_ABC|pay_XYZ').digest('hex'));
    const good = g.signature('order_ABC', 'pay_XYZ');
    expect(g.signatureOk('order_ABC', 'pay_XYZ', good)).toBe(true);
    expect(g.signatureOk('order_ABC', 'pay_OTHER', good)).toBe(false);
    expect(g.signatureOk('order_OTHER', 'pay_XYZ', good)).toBe(false);
    expect(g.signatureOk('order_ABC', 'pay_XYZ', good.toUpperCase())).toBe(false);
    expect(g.signatureOk('order_ABC', 'pay_XYZ', '')).toBe(false);
  });

  it('fakes orders and payments', async () => {
    const g = gateway(config('fake'));
    const order = await g.createOrder(49900, 'sub-123', { subscriptionId: '123' });
    expect(order.id).toMatch(/^order_fake_[0-9a-f]{14}$/);
    expect(order.amount).toBe(49900);
    expect(order.currency).toBe('INR');
    expect(await g.paidPayment(order.id, 'pay_1', 49900)).toEqual({ id: 'pay_1' });
    expect(await g.paidPayment(order.id, null, 49900)).toBeNull();
  });

  it('refuses to sign without a secret', () => {
    const g = gateway(config('razorpay', ''));
    try {
      g.signature('order_ABC', 'pay_XYZ');
      throw new Error('Expected an ApiError');
    } catch (e) {
      expect(e).toBeInstanceOf(ApiError);
      expect((e as ApiError).status).toBe(502);
      expect((e as ApiError).message).toBe('Online payment is not set up');
    }
  });
});
