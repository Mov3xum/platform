import {
  dateSerial,
  formatGeneral,
  isCellError,
  isoDateToSerial,
  parseNumberText,
  roundHalfAway,
  serialToDate,
  serialToIso,
  type CellError,
  type Scalar
} from './model';

// Kalkylblad (§ 70): funktionerna som formlerna kan anropa. Ren modul,
// enhetstestad via calc.test.ts. Namnen är de kanoniska (engelska); katalogen
// med svenska namn finns i function-names.ts.
//
// Fel sprids med undantag (`CalcError`) och fångas av beräkningen.

export type Matrix = Scalar[][];
export type Arg = Scalar | Matrix;

export class CalcError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

export interface FnContext {
  /** "Nu" för IDAG/NU. */
  now: Date;
}

export type SheetFunction = (args: Arg[], ctx: FnContext) => Arg;

export function isMatrix(v: Arg): v is Matrix {
  return Array.isArray(v);
}

function err(code: string): never {
  throw new CalcError(code);
}

function check(v: Scalar): Exclude<Scalar, CellError> {
  if (isCellError(v)) throw new CalcError(v.err);
  return v;
}

/** Värdet som tal: sant/falskt blir 1/0, tomt blir 0, talsträngar och datum tolkas. */
export function toNumber(v: Scalar): number {
  const x = check(v);
  if (typeof x === 'number') return x;
  if (typeof x === 'boolean') return x ? 1 : 0;
  if (x === null || x === '') return 0;
  const date = isoDateToSerial(x.trim());
  if (date !== null) return date;
  const n = parseNumberText(x);
  if (!n) throw new CalcError('#VALUE!');
  return n.value;
}

export function toText(v: Scalar): string {
  const x = check(v);
  if (x === null) return '';
  if (typeof x === 'number') return formatGeneral(x);
  if (typeof x === 'boolean') return x ? 'SANT' : 'FALSKT';
  return x;
}

export function toBool(v: Scalar): boolean {
  const x = check(v);
  if (typeof x === 'boolean') return x;
  if (typeof x === 'number') return x !== 0;
  if (x === null || x === '') return false;
  const t = x.toUpperCase();
  if (t === 'TRUE' || t === 'SANT') return true;
  if (t === 'FALSE' || t === 'FALSKT') return false;
  throw new CalcError('#VALUE!');
}

function scalarOf(a: Arg): Scalar {
  return isMatrix(a) ? (a[0]?.[0] ?? null) : a;
}

function matrixOf(a: Arg): Matrix {
  return isMatrix(a) ? a : [[a]];
}

function num(a: Arg | undefined, fallback?: number): number {
  if (a === undefined || (a === null && fallback !== undefined)) {
    if (fallback === undefined) throw new CalcError('#VALUE!');
    return fallback;
  }
  return toNumber(scalarOf(a));
}

function text(a: Arg | undefined, fallback = ''): string {
  return a === undefined ? fallback : toText(scalarOf(a));
}

/**
 * Talen i argumenten, som Excel räknar dem: i ett område räknas bara tal
 * (text, sant/falskt och tomma celler hoppas över); ett direkt argument görs
 * om till tal. Fel sprids.
 */
function numbers(args: Arg[]): number[] {
  const out: number[] = [];
  for (const a of args) {
    if (isMatrix(a)) {
      for (const row of a) {
        for (const v of row) {
          if (isCellError(v)) throw new CalcError(v.err);
          if (typeof v === 'number') out.push(v);
        }
      }
    } else if (a !== null) {
      out.push(toNumber(a));
    }
  }
  return out;
}

function flat(args: Arg[]): Scalar[] {
  const out: Scalar[] = [];
  for (const a of args) {
    if (isMatrix(a)) for (const row of a) out.push(...row);
    else out.push(a);
  }
  return out;
}

// ── Jämförelser och villkor ───────────────────────────────────────────────

function rank(v: Exclude<Scalar, CellError>): number {
  if (v === null) return 0;
  if (typeof v === 'number') return 1;
  if (typeof v === 'string') return 2;
  return 3;
}

/** Jämför två värden som Excel: tal < text < sant/falskt; text utan skiftläge; tomt = 0 eller "". */
export function compareScalars(a: Scalar, b: Scalar): number {
  let x = check(a);
  let y = check(b);
  if (x === null) x = typeof y === 'string' ? '' : typeof y === 'boolean' ? false : 0;
  if (y === null) y = typeof x === 'string' ? '' : typeof x === 'boolean' ? false : 0;
  const rx = rank(x);
  const ry = rank(y);
  if (rx !== ry) return rx - ry;
  if (typeof x === 'number') return x - (y as number);
  if (typeof x === 'string') return x.toLowerCase().localeCompare((y as string).toLowerCase(), 'sv');
  return Number(x) - Number(y);
}

function wildcard(pattern: string): RegExp | null {
  if (!/[*?]/.test(pattern)) return null;
  const re = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/~\*/g, '\u0001')
    .replace(/~\?/g, '\u0002')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.')
    .replace(/\u0001/g, '\\*')
    .replace(/\u0002/g, '\\?');
  return new RegExp(`^${re}$`, 'i');
}

/** Villkor som i SUMMA.OM: ">10", "<>Klar", "A*", 5. */
export function criterion(crit: Scalar): (v: Scalar) => boolean {
  const c = check(crit);
  if (typeof c !== 'string') {
    return (v) => !isCellError(v) && v !== null && rank(v) === rank(c) && compareScalars(v, c) === 0;
  }
  const m = /^(<=|>=|<>|<|>|=)?(.*)$/s.exec(c) as RegExpExecArray;
  const op = m[1] || '=';
  const operandText = m[2];
  const asNum = operandText.trim() === '' ? null : (isoDateToSerial(operandText.trim()) ?? parseNumberText(operandText)?.value ?? null);
  const re = asNum === null ? wildcard(operandText) : null;
  return (v) => {
    if (isCellError(v)) return false;
    if (asNum !== null) {
      const n = typeof v === 'number' ? v : typeof v === 'string' ? (isoDateToSerial(v) ?? null) : null;
      if (n === null) return op === '<>';
      switch (op) {
        case '=':
          return n === asNum;
        case '<>':
          return n !== asNum;
        case '<':
          return n < asNum;
        case '>':
          return n > asNum;
        case '<=':
          return n <= asNum;
        default:
          return n >= asNum;
      }
    }
    const s = v === null ? '' : typeof v === 'string' ? v : toText(v);
    if (op === '=' || op === '<>') {
      const hit = re ? re.test(s) : s.toLowerCase() === operandText.toLowerCase();
      return op === '=' ? hit : !hit;
    }
    if (typeof v !== 'string') return false;
    const cmp = s.toLowerCase().localeCompare(operandText.toLowerCase(), 'sv');
    return op === '<' ? cmp < 0 : op === '>' ? cmp > 0 : op === '<=' ? cmp <= 0 : cmp >= 0;
  };
}

function sameShape(a: Matrix, b: Matrix): boolean {
  return a.length === b.length && (a[0]?.length ?? 0) === (b[0]?.length ?? 0);
}

/** Vilka celler (rad, kolumn) uppfyller alla villkorspar? */
function matchCells(pairs: Arg[]): Array<[number, number]> {
  if (pairs.length < 2 || pairs.length % 2) err('#VALUE!');
  const first = matrixOf(pairs[0]);
  const tests: Array<{ m: Matrix; test: (v: Scalar) => boolean }> = [];
  for (let i = 0; i < pairs.length; i += 2) {
    const m = matrixOf(pairs[i]);
    if (!sameShape(m, first)) err('#VALUE!');
    tests.push({ m, test: criterion(scalarOf(pairs[i + 1])) });
  }
  const out: Array<[number, number]> = [];
  for (let r = 0; r < first.length; r++) {
    for (let c = 0; c < first[r].length; c++) {
      if (tests.every((t) => t.test(t.m[r][c]))) out.push([r, c]);
    }
  }
  return out;
}

function pick(m: Matrix, cells: Array<[number, number]>): number[] {
  const out: number[] = [];
  for (const [r, c] of cells) {
    const v = m[r]?.[c];
    if (isCellError(v)) throw new CalcError(v.err);
    if (typeof v === 'number') out.push(v);
  }
  return out;
}

// ── Hjälpare ──────────────────────────────────────────────────────────────

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

function mean(xs: number[]): number {
  if (!xs.length) err('#DIV/0!');
  return sum(xs) / xs.length;
}

function variance(xs: number[], sample: boolean): number {
  const n = xs.length - (sample ? 1 : 0);
  if (n <= 0) err('#DIV/0!');
  const m = sum(xs) / xs.length;
  return sum(xs.map((x) => (x - m) ** 2)) / n;
}

function percentile(xs: number[], k: number): number {
  if (!xs.length || k < 0 || k > 1) err('#NUM!');
  const s = [...xs].sort((a, b) => a - b);
  const pos = k * (s.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

function roundTo(n: number, digits: number, mode: 'half' | 'up' | 'down'): number {
  const d = Math.trunc(digits);
  const f = 10 ** d;
  if (mode === 'half') return d >= 0 ? roundHalfAway(n, d) : Math.sign(n) * Math.round(Math.abs(n) * f) / f;
  const x = Math.abs(n) * f;
  const eps = x * 1e-12;
  const y = mode === 'up' ? Math.ceil(x - eps) : Math.floor(x + eps);
  return (Math.sign(n) * y) / f;
}

function ymd(serial: number): { y: number; m: number; d: number; date: Date } {
  if (!Number.isFinite(serial) || serial < 0) err('#NUM!');
  const date = serialToDate(Math.floor(serial));
  return { y: date.getUTCFullYear(), m: date.getUTCMonth() + 1, d: date.getUTCDate(), date };
}

/** Dagens datum i svensk tid (§ 38) som Excels datumnummer. */
export function stockholmToday(now: Date): number {
  const parts = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Stockholm', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  return isoDateToSerial(parts) ?? Math.floor(now.getTime() / 86_400_000 + 25569);
}

function stockholmNow(now: Date): number {
  const time = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Stockholm', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(now);
  const [h, mi, s] = time.split(':').map(Number);
  return stockholmToday(now) + ((h % 24) * 3600 + mi * 60 + s) / 86400;
}

function isoWeek(serial: number): number {
  const { date } = ymd(serial);
  const day = (date.getUTCDay() + 6) % 7; // måndag = 0
  const thursday = new Date(date.getTime() + (3 - day) * 86_400_000);
  const firstThursday = new Date(Date.UTC(thursday.getUTCFullYear(), 0, 4));
  const firstDay = (firstThursday.getUTCDay() + 6) % 7;
  const week1 = firstThursday.getTime() - firstDay * 86_400_000;
  return 1 + Math.floor((thursday.getTime() - week1) / (7 * 86_400_000));
}

function addMonths(serial: number, months: number, endOfMonth: boolean): number {
  const { y, m, d } = ymd(serial);
  const total = y * 12 + (m - 1) + Math.trunc(months);
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return dateSerial(ny, nm, endOfMonth ? last : Math.min(d, last));
}

/** Enkel TEXT-formatering: "0,00", "# ##0", "0 %", "åååå-mm-dd", "d mmmm åååå". */
function formatWithPattern(v: Scalar, pattern: string): string {
  const x = check(v);
  if (typeof x === 'string' && isoDateToSerial(x) === null) return x;
  const n = toNumber(x);
  const p = pattern.toLowerCase().replace(/å/g, 'y');
  if (/[ymd]/.test(p) && !/[0#]/.test(p)) {
    const { y, m, d } = ymd(n);
    const months = ['januari', 'februari', 'mars', 'april', 'maj', 'juni', 'juli', 'augusti', 'september', 'oktober', 'november', 'december'];
    return p
      .replace(/yyyy/g, String(y))
      .replace(/yy/g, String(y).slice(2))
      .replace(/mmmm/g, '\u0001')
      .replace(/mmm/g, '\u0002')
      .replace(/mm/g, String(m).padStart(2, '0'))
      .replace(/m/g, String(m))
      .replace(/dd/g, String(d).padStart(2, '0'))
      .replace(/d/g, String(d))
      .replace(/\u0001/g, months[m - 1])
      .replace(/\u0002/g, months[m - 1].slice(0, 3));
  }
  const percent = p.includes('%');
  // Sifferdelen: från första till sista platshållaren (0 eller #).
  const m = /[0#](?:[0#\s,.]*[0#])?/.exec(pattern);
  const body = m ? m[0] : '';
  const dec = /[.,](0+)$/.exec(body);
  const decimals = dec ? dec[1].length : 0;
  const grouped = /#[\s,]#/.test(body);
  const value = roundHalfAway(percent ? n * 100 : n, decimals);
  const [i, f] = Math.abs(value).toFixed(decimals).split('.');
  const int = grouped ? i.replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0') : i;
  const out = `${value < 0 ? '-' : ''}${int}${f ? `,${f}` : ''}`;
  if (!body) return formatGeneral(n);
  return pattern.replace(body, out).replace(/"/g, '');
}

function lookupEquals(a: Scalar, b: Scalar): boolean {
  if (isCellError(a) || isCellError(b)) return false;
  if (a === null || b === null) return a === b;
  if (typeof a === 'string' && typeof b === 'string') {
    const re = wildcard(b);
    return re ? re.test(a) : a.toLowerCase() === b.toLowerCase();
  }
  if (typeof a !== typeof b) {
    // Ett datum som text ("2026-01-31") ska kunna hittas mot sitt datumnummer.
    const na = typeof a === 'string' ? isoDateToSerial(a) : a;
    const nb = typeof b === 'string' ? isoDateToSerial(b) : b;
    return typeof na === 'number' && typeof nb === 'number' && na === nb;
  }
  return a === b;
}

/** Plats (0-baserad) för sökvärdet i en lista. -1 = saknas. */
function findIn(list: Scalar[], needle: Scalar, mode: 'exact' | 'less' | 'greater'): number {
  if (mode === 'exact') return list.findIndex((v) => lookupEquals(v, needle));
  let best = -1;
  for (let i = 0; i < list.length; i++) {
    const v = list[i];
    if (v === null || isCellError(v)) continue;
    if (rank(v) !== rank(check(needle))) continue;
    const cmp = compareScalars(v, needle);
    if (cmp === 0) return i;
    if (mode === 'less' ? cmp < 0 : cmp > 0) {
      if (best < 0 || (mode === 'less' ? compareScalars(v, list[best]) >= 0 : compareScalars(v, list[best]) <= 0)) best = i;
    }
  }
  return best;
}

function vector(m: Matrix): Scalar[] {
  if (m.length === 1) return m[0];
  return m.map((row) => row[0] ?? null);
}

function annuity(rate: number, nper: number, pv: number, fv: number, type: number): number {
  if (rate === 0) return -(pv + fv) / nper;
  const g = (1 + rate) ** nper;
  return (-(pv * g + fv) * rate) / ((g - 1) * (1 + rate * type));
}

function npv(rate: number, values: number[]): number {
  return values.reduce((acc, v, i) => acc + v / (1 + rate) ** (i + 1), 0);
}

function irr(values: number[], guess: number): number {
  if (!values.some((v) => v > 0) || !values.some((v) => v < 0)) err('#NUM!');
  const f = (r: number) => values.reduce((acc, v, i) => acc + v / (1 + r) ** i, 0);
  let r = guess;
  for (let i = 0; i < 60; i++) {
    const y = f(r);
    const dy = values.reduce((acc, v, k) => acc - (k * v) / (1 + r) ** (k + 1), 0);
    if (Math.abs(y) < 1e-10) return r;
    if (!Number.isFinite(dy) || dy === 0) break;
    const next = r - y / dy;
    if (!Number.isFinite(next) || next <= -1) break;
    if (Math.abs(next - r) < 1e-12) return next;
    r = next;
  }
  // Newton gav sig inte: halvera intervallet i stället.
  let lo = -0.9999;
  let hi = 10;
  let flo = f(lo);
  if (flo * f(hi) > 0) err('#NUM!');
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    const fm = f(mid);
    if (Math.abs(fm) < 1e-10) return mid;
    if (flo * fm < 0) hi = mid;
    else {
      lo = mid;
      flo = fm;
    }
  }
  return (lo + hi) / 2;
}

const MAX_TEXT = 32767;
const capText = (s: string) => (s.length > MAX_TEXT ? err('#VALUE!') : s);
/** Sätter ihop delar utan att någonsin bygga en sträng över taket. */
function joinCapped(parts: string[], sep = ''): string {
  let total = 0;
  for (let i = 0; i < parts.length; i++) {
    total += parts[i].length + (i ? sep.length : 0);
    if (total > MAX_TEXT) err('#VALUE!');
  }
  return parts.join(sep);
}

// ── Funktionerna ──────────────────────────────────────────────────────────

export const FUNCTIONS: Record<string, SheetFunction> = {
  // Matematik
  SUM: (a) => sum(numbers(a)),
  PRODUCT: (a) => {
    const xs = numbers(a);
    return xs.length ? xs.reduce((p, x) => p * x, 1) : 0;
  },
  SUMPRODUCT: (a) => {
    if (!a.length) err('#VALUE!');
    const ms = a.map(matrixOf);
    if (!ms.every((m) => sameShape(m, ms[0]))) err('#VALUE!');
    let total = 0;
    for (let r = 0; r < ms[0].length; r++) {
      for (let c = 0; c < ms[0][r].length; c++) {
        let p = 1;
        for (const m of ms) {
          const v = m[r][c];
          if (isCellError(v)) throw new CalcError(v.err);
          p *= typeof v === 'number' ? v : typeof v === 'boolean' ? Number(v) : 0;
        }
        total += p;
      }
    }
    return total;
  },
  SUMIF: (a) => {
    const range = matrixOf(a[0]);
    const cells = matchCells([range, a[1] ?? null]);
    const from = a[2] === undefined || a[2] === null ? range : matrixOf(a[2]);
    return sum(pick(from, cells));
  },
  SUMIFS: (a) => sum(pick(matrixOf(a[0]), matchCells(a.slice(1)))),
  ROUND: (a) => roundTo(num(a[0]), num(a[1], 0), 'half'),
  ROUNDUP: (a) => roundTo(num(a[0]), num(a[1], 0), 'up'),
  ROUNDDOWN: (a) => roundTo(num(a[0]), num(a[1], 0), 'down'),
  MROUND: (a) => {
    const m = num(a[1]);
    return m === 0 ? 0 : Math.round(num(a[0]) / m + 1e-12) * m;
  },
  CEILING: (a) => {
    const s = Math.abs(num(a[1], 1));
    return s === 0 ? 0 : Math.ceil(num(a[0]) / s - 1e-12) * s;
  },
  FLOOR: (a) => {
    const s = Math.abs(num(a[1], 1));
    return s === 0 ? err('#DIV/0!') : Math.floor(num(a[0]) / s + 1e-12) * s;
  },
  INT: (a) => Math.floor(num(a[0])),
  TRUNC: (a) => roundTo(num(a[0]), num(a[1], 0), 'down'),
  ABS: (a) => Math.abs(num(a[0])),
  SIGN: (a) => Math.sign(num(a[0])),
  SQRT: (a) => {
    const n = num(a[0]);
    return n < 0 ? err('#NUM!') : Math.sqrt(n);
  },
  POWER: (a) => {
    const v = num(a[0]) ** num(a[1]);
    return Number.isFinite(v) ? v : err('#NUM!');
  },
  MOD: (a) => {
    const d = num(a[1]);
    if (d === 0) err('#DIV/0!');
    const n = num(a[0]);
    return n - d * Math.floor(n / d);
  },
  EXP: (a) => Math.exp(num(a[0])),
  LN: (a) => {
    const n = num(a[0]);
    return n <= 0 ? err('#NUM!') : Math.log(n);
  },
  LOG: (a) => {
    const n = num(a[0]);
    const base = num(a[1], 10);
    return n <= 0 || base <= 0 || base === 1 ? err('#NUM!') : Math.log(n) / Math.log(base);
  },
  LOG10: (a) => {
    const n = num(a[0]);
    return n <= 0 ? err('#NUM!') : Math.log10(n);
  },
  PI: () => Math.PI,
  RAND: () => Math.random(),
  RANDBETWEEN: (a) => {
    const lo = Math.ceil(num(a[0]));
    const hi = Math.floor(num(a[1]));
    return hi < lo ? err('#NUM!') : lo + Math.floor(Math.random() * (hi - lo + 1));
  },

  // Statistik
  AVERAGE: (a) => mean(numbers(a)),
  AVERAGEIF: (a) => {
    const range = matrixOf(a[0]);
    const cells = matchCells([range, a[1] ?? null]);
    return mean(pick(a[2] === undefined || a[2] === null ? range : matrixOf(a[2]), cells));
  },
  AVERAGEIFS: (a) => mean(pick(matrixOf(a[0]), matchCells(a.slice(1)))),
  MEDIAN: (a) => {
    const xs = numbers(a);
    if (!xs.length) err('#NUM!');
    return percentile(xs, 0.5);
  },
  MIN: (a) => {
    const xs = numbers(a);
    return xs.length ? Math.min(...xs) : 0;
  },
  MAX: (a) => {
    const xs = numbers(a);
    return xs.length ? Math.max(...xs) : 0;
  },
  MINIFS: (a) => {
    const xs = pick(matrixOf(a[0]), matchCells(a.slice(1)));
    return xs.length ? Math.min(...xs) : 0;
  },
  MAXIFS: (a) => {
    const xs = pick(matrixOf(a[0]), matchCells(a.slice(1)));
    return xs.length ? Math.max(...xs) : 0;
  },
  COUNT: (a) => flat(a).filter((v) => typeof v === 'number').length,
  COUNTA: (a) => flat(a).filter((v) => v !== null && v !== '').length,
  COUNTBLANK: (a) => flat(a).filter((v) => v === null || v === '').length,
  COUNTIF: (a) => matchCells([matrixOf(a[0]), a[1] ?? null]).length,
  COUNTIFS: (a) => matchCells(a).length,
  LARGE: (a) => {
    const xs = numbers([matrixOf(a[0])]).sort((x, y) => y - x);
    const k = Math.trunc(num(a[1]));
    return k < 1 || k > xs.length ? err('#NUM!') : xs[k - 1];
  },
  SMALL: (a) => {
    const xs = numbers([matrixOf(a[0])]).sort((x, y) => x - y);
    const k = Math.trunc(num(a[1]));
    return k < 1 || k > xs.length ? err('#NUM!') : xs[k - 1];
  },
  RANK: (a) => {
    const n = num(a[0]);
    const xs = numbers([matrixOf(a[1])]);
    if (!xs.includes(n)) err('#N/A');
    const asc = num(a[2], 0) !== 0;
    return 1 + xs.filter((x) => (asc ? x < n : x > n)).length;
  },
  STDEV: (a) => Math.sqrt(variance(numbers(a), true)),
  STDEVP: (a) => Math.sqrt(variance(numbers(a), false)),
  VAR: (a) => variance(numbers(a), true),
  PERCENTILE: (a) => percentile(numbers([matrixOf(a[0])]), num(a[1])),
  QUARTILE: (a) => {
    const q = Math.trunc(num(a[1]));
    return q < 0 || q > 4 ? err('#NUM!') : percentile(numbers([matrixOf(a[0])]), q / 4);
  },

  // Logik (OM, OMFEL, IFS, VÄLJ och VÄXLA räknas lat i calc.ts)
  AND: (a) => {
    const vs = flat(a).filter((v) => v !== null && typeof v !== 'string');
    if (!vs.length) err('#VALUE!');
    return vs.every((v) => toBool(v));
  },
  OR: (a) => {
    const vs = flat(a).filter((v) => v !== null && typeof v !== 'string');
    if (!vs.length) err('#VALUE!');
    return vs.some((v) => toBool(v));
  },
  XOR: (a) => flat(a).filter((v) => v !== null && typeof v !== 'string' && toBool(v)).length % 2 === 1,
  NOT: (a) => !toBool(scalarOf(a[0] ?? null)),
  TRUE: () => true,
  FALSE: () => false,
  NA: () => err('#N/A'),
  ISBLANK: (a) => scalarOf(a[0] ?? null) === null,
  ISNUMBER: (a) => typeof scalarOf(a[0] ?? null) === 'number',
  ISTEXT: (a) => typeof scalarOf(a[0] ?? null) === 'string',
  ISERROR: (a) => isCellError(scalarOf(a[0] ?? null)),
  ISNA: (a) => {
    const v = scalarOf(a[0] ?? null);
    return isCellError(v) && v.err === '#N/A';
  },

  // Sök
  VLOOKUP: (a) => {
    const table = matrixOf(a[1]);
    const col = Math.trunc(num(a[2]));
    if (col < 1) err('#VALUE!');
    if (col > (table[0]?.length ?? 0)) err('#REF!');
    const approx = a[3] === undefined || a[3] === null ? true : toBool(scalarOf(a[3]));
    const i = findIn(table.map((r) => r[0] ?? null), scalarOf(a[0]), approx ? 'less' : 'exact');
    return i < 0 ? err('#N/A') : (table[i][col - 1] ?? null);
  },
  HLOOKUP: (a) => {
    const table = matrixOf(a[1]);
    const row = Math.trunc(num(a[2]));
    if (row < 1) err('#VALUE!');
    if (row > table.length) err('#REF!');
    const approx = a[3] === undefined || a[3] === null ? true : toBool(scalarOf(a[3]));
    const i = findIn(table[0] ?? [], scalarOf(a[0]), approx ? 'less' : 'exact');
    return i < 0 ? err('#N/A') : (table[row - 1][i] ?? null);
  },
  XLOOKUP: (a) => {
    const lookup = vector(matrixOf(a[1]));
    const ret = matrixOf(a[2]);
    const i = findIn(lookup, scalarOf(a[0]), 'exact');
    if (i < 0) return a[3] === undefined ? err('#N/A') : scalarOf(a[3]);
    const out = ret.length === 1 ? ret[0][i] : ret[i]?.[0];
    return out ?? null;
  },
  INDEX: (a) => {
    const m = matrixOf(a[0]);
    let r = Math.trunc(num(a[1], 1));
    let c = a[2] === undefined || a[2] === null ? 1 : Math.trunc(num(a[2]));
    // En rad: ett ensamt tal pekar ut kolumnen.
    if (m.length === 1 && (a[2] === undefined || a[2] === null)) {
      c = r;
      r = 1;
    }
    if (r < 1 || c < 1) err('#VALUE!');
    if (r > m.length || c > (m[0]?.length ?? 0)) err('#REF!');
    return m[r - 1][c - 1] ?? null;
  },
  MATCH: (a) => {
    const type = num(a[2], 1);
    const i = findIn(vector(matrixOf(a[1])), scalarOf(a[0]), type === 0 ? 'exact' : type > 0 ? 'less' : 'greater');
    return i < 0 ? err('#N/A') : i + 1;
  },
  ROWS: (a) => matrixOf(a[0] ?? null).length,
  COLUMNS: (a) => matrixOf(a[0] ?? null)[0]?.length ?? 0,

  // Text
  CONCATENATE: (a) => joinCapped(a.map((x) => toText(scalarOf(x)))),
  CONCAT: (a) => joinCapped(flat(a).map(toText)),
  TEXTJOIN: (a) => {
    const skipEmpty = toBool(scalarOf(a[1] ?? true));
    const parts = flat(a.slice(2)).map(toText);
    return joinCapped(skipEmpty ? parts.filter((p) => p !== '') : parts, text(a[0]));
  },
  LEFT: (a) => {
    const n = num(a[1], 1);
    return n < 0 ? err('#VALUE!') : text(a[0]).slice(0, Math.trunc(n));
  },
  RIGHT: (a) => {
    const n = Math.trunc(num(a[1], 1));
    if (n < 0) err('#VALUE!');
    const s = text(a[0]);
    return n === 0 ? '' : s.slice(-n);
  },
  MID: (a) => {
    const start = Math.trunc(num(a[1]));
    const len = Math.trunc(num(a[2]));
    return start < 1 || len < 0 ? err('#VALUE!') : text(a[0]).slice(start - 1, start - 1 + len);
  },
  LEN: (a) => text(a[0]).length,
  UPPER: (a) => text(a[0]).toUpperCase(),
  LOWER: (a) => text(a[0]).toLowerCase(),
  PROPER: (a) => text(a[0]).toLowerCase().replace(/(^|[^\p{L}])(\p{L})/gu, (_m, p: string, ch: string) => p + ch.toUpperCase()),
  TRIM: (a) => text(a[0]).replace(/ +/g, ' ').trim(),
  SUBSTITUTE: (a) => {
    const s = text(a[0]);
    const from = text(a[1]);
    const to = text(a[2]);
    if (!from) return s;
    if (a[3] === undefined || a[3] === null) return joinCapped(s.split(from), to);
    const nth = Math.trunc(num(a[3]));
    if (nth < 1) err('#VALUE!');
    let idx = -1;
    for (let i = 0; i < nth; i++) {
      idx = s.indexOf(from, idx + 1);
      if (idx < 0) return s;
    }
    return s.slice(0, idx) + to + s.slice(idx + from.length);
  },
  REPLACE: (a) => {
    const s = text(a[0]);
    const start = Math.trunc(num(a[1]));
    const len = Math.trunc(num(a[2]));
    return start < 1 || len < 0 ? err('#VALUE!') : s.slice(0, start - 1) + text(a[3]) + s.slice(start - 1 + len);
  },
  FIND: (a) => {
    const start = Math.trunc(num(a[2], 1));
    if (start < 1) err('#VALUE!');
    const i = text(a[1]).indexOf(text(a[0]), start - 1);
    return i < 0 ? err('#VALUE!') : i + 1;
  },
  SEARCH: (a) => {
    const start = Math.trunc(num(a[2], 1));
    if (start < 1) err('#VALUE!');
    const i = text(a[1]).toLowerCase().indexOf(text(a[0]).toLowerCase(), start - 1);
    return i < 0 ? err('#VALUE!') : i + 1;
  },
  TEXT: (a) => formatWithPattern(scalarOf(a[0] ?? null), text(a[1])),
  VALUE: (a) => toNumber(scalarOf(a[0] ?? null)),
  REPT: (a) => {
    const n = Math.trunc(num(a[1]));
    const s = text(a[0]);
    return n < 0 || s.length * n > MAX_TEXT ? err('#VALUE!') : s.repeat(n);
  },
  EXACT: (a) => text(a[0]) === text(a[1]),

  // Datum
  TODAY: (_a, ctx) => stockholmToday(ctx.now),
  NOW: (_a, ctx) => stockholmNow(ctx.now),
  DATE: (a) => {
    const y = Math.trunc(num(a[0]));
    const serial = dateSerial(y < 1900 ? y + 1900 : y, Math.trunc(num(a[1])), Math.trunc(num(a[2])));
    return Number.isFinite(serial) && serial >= 0 ? serial : err('#NUM!');
  },
  YEAR: (a) => ymd(num(a[0])).y,
  MONTH: (a) => ymd(num(a[0])).m,
  DAY: (a) => ymd(num(a[0])).d,
  WEEKDAY: (a) => {
    const sunday0 = ymd(num(a[0])).date.getUTCDay();
    const type = Math.trunc(num(a[1], 1));
    if (type === 1) return sunday0 + 1;
    if (type === 2) return ((sunday0 + 6) % 7) + 1;
    if (type === 3) return (sunday0 + 6) % 7;
    return err('#NUM!');
  },
  WEEKNUM: (a) => {
    const serial = num(a[0]);
    const type = Math.trunc(num(a[1], 1));
    if (type === 21) return isoWeek(serial);
    if (type !== 1 && type !== 2) err('#NUM!');
    const { y } = ymd(serial);
    const jan1 = dateSerial(y, 1, 1);
    const jan1Day = serialToDate(jan1).getUTCDay();
    const offset = type === 1 ? jan1Day : (jan1Day + 6) % 7;
    return Math.floor((Math.floor(serial) - jan1 + offset) / 7) + 1;
  },
  ISOWEEKNUM: (a) => isoWeek(num(a[0])),
  EDATE: (a) => addMonths(num(a[0]), num(a[1]), false),
  EOMONTH: (a) => addMonths(num(a[0]), num(a[1]), true),
  DAYS: (a) => Math.floor(num(a[0])) - Math.floor(num(a[1])),
  DATEDIF: (a) => {
    const s = Math.floor(num(a[0]));
    const e = Math.floor(num(a[1]));
    if (s > e) err('#NUM!');
    const unit = text(a[2]).toUpperCase();
    const A = ymd(s);
    const B = ymd(e);
    const months = (B.y - A.y) * 12 + (B.m - A.m) - (B.d < A.d ? 1 : 0);
    switch (unit) {
      case 'D':
        return e - s;
      case 'M':
        return months;
      case 'Y':
        return Math.floor(months / 12);
      case 'YM':
        return months % 12;
      case 'MD': {
        const anchor = addMonths(s, months, false);
        return e - anchor;
      }
      case 'YD': {
        const anchor = addMonths(s, Math.floor(months / 12) * 12, false);
        return e - anchor;
      }
      default:
        return err('#NUM!');
    }
  },
  NETWORKDAYS: (a) => {
    let s = Math.floor(num(a[0]));
    let e = Math.floor(num(a[1]));
    const sign = s <= e ? 1 : -1;
    if (sign < 0) [s, e] = [e, s];
    if (e - s > 366 * 200) err('#NUM!');
    const weekday = (d: number) => {
      const day = serialToDate(d).getUTCDay();
      return day !== 0 && day !== 6;
    };
    // Sluten form: hela veckor ger fem vardagar var, resten (högst sex dagar)
    // räknas dag för dag — ingen loop över hela intervallet (§ 70.6).
    const days = e - s + 1;
    let count = Math.floor(days / 7) * 5;
    for (let d = e - (days % 7) + 1; d <= e; d++) if (weekday(d)) count += 1;
    const holidays = new Set(a[2] === undefined || a[2] === null ? [] : numbers([matrixOf(a[2])]).map(Math.floor));
    for (const h of holidays) if (h >= s && h <= e && weekday(h)) count -= 1;
    return sign * count;
  },

  // Finans
  PMT: (a) => {
    const nper = num(a[1]);
    return nper === 0 ? err('#NUM!') : annuity(num(a[0]), nper, num(a[2]), num(a[3], 0), num(a[4], 0) ? 1 : 0);
  },
  FV: (a) => {
    const rate = num(a[0]);
    const nper = num(a[1]);
    const pmt = num(a[2]);
    const pv = num(a[3], 0);
    const type = num(a[4], 0) ? 1 : 0;
    if (rate === 0) return -(pv + pmt * nper);
    const g = (1 + rate) ** nper;
    return -(pv * g + (pmt * (1 + rate * type) * (g - 1)) / rate);
  },
  PV: (a) => {
    const rate = num(a[0]);
    const nper = num(a[1]);
    const pmt = num(a[2]);
    const fv = num(a[3], 0);
    const type = num(a[4], 0) ? 1 : 0;
    if (rate === 0) return -(fv + pmt * nper);
    const g = (1 + rate) ** nper;
    return -(fv + (pmt * (1 + rate * type) * (g - 1)) / rate) / g;
  },
  NPV: (a) => npv(num(a[0]), numbers(a.slice(1))),
  IRR: (a) => irr(numbers([matrixOf(a[0])]), num(a[1], 0.1)),
  NPER: (a) => {
    const rate = num(a[0]);
    const pmt = num(a[1]);
    const pv = num(a[2]);
    const fv = num(a[3], 0);
    const type = num(a[4], 0) ? 1 : 0;
    if (rate === 0) return pmt === 0 ? err('#NUM!') : -(pv + fv) / pmt;
    const k = pmt * (1 + rate * type);
    const ratio = (k - fv * rate) / (k + pv * rate);
    return ratio <= 0 ? err('#NUM!') : Math.log(ratio) / Math.log(1 + rate);
  }
};

/** Datumnummer → "2026-12-09" (för visning i tips och test). */
export function dateText(serial: number): string {
  return serialToIso(serial) ?? '';
}
