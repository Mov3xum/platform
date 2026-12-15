import Link from 'next/link';
import type { ReactNode } from 'react';
import { Icon } from '@/components/proto/Icon';

/**
 * Kortet som Översiktens paneler ligger i (CLAUDE.md § 37.7): mjukt rundad
 * yta med hårlinje, etikett + rubrik och en valfri länk till vyn bakom.
 * Ren presentation — fungerar i både server- och klientkomponenter.
 */
export function Panel({
  eyebrow,
  title,
  description,
  href,
  linkLabel,
  actions,
  children,
  className = '',
  bodyClassName = '',
  id
}: {
  eyebrow?: string;
  title?: ReactNode;
  description?: ReactNode;
  href?: string;
  linkLabel?: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  id?: string;
}) {
  const hasHead = Boolean(eyebrow || title || actions || href);
  return (
    <section id={id} className={`mx-dash-card flex min-w-0 flex-col ${className}`}>
      {hasHead && (
        <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-5 pt-4 sm:px-6 sm:pt-5">
          <div className="min-w-0">
            {eyebrow && (
              <div className="text-[10px] font-semibold uppercase tracking-[0.16em] text-foreground-subtle">{eyebrow}</div>
            )}
            {title && (
              <h2 className="mt-0.5 font-heading text-[15px] font-semibold leading-snug tracking-tight text-foreground">
                {title}
              </h2>
            )}
            {description && <p className="mt-0.5 text-[12px] leading-relaxed text-foreground-subtle">{description}</p>}
          </div>
          <div className="flex shrink-0 items-center gap-3">
            {actions}
            {href && <PanelLink href={href}>{linkLabel ?? 'Öppna'}</PanelLink>}
          </div>
        </header>
      )}
      <div className={`min-w-0 flex-1 px-5 pb-5 pt-4 sm:px-6 sm:pb-6 ${bodyClassName}`}>{children}</div>
    </section>
  );
}

export function PanelLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link
      href={href}
      className="group/link inline-flex items-center gap-1 rounded-md text-[12px] font-semibold text-foreground-muted transition hover:text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-movexum-pastell-lila dark:focus-visible:ring-movexum-morklila"
    >
      {children}
      <Icon name="arrow-up-right" size={11} className="transition group-hover/link:-translate-y-px group-hover/link:translate-x-px" />
    </Link>
  );
}

/** Lugn tom-yta inuti ett kort: en mening om vad som saknas och en väg vidare. */
export function PanelEmpty({ children, href, cta }: { children: ReactNode; href?: string; cta?: string }) {
  return (
    <div className="flex h-full min-h-[120px] flex-col items-start justify-center gap-3 rounded-xl border border-dashed border-default px-4 py-5">
      <p className="max-w-[44ch] text-[12.5px] leading-relaxed text-foreground-subtle">{children}</p>
      {href && cta && (
        <Link
          href={href}
          className="inline-flex items-center gap-1.5 rounded-full border border-strong px-3 py-1 text-[12px] font-semibold text-foreground transition hover:border-brand hover:text-brand"
        >
          {cta}
          <Icon name="arrow" size={11} />
        </Link>
      )}
    </div>
  );
}

/** Segmenterad väljare (period, läge, fönster) — en rad små knappar i en gemensam ram. */
export function Segmented<T extends string | number>({
  value,
  options,
  onChange,
  label,
  size = 'md'
}: {
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (v: T) => void;
  label: string;
  size?: 'sm' | 'md';
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex rounded-full border border-default bg-canvas-subtle p-0.5">
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={String(o.value)}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(o.value)}
            className={`mx-tnum rounded-full font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-movexum-pastell-lila dark:focus-visible:ring-movexum-morklila ${
              size === 'sm' ? 'px-2.5 py-1 text-[11px]' : 'px-3 py-1.5 text-[12px]'
            } ${
              on
                ? 'bg-surface-elevated text-foreground shadow-sm shadow-movexum-svart/10 dark:bg-brand/15 dark:text-brand'
                : 'text-foreground-subtle hover:text-foreground'
            }`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
