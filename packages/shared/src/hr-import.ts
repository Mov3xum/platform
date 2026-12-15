/**
 * Personal (CLAUDE.md § 72) — import av personalregistret från Excel/CSV.
 *
 * REN modul: rubrikmappning och tolkning av rader. Importen skapar inga
 * konton — en rad matchas på e-post mot en användare som redan finns.
 * Varningar bär radnummer, aldrig e-post eller namn.
 */
import { isDateKey } from './hr-calendar';
import { EMPLOYMENT_TYPES, EMPLOYMENT_TYPE_LABELS, type EmploymentType } from './hr';

export const HR_IMPORT_MAX_ROWS = 500;

export type HrImportKey =
  | 'email'
  | 'employmentType'
  | 'startDate'
  | 'endDate'
  | 'employmentPct'
  | 'managerEmail'
  | 'vacationDays'
  | 'savedDays';

export const HR_IMPORT_COLUMNS: ReadonlyArray<{ key: HrImportKey; label: string; aliases: string[]; hint: string }> = [
  { key: 'email', label: 'E-post', aliases: ['epost', 'e-post', 'email', 'mail', 'e-postadress', 'mejl'], hint: 'Personens inloggning i plattformen' },
  { key: 'employmentType', label: 'Anställningsform', aliases: ['anstallningsform', 'anstallning', 'form', 'employment type'], hint: EMPLOYMENT_TYPES.map((t) => EMPLOYMENT_TYPE_LABELS[t]).join(', ') },
  { key: 'startDate', label: 'Startdatum', aliases: ['startdatum', 'anstalld', 'anstallningsdatum', 'borjade', 'start', 'start date'], hint: 'ÅÅÅÅ-MM-DD' },
  { key: 'endDate', label: 'Slutdatum', aliases: ['slutdatum', 'slutar', 'slut', 'end date'], hint: 'ÅÅÅÅ-MM-DD, tomt om det saknas' },
  { key: 'employmentPct', label: 'Omfattning %', aliases: ['omfattning', 'sysselsattningsgrad', 'tjanstgoringsgrad', 'procent', 'omfattning %', '%'], hint: '1–100' },
  { key: 'managerEmail', label: 'Chef (e-post)', aliases: ['chef', 'chef e-post', 'chef epost', 'narmaste chef', 'manager', 'chef (e-post)'], hint: 'Chefens inloggning i plattformen' },
  { key: 'vacationDays', label: 'Semesterdagar per år', aliases: ['semesterdagar', 'semesterdagar per ar', 'semester', 'dagar per ar', 'vacation days'], hint: 'Tomt = organisationens standard' },
  { key: 'savedDays', label: 'Sparade dagar', aliases: ['sparade dagar', 'sparade', 'sparade semesterdagar', 'saved days'], hint: 'Sparade dagar vid semesterårets början' }
];

function norm(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9%]+/g, ' ')
    .trim();
}

export function mapHrImportHeaders(headers: readonly string[]): {
  map: Partial<Record<HrImportKey, number>>;
  ignored: string[];
} {
  const map: Partial<Record<HrImportKey, number>> = {};
  const ignored: string[] = [];
  headers.forEach((raw, index) => {
    const h = norm(raw);
    if (!h) return;
    const col = HR_IMPORT_COLUMNS.find((c) => norm(c.label) === h || c.aliases.some((a) => norm(a) === h));
    if (col && map[col.key] === undefined) map[col.key] = index;
    else ignored.push(raw.trim().slice(0, 60));
  });
  return { map, ignored };
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function parseDate(raw: string): string | null {
  const v = raw.trim();
  if (!v) return '';
  const iso = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(v);
  if (iso) {
    const key = `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
    return isDateKey(key) ? key : null;
  }
  const sv = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(v);
  if (sv) {
    const key = `${sv[3]}-${sv[2].padStart(2, '0')}-${sv[1].padStart(2, '0')}`;
    return isDateKey(key) ? key : null;
  }
  // Excels serienummer (dagar sedan 1899-12-30).
  if (/^\d{5}(\.\d+)?$/.test(v)) {
    const ms = Date.UTC(1899, 11, 30) + Math.floor(Number(v)) * 86_400_000;
    const key = new Date(ms).toISOString().slice(0, 10);
    return isDateKey(key) ? key : null;
  }
  return null;
}

function parseType(raw: string): EmploymentType | null {
  const v = norm(raw);
  if (!v) return 'tillsvidare';
  for (const t of EMPLOYMENT_TYPES) {
    if (v === t || v === norm(EMPLOYMENT_TYPE_LABELS[t])) return t;
  }
  if (v.startsWith('tillsvidare') || v === 'fast' || v === 'fast anstallning') return 'tillsvidare';
  if (v.startsWith('prov')) return 'provanstallning';
  if (v.startsWith('visstid') || v.startsWith('vikari') || v.startsWith('tidsbegr')) return 'visstid';
  if (v.startsWith('tim')) return 'timanstalld';
  if (v.startsWith('konsult')) return 'konsult';
  return null;
}

function parseNumber(raw: string): number | null {
  const v = raw.trim().replace('%', '').replace(/\s/g, '').replace(',', '.');
  if (!v) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
}

export interface HrImportRow {
  /** Radnummer i filen (rubrikraden är 1). */
  line: number;
  email: string;
  employmentType: EmploymentType;
  startDate: string;
  endDate: string;
  employmentPct: number;
  managerEmail: string;
  /** 0 = organisationens standard. */
  vacationDays: number;
  /** null = inte angivet. */
  savedDays: number | null;
}

export interface HrImportParse {
  rows: HrImportRow[];
  warnings: string[];
  ignoredColumns: string[];
  error?: string;
}

export function parseHrImportRows(headers: readonly string[], rows: readonly string[][]): HrImportParse {
  const { map, ignored } = mapHrImportHeaders(headers);
  if (map.email === undefined) {
    return { rows: [], warnings: [], ignoredColumns: ignored, error: 'Filen saknar kolumnen E-post. Ladda ned mallen och utgå från den.' };
  }
  const cell = (row: string[], key: HrImportKey): string => {
    const i = map[key];
    return i === undefined ? '' : String(row[i] ?? '').trim();
  };
  const out: HrImportRow[] = [];
  const warnings: string[] = [];
  const seen = new Set<string>();
  rows.slice(0, HR_IMPORT_MAX_ROWS).forEach((row, index) => {
    const line = index + 2;
    if (row.every((c) => String(c ?? '').trim() === '')) return;
    const email = cell(row, 'email').toLowerCase();
    if (!EMAIL_RE.test(email)) {
      warnings.push(`Rad ${line}: e-postadressen saknas eller är ogiltig. Raden hoppas över.`);
      return;
    }
    if (seen.has(email)) {
      warnings.push(`Rad ${line}: samma e-postadress finns på en tidigare rad. Raden hoppas över.`);
      return;
    }
    const type = parseType(cell(row, 'employmentType'));
    if (!type) {
      warnings.push(`Rad ${line}: okänd anställningsform. Raden hoppas över.`);
      return;
    }
    const start = parseDate(cell(row, 'startDate'));
    const end = parseDate(cell(row, 'endDate'));
    if (start === null || end === null) {
      warnings.push(`Rad ${line}: datumet går inte att tolka (skriv ÅÅÅÅ-MM-DD). Raden hoppas över.`);
      return;
    }
    if (start && end && end < start) {
      warnings.push(`Rad ${line}: slutdatum ligger före startdatum. Raden hoppas över.`);
      return;
    }
    const pct = parseNumber(cell(row, 'employmentPct'));
    if (pct !== null && (Number.isNaN(pct) || pct < 1 || pct > 100)) {
      warnings.push(`Rad ${line}: omfattningen ska vara 1–100. Raden hoppas över.`);
      return;
    }
    const days = parseNumber(cell(row, 'vacationDays'));
    if (days !== null && (Number.isNaN(days) || days < 0 || days > 60)) {
      warnings.push(`Rad ${line}: semesterdagar ska vara 0–60. Raden hoppas över.`);
      return;
    }
    const saved = parseNumber(cell(row, 'savedDays'));
    if (saved !== null && (Number.isNaN(saved) || saved < 0 || saved > 80)) {
      warnings.push(`Rad ${line}: sparade dagar ska vara 0–80. Raden hoppas över.`);
      return;
    }
    const managerEmail = cell(row, 'managerEmail').toLowerCase();
    if (managerEmail && !EMAIL_RE.test(managerEmail)) {
      warnings.push(`Rad ${line}: chefens e-postadress är ogiltig. Personen läggs upp utan chef.`);
    }
    seen.add(email);
    out.push({
      line,
      email,
      employmentType: type,
      startDate: start,
      endDate: end,
      employmentPct: pct === null ? 100 : Math.round(pct),
      managerEmail: EMAIL_RE.test(managerEmail) ? managerEmail : '',
      vacationDays: days === null ? 0 : days,
      savedDays: saved
    });
  });
  if (rows.length > HR_IMPORT_MAX_ROWS) warnings.push(`Filen har fler än ${HR_IMPORT_MAX_ROWS} rader. Resten läses inte.`);
  return { rows: out, warnings, ignoredColumns: ignored };
}

/** Mall som öppnas i Excel (semikolon, en exempelrad). */
export function buildHrImportTemplateCsv(): string {
  const header = HR_IMPORT_COLUMNS.map((c) => c.label).join(';');
  const example = ['fornamn.efternamn@exempel.se', 'Tillsvidare', '2024-08-19', '', '100', 'chef@exempel.se', '30', '4'].join(';');
  return `﻿${header}\r\n${example}\r\n`;
}
