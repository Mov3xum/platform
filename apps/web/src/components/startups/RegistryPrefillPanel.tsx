'use client';

import { useState, useTransition } from 'react';
import Link from 'next/link';
import {
  lookupStartupRegistryAction,
  type StartupRegistryLookupState
} from '@/lib/actions/startup-registry';
import { REGISTRY_PART_META, type RegistryPartId } from '@/lib/integrations/company-registry/parts';
import {
  formatRegistryCost,
  registryPartCostLabel,
  type RegistryPricing
} from '@/lib/integrations/company-registry/pricing';
import type {
  RegistryPrefillField,
  RegistryPrefillValues
} from '@/lib/integrations/company-registry/startup-register';
import { actionErrorMessage } from '@/lib/action-error';

// Panelen överst i "Nytt bolag" och "Redigera bolag" (CLAUDE.md § 72):
// org-nr → grunddata från bolagsregistret → fälten i formuläret fylls i.
// Inget sparas förrän formuläret sparas. Org-nr-fältet här har inget `name`
// och skickas inte med formuläret; formulärets eget fält fylls i av
// uppslaget. Kryssrutorna under (`registry_parts`) och `registry_provider`
// finns bara när ett nytt bolag skapas: de skickas med formuläret och delarna
// hämtas av servern när bolaget skapats.

export interface StartupFormRegistryProvider {
  slug: string;
  name: string;
  /** Delar som kan hämtas och sparas när bolaget skapats (allt utom grunddata). */
  extraParts: RegistryPartId[];
  pricing: RegistryPricing;
}

const FIELD_LABELS: Record<RegistryPrefillField, string> = {
  name: 'Namn',
  org_nr: 'Organisationsnummer',
  bolagsform: 'Bolagsform',
  kommun: 'Kommun',
  industri: 'Industri',
  sni_code: 'SNI-kod',
  sni_description: 'SNI-beskrivning',
  bolag_status: 'Bolagets status',
  company_registered_at: 'Företag registrerat',
  street_address: 'Gatuadress',
  postal_code: 'Postnummer',
  city: 'Postort'
};

interface Props {
  providers: StartupFormRegistryProvider[];
  /** Bolaget som redigeras — utelämnat när ett nytt bolag skapas. */
  startupId?: string;
  /** Org-nr som redan står på bolaget (förifyller sökfältet). */
  defaultOrgNr?: string;
  /** Fyller i formuläret och svarar med fälten som faktiskt fylldes i. */
  onPrefill(values: RegistryPrefillValues): RegistryPrefillField[];
  inputClass: string;
  checkboxClass: string;
  disabled?: boolean;
}

export function RegistryPrefillPanel({
  providers,
  startupId,
  defaultOrgNr,
  onPrefill,
  inputClass,
  checkboxClass,
  disabled
}: Props) {
  const [slug, setSlug] = useState(providers[0]?.slug ?? '');
  const [orgNr, setOrgNr] = useState(defaultOrgNr ?? '');
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<StartupRegistryLookupState | null>(null);
  const [filled, setFilled] = useState<RegistryPrefillField[]>([]);

  const provider = providers.find((p) => p.slug === slug) ?? providers[0];
  if (!provider) return null;

  const lookup = () => {
    if (pending || !orgNr.trim()) return;
    const fd = new FormData();
    fd.set('provider_slug', provider.slug);
    fd.set('org_nr', orgNr);
    if (startupId) fd.set('startup_id', startupId);
    startTransition(async () => {
      try {
        const res = await lookupStartupRegistryAction(fd);
        setResult(res);
        setFilled(res.prefill ? onPrefill(res.prefill.values) : []);
      } catch (err) {
        setResult({ error: actionErrorMessage(err, 'Uppslaget gick inte att göra. Försök igen.') });
        setFilled([]);
      }
    });
  };

  const prefill = result?.prefill;
  const registryName = prefill?.values.name;
  const nameKept = !!registryName && !filled.includes('name');
  const basicCost = registryPartCostLabel(provider.pricing, 'basic');
  const saveStep = startupId ? 'sparar ändringarna' : 'skapar bolaget';

  return (
    <fieldset className="space-y-4 rounded-2xl border border-default bg-canvas-subtle p-5">
      <legend className="px-2 text-sm font-semibold uppercase tracking-[0.12em] text-foreground-subtle">
        Hämta från bolagsregistret
      </legend>
      <p className="text-sm text-foreground-muted">
        Ange organisationsnumret så hämtas bolagets grunddata från {provider.name} och fylls i nedan: namn,
        bolagsform, registreringsdatum, status, bransch (SNI), kommun och adress.
      </p>

      <div className="flex flex-wrap items-end gap-3">
        <label className="block min-w-[14rem] flex-1">
          <span className="mb-1.5 block text-sm font-medium text-foreground-muted">Organisationsnummer</span>
          <input
            value={orgNr}
            onChange={(e) => setOrgNr(e.target.value)}
            onKeyDown={(e) => {
              // Enter här ska slå upp bolaget, inte skicka hela formuläret.
              if (e.key === 'Enter') {
                e.preventDefault();
                lookup();
              }
            }}
            placeholder="559572-8790"
            inputMode="numeric"
            autoComplete="off"
            maxLength={20}
            className={`${inputClass} mx-tnum`}
            disabled={disabled || pending}
          />
        </label>
        {providers.length > 1 ? (
          <label className="block">
            <span className="mb-1.5 block text-sm font-medium text-foreground-muted">Källa</span>
            <select
              value={provider.slug}
              onChange={(e) => {
                setSlug(e.target.value);
                setResult(null);
                setFilled([]);
              }}
              className={inputClass}
              disabled={disabled || pending}
            >
              {providers.map((p) => (
                <option key={p.slug} value={p.slug}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <button
          type="button"
          onClick={lookup}
          disabled={disabled || pending || !orgNr.trim()}
          className="inline-flex items-center justify-center rounded-full bg-brand px-5 py-2.5 text-sm font-semibold text-brand-foreground transition hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-60"
        >
          {pending ? 'Hämtar…' : 'Hämta grunddata'}
        </button>
      </div>
      <p className="mx-tnum text-xs text-foreground-subtle">
        Ett uppslag hos {provider.name} kostar {basicCost}. Inget sparas förrän du {saveStep}.
      </p>

      <div aria-live="polite" className="space-y-3">
        {result?.error ? (
          <p className="rounded-xl bg-movexum-pastell-orange px-4 py-2.5 text-sm text-movexum-morkorange dark:bg-movexum-morkorange/40 dark:text-movexum-pastell-orange">
            {result.error}
          </p>
        ) : null}

        {result?.existing ? (
          <p className="rounded-xl bg-movexum-pastell-orange px-4 py-2.5 text-sm text-movexum-morkorange dark:bg-movexum-morkorange/30 dark:text-movexum-pastell-orange">
            Bolaget finns redan i plattformen:{' '}
            <Link href={`/startups/${result.existing.id}`} className="font-semibold underline">
              {result.existing.name}
            </Link>
            . Inget uppslag gjordes.
          </p>
        ) : null}

        {prefill ? (
          <div className="rounded-xl border border-default bg-surface px-4 py-3 text-sm text-foreground">
            <p className="font-semibold">
              {registryName ? `${registryName} hämtat från ${provider.name}.` : `Svar hämtat från ${provider.name}.`}
            </p>
            {filled.length > 0 ? (
              <p className="mt-1 text-foreground-muted">
                Ifyllt nedan: {filled.map((f) => FIELD_LABELS[f]).join(', ')}. Kontrollera uppgifterna innan du{' '}
                {saveStep}.
              </p>
            ) : (
              <p className="mt-1 text-foreground-muted">Svaret innehöll inga uppgifter att fylla i.</p>
            )}
            {nameKept ? (
              <p className="mt-1 text-foreground-muted">Namnet som redan står i formuläret är orört.</p>
            ) : null}
            {prefill.missing.length > 0 ? (
              <p className="mt-1 text-movexum-morkorange dark:text-movexum-pastell-orange">
                Saknas i svaret och fylls i för hand: {prefill.missing.join(', ')}.
              </p>
            ) : null}
            {result?.cost ? (
              <p className="mx-tnum mt-1 text-xs text-foreground-subtle">
                Uppslaget kostade {formatRegistryCost(result.cost)}.
              </p>
            ) : null}
          </div>
        ) : null}
      </div>

      {prefill && !startupId && provider.extraParts.length > 0 ? (
        <div className="rounded-xl border border-default bg-surface px-4 py-3">
          <input type="hidden" name="registry_provider" value={provider.slug} />
          <p className="text-sm font-semibold text-foreground">Hämta också när bolaget skapas</p>
          <p className="mt-1 text-xs text-foreground-muted">
            Det du kryssar i hämtas från {provider.name} och sparas på bolagskortet direkt när bolaget skapats.
            Varje del är ett eget anrop som debiteras. Du kan också hämta dem senare under Ekonomi på
            bolagskortet.
          </p>
          <ul className="mt-3 space-y-2">
            {provider.extraParts.map((id) => (
              <li key={id}>
                <label className="flex cursor-pointer items-start gap-2.5">
                  <input
                    type="checkbox"
                    name="registry_parts"
                    value={id}
                    className={`mt-0.5 shrink-0 ${checkboxClass}`}
                    disabled={disabled}
                  />
                  <span className="min-w-0">
                    <span className="block text-sm font-medium text-foreground">{REGISTRY_PART_META[id].label}</span>
                    <span className="block text-xs text-foreground-muted">{REGISTRY_PART_META[id].description}</span>
                    <span className="mx-tnum block text-xs text-foreground-subtle">
                      Kostnad: {registryPartCostLabel(provider.pricing, id)}
                    </span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </fieldset>
  );
}
