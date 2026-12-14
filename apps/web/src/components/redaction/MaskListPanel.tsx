'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  REDACTION_BASIS_LABELS,
  formatPageRanges,
  summarizeRedactionMasks,
  type RedactionMask
} from '@platform/shared';
import { Icon } from '@/components/proto';
import { SidePanel, btnGhost } from './ui';

/**
 * Alla maskningar i ärendet, sida för sida (CLAUDE.md § 71.10). Härifrån
 * tas en felaktig ruta bort — en i taget, en hel sidas rutor eller alla.
 * Varje borttagning är ett ångra-steg i editorn.
 */
export function MaskListPanel({
  masks,
  selectedId,
  disabled,
  describe,
  onShow,
  onRemove
}: {
  masks: RedactionMask[];
  selectedId: string | null;
  disabled: boolean;
  /** Texten under rutan — visas i listan så att man ser VAD rutan täcker. */
  describe?: (mask: RedactionMask) => Promise<string>;
  onShow: (mask: RedactionMask) => void;
  onRemove: (ids: string[]) => void;
}) {
  const summary = useMemo(() => summarizeRedactionMasks(masks), [masks]);
  const [open, setOpen] = useState(false);
  // Texten under varje ruta, nycklad på rutans läge (en flyttad ruta läses om).
  const [texts, setTexts] = useState<Record<string, string>>({});
  const keyOf = (m: RedactionMask) => `${m.id}:${m.page}:${m.x.toFixed(3)}:${m.y.toFixed(3)}:${m.w.toFixed(3)}:${m.h.toFixed(3)}`;
  useEffect(() => {
    if (!open || !describe) return;
    let cancelled = false;
    (async () => {
      for (const m of masks) {
        const key = keyOf(m);
        if (cancelled || key in texts) continue;
        const text = await describe(m).catch(() => '');
        if (cancelled) return;
        setTexts((prev) => (key in prev ? prev : { ...prev, [key]: text.replace(/\s+/g, ' ').trim().slice(0, 80) }));
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, masks, describe]);
  const byPage = useMemo(() => {
    const map = new Map<number, RedactionMask[]>();
    for (const m of masks) {
      const list = map.get(m.page) ?? [];
      list.push(m);
      map.set(m.page, list);
    }
    return [...map.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([page, list]) => ({ page, list: [...list].sort((a, b) => a.y - b.y || a.x - b.x) }));
  }, [masks]);

  return (
    <SidePanel title={`Maskningar · ${summary.total}`}>
      {summary.total === 0 ? (
        <p className="text-sm text-foreground-subtle">Inga maskningar än.</p>
      ) : (
        <>
          <ul className="space-y-1 text-sm">
            {summary.byBasis.map((b) => (
              <li key={b.basis}>
                <span className="font-semibold text-foreground">{b.label}</span>{' '}
                <span className="mx-tnum text-foreground-muted">
                  {b.count} st · s. {formatPageRanges(b.pages)}
                </span>
              </li>
            ))}
          </ul>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button type="button" className={btnGhost} onClick={() => setOpen((v) => !v)} aria-expanded={open}>
              <Icon name="chevdown" size={12} className={open ? 'rotate-180' : ''} /> {open ? 'Dölj listan' : 'Visa och ta bort'}
            </button>
            {open && (
              <button
                type="button"
                className={btnGhost}
                disabled={disabled}
                onClick={() => {
                  if (window.confirm(`Ta bort alla ${masks.length} maskningar? Du kan ångra efteråt.`)) {
                    onRemove(masks.map((m) => m.id));
                  }
                }}
              >
                <Icon name="trash" size={12} /> Ta bort alla
              </button>
            )}
          </div>
          {open && (
            <div className="mt-3 max-h-80 space-y-3 overflow-y-auto pr-1">
              {byPage.map((group) => (
                <div key={group.page}>
                  <div className="flex items-center gap-2 text-xs">
                    <span className="mx-tnum font-semibold text-foreground">Sidan {group.page}</span>
                    <span className="text-foreground-subtle">{group.list.length} st</span>
                    <span className="flex-1" />
                    {group.list.length > 1 && (
                      <button
                        type="button"
                        className="text-foreground-muted hover:text-foreground hover:underline disabled:opacity-50"
                        disabled={disabled}
                        onClick={() => {
                          if (window.confirm(`Ta bort alla ${group.list.length} maskningar på sidan ${group.page}?`)) {
                            onRemove(group.list.map((m) => m.id));
                          }
                        }}
                      >
                        Ta bort sidans
                      </button>
                    )}
                  </div>
                  <ul className="mt-1 space-y-0.5">
                    {group.list.map((m, i) => {
                      const whole = m.w > 0.98 && m.h > 0.98;
                      const under = texts[keyOf(m)];
                      return (
                        <li
                          key={m.id}
                          className={`flex items-center gap-2 rounded-lg px-1.5 py-1 text-xs ${
                            m.id === selectedId ? 'bg-canvas-muted' : ''
                          }`}
                        >
                          <button
                            type="button"
                            className="min-w-0 flex-1 truncate text-left text-foreground-muted hover:text-foreground hover:underline"
                            onClick={() => onShow(m)}
                            title="Visa rutan på sidan"
                          >
                            <span className="mx-tnum text-foreground-subtle">{i + 1}.</span>{' '}
                            {whole ? 'Hela sidan' : under ? `”${under}”` : `Ruta ${Math.round(m.y * 100)} % ned på sidan`}
                            {' · '}
                            {REDACTION_BASIS_LABELS[m.basis]}
                            {m.origin ? ' · från förslag' : ''}
                          </button>
                          <button
                            type="button"
                            className="shrink-0 text-movexum-morkorange hover:underline disabled:opacity-50 dark:text-movexum-orange"
                            disabled={disabled}
                            onClick={() => onRemove([m.id])}
                            aria-label={`Ta bort maskning ${i + 1} på sidan ${group.page}`}
                          >
                            Ta bort
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </SidePanel>
  );
}
