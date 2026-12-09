import { MAX_GRID_ROWS, MAX_SHEET_COLS, colIndex, colName } from './a1';
import { canonicalFunction, isKnownFunction, swedishFunctionName } from './function-names';

// Kalkylblad (§ 70): formler — tolkning, utskrift och omskrivning av
// cellreferenser. Ren modul, enhetstestad i formula.test.ts.
//
// En formel LAGRAS alltid i kanonisk form: engelska funktionsnamn, komma
// mellan argument och punkt som decimaltecken (det Excel-filen kräver).
// Användaren SER och får skriva svensk form (SUMMA, semikolon, decimalkomma)
// som i svensk Excel; `parseUserFormula` godtar båda.

export type FormulaLocale = 'en' | 'sv';

/** En ände av en referens. `r`/`c` = null betyder hela kolumnen respektive hela raden. */
export interface RefEnd {
  r: number | null;
  c: number | null;
  absR: boolean;
  absC: boolean;
}

export type FormulaNode =
  | { t: 'num'; v: number }
  | { t: 'str'; v: string }
  | { t: 'bool'; v: boolean }
  | { t: 'err'; v: string }
  | { t: 'empty' }
  | { t: 'name'; v: string }
  | { t: 'ref'; sheet?: string; a: RefEnd; b?: RefEnd }
  | { t: 'paren'; x: FormulaNode }
  | { t: 'un'; op: '-' | '+'; x: FormulaNode }
  | { t: 'pct'; x: FormulaNode }
  | { t: 'bin'; op: string; l: FormulaNode; r: FormulaNode }
  | { t: 'call'; name: string; known: boolean; args: FormulaNode[] };

export type ParseResult = { ok: true; ast: FormulaNode } | { ok: false; error: string };

export const MAX_FORMULA_LENGTH = 2000;
const MAX_DEPTH = 64;
const MAX_ARGS = 255;

export const ERROR_CODES = ['#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#N/A', '#NUM!', '#NULL!', '#CIRC!'] as const;

type Tok =
  | { k: 'num'; v: number }
  | { k: 'str'; v: string }
  | { k: 'err'; v: string }
  | { k: 'name'; v: string }
  | { k: 'sheet'; v: string }
  | { k: 'cell'; v: RefEnd }
  | { k: 'cols'; a: RefEnd; b: RefEnd }
  | { k: 'rows'; a: RefEnd; b: RefEnd }
  | { k: 'op'; v: string };

const NAME_START = /[A-Za-zÅÄÖåäö_]/;
const NAME_RE = /^[A-Za-zÅÄÖåäö_][A-Za-z0-9ÅÄÖåäö_.]*/;
const CELL_RE = /^(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})(?![A-Za-z0-9_.ÅÄÖåäö(!])/;
const COLS_RE = /^(\$?)([A-Za-z]{1,3}):(\$?)([A-Za-z]{1,3})(?![A-Za-z0-9_.ÅÄÖåäö($])/;
const ROWS_RE = /^(\$?)(\d{1,7}):(\$?)(\d{1,7})(?![\d.,])/;
// Ett bladnamn inom apostrofer. Tecknen [ ] \ / : * ? får aldrig stå i ett
// bladnamn (Excels regel, se cleanSheetName) — med dem vore referensen en länk
// till en ANNAN arbetsbok eller en nätverkssökväg ('[fil.xlsx]Blad'!A1,
// '\\server\[x.xlsx]S'!A1). En sådan formel går därför inte att tolka (§ 70.6).
const QUOTED_SHEET_RE = /^'((?:[^'\[\]\\/:*?]|''){1,62})'!/;

class FormulaError extends Error {}

function tokenize(src: string, locale: FormulaLocale): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  const numRe = locale === 'sv' ? /^(\d+(?:[.,]\d+)?|\.\d+)(?:[eE][+-]?\d+)?/ : /^(\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?/;
  while (i < src.length) {
    const ch = src[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\u00a0') {
      i += 1;
      continue;
    }
    const rest = src.slice(i);
    if (ch === '"') {
      let j = i + 1;
      let s = '';
      for (;;) {
        if (j >= src.length) throw new FormulaError('Textsträngen saknar avslutande citattecken.');
        if (src[j] === '"') {
          if (src[j + 1] === '"') {
            s += '"';
            j += 2;
            continue;
          }
          break;
        }
        s += src[j];
        j += 1;
      }
      out.push({ k: 'str', v: s });
      i = j + 1;
      continue;
    }
    if (ch === '#') {
      const code = ERROR_CODES.find((e) => rest.toUpperCase().startsWith(e));
      if (!code) throw new FormulaError('Okänt felvärde.');
      out.push({ k: 'err', v: code });
      i += code.length;
      continue;
    }
    if (ch === "'") {
      const m = QUOTED_SHEET_RE.exec(rest);
      if (!m) throw new FormulaError('Bladnamnet saknar avslutande apostrof och utropstecken.');
      out.push({ k: 'sheet', v: m[1].replace(/''/g, "'") });
      i += m[0].length;
      continue;
    }
    let m = CELL_RE.exec(rest);
    if (m) {
      const c = colIndex(m[2]);
      const r = Number(m[4]) - 1;
      out.push({ k: 'cell', v: { r, c, absR: m[3] === '$', absC: m[1] === '$' } });
      i += m[0].length;
      continue;
    }
    m = COLS_RE.exec(rest);
    if (m && !/^\s*\(/.test(rest.slice(m[0].length))) {
      out.push({
        k: 'cols',
        a: { r: null, c: colIndex(m[2]), absR: false, absC: m[1] === '$' },
        b: { r: null, c: colIndex(m[4]), absR: false, absC: m[3] === '$' }
      });
      i += m[0].length;
      continue;
    }
    m = ROWS_RE.exec(rest);
    if (m) {
      out.push({
        k: 'rows',
        a: { r: Number(m[2]) - 1, c: null, absR: m[1] === '$', absC: false },
        b: { r: Number(m[4]) - 1, c: null, absR: m[3] === '$', absC: false }
      });
      i += m[0].length;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      const n = numRe.exec(rest);
      if (n) {
        const v = Number(n[0].replace(',', '.'));
        if (!Number.isFinite(v)) throw new FormulaError('Ogiltigt tal.');
        out.push({ k: 'num', v });
        i += n[0].length;
        continue;
      }
    }
    if (NAME_START.test(ch)) {
      const n = NAME_RE.exec(rest);
      if (n) {
        const after = rest[n[0].length];
        if (after === '!') {
          out.push({ k: 'sheet', v: n[0] });
          i += n[0].length + 1;
        } else {
          out.push({ k: 'name', v: n[0] });
          i += n[0].length;
        }
        continue;
      }
    }
    const two = rest.slice(0, 2);
    if (two === '<>' || two === '<=' || two === '>=') {
      out.push({ k: 'op', v: two });
      i += 2;
      continue;
    }
    if ('+-*/^&=<>%(),;:'.includes(ch) || ch === '−') {
      out.push({ k: 'op', v: ch === '−' ? '-' : ch });
      i += 1;
      continue;
    }
    throw new FormulaError(`Oväntat tecken "${ch}".`);
  }
  return out;
}

const BINARY: Record<string, number> = {
  '=': 1,
  '<>': 1,
  '<': 1,
  '>': 1,
  '<=': 1,
  '>=': 1,
  '&': 2,
  '+': 3,
  '-': 3,
  '*': 4,
  '/': 4,
  '^': 5
};

class Parser {
  private pos = 0;
  private depth = 0;
  private readonly toks: Tok[];
  constructor(toks: Tok[]) {
    this.toks = toks;
  }

  private peek(): Tok | undefined {
    return this.toks[this.pos];
  }
  private isOp(v: string): boolean {
    const t = this.peek();
    return !!t && t.k === 'op' && t.v === v;
  }
  private isSep(): boolean {
    return this.isOp(',') || this.isOp(';');
  }

  parse(): FormulaNode {
    if (!this.toks.length) throw new FormulaError('Formeln är tom.');
    const node = this.expr(0);
    if (this.pos < this.toks.length) throw new FormulaError('Formeln har ett oväntat slut — kontrollera parenteser och avgränsare.');
    return node;
  }

  private expr(minBp: number): FormulaNode {
    if (++this.depth > MAX_DEPTH) throw new FormulaError('Formeln är för djupt nästlad.');
    let left = this.prefix();
    for (;;) {
      const t = this.peek();
      if (!t || t.k !== 'op') break;
      if (t.v === '%') {
        this.pos += 1;
        left = { t: 'pct', x: left };
        continue;
      }
      const bp = BINARY[t.v];
      if (!bp || bp <= minBp) break;
      this.pos += 1;
      const right = this.expr(bp);
      left = { t: 'bin', op: t.v, l: left, r: right };
    }
    this.depth -= 1;
    return left;
  }

  private prefix(): FormulaNode {
    const t = this.peek();
    if (!t) throw new FormulaError('Formeln är ofullständig.');
    if (t.k === 'op' && (t.v === '-' || t.v === '+')) {
      this.pos += 1;
      // Unärt minus binder hårdare än ^ (som i Excel: -2^2 = 4).
      return { t: 'un', op: t.v, x: this.expr(5) };
    }
    return this.primary();
  }

  private ref(sheet?: string): FormulaNode {
    const t = this.peek();
    if (!t) throw new FormulaError('En cellreferens saknas efter bladnamnet.');
    if (t.k === 'cols' || t.k === 'rows') {
      this.pos += 1;
      return { t: 'ref', ...(sheet ? { sheet } : {}), a: t.a, b: t.b };
    }
    if (t.k === 'cell') {
      this.pos += 1;
      if (this.isOp(':')) {
        const next = this.toks[this.pos + 1];
        if (next && next.k === 'cell') {
          this.pos += 2;
          return { t: 'ref', ...(sheet ? { sheet } : {}), a: t.v, b: next.v };
        }
        throw new FormulaError('Området är ofullständigt — skriv t.ex. A1:B5.');
      }
      return { t: 'ref', ...(sheet ? { sheet } : {}), a: t.v };
    }
    if (t.k === 'err' && t.v === '#REF!') {
      this.pos += 1;
      return { t: 'err', v: '#REF!' };
    }
    throw new FormulaError('En cellreferens saknas efter bladnamnet.');
  }

  private primary(): FormulaNode {
    const t = this.peek() as Tok;
    switch (t.k) {
      case 'num':
        this.pos += 1;
        return { t: 'num', v: t.v };
      case 'str':
        this.pos += 1;
        return { t: 'str', v: t.v };
      case 'err':
        this.pos += 1;
        return { t: 'err', v: t.v };
      case 'sheet':
        this.pos += 1;
        return this.ref(t.v);
      case 'cell':
      case 'cols':
      case 'rows':
        return this.ref();
      case 'name': {
        this.pos += 1;
        const upper = t.v.toUpperCase();
        if (this.isOp('(')) {
          this.pos += 1;
          const args: FormulaNode[] = [];
          if (this.isOp(')')) {
            this.pos += 1;
          } else {
            for (;;) {
              if (this.isSep() || this.isOp(')')) args.push({ t: 'empty' });
              else args.push(this.expr(0));
              if (args.length > MAX_ARGS) throw new FormulaError('För många argument.');
              if (this.isSep()) {
                this.pos += 1;
                if (this.isOp(')')) {
                  args.push({ t: 'empty' });
                  this.pos += 1;
                  break;
                }
                continue;
              }
              if (this.isOp(')')) {
                this.pos += 1;
                break;
              }
              throw new FormulaError(`Funktionen ${upper} saknar avslutande parentes.`);
            }
          }
          const canonical = canonicalFunction(upper);
          return { t: 'call', name: canonical ?? upper, known: !!canonical, args };
        }
        if (upper === 'TRUE' || upper === 'SANT') return { t: 'bool', v: true };
        if (upper === 'FALSE' || upper === 'FALSKT') return { t: 'bool', v: false };
        return { t: 'name', v: t.v };
      }
      case 'op':
        if (t.v === '(') {
          this.pos += 1;
          const x = this.expr(0);
          if (!this.isOp(')')) throw new FormulaError('En parentes är inte stängd.');
          this.pos += 1;
          return { t: 'paren', x };
        }
        throw new FormulaError(`Oväntat "${t.v}".`);
    }
  }
}

const parseCache = new Map<string, ParseResult>();
const PARSE_CACHE_MAX = 8000;

/**
 * Tolkar formeltexten EFTER likhetstecknet. `locale` 'sv' läser komma som
 * decimaltecken; semikolon är alltid argumentavgränsare.
 */
export function parseFormula(body: string, locale: FormulaLocale = 'en'): ParseResult {
  const key = `${locale}:${body}`;
  const hit = parseCache.get(key);
  if (hit) return hit;
  let res: ParseResult;
  if (body.length > MAX_FORMULA_LENGTH) {
    res = { ok: false, error: 'Formeln är för lång.' };
  } else {
    try {
      res = { ok: true, ast: new Parser(tokenize(body, locale)).parse() };
    } catch (e) {
      res = { ok: false, error: e instanceof FormulaError ? e.message : 'Formeln kunde inte tolkas.' };
    }
  }
  if (parseCache.size >= PARSE_CACHE_MAX) parseCache.clear();
  parseCache.set(key, res);
  return res;
}

function hasSemicolonOutsideStrings(body: string): boolean {
  let inStr = false;
  for (const ch of body) {
    if (ch === '"') inStr = !inStr;
    else if (ch === ';' && !inStr) return true;
  }
  return false;
}

/**
 * Tolkar det en människa skrev: svensk form (semikolon, decimalkomma) eller
 * engelsk. Innehåller formeln semikolon läses komma som decimaltecken; annars
 * provas engelsk form först och svensk om den inte går.
 */
export function parseUserFormula(body: string): ParseResult {
  if (hasSemicolonOutsideStrings(body)) return parseFormula(body, 'sv');
  const en = parseFormula(body, 'en');
  if (en.ok) return en;
  const sv = parseFormula(body, 'sv');
  return sv.ok ? sv : en;
}

/** Är texten en formel (börjar med = och har något efter)? */
export function isFormula(v: unknown): v is string {
  return typeof v === 'string' && v.length > 1 && v.charCodeAt(0) === 61;
}

// ── Utskrift ──────────────────────────────────────────────────────────────

function sheetPrefix(name: string): string {
  return /^[A-Za-zÅÄÖåäö_][A-Za-z0-9ÅÄÖåäö_.]*$/.test(name) && !/^[A-Za-z]{1,3}\d+$/.test(name)
    ? `${name}!`
    : `'${name.replace(/'/g, "''")}'!`;
}

function endText(e: RefEnd): string {
  const col = e.c === null ? '' : `${e.absC ? '$' : ''}${colName(e.c)}`;
  const row = e.r === null ? '' : `${e.absR ? '$' : ''}${e.r + 1}`;
  return col + row;
}

export function refText(node: Extract<FormulaNode, { t: 'ref' }>): string {
  const prefix = node.sheet ? sheetPrefix(node.sheet) : '';
  return prefix + endText(node.a) + (node.b ? `:${endText(node.b)}` : '');
}

function numText(v: number, locale: FormulaLocale): string {
  const s = String(v);
  return locale === 'sv' ? s.replace('.', ',') : s;
}

const SV_ERRORS: Record<string, string> = {
  '#DIV/0!': '#DIVISION/0!',
  '#VALUE!': '#VÄRDEFEL!',
  '#REF!': '#REFERENS!',
  '#NAME?': '#NAMN?',
  '#N/A': '#SAKNAS!',
  '#NUM!': '#OGILTIGT!',
  '#NULL!': '#SKÄRNING!',
  '#CIRC!': '#CIRKEL!'
};

/** Felvärdet som det visas för användaren (svensk Excel). */
export function errorLabel(code: string): string {
  return SV_ERRORS[code] ?? code;
}

/** Skriver ut ett uttryck. 'en' = kanonisk form (den som lagras); 'sv' = som användaren ser den. */
export function formatFormula(node: FormulaNode, locale: FormulaLocale = 'en', fnName?: (en: string) => string): string {
  const sep = locale === 'sv' ? ';' : ',';
  const go = (n: FormulaNode): string => {
    switch (n.t) {
      case 'num':
        return numText(n.v, locale);
      case 'str':
        return `"${n.v.replace(/"/g, '""')}"`;
      case 'bool':
        return locale === 'sv' ? (n.v ? 'SANT' : 'FALSKT') : n.v ? 'TRUE' : 'FALSE';
      case 'err':
        return n.v;
      case 'empty':
        return '';
      case 'name':
        return n.v;
      case 'ref':
        return refText(n);
      case 'paren':
        return `(${go(n.x)})`;
      case 'un':
        return `${n.op}${go(n.x)}`;
      case 'pct':
        return `${go(n.x)}%`;
      case 'bin':
        return `${go(n.l)}${n.op}${go(n.r)}`;
      case 'call':
        return `${fnName ? fnName(n.name) : locale === 'sv' ? swedishFunctionName(n.name) : n.name}(${n.args.map(go).join(sep)})`;
    }
  };
  return go(node);
}

/**
 * Gör om det användaren skrev till den form som lagras. En formel som inte går
 * att tolka lagras som den skrevs (och visas som ett fel i cellen).
 */
export function canonicalizeFormula(text: string): string {
  if (!isFormula(text)) return text;
  const parsed = parseUserFormula(text.slice(1));
  return parsed.ok ? `=${formatFormula(parsed.ast, 'en')}` : text;
}

/** Formeln som användaren ser den i formelfältet (svenska namn, semikolon, decimalkomma). */
export function localizeFormula(text: string): string {
  if (!isFormula(text)) return text;
  const parsed = parseFormula(text.slice(1), 'en');
  return parsed.ok ? `=${formatFormula(parsed.ast, 'sv')}` : text;
}

// ── Genomgång och omskrivning ─────────────────────────────────────────────

export function walkFormula(node: FormulaNode, visit: (n: FormulaNode) => void): void {
  visit(node);
  switch (node.t) {
    case 'paren':
    case 'un':
    case 'pct':
      walkFormula(node.x, visit);
      break;
    case 'bin':
      walkFormula(node.l, visit);
      walkFormula(node.r, visit);
      break;
    case 'call':
      node.args.forEach((a) => walkFormula(a, visit));
      break;
    default:
  }
}

type RefNode = Extract<FormulaNode, { t: 'ref' }>;

function mapRefs(node: FormulaNode, fn: (ref: RefNode) => FormulaNode): FormulaNode {
  switch (node.t) {
    case 'ref':
      return fn(node);
    case 'paren':
      return { ...node, x: mapRefs(node.x, fn) };
    case 'un':
      return { ...node, x: mapRefs(node.x, fn) };
    case 'pct':
      return { ...node, x: mapRefs(node.x, fn) };
    case 'bin':
      return { ...node, l: mapRefs(node.l, fn), r: mapRefs(node.r, fn) };
    case 'call':
      return { ...node, args: node.args.map((a) => mapRefs(a, fn)) };
    default:
      return node;
  }
}

function rewrite(text: string, fn: (ref: RefNode) => FormulaNode): string {
  if (!isFormula(text)) return text;
  const parsed = parseFormula(text.slice(1), 'en');
  if (!parsed.ok) return text;
  return `=${formatFormula(mapRefs(parsed.ast, fn), 'en')}`;
}

const REF_ERROR: FormulaNode = { t: 'err', v: '#REF!' };

/**
 * Flyttar formelns RELATIVA referenser (kopiera, fyll): `$`-låsta delar står
 * kvar. En referens som hamnar utanför bladet blir #REF!.
 */
export function shiftFormula(text: string, dr: number, dc: number): string {
  if (!dr && !dc) return text;
  return rewrite(text, (ref) => {
    const move = (e: RefEnd): RefEnd | null => {
      const r = e.r === null || e.absR ? e.r : e.r + dr;
      const c = e.c === null || e.absC ? e.c : e.c + dc;
      if (r !== null && (r < 0 || r >= MAX_GRID_ROWS)) return null;
      if (c !== null && (c < 0 || c >= MAX_SHEET_COLS)) return null;
      return { ...e, r, c };
    };
    const a = move(ref.a);
    const b = ref.b ? move(ref.b) : undefined;
    if (!a || b === null) return REF_ERROR;
    return { ...ref, a, ...(b ? { b } : {}) };
  });
}

export interface StructuralChange {
  axis: 'row' | 'col';
  /** Första raden/kolumnen som berörs (0-baserad). */
  at: number;
  /** Positivt = infoga så många före `at`; negativt = ta bort så många från `at`. */
  count: number;
  /** Gäller referensen bladet som ändras? Får bladnamnet i referensen (undefined = formelns eget blad). */
  targets: (sheet: string | undefined) => boolean;
  /**
   * Formelns egen cell (efter ändringen räknat i gamla koordinater). Med den
   * växer ett område som slutar precis ovanför/till vänster om infogningen
   * när formeln själv ligger efter — så att en summarad följer med nya rader.
   */
  host?: { r: number; c: number };
}

/** Skriver om referenser när rader eller kolumner infogas eller tas bort. */
export function adjustFormula(text: string, change: StructuralChange): string {
  const { axis, at, count } = change;
  if (!count) return text;
  const get = (e: RefEnd) => (axis === 'row' ? e.r : e.c);
  const set = (e: RefEnd, v: number): RefEnd => (axis === 'row' ? { ...e, r: v } : { ...e, c: v });
  return rewrite(text, (ref) => {
    if (!change.targets(ref.sheet)) return ref;
    const a0 = get(ref.a);
    if (a0 === null) return ref; // hela kolumner/rader längs den andra axeln berörs inte
    const b0 = ref.b ? (get(ref.b) as number) : a0;
    const lo = Math.min(a0, b0);
    const hi = Math.max(a0, b0);
    let nlo = lo;
    let nhi = hi;
    if (count > 0) {
      if (lo >= at) nlo += count;
      if (hi >= at) nhi += count;
      else if (ref.b && hi === at - 1 && change.host) {
        const hostAt = axis === 'row' ? change.host.r : change.host.c;
        if (hostAt >= at && !ref.sheet) nhi += count;
      }
    } else {
      const n = -count;
      const end = at + n; // första som blir kvar efter de borttagna
      if (lo >= at && hi < end) return REF_ERROR;
      nlo = lo >= end ? lo - n : lo >= at ? at : lo;
      nhi = hi >= end ? hi - n : hi >= at ? at - 1 : hi;
    }
    const limit = axis === 'row' ? MAX_GRID_ROWS : MAX_SHEET_COLS;
    if (nlo < 0 || nhi >= limit || nlo > nhi) return REF_ERROR;
    if (!ref.b) return { ...ref, a: set(ref.a, nlo) };
    const aIsLo = a0 <= b0;
    return { ...ref, a: set(ref.a, aIsLo ? nlo : nhi), b: set(ref.b, aIsLo ? nhi : nlo) };
  });
}

/** Byter bladnamn i formelns referenser (skiftlägesokänsligt). */
export function renameSheetInFormula(text: string, from: string, to: string): string {
  const key = from.toLowerCase();
  return rewrite(text, (ref) => (ref.sheet && ref.sheet.toLowerCase() === key ? { ...ref, sheet: to } : ref));
}

/** Referenser till ett borttaget blad blir #REF!. */
export function dropSheetInFormula(text: string, name: string): string {
  const key = name.toLowerCase();
  return rewrite(text, (ref) => (ref.sheet && ref.sheet.toLowerCase() === key ? REF_ERROR : ref));
}

/** Alla referenser i en formel (för markering av det formeln pekar på). */
export function formulaRefs(text: string): RefNode[] {
  if (!isFormula(text)) return [];
  const parsed = parseUserFormula(text.slice(1));
  if (!parsed.ok) return [];
  const out: RefNode[] = [];
  walkFormula(parsed.ast, (n) => {
    if (n.t === 'ref') out.push(n);
  });
  return out;
}

/**
 * Får formeln skrivas som FORMEL till Excel-filen? Bara om den går att tolka,
 * varje funktion finns i katalogen och varje bladreferens pekar på ett blad i
 * arbetsboken (`sheetNames`) (§ 70.6) — annars blir den text.
 */
export function isSafeFormula(text: string, sheetNames?: readonly string[]): boolean {
  if (!isFormula(text)) return false;
  const parsed = parseFormula(text.slice(1), 'en');
  if (!parsed.ok) return false;
  const known = sheetNames ? new Set(sheetNames.map((n) => n.toLowerCase())) : null;
  let safe = true;
  walkFormula(parsed.ast, (n) => {
    if (n.t === 'call' && !(n.known && isKnownFunction(n.name))) safe = false;
    if (n.t === 'name') safe = false;
    if (n.t === 'err' && n.v === '#CIRC!') safe = false;
    // En referens får bara peka på ett blad som finns i arbetsboken — aldrig
    // på en annan fil. Utan bladlista godtas bara referenser inom bladet.
    if (n.t === 'ref' && n.sheet !== undefined) {
      if (/[[\]\\/:*?]/.test(n.sheet) || !known || !known.has(n.sheet.toLowerCase())) safe = false;
    }
  });
  return safe;
}

// Funktioner som kom efter Excel 2007 lagras i filen med prefixet "_xlfn." —
// utan det visar Excel #NAMN? tills cellen skrivs om för hand.
const XLFN = new Set(['IFS', 'IFNA', 'SWITCH', 'XOR', 'XLOOKUP', 'CONCAT', 'TEXTJOIN', 'MAXIFS', 'MINIFS', 'ISOWEEKNUM', 'DAYS']);

/**
 * Formeln som den skrivs i Excel-filen (utan likhetstecken). null = formeln
 * får inte skrivas som formel (se `isSafeFormula`) och blir text i filen.
 */
export function excelFileFormula(text: string, sheetNames?: readonly string[]): string | null {
  if (!isSafeFormula(text, sheetNames)) return null;
  const parsed = parseFormula(text.slice(1), 'en');
  if (!parsed.ok) return null;
  return formatFormula(parsed.ast, 'en', (name) => (XLFN.has(name) ? `_xlfn.${name}` : name));
}
