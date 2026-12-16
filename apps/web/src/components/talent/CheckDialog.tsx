'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import type { StudentChecklistItem } from '@platform/shared';

/**
 * Rutan som visas innan studenten skickar (§ 54.6): vad som är ifyllt och
 * vad som saknas. Saknas något obligatoriskt går det inte att skicka; saknas
 * något valfritt får studenten välja att gå tillbaka eller skicka ändå.
 * Visar bara ja/nej per fält — aldrig värdena.
 */
export function CheckDialog({
  open,
  title,
  intro,
  items,
  children,
  confirmLabel,
  pending,
  onConfirm,
  onClose
}: {
  open: boolean;
  title: string;
  intro?: ReactNode;
  items: readonly StudentChecklistItem[];
  children?: ReactNode;
  confirmLabel: string;
  pending?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);

  const blocked = items.filter((i) => i.required && !i.done);
  const missing = items.filter((i) => !i.required && !i.done);
  const done = items.filter((i) => i.done);

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
      aria-labelledby="mx-check-title"
      style={{
        border: '1px solid var(--mx-line)',
        borderRadius: 20,
        padding: 0,
        margin: 'auto',
        maxHeight: 'calc(100dvh - 32px)',
        width: 'min(520px, calc(100vw - 32px))',
        background: 'var(--mx-paper)',
        color: 'var(--mx-ink)'
      }}
    >
      <div style={{ display: 'grid', gap: 14, padding: 24 }}>
        <h2 id="mx-check-title" className="mx-disp" style={{ fontSize: 20, fontWeight: 700, margin: 0 }}>
          {title}
        </h2>
        {intro ? <p style={{ margin: 0, fontSize: 14, lineHeight: 1.5, color: 'var(--mx-muted)' }}>{intro}</p> : null}
        {blocked.length > 0 ? (
          <CheckGroup heading="Måste fyllas i" tone="var(--movexum-morkorange)" mark="!" items={blocked} />
        ) : null}
        {missing.length > 0 ? <CheckGroup heading="Inte ifyllt (valfritt)" tone="var(--movexum-morkorange)" mark="–" items={missing} /> : null}
        {done.length > 0 ? <CheckGroup heading="Ifyllt" tone="var(--color-foreground)" mark="✓" items={done} /> : null}
        {children}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          <button type="button" className="mx-btn" onClick={onClose} disabled={pending}>
            Gå tillbaka
          </button>
          <button type="button" className="mx-btn mx-primary" onClick={onConfirm} disabled={pending || blocked.length > 0}>
            {pending ? 'Skickar…' : confirmLabel}
          </button>
        </div>
      </div>
    </dialog>
  );
}

function CheckGroup({ heading, tone, mark, items }: { heading: string; tone: string; mark: string; items: readonly StudentChecklistItem[] }) {
  return (
    <div>
      <span className="mx-label" style={{ color: tone }}>
        {heading}
      </span>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 4, fontSize: 14 }}>
        {items.map((i) => (
          <li key={i.key} style={{ display: 'flex', gap: 8 }}>
            <span aria-hidden style={{ color: tone, fontWeight: 700, width: 14, textAlign: 'center' }}>
              {mark}
            </span>
            {i.label}
          </li>
        ))}
      </ul>
    </div>
  );
}
