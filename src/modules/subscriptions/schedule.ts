/**
 * Calendar arithmetic in India time (Libraries/Subscriptions/Schedule.php).
 * Days are "YYYY-MM-DD" strings; India has no daylight saving, so IST is a
 * fixed +05:30 and the maths is done on UTC dates without touching process TZ.
 */

const IST_OFFSET_SECONDS = 5.5 * 3600;
export const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const WEEKDAYS = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
const SHORT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const nowSeconds = () => Math.floor(Date.now() / 1000);
const pad = (n: number) => String(n).padStart(2, '0');

function parts(day: string): [number, number, number] {
  const [y, m, d] = day.slice(0, 10).split('-').map(Number);
  return [y, m, d];
}

const utcDate = (day: string) => {
  const [y, m, d] = parts(day);
  return new Date(Date.UTC(y, m - 1, d));
};

const format = (date: Date) => `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;

/** Today's date in India. */
export const today = (now: number = nowSeconds()): string => format(new Date((now + IST_OFFSET_SECONDS) * 1000));

export function addDays(day: string, days: number): string {
  const date = utcDate(day);
  date.setUTCDate(date.getUTCDate() + days);
  return format(date);
}

export const dayOfWeek = (day: string): number => utcDate(day).getUTCDay();

export function isDay(day: unknown): day is string {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const [y, m, d] = parts(day);
  if (m < 1 || m > 12 || d < 1 || y < 1) return false;
  return d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** Unix time when changes for `day` close: the day before at `cutoff` ("HH:MM") IST. */
export function cutoffAt(day: string, cutoff: string): number {
  const [y, m, d] = parts(addDays(day, -1));
  const [hh, mm] = cutoff.split(':').map(Number);
  return Date.UTC(y, m - 1, d, hh || 0, mm || 0, 0) / 1000 - IST_OFFSET_SECONDS;
}

/** The cutoff as "2026-11-18T22:00:00+05:30". */
export function deadline(day: string, cutoff: string): string {
  const t = new Date((cutoffAt(day, cutoff) + IST_OFFSET_SECONDS) * 1000);
  return `${format(t)}T${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}:${pad(t.getUTCSeconds())}+05:30`;
}

export const isChangeable = (day: string, cutoff: string, now: number = nowSeconds()): boolean => now < cutoffAt(day, cutoff);

/** The first day that can still be changed (tomorrow, or the day after once tonight's cutoff passed). */
export function firstChangeable(cutoff: string, now: number = nowSeconds()): string {
  const tomorrow = addDays(today(now), 1);
  return isChangeable(tomorrow, cutoff, now) ? tomorrow : addDays(tomorrow, 1);
}

export function inPause(day: string, pauseStart: string | null | undefined, pauseEnd: string | null | undefined): boolean {
  if (pauseStart === null || pauseStart === undefined) return false;
  return day >= pauseStart && (pauseEnd === null || pauseEnd === undefined || day <= pauseEnd);
}

export const daysBetween = (a: string, b: string): number => Math.round((utcDate(b).getTime() - utcDate(a).getTime()) / 86_400_000);

export function isPlanDay(day: string, weekdays: number[], alternateFrom: string | null = null): boolean {
  if (alternateFrom !== null) return day >= alternateFrom && daysBetween(alternateFrom, day) % 2 === 0;
  return weekdays.includes(dayOfWeek(day));
}

/** Delivery days from..to on the plan's weekdays, minus excluded days and the pause. */
export function dates(
  from: string,
  to: string,
  weekdays: number[],
  excluded: string[] = [],
  pauseStart: string | null = null,
  pauseEnd: string | null = null,
  alternateFrom: string | null = null,
): string[] {
  const out: string[] = [];
  const skip = new Set(excluded);
  for (let d = from; d <= to; d = addDays(d, 1)) {
    if (!isPlanDay(d, weekdays, alternateFrom) || skip.has(d) || inPause(d, pauseStart, pauseEnd)) continue;
    out.push(d);
  }
  return out;
}

export const weekdayCode = (dow: number): string => WEEKDAYS[dow];

export function weekdayNumber(code: unknown): number | null {
  if (typeof code !== 'string') return null;
  const i = WEEKDAYS.indexOf(code.trim().toUpperCase());
  return i === -1 ? null : i;
}

export const weekday = (day: string): string => WEEKDAYS[dayOfWeek(day)];
export const dayName = (day: string): string => DAY_NAMES[dayOfWeek(day)];

export const weekdayOptions = () => WEEKDAYS.map((value, i) => ({ value, label: DAY_NAMES[i], dayOfWeek: i }));

/** [first, last] day of "YYYY-MM". */
export function month(m: string): [string, string] {
  const first = `${m}-01`;
  const [y, mo] = parts(first);
  return [first, `${m}-${pad(new Date(Date.UTC(y, mo, 0)).getUTCDate())}`];
}

/** "Wed, 18 Nov" */
export function dayLabel(day: string): string {
  const date = utcDate(day);
  return `${SHORT_DAYS[date.getUTCDay()]}, ${date.getUTCDate()} ${SHORT_MONTHS[date.getUTCMonth()]}`;
}

/** "22:00" → "10:00 PM IST the day before". */
export function cutoffText(cutoff: string): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(cutoff);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return `${cutoff} IST the day before`;
  const h = Number(m[1]);
  return `${h % 12 === 0 ? 12 : h % 12}:${m[2]} ${h < 12 ? 'AM' : 'PM'} IST the day before`;
}

/** The IST wall-clock time as "Y-m-d H:i:s" (legacy order tables store local time). */
export function istDateTime(now: number = nowSeconds()): string {
  const t = new Date((now + IST_OFFSET_SECONDS) * 1000);
  return `${format(t)} ${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}:${pad(t.getUTCSeconds())}`;
}
