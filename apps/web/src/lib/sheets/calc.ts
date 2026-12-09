import type { CellStyle, SheetSpec } from '../documents/types';
import { cellKey, type CellRange } from './a1';
import { errorLabel, isFormula, parseFormula, type FormulaNode, type RefEnd } from './formula';
import { CalcError, FUNCTIONS, compareScalars, isMatrix, toBool, toNumber, toText, type Arg, type Matrix } from './functions';
import {
  expandFormats,
  formatScalar,
  gridColCount,
  gridRowCount,
  hasHeader,
  isCellError,
  isoDateToSerial,
  rawAt,
  resolveFormat,
  resolveStyle,
  sheetBounds,
  type ResolvedFormat,
  type Scalar,
  type StyleMap
} from './model';

// Kalkylblad (§ 70): beräkningen — räknar formlerna i en arbetsbok. Ren modul
// (ingen IO), samma kod i webbläsaren (rutnätet) och på servern (Excel-filens
// sparade resultat, chattens läsning). Enhetstestad i calc.test.ts.
//
// En `SheetCalc` gäller EN version av bladen: skapa en ny när något ändras.

const KEY_COLS = 128;
const MAX_TEXT = 32767;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
/** Funktioner vars resultat är ett datum (cellen visas som datum om den saknar eget format). */
const DATE_FUNCTIONS = new Set(['TODAY', 'DATE', 'EDATE', 'EOMONTH']);

export type CellKind = 'empty' | 'number' | 'text' | 'bool' | 'error';

export interface RangeStats {
  /** Antal celler med innehåll. */
  count: number;
  /** Antal celler med tal. */
  numbers: number;
  sum: number;
  min: number;
  max: number;
}

export interface FormulaIssue {
  sheet: string;
  cell: string;
  error: string;
}

interface At {
  si: number;
  r: number;
  c: number;
}

/** Högst så här många celler läses via områden under en uträkning av arbetsboken. */
export const MAX_CALC_CELL_READS = 30_000_000;
/** Högst så här många tecken text får formlerna i en arbetsbok ge sammanlagt. */
export const MAX_CALC_TEXT_CHARS = 16_000_000;

export class SheetCalc {
  readonly sheets: SheetSpec[];
  private readonly names = new Map<string, number>();
  private readonly memo: Array<Map<number, Scalar>>;
  private readonly busy: Array<Set<number>>;
  private readonly styleMaps: Array<StyleMap | null>;
  private readonly now: Date;
  private warmed = false;
  private work = 0;
  private textWork = 0;

  constructor(sheets: SheetSpec[], opts: { now?: Date } = {}) {
    this.sheets = sheets;
    this.now = opts.now ?? new Date();
    this.memo = sheets.map(() => new Map());
    this.busy = sheets.map(() => new Set());
    this.styleMaps = sheets.map(() => null);
    sheets.forEach((s, i) => this.names.set(s.name.toLowerCase(), i));
  }

  /** Bladets cellformat som karta (byggs första gången den behövs). */
  styles(si: number): StyleMap {
    let map = this.styleMaps[si];
    if (!map) {
      const sheet = this.sheets[si];
      map = sheet ? expandFormats(sheet.formats, sheetBounds(sheet)) : new Map();
      this.styleMaps[si] = map;
    }
    return map;
  }

  style(si: number, r: number, c: number): CellStyle | undefined {
    const sheet = this.sheets[si];
    return sheet ? resolveStyle(sheet, this.styles(si), r, c) : undefined;
  }

  /** Cellens talformat. En formel som ger ett datum visas som datum om cellen saknar eget format. */
  format(si: number, r: number, c: number): ResolvedFormat {
    const sheet = this.sheets[si];
    if (!sheet) return { format: 'general' };
    const fmt = resolveFormat(sheet, this.style(si, r, c), r, c);
    if (fmt.format !== 'general' || fmt.decimals !== undefined) return fmt;
    const raw = rawAt(sheet, r, c);
    if (isFormula(raw) && this.yieldsDate(si, r, c, 0)) return { format: 'date' };
    return fmt;
  }

  private isDateCell(si: number, r: number, c: number, depth: number): boolean {
    const sheet = this.sheets[si];
    if (!sheet || (r === 0 && hasHeader(sheet))) return false;
    const raw = rawAt(sheet, r, c);
    const fmt = resolveFormat(sheet, this.style(si, r, c), r, c).format;
    if (fmt === 'date') return true;
    if (fmt !== 'general') return false;
    if (typeof raw === 'string' && ISO_DATE.test(raw)) return isoDateToSerial(raw) !== null;
    return isFormula(raw) && this.yieldsDate(si, r, c, depth + 1);
  }

  private yieldsDate(si: number, r: number, c: number, depth: number): boolean {
    if (depth > 8) return false;
    const raw = rawAt(this.sheets[si], r, c);
    if (!isFormula(raw)) return false;
    const parsed = parseFormula(raw.slice(1), 'en');
    if (!parsed.ok) return false;
    const go = (n: FormulaNode): boolean => {
      switch (n.t) {
        case 'paren':
          return go(n.x);
        case 'call':
          if (DATE_FUNCTIONS.has(n.name)) return true;
          if (n.name === 'IF') return n.args.slice(1).some(go);
          if (n.name === 'MIN' || n.name === 'MAX') return n.args.length > 0 && n.args.every(go);
          return false;
        case 'bin':
          // datum ± tal är ett datum; datum − datum är ett antal dagar.
          if (n.op === '+') return go(n.l) !== go(n.r);
          if (n.op === '-') return go(n.l) && !go(n.r);
          return false;
        case 'ref': {
          if (n.a.r === null || n.a.c === null) return false;
          const target = n.sheet ? this.names.get(n.sheet.toLowerCase()) : si;
          if (target === undefined) return false;
          if (!n.b) return this.isDateCell(target, n.a.r, n.a.c, depth);
          // Ett område räknas som datum om dess första cell är det (MIN/MAX över en datumkolumn).
          return this.isDateCell(target, Math.min(n.a.r, n.b.r ?? n.a.r), Math.min(n.a.c, n.b.c ?? n.a.c), depth);
        }
        default:
          return false;
      }
    };
    return go(parsed.ast);
  }

  /** Räknar alla formler uppifrån och ned en gång, så långa kedjor inte räknas rekursivt. */
  private warm(): void {
    if (this.warmed) return;
    this.warmed = true;
    this.sheets.forEach((sheet, si) => {
      const rows = gridRowCount(sheet);
      for (let r = 0; r < rows; r++) {
        const row = r === 0 ? null : sheet.rows[r - 1];
        const cols = r === 0 ? sheet.columns.length : (row as unknown[]).length;
        for (let c = 0; c < cols; c++) {
          const raw = r === 0 ? sheet.columns[c].label : (row as Array<string | number>)[c];
          if (isFormula(raw)) this.formulaValue(si, r, c, raw);
        }
      }
    });
  }

  /** Cellens beräknade värde. */
  value(si: number, r: number, c: number): Scalar {
    const sheet = this.sheets[si];
    if (!sheet) return { err: '#REF!' };
    const raw = rawAt(sheet, r, c);
    if (typeof raw === 'number') return raw;
    if (raw === '') return null;
    if (isFormula(raw)) {
      this.warm();
      return this.formulaValue(si, r, c, raw);
    }
    // Ett datum skrivet som text räknas som datum (som när Excel känner igen det).
    if (ISO_DATE.test(raw) && !(r === 0 && hasHeader(sheet))) {
      const serial = isoDateToSerial(raw);
      if (serial !== null && resolveFormat(sheet, this.style(si, r, c), r, c).format !== 'text') return serial;
    }
    return raw;
  }

  /** Cellens text som den visas. */
  display(si: number, r: number, c: number): string {
    const sheet = this.sheets[si];
    if (!sheet) return '';
    const raw = rawAt(sheet, r, c);
    if (raw === '') return '';
    if (typeof raw === 'string' && !isFormula(raw)) return raw;
    return formatScalar(this.value(si, r, c), this.format(si, r, c));
  }

  kind(si: number, r: number, c: number): CellKind {
    const v = this.value(si, r, c);
    if (v === null) return 'empty';
    if (typeof v === 'number') return 'number';
    if (typeof v === 'boolean') return 'bool';
    if (typeof v === 'string') return 'text';
    return 'error';
  }

  /** Summa, antal, min och max för ett område (statusraden). */
  stats(si: number, range: CellRange, cap = 60_000): RangeStats {
    const out: RangeStats = { count: 0, numbers: 0, sum: 0, min: Infinity, max: -Infinity };
    const sheet = this.sheets[si];
    if (!sheet) return out;
    const r2 = Math.min(range.r2, gridRowCount(sheet) - 1);
    const c2 = Math.min(range.c2, gridColCount(sheet) - 1);
    let seen = 0;
    for (let r = range.r1; r <= r2; r++) {
      for (let c = range.c1; c <= c2; c++) {
        if (++seen > cap) return out;
        const raw = rawAt(sheet, r, c);
        if (raw === '') continue;
        out.count += 1;
        // Datum skrivna som text är inga tal att summera.
        const v = typeof raw === 'string' && !isFormula(raw) ? raw : this.value(si, r, c);
        if (typeof v === 'number') {
          out.numbers += 1;
          out.sum += v;
          if (v < out.min) out.min = v;
          if (v > out.max) out.max = v;
        }
      }
    }
    return out;
  }

  /** Formler som ger fel — underlag till chatten och för kontroll före nedladdning. */
  issues(limit = 20): FormulaIssue[] {
    this.warm();
    const out: FormulaIssue[] = [];
    for (let si = 0; si < this.sheets.length && out.length < limit; si++) {
      const keys = Array.from(this.memo[si].keys()).sort((a, b) => a - b);
      for (const k of keys) {
        const v = this.memo[si].get(k);
        if (!isCellError(v)) continue;
        out.push({ sheet: this.sheets[si].name, cell: cellKey(Math.floor(k / KEY_COLS), k % KEY_COLS), error: errorLabel(v.err) });
        if (out.length >= limit) break;
      }
    }
    return out;
  }

  // ── Beräkningen ─────────────────────────────────────────────────────────

  private formulaValue(si: number, r: number, c: number, raw: string): Scalar {
    const key = r * KEY_COLS + c;
    const memo = this.memo[si];
    const hit = memo.get(key);
    if (hit !== undefined) return hit;
    if (this.busy[si].has(key)) return { err: '#CIRC!' };
    const parsed = parseFormula(raw.slice(1), 'en');
    let out: Scalar;
    if (!parsed.ok) {
      out = { err: '#NAME?' };
    } else {
      this.busy[si].add(key);
      try {
        out = this.settle(this.eval(parsed.ast, { si, r, c }));
      } catch (e) {
        if (e instanceof CalcError) out = { err: e.code };
        else if (e instanceof RangeError) out = { err: '#CIRC!' };
        else out = { err: '#VALUE!' };
      }
      this.busy[si].delete(key);
    }
    // Textbudget: tusentals formler som var för sig ger en lång text får inte
    // fylla minnet (§ 70.6).
    if (typeof out === 'string') {
      this.textWork += out.length;
      if (this.textWork > MAX_CALC_TEXT_CHARS) out = { err: '#VALUE!' };
    }
    memo.set(key, out);
    return out;
  }

  /** Ett resultat som hamnar i en cell: ett område ger sin första cell. */
  private settle(v: Arg): Scalar {
    const s = isMatrix(v) ? (v[0]?.[0] ?? null) : v;
    if (typeof s === 'number' && !Number.isFinite(s)) return { err: '#NUM!' };
    if (typeof s === 'string' && s.length > MAX_TEXT) return { err: '#VALUE!' };
    return s;
  }

  private sheetIndex(name: string | undefined, at: At): number {
    if (!name) return at.si;
    const i = this.names.get(name.toLowerCase());
    if (i === undefined) throw new CalcError('#REF!');
    return i;
  }

  private rangeOf(a: RefEnd, b: RefEnd | undefined, si: number): CellRange {
    const sheet = this.sheets[si];
    const rows = gridRowCount(sheet);
    const cols = Math.max(1, gridColCount(sheet));
    const e = b ?? a;
    const r1 = a.r === null ? 0 : Math.min(a.r, e.r ?? a.r);
    const c1 = a.c === null ? 0 : Math.min(a.c, e.c ?? a.c);
    const r2 = a.r === null || e.r === null ? rows - 1 : Math.max(a.r, e.r);
    const c2 = a.c === null || e.c === null ? cols - 1 : Math.max(a.c, e.c);
    // Klipp till bladets använda yta — men behåll minst en cell.
    return { r1, c1, r2: Math.max(r1, Math.min(r2, rows - 1)), c2: Math.max(c1, Math.min(c2, cols - 1)) };
  }

  private matrix(si: number, range: CellRange): Matrix {
    // Arbetsbudget (robusthet, § 70.6): ett blad där tusentals formler var för
    // sig läser tusentals celler får inte låsa servern eller webbläsaren.
    this.work += (range.r2 - range.r1 + 1) * (range.c2 - range.c1 + 1);
    if (this.work > MAX_CALC_CELL_READS) throw new CalcError('#NUM!');
    const out: Matrix = [];
    for (let r = range.r1; r <= range.r2; r++) {
      const row: Scalar[] = [];
      for (let c = range.c1; c <= range.c2; c++) row.push(this.value(si, r, c));
      out.push(row);
    }
    return out;
  }

  private eval(n: FormulaNode, at: At): Arg {
    switch (n.t) {
      case 'num':
      case 'str':
      case 'bool':
        return n.v;
      case 'err':
        throw new CalcError(n.v);
      case 'empty':
        return null;
      case 'name':
        throw new CalcError('#NAME?');
      case 'paren':
        return this.eval(n.x, at);
      case 'ref': {
        const si = this.sheetIndex(n.sheet, at);
        if (!n.b && n.a.r !== null && n.a.c !== null) return this.value(si, n.a.r, n.a.c);
        return this.matrix(si, this.rangeOf(n.a, n.b, si));
      }
      case 'un': {
        const x = this.eval(n.x, at);
        return map1(x, (v) => (n.op === '-' ? -toNumber(v) : toNumber(v)));
      }
      case 'pct':
        return map1(this.eval(n.x, at), (v) => toNumber(v) / 100);
      case 'bin':
        return map2(this.eval(n.l, at), this.eval(n.r, at), (a, b) => binary(n.op, a, b));
      case 'call':
        return this.call(n, at);
    }
  }

  private arg(n: FormulaNode, at: At): Arg {
    try {
      return this.eval(n, at);
    } catch (e) {
      if (e instanceof CalcError) return { err: e.code };
      throw e;
    }
  }

  private scalar(n: FormulaNode, at: At): Scalar {
    const v = this.eval(n, at);
    return isMatrix(v) ? (v[0]?.[0] ?? null) : v;
  }

  private call(n: Extract<FormulaNode, { t: 'call' }>, at: At): Arg {
    const a = n.args;
    switch (n.name) {
      case 'IF': {
        if (a.length < 2) throw new CalcError('#VALUE!');
        const cond = toBool(this.scalar(a[0], at));
        if (cond) return this.eval(a[1], at);
        return a[2] === undefined ? false : this.eval(a[2], at);
      }
      case 'IFERROR':
      case 'IFNA': {
        const onlyNa = n.name === 'IFNA';
        let v: Arg;
        try {
          v = this.eval(a[0] ?? { t: 'empty' }, at);
        } catch (e) {
          if (!(e instanceof CalcError) || (onlyNa && e.code !== '#N/A')) throw e;
          return this.eval(a[1] ?? { t: 'empty' }, at);
        }
        const s = isMatrix(v) ? (v[0]?.[0] ?? null) : v;
        if (isCellError(s) && (!onlyNa || s.err === '#N/A')) return this.eval(a[1] ?? { t: 'empty' }, at);
        return v;
      }
      case 'IFS': {
        for (let i = 0; i + 1 < a.length; i += 2) {
          if (toBool(this.scalar(a[i], at))) return this.eval(a[i + 1], at);
        }
        throw new CalcError('#N/A');
      }
      case 'CHOOSE': {
        const i = Math.trunc(toNumber(this.scalar(a[0] ?? { t: 'empty' }, at)));
        if (i < 1 || i >= a.length) throw new CalcError('#VALUE!');
        return this.eval(a[i], at);
      }
      case 'SWITCH': {
        const subject = this.scalar(a[0] ?? { t: 'empty' }, at);
        let i = 1;
        for (; i + 1 < a.length; i += 2) {
          const candidate = this.scalar(a[i], at);
          if (!isCellError(candidate) && !isCellError(subject) && compareScalars(subject, candidate) === 0) return this.eval(a[i + 1], at);
        }
        if (i < a.length) return this.eval(a[i], at);
        throw new CalcError('#N/A');
      }
      case 'ROW':
      case 'COLUMN': {
        const arg = a[0];
        if (!arg || arg.t === 'empty') return n.name === 'ROW' ? at.r + 1 : at.c + 1;
        if (arg.t !== 'ref') throw new CalcError('#VALUE!');
        return n.name === 'ROW' ? (arg.a.r ?? 0) + 1 : (arg.a.c ?? 0) + 1;
      }
      default: {
        const fn = n.known ? FUNCTIONS[n.name] : undefined;
        if (!fn) throw new CalcError('#NAME?');
        // Ett fel i ett argument skickas vidare som VÄRDE, så att ÄRFEL och
        // liknande kan pröva det; funktioner som räknar på det sprider felet.
        return fn(
          a.map((x) => this.arg(x, at)),
          { now: this.now }
        );
      }
    }
  }
}

function map1(x: Arg, fn: (v: Scalar) => Scalar): Arg {
  if (!isMatrix(x)) return fn(x);
  return x.map((row) => row.map((v) => safe(() => fn(v))));
}

function map2(a: Arg, b: Arg, fn: (x: Scalar, y: Scalar) => Scalar): Arg {
  if (!isMatrix(a) && !isMatrix(b)) return fn(a, b);
  const A = isMatrix(a) ? a : null;
  const B = isMatrix(b) ? b : null;
  const rows = Math.max(A?.length ?? 1, B?.length ?? 1);
  const cols = Math.max(A?.[0]?.length ?? 1, B?.[0]?.length ?? 1);
  const at = (m: Matrix | null, s: Arg, r: number, c: number): Scalar => {
    if (!m) return s as Scalar;
    const row = m.length === 1 ? m[0] : m[r];
    if (!row) return { err: '#N/A' };
    const v = row.length === 1 ? row[0] : row[c];
    return v === undefined ? { err: '#N/A' } : v;
  };
  const out: Matrix = [];
  for (let r = 0; r < rows; r++) {
    const row: Scalar[] = [];
    for (let c = 0; c < cols; c++) row.push(safe(() => fn(at(A, a, r, c), at(B, b, r, c))));
    out.push(row);
  }
  return out;
}

/** I en matris blir ett fel ett felvärde i just den cellen i stället för att fälla hela uttrycket. */
function safe(fn: () => Scalar): Scalar {
  try {
    return fn();
  } catch (e) {
    if (e instanceof CalcError) return { err: e.code };
    throw e;
  }
}

function binary(op: string, a: Scalar, b: Scalar): Scalar {
  switch (op) {
    case '+':
      return toNumber(a) + toNumber(b);
    case '-':
      return toNumber(a) - toNumber(b);
    case '*':
      return toNumber(a) * toNumber(b);
    case '/': {
      const d = toNumber(b);
      const x = toNumber(a);
      if (d === 0) throw new CalcError('#DIV/0!');
      return x / d;
    }
    case '^': {
      const v = toNumber(a) ** toNumber(b);
      if (!Number.isFinite(v)) throw new CalcError('#NUM!');
      return v;
    }
    case '&': {
      const left = toText(a);
      const right = toText(b);
      if (left.length + right.length > MAX_TEXT) throw new CalcError('#VALUE!');
      return left + right;
    }
    case '=':
      return compareScalars(a, b) === 0;
    case '<>':
      return compareScalars(a, b) !== 0;
    case '<':
      return compareScalars(a, b) < 0;
    case '>':
      return compareScalars(a, b) > 0;
    case '<=':
      return compareScalars(a, b) <= 0;
    default:
      return compareScalars(a, b) >= 0;
  }
}
