/**
 * PHP `date()` / `strtotime()` for the formats and phrases the legacy code
 * uses, always in the app timezone (Asia/Kolkata, set by the PHP front
 * controller). India has no daylight saving time, so a fixed +05:30 offset is
 * exact for every date the API handles.
 */

export const APP_TIMEZONE = 'Asia/Kolkata';
const OFFSET_SECONDS = 5.5 * 3600;

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

interface Parts {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: number; // 0 = Sunday
}

function partsOf(timestamp: number): Parts {
  const d = new Date((timestamp + OFFSET_SECONDS) * 1000);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds(),
    weekday: d.getUTCDay(),
  };
}

/** Local (Asia/Kolkata) wall-clock time → Unix timestamp. Overflowing fields roll over like mktime(). */
export function mktime(hour: number, minute: number, second: number, month: number, day: number, year: number): number {
  return Math.floor(Date.UTC(year, month - 1, day, hour, minute, second) / 1000) - OFFSET_SECONDS;
}

const pad = (n: number, len = 2) => String(n).padStart(len, '0');

/** PHP `date($format, $timestamp)`. */
export function phpDate(format: string, timestamp: number = Math.floor(Date.now() / 1000)): string {
  const p = partsOf(timestamp);
  let out = '';
  for (let i = 0; i < format.length; i++) {
    const c = format[i];
    switch (c) {
      case 'd': out += pad(p.day); break;
      case 'j': out += String(p.day); break;
      case 'D': out += DAYS[p.weekday].slice(0, 3); break;
      case 'l': out += DAYS[p.weekday]; break;
      case 'N': out += String(p.weekday === 0 ? 7 : p.weekday); break;
      case 'w': out += String(p.weekday); break;
      case 'm': out += pad(p.month); break;
      case 'n': out += String(p.month); break;
      case 'M': out += MONTHS[p.month - 1].slice(0, 3); break;
      case 'F': out += MONTHS[p.month - 1]; break;
      case 't': out += String(new Date(Date.UTC(p.year, p.month, 0)).getUTCDate()); break;
      case 'Y': out += String(p.year); break;
      case 'y': out += pad(p.year % 100); break;
      case 'H': out += pad(p.hour); break;
      case 'G': out += String(p.hour); break;
      case 'h': out += pad(p.hour % 12 === 0 ? 12 : p.hour % 12); break;
      case 'g': out += String(p.hour % 12 === 0 ? 12 : p.hour % 12); break;
      case 'i': out += pad(p.minute); break;
      case 's': out += pad(p.second); break;
      case 'A': out += p.hour < 12 ? 'AM' : 'PM'; break;
      case 'a': out += p.hour < 12 ? 'am' : 'pm'; break;
      case 'U': out += String(timestamp); break;
      case '\\': i++; if (i < format.length) out += format[i]; break;
      default: out += c;
    }
  }
  return out;
}

/** "Y-m-d H:i:s" now, the value CodeIgniter's Model writes to created_at / updated_at. */
export function nowDateTime(): string {
  return phpDate('Y-m-d H:i:s');
}

const UNIT_SECONDS: Record<string, number> = {
  sec: 1, second: 1, min: 60, minute: 60, hour: 3600, day: 86400, week: 604800,
};

/**
 * PHP `strtotime()` for the inputs the legacy code passes:
 * absolute "Y-m-d", "Y-m-d H:i", "Y-m-d H:i:s", "H:i" (today), "today", "tomorrow", "now",
 * and relative "+N unit(s)" / "-N unit(s)" (also with a leading absolute part).
 * Returns false (like PHP) for anything else.
 */
export function strtotime(input: string, base: number = Math.floor(Date.now() / 1000)): number | false {
  let text = String(input ?? '').trim().toLowerCase();
  if (text === '' ) return false;
  let ts = base;

  const abs = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ t](\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(text);
  if (abs) {
    const [, y, mo, d, h, mi, s] = abs;
    ts = mktime(h ? +h : 0, mi ? +mi : 0, s ? +s : 0, +mo, +d, +y);
    text = text.slice(abs[0].length).trim();
  } else {
    const hm = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?/.exec(text);
    if (hm) {
      const p = partsOf(base);
      let hour = +hm[1];
      if (hm[4] === 'pm' && hour < 12) hour += 12;
      if (hm[4] === 'am' && hour === 12) hour = 0;
      ts = mktime(hour, +hm[2], hm[3] ? +hm[3] : 0, p.month, p.day, p.year);
      text = text.slice(hm[0].length).trim();
    } else if (/^(today|midnight)/.test(text)) {
      const p = partsOf(base);
      ts = mktime(0, 0, 0, p.month, p.day, p.year);
      text = text.replace(/^(today|midnight)/, '').trim();
    } else if (text.startsWith('tomorrow')) {
      const p = partsOf(base);
      ts = mktime(0, 0, 0, p.month, p.day + 1, p.year);
      text = text.slice('tomorrow'.length).trim();
    } else if (text.startsWith('yesterday')) {
      const p = partsOf(base);
      ts = mktime(0, 0, 0, p.month, p.day - 1, p.year);
      text = text.slice('yesterday'.length).trim();
    } else if (text.startsWith('now')) {
      text = text.slice(3).trim();
    }
  }

  const rel = /([+-]?)\s*(\d+)\s*(sec|second|min|minute|hour|day|week|month|year)s?/g;
  let consumed = '';
  let match: RegExpExecArray | null;
  while ((match = rel.exec(text))) {
    consumed += match[0];
    const amount = (match[1] === '-' ? -1 : 1) * Number(match[2]);
    const unit = match[3];
    if (unit === 'month' || unit === 'year') {
      const p = partsOf(ts);
      ts = unit === 'month'
        ? mktime(p.hour, p.minute, p.second, p.month + amount, p.day, p.year)
        : mktime(p.hour, p.minute, p.second, p.month, p.day, p.year + amount);
    } else {
      ts += amount * UNIT_SECONDS[unit];
    }
  }
  const leftover = text.replace(rel, '').trim();
  if (leftover !== '') return false;
  if (consumed === '' && text !== '') return false;
  return ts;
}

/** strtotime that throws instead of returning false (for inputs the code already validated). */
export function toTimestamp(input: string, base?: number): number {
  const ts = strtotime(input, base);
  if (ts === false) throw new Error(`Unsupported date expression: ${input}`);
  return ts;
}
