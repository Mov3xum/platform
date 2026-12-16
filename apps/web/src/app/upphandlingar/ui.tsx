import Link from 'next/link';
import type { ReactNode } from 'react';
import {
  CALLOFF_PHASE_LABELS,
  PROCUREMENT_STATUS_LABELS,
  type CalloffPhase,
  type ProcurementStatus
} from '@platform/shared';

/**
 * Små delade presentationsbitar för upphandlingsmodulen (§ 39). Bara
 * semantiska tokens + Movexums statusfärger (grön/gul/orange — aldrig röd).
 */

export const inputClass =
  'w-full rounded-xl border border-default bg-surface px-3 py-2 text-sm text-foreground outline-none transition focus:border-strong focus:ring-2 focus:ring-foreground/15 dark:focus:ring-movexum-vit/30';
export const labelClass = 'mb-1 block text-xs font-semibold text-foreground-muted';
export const btnPrimary =
  'inline-flex items-center gap-1.5 rounded-full bg-brand px-4 py-2 text-sm font-semibold text-brand-foreground transition hover:bg-brand-hover disabled:opacity-60';
export const btnGhost =
  'inline-flex items-center gap-1.5 rounded-full border border-default bg-surface px-3 py-1.5 text-sm font-medium text-foreground-muted transition hover:bg-canvas-subtle disabled:opacity-60';

const STATUS_TONE: Record<ProcurementStatus, string> = {
  planning: 'bg-canvas-muted text-foreground-muted',
  tender_open: 'bg-canvas-muted text-foreground dark:bg-movexum-vit/8 dark:text-movexum-vit',
  evaluation: 'bg-movexum-pastell-orange text-movexum-morkorange dark:bg-movexum-morkorange/40 dark:text-movexum-pastell-orange',
  awarded: 'bg-canvas-muted text-foreground dark:bg-movexum-vit/8 dark:text-movexum-vit',
  active: 'bg-canvas-muted text-foreground dark:bg-movexum-vit/8 dark:text-movexum-vit',
  ended: 'bg-canvas-muted text-foreground-subtle',
  cancelled: 'bg-movexum-pastell-orange text-movexum-morkorange dark:bg-movexum-morkorange/40 dark:text-movexum-pastell-orange'
};

const PHASE_TONE: Record<CalloffPhase, string> = {
  planned: 'bg-canvas-muted text-foreground-muted',
  setup: 'bg-canvas-muted text-foreground dark:bg-movexum-vit/8 dark:text-movexum-vit',
  coaching: 'bg-canvas-muted text-foreground dark:bg-movexum-vit/8 dark:text-movexum-vit',
  awaiting_report: 'bg-movexum-pastell-orange text-movexum-morkorange dark:bg-movexum-morkorange/40 dark:text-movexum-pastell-orange',
  awaiting_evaluation: 'bg-movexum-pastell-orange text-movexum-morkorange dark:bg-movexum-morkorange/40 dark:text-movexum-pastell-orange',
  done: 'bg-canvas-muted text-foreground dark:bg-movexum-vit/8 dark:text-movexum-vit',
  cancelled: 'bg-movexum-pastell-orange text-movexum-morkorange dark:bg-movexum-morkorange/40 dark:text-movexum-pastell-orange'
};

export function StatusChip({ status }: { status: ProcurementStatus }) {
  return (
    <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${STATUS_TONE[status] ?? STATUS_TONE.planning}`}>
      {PROCUREMENT_STATUS_LABELS[status] ?? status}
    </span>
  );
}

export function PhaseChip({ phase }: { phase: CalloffPhase }) {
  return (
    <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${PHASE_TONE[phase]}`}>
      {CALLOFF_PHASE_LABELS[phase]}
    </span>
  );
}

export function AlertChip({ label }: { label: string }) {
  return (
    <span className="inline-flex rounded-full bg-movexum-pastell-orange px-2 py-0.5 text-[11px] font-semibold text-movexum-morkorange dark:bg-movexum-morkorange/40 dark:text-movexum-pastell-orange">
      {label}
    </span>
  );
}

export function ExcellenceChip() {
  return (
    <span className="inline-flex rounded-full bg-movexum-pastell-orange px-2 py-0.5 text-[11px] font-semibold text-movexum-morkorange dark:bg-movexum-morkorange/40 dark:text-movexum-pastell-orange">
      Excellens
    </span>
  );
}

export function Notice({ kind, children }: { kind: 'error' | 'warning' | 'notice'; children: ReactNode }) {
  const tone =
    kind === 'error'
      ? 'border-movexum-orange/40 bg-movexum-pastell-orange text-movexum-morkorange dark:bg-movexum-morkorange/30 dark:text-movexum-pastell-orange'
      : kind === 'warning'
        ? 'border-movexum-orange/40 bg-movexum-pastell-orange text-movexum-morkorange dark:bg-movexum-morkorange/30 dark:text-movexum-pastell-orange'
        : 'border-foreground/40 bg-canvas-muted text-foreground dark:bg-movexum-vit/6 dark:text-movexum-vit';
  return <div className={`rounded-xl border px-3 py-2 text-sm ${tone}`}>{children}</div>;
}

export function Panel({ title, meta, actions, children, id }: { title: string; meta?: ReactNode; actions?: ReactNode; children: ReactNode; id?: string }) {
  return (
    <section id={id} className="scroll-mt-24 rounded-3xl border border-default bg-surface p-5 shadow-sm shadow-movexum-svart/5">
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <h2 className="text-base font-semibold text-foreground">{title}</h2>
        {meta}
        <span className="flex-1" />
        {actions}
      </div>
      {children}
    </section>
  );
}

export function AiBanner() {
  return (
    <p className="text-xs text-foreground-subtle">
      AI-utläsning drivs av Mistral / Le Chat (Frankrike, EU-suveränt). Genererat av AI – verifiera innan
      du sparar. Ladda inte upp personuppgifter.
    </p>
  );
}

export function fmtDate(v?: string | null): string {
  return v ? v.slice(0, 10) : '–';
}

export function fmtSek(v?: number | null): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '–';
  return `${Math.round(v).toLocaleString('sv-SE')} kr`;
}

export function BackLink({ href, label }: { href: string; label: string }) {
  return (
    <Link href={href} className="text-sm text-link hover:underline">
      ← {label}
    </Link>
  );
}
