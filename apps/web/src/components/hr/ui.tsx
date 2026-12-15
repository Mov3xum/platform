import Link from 'next/link';
import type { ReactNode } from 'react';
import { Icon } from '@/components/proto/Icon';

/**
 * Personal (CLAUDE.md § 72) — byggstenar för modulens sidor: kort, ikonrutor,
 * mätare och statuschips. Bara semantiska tokens och Movexums palett (§ 2–§ 3).
 * Ingen `'use client'`: används av både server- och klientkomponenter.
 */

export type HrTone = 'blue' | 'purple' | 'green' | 'yellow' | 'orange' | 'ink';

/**
 * Uttrycket är svart, vitt och grått med EN accent (brand) — samma som
 * chatten och dokumenten. `tone` finns kvar i API:t men färgar inte längre
 * ikoner och kort: färg betyder status (chips, notiser), aldrig dekoration.
 */
export const HR_TONE_TILE: Record<HrTone, string> = {
  blue: 'bg-canvas-muted text-foreground',
  purple: 'bg-canvas-muted text-foreground',
  green: 'bg-canvas-muted text-foreground',
  yellow: 'bg-canvas-muted text-foreground',
  orange: 'bg-canvas-muted text-foreground',
  ink: 'bg-canvas-muted text-foreground'
};

/** Färgen som mätare och staplar ritas i — en accent för alla. */
export const HR_TONE_VAR: Record<HrTone, string> = {
  blue: 'var(--color-brand)',
  purple: 'var(--color-brand)',
  green: 'var(--color-brand)',
  yellow: 'var(--color-brand)',
  orange: 'var(--color-brand)',
  ink: 'var(--color-brand)'
};

export const BTN_PRIMARY =
  'inline-flex items-center justify-center gap-2 rounded-xl bg-brand px-4 py-2.5 text-sm font-semibold text-brand-foreground transition hover:bg-brand-hover focus:outline-none focus:ring-2 focus:ring-movexum-pastell-lila dark:focus:ring-movexum-morklila disabled:cursor-not-allowed disabled:opacity-50';
export const BTN_SECONDARY =
  'inline-flex items-center justify-center gap-2 rounded-xl border border-strong bg-surface px-4 py-2.5 text-sm font-semibold text-foreground transition hover:bg-canvas-subtle focus:outline-none focus:ring-2 focus:ring-movexum-pastell-lila dark:focus:ring-movexum-morklila disabled:cursor-not-allowed disabled:opacity-50';
export const BTN_GHOST =
  'inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-foreground-muted transition hover:bg-canvas-muted hover:text-foreground focus:outline-none focus:ring-2 focus:ring-movexum-pastell-lila dark:focus:ring-movexum-morklila disabled:opacity-50';
export const BTN_DANGER =
  'inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-movexum-morkorange transition hover:bg-movexum-pastell-orange dark:text-movexum-pastell-orange dark:hover:bg-movexum-morkorange/60 focus:outline-none focus:ring-2 focus:ring-movexum-pastell-lila dark:focus:ring-movexum-morklila disabled:opacity-50';
export const INPUT =
  'w-full rounded-xl border border-default bg-surface px-3 py-2.5 text-sm text-foreground placeholder:text-foreground-subtle focus:border-strong focus:outline-none focus:ring-2 focus:ring-movexum-pastell-lila dark:focus:ring-movexum-morklila disabled:opacity-60';
export const LABEL = 'mb-1.5 block text-xs font-semibold text-foreground-muted';
export const CARD = 'rounded-[20px] border border-default bg-surface';

export function IconTile({
  icon,
  tone = 'blue',
  size = 'md'
}: {
  icon: string;
  tone?: HrTone;
  size?: 'sm' | 'md' | 'lg';
}) {
  const box = size === 'lg' ? 'h-11 w-11 rounded-full' : size === 'sm' ? 'h-8 w-8 rounded-full' : 'h-10 w-10 rounded-full';
  const px = size === 'lg' ? 20 : size === 'sm' ? 15 : 18;
  return (
    <span className={`inline-flex shrink-0 items-center justify-center ${box} ${HR_TONE_TILE[tone]}`} aria-hidden>
      <Icon name={icon} size={px} stroke={1.7} />
    </span>
  );
}

export function HrCard({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <section className={`${CARD} p-5 ${className}`}>{children}</section>;
}

/** Rubrik för ett kort eller avsnitt: ikonruta + titel + valfri text till höger. */
export function CardTitle({
  icon,
  tone,
  title,
  hint,
  action
}: {
  icon: string;
  tone?: HrTone;
  title: string;
  hint?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex items-start gap-3">
      <IconTile icon={icon} tone={tone} />
      <div className="min-w-0 flex-1">
        <h2 className="text-base font-semibold text-foreground">{title}</h2>
        {hint && <p className="mt-0.5 text-[13px] leading-snug text-foreground-muted">{hint}</p>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

/** Rund mätare. `value`/`max` avgör fyllnaden; texten i mitten kommer utifrån. */
export function Ring({
  value,
  max,
  tone = 'blue',
  size = 112,
  children
}: {
  value: number;
  max: number;
  tone?: HrTone;
  size?: number;
  children: ReactNode;
}) {
  const stroke = 6;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const ratio = max > 0 ? Math.min(1, Math.max(0, value / max)) : 0;
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90" aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--color-canvas-muted)" strokeWidth={stroke} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={HR_TONE_VAR[tone]}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={`${c * ratio} ${c}`}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center leading-tight">{children}</div>
    </div>
  );
}

/** Liggande stapel med flera delar (t.ex. uttaget · bokat · väntar · kvar). */
export function SegmentBar({
  segments,
  total
}: {
  segments: Array<{ value: number; color: string; label: string }>;
  total: number;
}) {
  const sum = Math.max(total, segments.reduce((n, s) => n + s.value, 0), 0.0001);
  return (
    <div>
      <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-canvas-muted" role="img" aria-label={segments.map((s) => `${s.label} ${s.value}`).join(', ')}>
        {segments.map((s) =>
          s.value > 0 ? <span key={s.label} style={{ width: `${(s.value / sum) * 100}%`, background: s.color }} /> : null
        )}
      </div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-foreground-muted">
        {segments.map((s) => (
          <span key={s.label} className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full" style={{ background: s.color }} />
            {s.label}
          </span>
        ))}
      </div>
    </div>
  );
}

export type ChipTone = 'neutral' | 'green' | 'yellow' | 'orange' | 'blue' | 'purple';

const CHIP: Record<ChipTone, string> = {
  neutral: 'bg-canvas-muted text-foreground-muted',
  green: 'bg-movexum-pastell-gron text-movexum-morkgron dark:bg-movexum-morkgron/70 dark:text-movexum-pastell-gron',
  yellow: 'bg-movexum-pastell-gul text-movexum-morkgul dark:bg-movexum-morkgul/25 dark:text-movexum-gul',
  orange: 'bg-movexum-pastell-orange text-movexum-morkorange dark:bg-movexum-morkorange/70 dark:text-movexum-pastell-orange',
  // Blått och lila är inga statusfärger (§ 2.3) — de visas neutralt.
  blue: 'bg-canvas-muted text-foreground',
  purple: 'bg-canvas-muted text-foreground'
};

export function StatusChip({ tone = 'neutral', children }: { tone?: ChipTone; children: ReactNode }) {
  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-semibold ${CHIP[tone]}`}>
      {children}
    </span>
  );
}

/** Statusfärg: väntar = gul, godkänt/klart = grön, avslaget = orange (ingen röd, § 2.3). */
export function statusTone(status: string): ChipTone {
  if (status === 'pending' || status === 'planned' || status === 'investigating' || status === 'action') return 'yellow';
  if (status === 'approved' || status === 'completed' || status === 'closed' || status === 'held') return 'green';
  if (status === 'declined') return 'orange';
  if (status === 'reported' || status === 'active') return 'blue';
  return 'neutral';
}

export function EmptyState({ icon, title, text, action }: { icon: string; title: string; text?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center rounded-2xl border border-dashed border-default bg-canvas-subtle px-6 py-10 text-center">
      <IconTile icon={icon} tone="ink" />
      <p className="mt-3 text-sm font-semibold text-foreground">{title}</p>
      {text && <p className="mt-1 max-w-md text-[13px] text-foreground-muted">{text}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Notice({
  tone = 'yellow',
  icon = 'alert',
  children
}: {
  tone?: 'yellow' | 'orange' | 'blue' | 'green';
  icon?: string;
  children: ReactNode;
}) {
  const cls =
    tone === 'orange'
      ? 'border-movexum-orange/40 bg-movexum-pastell-orange text-movexum-morkorange dark:bg-movexum-morkorange/50 dark:text-movexum-pastell-orange'
      : tone === 'blue'
        ? 'border-default bg-canvas-subtle text-foreground-muted [&_strong]:text-foreground'
        : tone === 'green'
          ? 'border-movexum-gron/40 bg-movexum-pastell-gron text-movexum-morkgron dark:bg-movexum-morkgron/60 dark:text-movexum-pastell-gron'
          : 'border-movexum-gul/60 bg-movexum-pastell-gul text-movexum-morkorange dark:bg-movexum-morkgul/20 dark:text-movexum-gul';
  return (
    <div className={`flex items-start gap-2.5 rounded-xl border px-3.5 py-3 text-[13px] leading-snug ${cls}`} role="status">
      <Icon name={icon} size={16} className="mt-0.5 shrink-0" />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** Ett kort på översikten: en del av modulen med ikon, text och läge. */
export function PartCard({
  href,
  icon,
  tone,
  title,
  text,
  status,
  badge
}: {
  href: string;
  icon: string;
  tone: HrTone;
  title: string;
  text: string;
  status?: ReactNode;
  badge?: number;
}) {
  void tone;
  return (
    <Link
      href={href}
      className="group relative flex flex-col border-t border-default py-5 pr-2 transition focus:outline-none focus-visible:ring-2 focus-visible:ring-movexum-pastell-lila dark:focus-visible:ring-movexum-morklila"
    >
      <div className="flex items-center justify-between gap-3">
        <Icon name={icon} size={20} stroke={1.6} className="text-foreground-muted transition group-hover:text-foreground" />
        {badge ? (
          <span className="inline-flex min-w-6 items-center justify-center rounded-full bg-foreground px-2 py-0.5 text-[11px] font-bold tabular-nums text-foreground-inverse">
            {badge}
          </span>
        ) : (
          <Icon
            name="arrow"
            size={15}
            className="text-foreground-subtle opacity-0 transition group-hover:translate-x-0.5 group-hover:opacity-100"
          />
        )}
      </div>
      <h3 className="mt-3 font-heading text-[17px] font-semibold tracking-tight text-foreground group-hover:underline group-hover:decoration-1 group-hover:underline-offset-4">
        {title}
      </h3>
      <p className="mt-1 text-[13.5px] leading-snug text-foreground-muted">{text}</p>
      {status && <div className="mt-auto pt-3 text-[12.5px] font-medium text-foreground">{status}</div>}
    </Link>
  );
}

/** Initialer i en rund ruta. */
export function PersonBadge({ name, size = 36 }: { name: string; size?: number }) {
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? '')
    .join('');
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center rounded-full bg-canvas-muted font-semibold text-foreground"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.36) }}
      aria-hidden
    >
      {initials || '?'}
    </span>
  );
}

export function BackLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-link hover:underline">
      <Icon name="back" size={14} />
      {children}
    </Link>
  );
}
