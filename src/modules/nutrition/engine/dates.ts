/** EatProtein users are in India; "today" is the IST calendar day (Engine/Dates.php). */
const IST_OFFSET_SECONDS = 19800;

const nowSeconds = () => Math.floor(Date.now() / 1000);
const utcDay = (seconds: number) => new Date(seconds * 1000).toISOString().slice(0, 10);

/** Today's date in IST as YYYY-MM-DD. */
export function todayIst(now: number = nowSeconds()): string {
  return utcDay(now + IST_OFFSET_SECONDS);
}

/** The meal people in India are most likely eating at this IST time. */
export function mealAt(now: number = nowSeconds()): string {
  const hour = new Date((now + IST_OFFSET_SECONDS) * 1000).getUTCHours();
  if (hour >= 4 && hour < 11) return 'BREAKFAST';
  if (hour >= 11 && hour < 16) return 'LUNCH';
  if (hour >= 16 && hour < 19) return 'SNACKS';
  return 'DINNER';
}

export function addDays(day: string, days: number): string {
  return utcDay(Date.parse(`${day}T00:00:00Z`) / 1000 + days * 86400);
}

export function isDay(day: unknown): day is string {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const [y, m, d] = day.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d && y >= 1;
}

/**
 * A stand-in birth date for someone who gave only their age: half a year past
 * their last birthday, so ageOn() returns that age for the next ~6 months.
 */
export function birthDateForAge(age: number, now?: number): string {
  const [y, m, d] = todayIst(now).split('-').map(Number);
  // PHP DateTime::modify("-N years"): same month/day, overflowing like mktime.
  const shifted = new Date(Date.UTC(y - age, m - 1, d));
  shifted.setUTCDate(shifted.getUTCDate() - 182);
  return shifted.toISOString().slice(0, 10);
}

/** Whole years between a birth date (YYYY-MM-DD) and `on` (defaults to now, UTC). */
export function ageOn(dateOfBirth: string, on: number = nowSeconds()): number {
  const [by, bm, bd] = dateOfBirth.slice(0, 10).split('-').map((v) => parseInt(v, 10));
  const date = new Date(on * 1000);
  const oy = date.getUTCFullYear();
  const om = date.getUTCMonth() + 1;
  const od = date.getUTCDate();
  const age = oy - by;
  const beforeBirthday = om < bm || (om === bm && od < bd);
  return beforeBirthday ? age - 1 : age;
}
