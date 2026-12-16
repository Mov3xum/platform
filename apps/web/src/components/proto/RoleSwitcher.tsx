'use client';

import { useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { Icon } from './Icon';
import { ROLE_LABELS } from '@/lib/users/validate';
import {
  ROLE_VIEW_PATH,
  SWITCHABLE_ROLES,
  SWITCHABLE_ROLE_HINT,
  type SwitchableRole
} from '@/lib/role-switch';

/**
 * Rollväxlaren i sidhuvudet (CLAUDE.md § 72). Visas bara för den som får
 * växla roll — en administratör. Varje val är ett vanligt formulär som
 * skickas till `/api/auth/view-as` (samma mönster som utloggningen, § 22.2):
 * servern sätter valet och svarar med en omdirigering, så sidmeny och sida
 * läses om med den valda rollen.
 *
 * Panelen är `fixed`: sidhuvudet har `overflow: hidden` (§ 50.5).
 */

interface StartupOption {
  id: string;
  name: string;
  active: boolean;
}

interface Props {
  /** Rollen som visas just nu; `null` = den egna (administratör). */
  active: SwitchableRole | null;
  startupId?: string;
  startupName?: string;
}

const FOCUS =
  'focus:outline-none focus-visible:ring-2 focus-visible:ring-foreground/15 dark:focus-visible:ring-movexum-vit/30';

export function RoleSwitcher({ active, startupId, startupName }: Props) {
  const [open, setOpen] = useState(false);
  const [startups, setStartups] = useState<StartupOption[] | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [chosenStartup, setChosenStartup] = useState(startupId ?? '');
  const ref = useRef<HTMLDivElement>(null);
  const pathname = usePathname();

  useEffect(() => setOpen(false), [pathname]);

  useEffect(() => {
    if (!open) return;
    function onClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false);
    }
    document.addEventListener('mousedown', onClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  // Bolagen hämtas första gången väljaren öppnas — inte vid varje sidladdning.
  useEffect(() => {
    if (!open || startups !== null) return;
    let cancelled = false;
    setLoadError('');
    fetch(ROLE_VIEW_PATH, { credentials: 'same-origin', cache: 'no-store' })
      .then(async (res) => {
        const data = (await res.json().catch(() => null)) as
          | { startups?: StartupOption[]; truncated?: boolean; error?: string }
          | null;
        if (cancelled) return;
        if (!res.ok || !data || !Array.isArray(data.startups)) {
          setLoadError(data?.error || 'Bolagen gick inte att hämta. Stäng och öppna väljaren för att försöka igen.');
          return;
        }
        setStartups(data.startups);
        setTruncated(Boolean(data.truncated));
        setChosenStartup((current) => {
          if (current && data.startups!.some((s) => s.id === current)) return current;
          return (data.startups!.find((s) => s.active) ?? data.startups![0])?.id ?? '';
        });
      })
      .catch(() => {
        if (!cancelled) setLoadError('Bolagen gick inte att hämta. Stäng och öppna väljaren för att försöka igen.');
      });
    return () => {
      cancelled = true;
    };
  }, [open, startups]);

  const activeLabel = active ? ROLE_LABELS[active] : ROLE_LABELS.admin;
  const title = active
    ? `Du ser plattformen som ${activeLabel.toLowerCase()}${startupName ? ` i ${startupName}` : ''}. Klicka för att byta.`
    : 'Se plattformen som en annan roll';

  return (
    <div ref={ref} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={title}
        className={
          'flex h-9 items-center gap-1.5 rounded-xl px-2.5 text-[12.5px] font-semibold transition ' +
          (active
            ? 'bg-movexum-pastell-orange text-movexum-morkorange hover:brightness-95 dark:bg-movexum-morkorange/30 dark:text-movexum-pastell-orange '
            : 'text-foreground-muted hover:bg-canvas-muted hover:text-foreground ') +
          FOCUS
        }
      >
        <Icon name="eye" size={16} />
        <span className="hidden max-w-[180px] truncate sm:inline">
          {active ? `Visar som ${activeLabel.toLowerCase()}` : 'Visa som'}
        </span>
        <Icon name="chevdown" size={12} />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Visa plattformen som en annan roll"
          className="fixed inset-x-3 top-[calc(var(--mx-topbar-h)+4px)] z-50 flex max-h-[80dvh] flex-col overflow-hidden rounded-2xl border border-default bg-surface shadow-xl shadow-movexum-svart/20 sm:inset-x-auto sm:right-4 sm:w-[380px]"
        >
          <div className="border-b border-default px-4 py-3">
            <h2 className="font-heading text-[14px] font-semibold text-foreground">Visa plattformen som</h2>
            <p className="mt-0.5 text-[12px] text-foreground-muted">
              Välj en roll för att se menyer och sidor som den rollen ser dem.
            </p>
          </div>

          <div className="flex-1 space-y-1 overflow-y-auto p-2">
            <RoleRow
              role="admin"
              label={`${ROLE_LABELS.admin} (din egen roll)`}
              hint={active ? 'Tillbaka till ditt vanliga konto.' : 'Så här ser du plattformen nu.'}
              current={!active}
            />

            {SWITCHABLE_ROLES.map((role) =>
              role === 'startup_member' ? (
                <div
                  key={role}
                  className={
                    'rounded-xl px-3 py-2.5 ' + (active === role ? 'bg-canvas-muted' : '')
                  }
                >
                  <div className="flex items-center gap-2">
                    <span className="text-[13px] font-semibold text-foreground">{ROLE_LABELS[role]}</span>
                    {active === role && <CurrentMark />}
                  </div>
                  <p className="mt-0.5 text-[12px] text-foreground-muted">{SWITCHABLE_ROLE_HINT[role]}</p>
                  <form method="post" action={ROLE_VIEW_PATH} className="mt-2 flex items-center gap-2">
                    <input type="hidden" name="role" value={role} />
                    <label className="sr-only" htmlFor="mx-role-switch-startup">
                      Bolag
                    </label>
                    <select
                      id="mx-role-switch-startup"
                      name="startup"
                      required
                      value={chosenStartup}
                      onChange={(e) => setChosenStartup(e.target.value)}
                      disabled={!startups || startups.length === 0}
                      className={
                        'min-w-0 flex-1 rounded-lg border border-default bg-surface px-2 py-1.5 text-[12.5px] text-foreground disabled:opacity-60 ' +
                        FOCUS
                      }
                    >
                      {startups === null && <option value="">{loadError ? 'Inga bolag' : 'Hämtar bolag…'}</option>}
                      {startups?.length === 0 && <option value="">Inga bolag finns</option>}
                      {startups?.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                          {s.active ? '' : ' (inte aktivt)'}
                        </option>
                      ))}
                    </select>
                    <button
                      type="submit"
                      disabled={!chosenStartup}
                      className={
                        'shrink-0 rounded-lg bg-brand px-3 py-1.5 text-[12.5px] font-semibold text-brand-foreground transition hover:bg-brand-hover disabled:opacity-50 ' +
                        FOCUS
                      }
                    >
                      Visa
                    </button>
                  </form>
                  {loadError && (
                    <p className="mt-1.5 text-[11.5px] text-movexum-morkorange dark:text-movexum-orange">{loadError}</p>
                  )}
                  {truncated && (
                    <p className="mt-1.5 text-[11.5px] text-foreground-subtle">Listan visar de 500 första bolagen.</p>
                  )}
                </div>
              ) : (
                <RoleRow
                  key={role}
                  role={role}
                  label={ROLE_LABELS[role]}
                  hint={SWITCHABLE_ROLE_HINT[role]}
                  current={active === role}
                />
              )
            )}
          </div>

          <div className="border-t border-default px-4 py-2.5 text-[11.5px] leading-relaxed text-foreground-subtle">
            Det du gör i en annan roll sparas på riktigt. Ditt konto är fortfarande administratör i databasen, så en
            lista kan i enstaka fall visa mer än rollen själv skulle se. Valet gäller i den här webbläsaren i 12
            timmar eller tills du loggar ut.
          </div>
        </div>
      )}
    </div>
  );
}

function CurrentMark() {
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-default bg-surface px-1.5 py-0.5 text-[10.5px] font-semibold text-foreground-muted">
      <Icon name="check" size={10} />
      Visas nu
    </span>
  );
}

function RoleRow({
  role,
  label,
  hint,
  current
}: {
  role: SwitchableRole | 'admin';
  label: string;
  hint: string;
  current: boolean;
}) {
  return (
    <form method="post" action={ROLE_VIEW_PATH}>
      <input type="hidden" name="role" value={role} />
      <button
        type="submit"
        disabled={current}
        className={
          'block w-full rounded-xl px-3 py-2.5 text-left transition ' +
          (current ? 'bg-canvas-muted ' : 'hover:bg-canvas-muted ') +
          FOCUS
        }
      >
        <span className="flex items-center gap-2">
          <span className="text-[13px] font-semibold text-foreground">{label}</span>
          {current && <CurrentMark />}
        </span>
        <span className="mt-0.5 block text-[12px] text-foreground-muted">{hint}</span>
      </button>
    </form>
  );
}
