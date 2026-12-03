'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { SlideBlockKey } from '@/lib/documents/types';
import { Icon } from '@/components/proto/Icon';

// Dra och släpp i dokumentpanelen (§ 64.6). Dokumentet är en struktur, så en
// flytt byter plats i strukturen: ordningen i en lista (punkter, nyckeltal,
// tabellrader), blockens ordning på bilden, bildernas ordning — eller vilken
// bild något hör till (släpp på en bild i listen). Det som dras är ALLTID ett
// handtag (grip): texten bredvid förblir markerbar och redigerbar.
//
// HTML5-dragning: nyttolasten ligger i React (dataTransfer går inte att läsa
// under dragover), och dataTransfer bär bara en egen typ så att ett textfält
// aldrig tar emot en släppt punkt som text.

export type DragItem =
  | { type: 'slide'; index: number }
  | { type: 'bullet'; index: number; list: string }
  | { type: 'kpi'; index: number; list: string }
  | { type: 'row'; index: number; list: string }
  | { type: 'block'; key: SlideBlockKey };

export type DropPlace = 'before' | 'after';

interface DocDnd {
  item: DragItem | null;
  begin: (item: DragItem) => void;
  end: () => void;
}

const Ctx = createContext<DocDnd | null>(null);
const DND_MIME = 'application/x-movexum-doc';

export function DocDndProvider({ children, onBegin }: { children: React.ReactNode; onBegin?: () => void }) {
  const [item, setItem] = useState<DragItem | null>(null);
  const onBeginRef = useRef(onBegin);
  onBeginRef.current = onBegin;
  const begin = useCallback((next: DragItem) => {
    onBeginRef.current?.();
    setItem(next);
  }, []);
  const end = useCallback(() => setItem(null), []);
  // En dragning som avbryts utanför fönstret (Esc, släpp i annan app) ger inte
  // alltid dragend på handtaget om det hunnit ritas om — städa på fönstret.
  useEffect(() => {
    if (!item) return;
    const stop = () => setItem(null);
    window.addEventListener('dragend', stop);
    window.addEventListener('drop', stop);
    return () => {
      window.removeEventListener('dragend', stop);
      window.removeEventListener('drop', stop);
    };
  }, [item]);
  const value = useMemo(() => ({ item, begin, end }), [item, begin, end]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useDocDnd(): DocDnd | null {
  return useContext(Ctx);
}

/** Dokumentets yta (`.mx-doc`) — märks medan något dras så textfälten släpper igenom pekaren. */
export function DocSurface({ className, children, ...rest }: React.HTMLAttributes<HTMLDivElement>) {
  const dnd = useDocDnd();
  return (
    <div className={className} data-dragging-doc={dnd?.item ? 'true' : undefined} {...rest}>
      {children}
    </div>
  );
}

/** Före eller efter målet — avgörs av pekaren mot målets mitt. */
export function placeFromPointer(e: React.DragEvent, axis: 'x' | 'y'): DropPlace {
  const r = e.currentTarget.getBoundingClientRect();
  return axis === 'x' ? (e.clientX < r.left + r.width / 2 ? 'before' : 'after') : e.clientY < r.top + r.height / 2 ? 'before' : 'after';
}

interface GripProps {
  item: DragItem;
  /** Vad som flyttas, i bestämd form ("punkten", "diagrammet"). */
  label: string;
  /** Flytta ett steg med piltangenterna (−1 = tidigare, +1 = senare). */
  onStep?: (delta: -1 | 1) => void;
  /** Riktningen piltangenterna följer. */
  axis?: 'x' | 'y';
  className?: string;
  style?: React.CSSProperties;
}

/**
 * Handtaget man drar i. Elementet det sitter i (närmaste `[data-drag-item]`)
 * följer med som dragbild. Går också att nå med tangentbordet: piltangenterna
 * flyttar ett steg i taget.
 */
export function Grip({ item, label, onStep, axis = 'y', className = '', style }: GripProps) {
  const dnd = useDocDnd();
  if (!dnd) return null;
  const keys = axis === 'x' ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
  const hint = onStep ? ` — dra, eller använd piltangenterna` : ' — dra till en annan plats';
  return (
    <span
      role="button"
      tabIndex={0}
      draggable
      className={`mx-doc-grip ${className}`}
      style={style}
      title={`Flytta ${label}${hint}`}
      aria-label={`Flytta ${label}${hint}`}
      data-grip={gripId(item)}
      onDragStart={(e) => {
        e.stopPropagation();
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData(DND_MIME, item.type);
        const host = e.currentTarget.closest<HTMLElement>('[data-drag-item]');
        if (host) {
          const r = host.getBoundingClientRect();
          e.dataTransfer.setDragImage(host, Math.max(0, e.clientX - r.left), Math.max(0, e.clientY - r.top));
        }
        // Vänta ett varv: ändras DOM:en i samma händelse avbryter Chrome dragningen.
        requestAnimationFrame(() => dnd.begin(item));
      }}
      onDragEnd={() => dnd.end()}
      onKeyDown={(e) => {
        if (!onStep || !keys.includes(e.key)) return;
        e.preventDefault();
        e.stopPropagation();
        const delta = e.key === keys[0] ? -1 : 1;
        onStep(delta);
        // Fokus följer med det som flyttades.
        const root = e.currentTarget.closest('.mx-doc') ?? document;
        const next = gripId('index' in item ? ({ ...item, index: item.index + delta } as DragItem) : item);
        requestAnimationFrame(() => root.querySelector<HTMLElement>(`[data-grip="${CSS.escape(next)}"]`)?.focus());
      }}
    >
      <Icon name="grip" size={12} />
    </span>
  );
}

function gripId(item: DragItem): string {
  if (item.type === 'block') return `block-${item.key}`;
  if (item.type === 'slide') return `slide-${item.index}`;
  return `${item.type}-${item.list}-${item.index}`;
}

/**
 * Sorterbar lista: ger varje rad dess släpp-hanterare och markering. `list`
 * skiljer listor av samma sort åt (två punktlistor i en rapport), så en punkt
 * bara kan släppas i sin egen lista.
 */
export function useSortable(
  type: 'bullet' | 'kpi' | 'row',
  list: string,
  count: number,
  onReorder: ((from: number, before: number) => void) | undefined,
  axis: 'x' | 'y' = 'y'
) {
  const dnd = useDocDnd();
  const [over, setOver] = useState<{ index: number; place: DropPlace } | null>(null);
  const item = dnd?.item;
  const active = !!onReorder && !!item && item.type === type && item.list === list;
  const from = active && item && 'index' in item ? item.index : -1;
  const overRef = useRef(over);
  overRef.current = over;

  useEffect(() => {
    if (!active) setOver(null);
  }, [active]);

  const enabled = !!dnd && !!onReorder && count > 1;

  function itemProps(index: number) {
    if (!active) return { 'data-drag-item': '' } as const;
    return {
      'data-drag-item': '',
      'data-dragging': index === from ? 'true' : undefined,
      'data-drop': over?.index === index ? over.place : undefined,
      'data-drop-axis': axis,
      onDragOver: (e: React.DragEvent) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        const place = placeFromPointer(e, axis);
        const cur = overRef.current;
        if (!cur || cur.index !== index || cur.place !== place) setOver({ index, place });
      },
      onDragLeave: (e: React.DragEvent) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        if (overRef.current?.index === index) setOver(null);
      },
      onDrop: (e: React.DragEvent) => {
        e.preventDefault();
        e.stopPropagation();
        const place = placeFromPointer(e, axis);
        setOver(null);
        dnd?.end();
        if (from >= 0) onReorder?.(from, place === 'before' ? index : index + 1);
      }
    };
  }

  /** Flytt med tangentbordet: ett steg tidigare eller senare. */
  function step(index: number) {
    if (!onReorder) return undefined;
    return (delta: -1 | 1) => {
      const to = index + delta;
      if (to < 0 || to >= count) return;
      onReorder(index, delta < 0 ? to : to + 1);
    };
  }

  return { enabled, itemProps, step };
}
