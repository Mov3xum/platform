'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import {
  HR_LEGAL_MIN_VACATION_DAYS,
  HR_MAX_MANAGERS,
  WELLNESS_TAX_FREE_LIMIT_SEK,
  formatHrSek,
  type HrSettings
} from '@platform/shared';
import { Icon } from '@/components/proto/Icon';
import { BTN_PRIMARY, CARD, CardTitle, INPUT, LABEL, Notice, PersonBadge } from '@/components/hr/ui';
import { hrApi } from '@/lib/hr/client';
import type { PersonOption } from '@/lib/hr/views.server';

export function SettingsForm({ settings, people, isHr }: { settings: HrSettings; people: PersonOption[]; isHr: boolean }) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [managers, setManagers] = useState<string[]>(settings.hrManagers);
  const [days, setDays] = useState(String(settings.vacationDaysDefault));
  const [month, setMonth] = useState<1 | 4>(settings.vacationYearStartMonth);
  const [wellness, setWellness] = useState(settings.wellnessAmountSek > 0 ? String(settings.wellnessAmountSek) : '');
  const [info, setInfo] = useState(settings.wellnessInfo);
  const [payroll, setPayroll] = useState(settings.payrollSystem);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const wellnessNumber = Number(wellness.replace(/\s/g, '').replace(',', '.'));

  function toggle(id: string) {
    setManagers((list) => (list.includes(id) ? list.filter((x) => x !== id) : list.length >= HR_MAX_MANAGERS ? list : [...list, id]));
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    setDone(false);
    const res = await hrApi('settings-save', {
      hrManagers: managers,
      vacationDaysDefault: days,
      vacationYearStartMonth: month,
      wellnessAmountSek: wellness,
      wellnessInfo: info,
      payrollSystem: payroll
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setDone(true);
    startTransition(() => router.refresh());
  }

  return (
    <form onSubmit={submit} className="grid gap-6 xl:grid-cols-2">
      <section className={`${CARD} space-y-4 p-5 xl:col-span-2`}>
        <CardTitle
          icon="shield"
          tone="blue"
          title="HR-ansvariga"
          hint="De som ser all personaldata: register, frånvaro med orsak, friskvårdskvitton. Ledningen utser dem. Rollen admin ger ingen sådan åtkomst av sig själv."
        />
        {managers.length === 0 && (
          <Notice tone="yellow">Ingen är utsedd. Välj minst en person, annars kan ingen lägga upp personalregistret.</Notice>
        )}
        {!isHr && managers.length > 0 && (
          <Notice tone="blue">Du är inte HR-ansvarig själv och ser därför inte personalregistret. Ändringen här loggas.</Notice>
        )}
        <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {people.map((p) => {
            const checked = managers.includes(p.id);
            return (
              <li key={p.id}>
                <label
                  className={`flex cursor-pointer items-center gap-3 rounded-xl border px-3 py-2.5 transition ${
                    checked ? 'border-brand bg-canvas-subtle' : 'border-default hover:border-strong'
                  }`}
                >
                  <input type="checkbox" className="h-4 w-4 accent-brand" checked={checked} onChange={() => toggle(p.id)} />
                  <PersonBadge name={p.name} size={30} />
                  <span className="min-w-0">
                    <span className="block truncate text-[13px] font-semibold text-foreground">{p.name}</span>
                    {p.title && <span className="block truncate text-[11px] text-foreground-subtle">{p.title}</span>}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      </section>

      <section className={`${CARD} space-y-4 p-5`}>
        <CardTitle icon="palm" tone="blue" title="Semester" hint="Standard för alla. Avvikelser sätts per person i registret." />
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={LABEL} htmlFor="set-days">
              Semesterdagar per år
            </label>
            <input id="set-days" inputMode="numeric" className={INPUT} value={days} onChange={(e) => setDays(e.target.value)} required />
            <p className="mt-1.5 text-[12px] text-foreground-subtle">Lagen ger minst {HR_LEGAL_MIN_VACATION_DAYS} dagar.</p>
          </div>
          <div>
            <label className={LABEL} htmlFor="set-month">
              Semesteråret börjar
            </label>
            <select id="set-month" className={INPUT} value={month} onChange={(e) => setMonth(Number(e.target.value) === 4 ? 4 : 1)}>
              <option value={1}>1 januari (kalenderår)</option>
              <option value={4}>1 april (lagens huvudregel)</option>
            </select>
          </div>
        </div>
        <p className="text-[12px] leading-snug text-foreground-subtle">
          Plattformen räknar dagar. Intjänande, semesterlön och sparade dagar över åren räknas i lönesystemet; sparade dagar
          läggs in per person här.
        </p>
      </section>

      <section className={`${CARD} space-y-4 p-5`}>
        <CardTitle icon="heart" tone="green" title="Friskvård" hint="Belopp per person och kalenderår." />
        <div>
          <label className={LABEL} htmlFor="set-wellness">
            Friskvårdsbidrag (kr per år)
          </label>
          <input id="set-wellness" inputMode="numeric" className={INPUT} value={wellness} onChange={(e) => setWellness(e.target.value)} placeholder="Inte bestämt" />
          {Number.isFinite(wellnessNumber) && wellnessNumber > WELLNESS_TAX_FREE_LIMIT_SEK && (
            <p className="mt-1.5 text-[12px] font-semibold text-movexum-morkorange dark:text-movexum-pastell-orange">
              Över {formatHrSek(WELLNESS_TAX_FREE_LIMIT_SEK)} per år blir hela bidraget skattepliktigt enligt Skatteverket. Stäm av med lön.
            </p>
          )}
        </div>
        <div>
          <label className={LABEL} htmlFor="set-info">
            Era regler (visas för medarbetaren)
          </label>
          <textarea
            id="set-info"
            rows={4}
            maxLength={2000}
            className={INPUT}
            value={info}
            onChange={(e) => setInfo(e.target.value)}
            placeholder="Vad bidraget får användas till, när kvitton ska vara inne och hur det betalas ut."
          />
        </div>
      </section>

      <section className={`${CARD} space-y-4 p-5 xl:col-span-2`}>
        <CardTitle icon="wallet" tone="yellow" title="Lön" hint="Plattformen räknar inte lön. Underlaget lämnas till ert lönesystem." />
        <div className="max-w-md">
          <label className={LABEL} htmlFor="set-payroll">
            Lönesystem eller lönebyrå
          </label>
          <input id="set-payroll" className={INPUT} value={payroll} maxLength={120} onChange={(e) => setPayroll(e.target.value)} placeholder="Till exempel Fortnox Lön" />
        </div>
      </section>

      <div className="xl:col-span-2">
        {error && (
          <div className="mb-3">
            <Notice tone="orange">{error}</Notice>
          </div>
        )}
        {done && (
          <div className="mb-3">
            <Notice tone="green" icon="check">
              Inställningarna är sparade.
            </Notice>
          </div>
        )}
        <button type="submit" className={BTN_PRIMARY} disabled={busy}>
          <Icon name="check" size={16} />
          {busy ? 'Sparar…' : 'Spara inställningar'}
        </button>
      </div>
    </form>
  );
}
