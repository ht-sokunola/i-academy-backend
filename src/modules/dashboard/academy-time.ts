/**
 * Calendar arithmetic in the academy's own time zone. The dashboard's "this week", "this month"
 * and "this hour" are the academy's, whatever zone the server runs in.
 */
const parts = (at: Date, timeZone: string) => {
  const formatted = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    weekday: 'short',
  }).formatToParts(at);
  const value = (type: string) => formatted.find((part) => part.type === type)?.value ?? '';
  return {
    year: Number(value('year')),
    month: Number(value('month')),
    day: Number(value('day')),
    hour: Number(value('hour')),
    weekday: value('weekday'),
  };
};

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** The instant at which the local day containing `at` began. */
export function startOfLocalDay(at: Date, timeZone: string): Date {
  // Step back hour by hour to local midnight; a day has at most 25 hours.
  let start = new Date(Math.floor(at.getTime() / HOUR_MS) * HOUR_MS);
  const day = parts(at, timeZone).day;
  for (let i = 0; i < 26; i += 1) {
    const earlier = new Date(start.getTime() - HOUR_MS);
    if (parts(earlier, timeZone).day !== day) break;
    start = earlier;
  }
  // Zones offset by a part of an hour: land exactly on the local hour.
  const minutes = Number(
    new Intl.DateTimeFormat('en-GB', { timeZone, minute: 'numeric' }).format(start),
  );
  return new Date(start.getTime() - minutes * 60_000);
}

/** Monday 00:00 to the next Monday 00:00, local time, around `at`. */
export function localWeek(at: Date, timeZone: string): { from: Date; to: Date } {
  const daysSinceMonday = Math.max(0, WEEKDAYS.indexOf(parts(at, timeZone).weekday));
  const today = startOfLocalDay(at, timeZone);
  // Noon avoids landing on the wrong day when a clock change falls inside the week.
  const from = startOfLocalDay(
    new Date(today.getTime() - daysSinceMonday * DAY_MS + DAY_MS / 2),
    timeZone,
  );
  const to = startOfLocalDay(new Date(from.getTime() + 7 * DAY_MS + DAY_MS / 2), timeZone);
  return { from, to };
}

/** The last `count` months up to the one containing `at`, oldest first, as `YYYY-MM` keys. */
export function lastMonths(at: Date, timeZone: string, count: number) {
  const { year, month } = parts(at, timeZone);
  return Array.from({ length: count }, (_, i) => {
    const index = year * 12 + (month - 1) - (count - 1 - i);
    const y = Math.floor(index / 12);
    const m = index % 12;
    return { key: `${y}-${String(m + 1).padStart(2, '0')}`, label: MONTHS[m] };
  });
}

/** The last `count` hours up to the one containing `at`, oldest first, as `YYYY-MM-DD HH` keys. */
export function lastHours(at: Date, timeZone: string, count: number) {
  return Array.from({ length: count }, (_, i) => {
    const p = parts(new Date(at.getTime() - (count - 1 - i) * HOUR_MS), timeZone);
    const hour = String(p.hour).padStart(2, '0');
    const date = `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
    return { key: `${date} ${hour}`, label: `${hour}:00` };
  });
}
