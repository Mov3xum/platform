'use client';

import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import {
  REDACTION_BASIS_LABELS,
  REDACTION_MIN_SIZE,
  REDACTION_SUGGESTION_CATEGORY_LABELS,
  type RedactionMask,
  type RedactionSuggestion
} from '@platform/shared';
import type { TextHit } from './pdf-client';

export interface MaskRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

type Drag =
  | { mode: 'draw'; ax: number; ay: number }
  | { mode: 'resize'; id: string; ax: number; ay: number; began: boolean }
  | { mode: 'move'; id: string; dx: number; dy: number; w: number; h: number; began: boolean };

function clamp01(n: number): number {
  return n < 0 ? 0 : n > 1 ? 1 : n;
}

function rectFrom(ax: number, ay: number, bx: number, by: number): MaskRect {
  return { x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(bx - ax), h: Math.abs(by - ay) };
}

const HANDLES = [
  { key: 'nw', className: '-left-1.5 -top-1.5 cursor-nwse-resize' },
  { key: 'ne', className: '-right-1.5 -top-1.5 cursor-nesw-resize' },
  { key: 'sw', className: '-bottom-1.5 -left-1.5 cursor-nesw-resize' },
  { key: 'se', className: '-bottom-1.5 -right-1.5 cursor-nwse-resize' }
] as const;

/**
 * Maskningarna på en sida. Dra på sidan för att rita en ny ruta, dra i en
 * ruta för att flytta den och i ett hörn för att ändra storlek. Rutorna är
 * andelar av sidan, så de ligger rätt oavsett zoom.
 */
export function MaskLayer({
  masks,
  hits,
  suggestions = [],
  selectedSuggestionId = null,
  onSelectSuggestion,
  onAcceptSuggestion,
  onDismissSuggestion,
  selectedId,
  solid,
  readOnly,
  touchDraw = false,
  onSelect,
  onCreate,
  onBegin,
  onUpdate,
  onRemove
}: {
  masks: RedactionMask[];
  hits: TextHit[];
  /**
   * AI-förslag som väntar på ställningstagande (§ 71.7). De ritas streckade
   * och maskas aldrig — bara en godkänd ruta blir en maskning.
   */
  suggestions?: RedactionSuggestion[];
  selectedSuggestionId?: string | null;
  onSelectSuggestion?: (id: string | null) => void;
  onAcceptSuggestion?: (id: string) => void;
  onDismissSuggestion?: (id: string) => void;
  selectedId: string | null;
  /** Visa rutorna helsvarta, som i den färdiga filen. */
  solid: boolean;
  readOnly: boolean;
  /**
   * Pekskärm: när läget är på ritar ett finger en ruta; annars rullar det
   * sidan. Befintliga rutor kan alltid flyttas med fingret.
   */
  touchDraw?: boolean;
  onSelect: (id: string | null) => void;
  onCreate: (rect: MaskRect) => void;
  /** Anropas en gång innan en flytt eller storleksändring börjar (ångra-steg). */
  onBegin: () => void;
  onUpdate: (id: string, rect: MaskRect) => void;
  /** Tar bort en ruta (knappen på den valda rutan). */
  onRemove?: (id: string) => void;
}) {
  const layerRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<Drag | null>(null);
  const [draft, setDraft] = useState<MaskRect | null>(null);

  function pos(e: ReactPointerEvent): { x: number; y: number } {
    const r = layerRef.current!.getBoundingClientRect();
    return { x: clamp01((e.clientX - r.left) / r.width), y: clamp01((e.clientY - r.top) / r.height) };
  }

  function onPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    if (readOnly || e.button !== 0) return;
    const target = e.target as HTMLElement;
    // Ett förslag väljs med ett klick — det flyttas inte och startar ingen ny ruta.
    const suggestionEl = target.closest<HTMLElement>('[data-suggestion]');
    if (suggestionEl) {
      if (!target.closest('button')) {
        onSelect(null);
        onSelectSuggestion?.(suggestionEl.dataset.suggestion ?? null);
      }
      return;
    }
    const maskEl = target.closest<HTMLElement>('[data-mask]');
    // Knappen på en vald ruta (Ta bort) sköter sig själv — den startar ingen flytt.
    if (maskEl && target.closest('button')) return;
    const maskId = maskEl?.dataset.mask ?? null;
    const handle = target.dataset.handle ?? null;
    const p = pos(e);
    if (maskId) {
      const m = masks.find((x) => x.id === maskId);
      if (!m) return;
      onSelectSuggestion?.(null);
      onSelect(maskId);
      if (handle) {
        // Storleksändring = rita om rutan från det motsatta hörnet.
        const ax = handle.includes('w') ? m.x + m.w : m.x;
        const ay = handle.includes('n') ? m.y + m.h : m.y;
        dragRef.current = { mode: 'resize', id: maskId, ax, ay, began: false };
      } else {
        dragRef.current = { mode: 'move', id: maskId, dx: p.x - m.x, dy: p.y - m.y, w: m.w, h: m.h, began: false };
      }
    } else {
      // Pekskärm: dra på sidan rullar dokumentet om inte ritläget är på.
      if (e.pointerType === 'touch' && !touchDraw) return;
      onSelect(null);
      onSelectSuggestion?.(null);
      dragRef.current = { mode: 'draw', ax: p.x, ay: p.y };
      setDraft({ x: p.x, y: p.y, w: 0, h: 0 });
    }
    layerRef.current?.setPointerCapture(e.pointerId);
    e.preventDefault();
  }

  function onPointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag) return;
    const p = pos(e);
    if (drag.mode === 'draw') {
      setDraft(rectFrom(drag.ax, drag.ay, p.x, p.y));
      return;
    }
    if (!drag.began) {
      drag.began = true;
      onBegin();
    }
    if (drag.mode === 'resize') {
      const rect = rectFrom(drag.ax, drag.ay, p.x, p.y);
      if (rect.w >= REDACTION_MIN_SIZE && rect.h >= REDACTION_MIN_SIZE) onUpdate(drag.id, rect);
      return;
    }
    const x = Math.min(Math.max(0, p.x - drag.dx), 1 - drag.w);
    const y = Math.min(Math.max(0, p.y - drag.dy), 1 - drag.h);
    onUpdate(drag.id, { x, y, w: drag.w, h: drag.h });
  }

  function onPointerUp(e: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    dragRef.current = null;
    if (layerRef.current?.hasPointerCapture(e.pointerId)) layerRef.current.releasePointerCapture(e.pointerId);
    if (drag?.mode === 'draw') {
      const p = pos(e);
      const rect = rectFrom(drag.ax, drag.ay, p.x, p.y);
      setDraft(null);
      if (rect.w >= REDACTION_MIN_SIZE && rect.h >= REDACTION_MIN_SIZE) onCreate(rect);
    }
  }

  const pct = (n: number) => `${n * 100}%`;

  return (
    <div
      ref={layerRef}
      className={`absolute inset-0 select-none ${touchDraw && !readOnly ? 'touch-none' : 'touch-pan-x touch-pan-y'} ${
        readOnly ? '' : 'cursor-crosshair'
      }`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      {hits.map((h, i) =>
        h.w > 0 ? (
          <div
            key={`hit-${i}`}
            className="pointer-events-none absolute bg-movexum-orange/40 outline outline-1 outline-movexum-morkorange"
            style={{ left: pct(h.x), top: pct(h.y), width: pct(h.w), height: pct(h.h) }}
          />
        ) : null
      )}
      {suggestions.map((sg) => {
        const selected = sg.id === selectedSuggestionId;
        const label = REDACTION_SUGGESTION_CATEGORY_LABELS[sg.category];
        return (
          <div
            key={sg.id}
            data-suggestion={sg.id}
            className={`absolute cursor-pointer touch-none border-2 border-dashed border-foreground ${
              selected ? 'bg-movexum-svart/30' : 'bg-movexum-svart/15'
            }`}
            style={{ left: pct(sg.x), top: pct(sg.y), width: pct(sg.w), height: pct(sg.h) }}
            title={`Förslag: ${label}${sg.reason ? ` — ${sg.reason}` : ''}`}
          >
            {selected && !readOnly && (
              <span className="absolute -top-8 left-0 z-10 flex items-center gap-1 whitespace-nowrap rounded-lg border border-default bg-surface p-1 text-[11px] font-semibold shadow-md shadow-movexum-svart/10">
                <button
                  type="button"
                  className="rounded-md bg-brand px-2 py-0.5 text-brand-foreground hover:bg-brand-hover"
                  onClick={() => onAcceptSuggestion?.(sg.id)}
                >
                  Maska
                </button>
                <button
                  type="button"
                  className="rounded-md px-2 py-0.5 text-foreground-muted hover:bg-canvas-muted"
                  onClick={() => onDismissSuggestion?.(sg.id)}
                >
                  Avvisa
                </button>
              </span>
            )}
          </div>
        );
      })}
      {masks.map((m) => {
        const selected = m.id === selectedId;
        return (
          <div
            key={m.id}
            data-mask={m.id}
            className={`absolute ${solid ? 'bg-movexum-svart' : 'bg-movexum-svart/60'} ${
              selected ? 'outline outline-2 outline-foreground' : ''
            } ${readOnly ? '' : 'cursor-move touch-none'}`}
            style={{ left: pct(m.x), top: pct(m.y), width: pct(m.w), height: pct(m.h) }}
            title={REDACTION_BASIS_LABELS[m.basis]}
          >
            {!solid && m.w > 0.12 && m.h > 0.018 && (
              <span className="pointer-events-none absolute left-1 top-0.5 truncate text-[10px] font-semibold text-movexum-vit">
                {REDACTION_BASIS_LABELS[m.basis]}
              </span>
            )}
            {selected && !readOnly && onRemove && (
              <span
                className={`absolute left-0 z-10 flex whitespace-nowrap rounded-lg border border-default bg-surface p-1 text-[11px] font-semibold shadow-md shadow-movexum-svart/10 ${
                  m.y < 0.05 ? 'top-full mt-1' : '-top-8'
                }`}
              >
                <button
                  type="button"
                  className="rounded-md px-2 py-0.5 text-movexum-morkorange hover:bg-movexum-pastell-orange dark:text-movexum-orange dark:hover:bg-movexum-morkorange/30"
                  onClick={() => onRemove(m.id)}
                >
                  Ta bort
                </button>
              </span>
            )}
            {selected &&
              !readOnly &&
              HANDLES.map((h) => (
                <span
                  key={h.key}
                  data-handle={h.key}
                  className={`absolute rounded-full border border-foreground bg-movexum-vit ${
                    touchDraw ? 'h-5 w-5' : 'h-3 w-3'
                  } ${h.className}`}
                />
              ))}
          </div>
        );
      })}
      {draft && (
        <div
          className="pointer-events-none absolute bg-movexum-svart/50 outline outline-1 outline-foreground"
          style={{ left: pct(draft.x), top: pct(draft.y), width: pct(draft.w), height: pct(draft.h) }}
        />
      )}
    </div>
  );
}
