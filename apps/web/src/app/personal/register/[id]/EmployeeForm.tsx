'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import {
  EMPLOYMENT_TYPES,
  EMPLOYMENT_TYPE_LABELS,
  type EmployeeRecord,
  type EmploymentType,
  type VacationYearEntry
} from '@platform/shared';
import { Icon } from '@/components/proto/Icon';
import { BTN_DANGER, BTN_PRIMARY, CARD, CardTitle, INPUT, LABEL, Notice } from '@/components/hr/ui';
import { hrApi } from '@/lib/hr/client';
import type { PersonOption } from '@/lib/hr/views.server';

function numText(v: number | undefined): string {
  return v === undefined ? '' : String(v).replace('.', ',');
}

export function EmployeeForm({
  person,
  record,
  people,
  vacationYear,
  defaultVacationDays
}: {
  person: PersonOption;
  record: EmployeeRecord | null;
  people: PersonOption[];
  vacationYear: number;
  defaultVacationDays: number;
}) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [employmentType, setEmploymentType] = useState<EmploymentType>(record?.employmentType ?? 'tillsvidare');
  const [startDate, setStartDate] = useState(record?.startDate ?? '');
  const [endDate, setEndDate] = useState(record?.endDate ?? '');
  const [pct, setPct] = useState(String(record?.employmentPct ?? 100));
  const [manager, setManager] = useState(record?.manager ?? '');
  const [days, setDays] = useState(record && record.vacationDaysPerYear > 0 ? numText(record.vacationDaysPerYear) : '');
  const years = [vacationYear, vacationYear + 1];
  const [yearValues, setYearValues] = useState<Record<string, { entitled: string; saved: string }>>(() => {
    const out: Record<string, { entitled: string; saved: string }> = {};
    for (const y of years) {
      const e = record?.vacationYears[String(y)];
      out[String(y)] = { entitled: numText(e?.entitled), saved: numText(e?.saved) };
    }
    return out;
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    const vacationYears: Record<string, VacationYearEntry> = { ...(record?.vacationYears ?? {}) };
    for (const y of years) {
      const v = yearValues[String(y)];
      const entry: VacationYearEntry = {};
      const entitled = v.entitled.trim() === '' ? NaN : Number(v.entitled.replace(',', '.'));
      const saved = v.saved.trim() === '' ? NaN : Number(v.saved.replace(',', '.'));
      if (Number.isFinite(entitled)) entry.entitled = entitled;
      if (Number.isFinite(saved)) entry.saved = saved;
      if (entry.entitled === undefined && entry.saved === undefined) delete vacationYears[String(y)];
      else vacationYears[String(y)] = entry;
    }
    setBusy(true);
    setError(null);
    setDone(false);
    const res = await hrApi('employee-save', {
      user: person.id,
      employmentType,
      startDate,
      endDate,
      employmentPct: pct,
      manager,
      vacationDaysPerYear: days.trim() === '' ? 0 : days,
      vacationYears
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setDone(true);
    startTransition(() => router.refresh());
  }

  async function remove() {
    if (!window.confirm(`Ta bort ${person.name} ur personalregistret?`)) return;
    setBusy(true);
    const res = await hrApi('employee-remove', { user: person.id });
    setBusy(false);
    if (!res.ok) setError(res.error);
    else router.push('/personal/register');
  }

  return (
    <form onSubmit={submit} className={`${CARD} sticky top-4 space-y-5 p-5`}>
      <CardTitle
        icon="pencil"
        tone="ink"
        title={record ? 'Ändra uppgifter' : 'Lägg upp i registret'}
        hint="Bara HR-ansvariga ser och ändrar det här."
      />
      <div>
        <label className={LABEL} htmlFor="emp-type">
          Anställningsform
        </label>
        <select id="emp-type" className={INPUT} value={employmentType} onChange={(e) => setEmploymentType(e.target.value as EmploymentType)}>
          {EMPLOYMENT_TYPES.map((t) => (
            <option key={t} value={t}>
              {EMPLOYMENT_TYPE_LABELS[t]}
            </option>
          ))}
        </select>
        {employmentType === 'konsult' && (
          <p className="mt-1.5 text-[12px] text-foreground-subtle">Konsulter har varken semester eller friskvård i plattformen.</p>
        )}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className={LABEL} htmlFor="emp-start">
            Startdatum
          </label>
          <input id="emp-start" type="date" className={INPUT} value={startDate} onChange={(e) => setStartDate(e.target.value)} />
        </div>
        <div>
          <label className={LABEL} htmlFor="emp-end">
            Slutdatum
          </label>
          <input id="emp-end" type="date" className={INPUT} value={endDate} min={startDate || undefined} onChange={(e) => setEndDate(e.target.value)} />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className={LABEL} htmlFor="emp-pct">
            Omfattning (%)
          </label>
          <input id="emp-pct" inputMode="numeric" className={INPUT} value={pct} onChange={(e) => setPct(e.target.value)} />
        </div>
        <div>
          <label className={LABEL} htmlFor="emp-days">
            Semesterdagar per år
          </label>
          <input id="emp-days" inputMode="decimal" className={INPUT} value={days} onChange={(e) => setDays(e.target.value)} placeholder={`Standard (${defaultVacationDays})`} />
        </div>
      </div>
      <div>
        <label className={LABEL} htmlFor="emp-manager">
          Närmaste chef (godkänner ledighet)
        </label>
        <select id="emp-manager" className={INPUT} value={manager} onChange={(e) => setManager(e.target.value)}>
          <option value="">Ingen — HR-ansvariga godkänner</option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </div>

      <fieldset className="rounded-xl border border-default p-3.5">
        <legend className="px-1 text-xs font-semibold text-foreground-muted">Semester per semesterår</legend>
        <p className="mb-3 text-[12px] leading-snug text-foreground-subtle">
          Lämna tomt för standard. Sparade dagar är det personen tar med sig in i året.
        </p>
        <div className="space-y-3">
          {years.map((y) => (
            <div key={y} className="grid grid-cols-[52px_1fr_1fr] items-end gap-2">
              <span className="pb-2.5 text-sm font-semibold tabular-nums text-foreground">{y}</span>
              <div>
                <label className={LABEL} htmlFor={`emp-ent-${y}`}>
                  Dagar för året
                </label>
                <input
                  id={`emp-ent-${y}`}
                  inputMode="decimal"
                  className={INPUT}
                  value={yearValues[String(y)].entitled}
                  placeholder="Standard"
                  onChange={(e) => setYearValues((v) => ({ ...v, [String(y)]: { ...v[String(y)], entitled: e.target.value } }))}
                />
              </div>
              <div>
                <label className={LABEL} htmlFor={`emp-sav-${y}`}>
                  Sparade dagar
                </label>
                <input
                  id={`emp-sav-${y}`}
                  inputMode="decimal"
                  className={INPUT}
                  value={yearValues[String(y)].saved}
                  placeholder="Inte angivet"
                  onChange={(e) => setYearValues((v) => ({ ...v, [String(y)]: { ...v[String(y)], saved: e.target.value } }))}
                />
              </div>
            </div>
          ))}
        </div>
      </fieldset>

      {error && <Notice tone="orange">{error}</Notice>}
      {done && (
        <Notice tone="green" icon="check">
          Sparat.
        </Notice>
      )}
      <div className="flex items-center justify-between gap-3">
        <button type="submit" className={BTN_PRIMARY} disabled={busy}>
          <Icon name="check" size={16} />
          {busy ? 'Sparar…' : record ? 'Spara' : 'Lägg upp'}
        </button>
        {record && (
          <button type="button" className={BTN_DANGER} disabled={busy} onClick={() => void remove()}>
            Ta bort ur registret
          </button>
        )}
      </div>
    </form>
  );
}
