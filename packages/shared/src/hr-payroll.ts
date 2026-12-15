/**
 * Personal (CLAUDE.md § 72) — löneunderlag.
 *
 * REN modul: plattformen räknar inte lön. Underlaget listar godkänd frånvaro
 * och godkända friskvårdskvitton för en period, så att lönesystemet kan göra
 * avdrag och utbetalningar. Filen är semikolonseparerad med BOM (svensk Excel)
 * och celler som börjar med ett formeltecken neutraliseras.
 */
import { countWorkdays, isDateKey } from './hr-calendar';
import { ABSENCE_KIND_META, type AbsenceRequest, type WellnessClaim } from './hr';

export interface PayrollRow {
  person: string;
  email: string;
  type: 'Frånvaro' | 'Friskvård';
  detail: string;
  from: string;
  to: string;
  /** Arbetsdagar inom perioden (frånvaro). */
  days: number | null;
  amountSek: number | null;
}

export function validatePayrollPeriod(from: unknown, to: unknown): { ok: true; from: string; to: string } | { ok: false; error: string } {
  if (!isDateKey(from) || !isDateKey(to)) return { ok: false, error: 'Ange periodens första och sista dag.' };
  if (to < from) return { ok: false, error: 'Sista dagen ligger före första dagen.' };
  if (Number(to.slice(0, 4)) - Number(from.slice(0, 4)) > 1) return { ok: false, error: 'Perioden får vara högst ett år.' };
  return { ok: true, from, to };
}

/**
 * Raderna för en period. Frånvaro tas med när den är godkänd och överlappar
 * perioden; dagarna räknas bara inom perioden. Pågående frånvaro räknas till
 * och med periodens slut eller i dag. Friskvård tas med när kvittot godkändes
 * i perioden.
 */
export function buildPayrollRows(input: {
  from: string;
  to: string;
  today: string;
  absences: readonly AbsenceRequest[];
  claims: readonly WellnessClaim[];
  people: ReadonlyMap<string, { name: string; email: string }>;
}): PayrollRow[] {
  const rows: PayrollRow[] = [];
  for (const a of input.absences) {
    if (a.status !== 'approved' || !a.start) continue;
    const end = a.end || (input.today < input.to ? input.today : input.to);
    if (a.start > input.to || end < input.from) continue;
    const from = a.start < input.from ? input.from : a.start;
    const to = end > input.to ? input.to : end;
    const person = input.people.get(a.user);
    rows.push({
      person: person?.name ?? 'Okänd',
      email: person?.email ?? '',
      type: 'Frånvaro',
      detail: ABSENCE_KIND_META[a.kind].label + (a.end ? '' : ' (pågår)'),
      from,
      to,
      days: a.halfDay ? 0.5 : countWorkdays(from, to),
      amountSek: null
    });
  }
  for (const c of input.claims) {
    if (c.status !== 'approved') continue;
    const decided = c.decidedAt.slice(0, 10);
    if (!isDateKey(decided) || decided < input.from || decided > input.to) continue;
    const person = input.people.get(c.user);
    rows.push({
      person: person?.name ?? 'Okänd',
      email: person?.email ?? '',
      type: 'Friskvård',
      detail: c.description,
      from: c.receiptDate,
      to: decided,
      days: null,
      amountSek: c.amountSek
    });
  }
  rows.sort((a, b) => a.person.localeCompare(b.person, 'sv') || a.type.localeCompare(b.type) || a.from.localeCompare(b.from));
  return rows;
}

/** En cell: citattecken dubblas, formeltecken först neutraliseras. */
export function payrollCsvCell(value: string | number | null): string {
  if (value === null) return '';
  let text = typeof value === 'number' ? String(value).replace('.', ',') : value;
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[";\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function payrollCsv(rows: readonly PayrollRow[]): string {
  const header = ['Person', 'E-post', 'Typ', 'Vad', 'Från', 'Till', 'Arbetsdagar i perioden', 'Belopp (kr)'];
  const lines = [header.join(';')];
  for (const r of rows) {
    lines.push(
      [r.person, r.email, r.type, r.detail, r.from, r.to, r.days, r.amountSek].map((c) => payrollCsvCell(c)).join(';')
    );
  }
  return `﻿${lines.join('\r\n')}\r\n`;
}

export function summarizePayrollRows(rows: readonly PayrollRow[]): { people: number; absenceDays: number; wellnessSek: number } {
  const people = new Set(rows.map((r) => r.email || r.person));
  let absenceDays = 0;
  let wellnessSek = 0;
  for (const r of rows) {
    absenceDays += r.days ?? 0;
    wellnessSek += r.amountSek ?? 0;
  }
  return { people: people.size, absenceDays, wellnessSek: Math.round(wellnessSek * 100) / 100 };
}
