// Calendar helpers for routines, opening hours and deadlines. Integer minutes only (see clock.mjs).
import { fromMinutes, MINUTES_PER_DAY, WEEKDAYS, MONTHS } from './clock.mjs';

export const DAY = MINUTES_PER_DAY;
export const minuteOfDay = t => ((t % DAY) + DAY) % DAY;
export const dayStart = t => t - minuteOfDay(t);
/** 0 = Sunday ... 6 = Saturday. 1 Jan 2000 (minute 0) was a Saturday. */
export const weekday = t => ((Math.floor(t / DAY) + 6) % 7 + 7) % 7;
export const hm = s => { const [h, m] = s.split(':'); return (+h) * 60 + (+m || 0); };

/** "Mon-Fri", "Sat", "Mon,Wed,Fri", "daily", "Sat-Sun" -> does weekday wd match? */
export function daysMatch(spec, wd) {
  if (!spec || spec === 'daily') return true;
  for (const part of spec.split(',')) {
    const [a, b] = part.split('-');
    const ia = WEEKDAYS.indexOf(a), ib = b ? WEEKDAYS.indexOf(b) : ia;
    if (ia < 0 || ib < 0) throw new Error('calendar: bad days ' + spec);
    if (ia <= ib ? wd >= ia && wd <= ib : wd >= ia || wd <= ib) return true;
  }
  return false;
}

/** Is minute-of-day m inside [from, to)? Blocks may run past midnight ("22:00"-"06:30"). */
export function inBlock(m, from, to) { return from <= to ? m >= from && m < to : m >= from || m < to; }

const pad = n => (n < 10 ? '0' : '') + n;
export const clockText = t => { const c = fromMinutes(t); return pad(c.hour) + ':' + pad(c.minute); };
export const dayText = t => { const c = fromMinutes(t); return c.weekday + ' ' + c.day + ' ' + MONTHS[c.month - 1]; };
export const whenText = t => dayText(t) + ', ' + clockText(t);
export const dateOf = t => fromMinutes(t);

/** "in 3 days", "tomorrow", "today", "2 days ago" between two times (by calendar day). */
export function relDay(now, t) {
  const d = Math.floor(t / DAY) - Math.floor(now / DAY);
  return d === 0 ? 'today' : d === 1 ? 'tomorrow' : d === -1 ? 'yesterday' : d > 1 ? 'in ' + d + ' days' : -d + ' days ago';
}

/** Money as "$1,234.56" (whole cents in, text out). */
export function dollars(c, whole = false) {
  const neg = c < 0; c = Math.abs(c);
  const d = Math.floor(c / 100), r = c % 100;
  const s = String(d).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return (neg ? '-$' : '$') + s + (whole ? '' : '.' + pad(r));
}
