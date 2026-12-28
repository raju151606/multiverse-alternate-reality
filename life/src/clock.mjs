// Game time: integer minutes since 2000-01-01 00:00 local time in San Francisco (Pacific).
// Every day has 1440 minutes: the core counts wall-clock minutes and ignores daylight-saving jumps.
// No Date objects: conversions use integer civil-calendar arithmetic (proleptic Gregorian).

export const MINUTES_PER_DAY = 1440;
export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const div = (a, b) => Math.floor(a / b);

/** Days since 1970-01-01 for a civil date (H. Hinnant's algorithm, integers only). */
function daysFromCivil(y, m, d) {
  y -= m <= 2 ? 1 : 0;
  const era = div(y, 400);
  const yoe = y - era * 400;
  const doy = div(153 * (m + (m > 2 ? -3 : 9)) + 2, 5) + d - 1;
  const doe = yoe * 365 + div(yoe, 4) - div(yoe, 100) + doy;
  return era * 146097 + doe - 719468;
}
function civilFromDays(z) {
  z += 719468;
  const era = div(z, 146097);
  const doe = z - era * 146097;
  const yoe = div(doe - div(doe, 1460) + div(doe, 36524) - div(doe, 146096), 365);
  const doy = doe - (365 * yoe + div(yoe, 4) - div(yoe, 100));
  const mp = div(5 * doy + 2, 153);
  const d = doy - div(153 * mp + 2, 5) + 1;
  const m = mp + (mp < 10 ? 3 : -9);
  return { year: yoe + era * 400 + (m <= 2 ? 1 : 0), month: m, day: d };
}
const EPOCH_DAYS = daysFromCivil(2000, 1, 1);

function check(cond, msg) { if (!cond) throw new Error('clock: ' + msg); }

/** Minutes since the epoch for a local date and time. */
export function toMinutes(year, month, day, hour = 0, minute = 0) {
  for (const v of [year, month, day, hour, minute]) check(Number.isInteger(v), 'integers only');
  check(month >= 1 && month <= 12 && day >= 1 && day <= 31 && hour >= 0 && hour < 24 && minute >= 0 && minute < 60, 'out of range');
  const c = civilFromDays(daysFromCivil(year, month, day));
  check(c.month === month && c.day === day, 'no such date ' + year + '-' + month + '-' + day);
  return (daysFromCivil(year, month, day) - EPOCH_DAYS) * MINUTES_PER_DAY + hour * 60 + minute;
}

/** Breaks game minutes into calendar parts. */
export function fromMinutes(t) {
  check(Number.isSafeInteger(t), 'integer minutes only');
  const days = div(t, MINUTES_PER_DAY);
  const m = t - days * MINUTES_PER_DAY;
  const c = civilFromDays(days + EPOCH_DAYS);
  return { ...c, hour: div(m, 60), minute: m % 60, weekday: WEEKDAYS[((days + 6) % 7 + 7) % 7], dayIndex: days };
}

const pad = n => (n < 10 ? '0' : '') + n;

/** "2000-01-14T16:30" (local, no zone suffix). */
export function formatISO(t) {
  const c = fromMinutes(t);
  return c.year + '-' + pad(c.month) + '-' + pad(c.day) + 'T' + pad(c.hour) + ':' + pad(c.minute);
}
/** "Fri 14 Jan 2000, 16:30" */
export function formatLong(t) {
  const c = fromMinutes(t);
  return c.weekday + ' ' + c.day + ' ' + MONTHS[c.month - 1] + ' ' + c.year + ', ' + pad(c.hour) + ':' + pad(c.minute);
}
/** Parses "YYYY-MM-DDTHH:MM" (or "YYYY-MM-DD"). */
export function parseISO(s) {
  const r = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/.exec(s);
  check(r, 'bad date ' + s);
  return toMinutes(+r[1], +r[2], +r[3], r[4] ? +r[4] : 0, r[5] ? +r[5] : 0);
}

/** The two supported starts. */
export const BASELINE_START = 0;                          // Sat 1 Jan 2000, 00:00
export const PROTOTYPE_START = toMinutes(2000, 1, 14, 16, 30); // Fri 14 Jan 2000, 16:30 (= 19710)
