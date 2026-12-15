/**
 * Personal (CLAUDE.md § 72) — svenska helgdagar och arbetsdagar.
 *
 * REN modul: räknar på datumnycklar (ÅÅÅÅ-MM-DD) i UTC-aritmetik, så
 * resultatet är detsamma på servern (UTC) och i webbläsaren.
 *
 * Semesterlagen 9 §: lördag och söndag räknas inte som semesterdagar, och
 * med söndag jämställs allmän helgdag samt midsommarafton, julafton och
 * nyårsafton. Listan nedan är därför helgdagarna enligt lagen om allmänna
 * helgdagar (1989:253) plus de tre aftnarna.
 */

const DATE_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isDateKey(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const m = DATE_KEY_RE.exec(value);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 1990 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
}

/** Datumnyckel ur ett PocketBase-datum ("2026-03-02 00:00:00.000Z") eller ISO. */
export function toDateKey(value: unknown): string {
  if (typeof value !== 'string') return '';
  const head = value.trim().slice(0, 10);
  return isDateKey(head) ? head : '';
}

function utc(key: string): number {
  const m = DATE_KEY_RE.exec(key);
  if (!m) return NaN;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function keyOf(ms: number): string {
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${mo}-${day}`;
}

const DAY_MS = 86_400_000;

export function addDaysToKey(key: string, days: number): string {
  return keyOf(utc(key) + days * DAY_MS);
}

/** Hela dagar från `from` till `to` (0 när de är samma dag). */
export function dayDiff(from: string, to: string): number {
  return Math.round((utc(to) - utc(from)) / DAY_MS);
}

/** 0 = söndag … 6 = lördag. */
export function weekdayOf(key: string): number {
  return new Date(utc(key)).getUTCDay();
}

/** Påskdagen (gregoriansk, Meeus/Jones/Butcher). */
export function easterSunday(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Första dagen med veckodagen `weekday` från och med `fromKey`. */
function firstWeekdayOnOrAfter(fromKey: string, weekday: number): string {
  let key = fromKey;
  for (let i = 0; i < 7; i++) {
    if (weekdayOf(key) === weekday) return key;
    key = addDaysToKey(key, 1);
  }
  return key;
}

const holidayCache = new Map<number, Map<string, string>>();

/**
 * Lediga dagar ett år: allmänna helgdagar + midsommarafton, julafton och
 * nyårsafton (semesterlagen 9 §). Nyckel = datum, värde = dagens namn.
 */
export function swedishHolidays(year: number): Map<string, string> {
  const cached = holidayCache.get(year);
  if (cached) return cached;
  const easter = easterSunday(year);
  const midsummerDay = firstWeekdayOnOrAfter(`${year}-06-20`, 6);
  const allSaints = firstWeekdayOnOrAfter(`${year}-10-31`, 6);
  const out = new Map<string, string>([
    [`${year}-01-01`, 'Nyårsdagen'],
    [`${year}-01-06`, 'Trettondedag jul'],
    [addDaysToKey(easter, -2), 'Långfredagen'],
    [easter, 'Påskdagen'],
    [addDaysToKey(easter, 1), 'Annandag påsk'],
    [`${year}-05-01`, 'Första maj'],
    [addDaysToKey(easter, 39), 'Kristi himmelsfärdsdag'],
    [addDaysToKey(easter, 49), 'Pingstdagen'],
    [`${year}-06-06`, 'Sveriges nationaldag'],
    [addDaysToKey(midsummerDay, -1), 'Midsommarafton'],
    [midsummerDay, 'Midsommardagen'],
    [allSaints, 'Alla helgons dag'],
    [`${year}-12-24`, 'Julafton'],
    [`${year}-12-25`, 'Juldagen'],
    [`${year}-12-26`, 'Annandag jul'],
    [`${year}-12-31`, 'Nyårsafton']
  ]);
  holidayCache.set(year, out);
  return out;
}

export function holidayName(key: string): string | null {
  if (!isDateKey(key)) return null;
  return swedishHolidays(Number(key.slice(0, 4))).get(key) ?? null;
}

/** Måndag–fredag som inte är helgdag eller afton enligt ovan. */
export function isWorkday(key: string): boolean {
  if (!isDateKey(key)) return false;
  const wd = weekdayOf(key);
  if (wd === 0 || wd === 6) return false;
  return holidayName(key) === null;
}

/** Längsta period som räknas dag för dag (skydd mot orimliga intervall). */
export const HR_MAX_RANGE_DAYS = 400;

/** Antal arbetsdagar från och med `start` till och med `end`. */
export function countWorkdays(start: string, end: string): number {
  if (!isDateKey(start) || !isDateKey(end)) return 0;
  const span = dayDiff(start, end);
  if (span < 0 || span > HR_MAX_RANGE_DAYS) return 0;
  let count = 0;
  let key = start;
  for (let i = 0; i <= span; i++) {
    if (isWorkday(key)) count++;
    key = addDaysToKey(key, 1);
  }
  return count;
}

/** Överlappar två perioder (båda ändar inräknade)? */
export function dateKeyRangesOverlap(aStart: string, aEnd: string, bStart: string, bEnd: string): boolean {
  return aStart <= bEnd && bStart <= aEnd;
}

const MONTHS_SV = [
  'januari', 'februari', 'mars', 'april', 'maj', 'juni',
  'juli', 'augusti', 'september', 'oktober', 'november', 'december'
];
const WEEKDAYS_SV = ['sön', 'mån', 'tis', 'ons', 'tors', 'fre', 'lör'];

/** "3 mars 2026" */
export function formatDateKey(key: string, opts?: { year?: boolean; weekday?: boolean }): string {
  if (!isDateKey(key)) return '';
  const d = Number(key.slice(8, 10));
  const m = Number(key.slice(5, 7));
  const base = `${d} ${MONTHS_SV[m - 1]}`;
  const withYear = opts?.year === false ? base : `${base} ${key.slice(0, 4)}`;
  return opts?.weekday ? `${WEEKDAYS_SV[weekdayOf(key)]} ${withYear}` : withYear;
}

/** "3–7 mars 2026", "28 feb – 4 mars 2026" eller "3 mars 2026". */
export function formatDateRange(start: string, end: string): string {
  if (!isDateKey(start)) return '';
  if (!isDateKey(end) || start === end) return formatDateKey(start);
  const sameYear = start.slice(0, 4) === end.slice(0, 4);
  const sameMonth = sameYear && start.slice(5, 7) === end.slice(5, 7);
  if (sameMonth) return `${Number(start.slice(8, 10))}–${formatDateKey(end)}`;
  if (sameYear) return `${formatDateKey(start, { year: false })} – ${formatDateKey(end)}`;
  return `${formatDateKey(start)} – ${formatDateKey(end)}`;
}

/** ISO-veckonummer för en datumnyckel. */
export function isoWeekOf(key: string): number {
  const d = new Date(utc(key));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
  return Math.ceil(((d.getTime() - yearStart) / DAY_MS + 1) / 7);
}

/** Måndagen i veckan som `key` ligger i. */
export function mondayOf(key: string): string {
  const wd = weekdayOf(key) || 7;
  return addDaysToKey(key, 1 - wd);
}
