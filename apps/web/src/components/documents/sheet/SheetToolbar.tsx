'use client';

import { useEffect, useRef, useState } from 'react';
import type { CellFormatKind, CellStyle } from '@/lib/documents/types';
import { CELL_FORMATS, CELL_FORMAT_LABEL, SHEET_COLORS } from '@/lib/sheets/model';
import type { BorderMode } from '@/lib/sheets/ops';
import { Icon } from '@/components/proto/Icon';

// Kalkylbladets verktygsrad (§ 70.3). Ligger PÅ appens yta (inte dokumentets),
// så den bär appens färger och följer ljust/mörkt läge. Knapparna tar aldrig
// fokus från rutnätet (mousedown hindras), så tangentbordet fortsätter i cellen.

const BTN =
  'inline-flex h-7 min-w-7 shrink-0 items-center justify-center gap-1 rounded-md px-1.5 text-[12px] text-foreground-muted transition hover:bg-canvas-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40';
const BTN_ON = 'bg-canvas-muted text-foreground ring-1 ring-inset ring-strong';
const SEP = 'mx-1 h-5 w-px shrink-0 bg-[var(--color-border-default)]';
const MENU =
  'absolute left-0 top-full z-40 mt-1 min-w-44 overflow-hidden rounded-xl border border-default bg-surface py-1 text-[12.5px] text-foreground shadow-md shadow-movexum-svart/10';
const MENU_ITEM = 'flex w-full items-center gap-2 px-3 py-1.5 text-left transition hover:bg-canvas-muted disabled:opacity-40';

export interface ToolbarState {
  style: CellStyle;
  format: CellFormatKind;
  /** Rubrikrad på. */
  header: boolean;
  /** Första kolumnen låst. */
  frozen: boolean;
  filterOn: boolean;
  /** Aktiv cell hör till rubrikraden (talformat gäller inte där). */
  inHeader: boolean;
}

export interface ToolbarActions {
  toggle: (key: 'bold' | 'italic' | 'underline' | 'wrap') => void;
  align: (value: 'left' | 'center' | 'right') => void;
  color: (key: 'color' | 'fill', hex: string | null) => void;
  format: (value: CellFormatKind) => void;
  decimals: (delta: 1 | -1) => void;
  borders: (mode: BorderMode) => void;
  insert: (what: 'row-above' | 'row-below' | 'col-left' | 'col-right') => void;
  remove: (what: 'rows' | 'cols') => void;
  clear: (what: 'values' | 'formats' | 'all') => void;
  sort: (desc: boolean) => void;
  autoSum: () => void;
  toggleHeader: () => void;
  toggleFreeze: () => void;
  toggleFilter: () => void;
}

function keepFocus(e: React.MouseEvent) {
  e.preventDefault();
}

function Dropdown({
  label,
  title,
  children,
  disabled,
  wide
}: {
  label: React.ReactNode;
  title: string;
  children: (close: () => void) => React.ReactNode;
  disabled?: boolean;
  wide?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return (
    <span className="relative inline-flex shrink-0" ref={ref}>
      <button
        type="button"
        className={`${BTN} ${open ? BTN_ON : ''}`}
        title={title}
        aria-label={title}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onMouseDown={keepFocus}
        onClick={(e) => {
          // Verktygsraden rullar i sidled och klipper sitt innehåll — menyn
          // läggs därför fast mot fönstret under knappen.
          const r = e.currentTarget.getBoundingClientRect();
          setPos({ left: Math.max(8, Math.min(r.left, window.innerWidth - (wide ? 236 : 196))), top: r.bottom + 4 });
          setOpen((v) => !v);
        }}
      >
        {label}
        <Icon name="chevdown" size={10} />
      </button>
      {open && pos && (
        <div role="menu" className={`${MENU} ${wide ? 'w-56' : ''}`} style={{ position: 'fixed', left: pos.left, top: pos.top, marginTop: 0 }} onMouseDown={keepFocus}>
          {children(() => setOpen(false))}
        </div>
      )}
    </span>
  );
}

function Swatches({ current, onPick, noneLabel }: { current?: string; onPick: (hex: string | null) => void; noneLabel: string }) {
  return (
    <div className="p-2">
      <div className="grid grid-cols-6 gap-1.5">
        {SHEET_COLORS.map((c) => (
          <button
            key={c.hex}
            type="button"
            title={c.label}
            aria-label={c.label}
            aria-pressed={current === c.hex}
            onClick={() => onPick(c.hex)}
            className={`h-6 w-6 rounded-md border border-default transition hover:scale-110 ${current === c.hex ? 'ring-2 ring-foreground ring-offset-1 ring-offset-surface' : ''}`}
            style={{ backgroundColor: c.hex }}
          />
        ))}
      </div>
      <button type="button" className="mt-2 w-full rounded-md border border-default px-2 py-1 text-[12px] text-foreground-muted transition hover:border-strong hover:text-foreground" onClick={() => onPick(null)}>
        {noneLabel}
      </button>
    </div>
  );
}

export function SheetToolbar({ state, actions, disabled, children }: { state: ToolbarState; actions: ToolbarActions; disabled?: boolean; children?: React.ReactNode }) {
  const s = state.style;
  const btn = (on: boolean | undefined) => `${BTN} ${on ? BTN_ON : ''}`;
  return (
    <div className="flex shrink-0 items-center gap-0.5 overflow-x-auto border-b border-default bg-surface px-2 py-1" role="toolbar" aria-label="Formatering">
      <select
        className="h-7 shrink-0 rounded-md border border-default bg-surface px-1.5 text-[12px] text-foreground outline-none focus:border-strong focus:ring-2 focus:ring-movexum-pastell-lila dark:focus:ring-movexum-morklila disabled:opacity-40"
        value={state.format}
        disabled={disabled || state.inHeader}
        title="Talformat"
        aria-label="Talformat"
        onChange={(e) => actions.format(e.target.value as CellFormatKind)}
      >
        {CELL_FORMATS.map((f) => (
          <option key={f} value={f}>
            {CELL_FORMAT_LABEL[f]}
          </option>
        ))}
      </select>
      <button type="button" className={BTN} title="Färre decimaler" aria-label="Färre decimaler" disabled={disabled || state.inHeader} onMouseDown={keepFocus} onClick={() => actions.decimals(-1)}>
        <span className="mx-tnum text-[11px]">,0</span>
      </button>
      <button type="button" className={BTN} title="Fler decimaler" aria-label="Fler decimaler" disabled={disabled || state.inHeader} onMouseDown={keepFocus} onClick={() => actions.decimals(1)}>
        <span className="mx-tnum text-[11px]">,00</span>
      </button>
      <span className={SEP} />
      <button type="button" className={btn(s.bold)} title="Fet (Ctrl+B)" aria-label="Fet" aria-pressed={!!s.bold} disabled={disabled} onMouseDown={keepFocus} onClick={() => actions.toggle('bold')}>
        <Icon name="bold" size={13} />
      </button>
      <button type="button" className={btn(s.italic)} title="Kursiv (Ctrl+I)" aria-label="Kursiv" aria-pressed={!!s.italic} disabled={disabled} onMouseDown={keepFocus} onClick={() => actions.toggle('italic')}>
        <Icon name="italic" size={13} />
      </button>
      <button type="button" className={btn(s.underline)} title="Understruken (Ctrl+U)" aria-label="Understruken" aria-pressed={!!s.underline} disabled={disabled} onMouseDown={keepFocus} onClick={() => actions.toggle('underline')}>
        <Icon name="underline" size={13} />
      </button>
      <Dropdown
        title="Textfärg"
        disabled={disabled}
        wide
        label={
          <span className="flex flex-col items-center">
            <Icon name="text-color" size={13} />
          </span>
        }
      >
        {(close) => (
          <Swatches
            current={s.color}
            noneLabel="Standardfärg"
            onPick={(hex) => {
              actions.color('color', hex);
              close();
            }}
          />
        )}
      </Dropdown>
      <Dropdown title="Fyllningsfärg" disabled={disabled} wide label={<Icon name="paint-fill" size={13} />}>
        {(close) => (
          <Swatches
            current={s.fill}
            noneLabel="Ingen fyllning"
            onPick={(hex) => {
              actions.color('fill', hex);
              close();
            }}
          />
        )}
      </Dropdown>
      <Dropdown title="Kantlinjer" disabled={disabled} label={<Icon name="borders" size={13} />}>
        {(close) =>
          (
            [
              ['all', 'Alla kantlinjer'],
              ['outer', 'Ytterkant'],
              ['top', 'Övre kant'],
              ['bottom', 'Nedre kant'],
              ['none', 'Inga kantlinjer']
            ] as Array<[BorderMode, string]>
          ).map(([mode, label]) => (
            <button
              key={mode}
              type="button"
              role="menuitem"
              className={MENU_ITEM}
              onClick={() => {
                actions.borders(mode);
                close();
              }}
            >
              {label}
            </button>
          ))
        }
      </Dropdown>
      <span className={SEP} />
      {(['left', 'center', 'right'] as const).map((a) => (
        <button
          key={a}
          type="button"
          className={btn(s.align === a)}
          title={a === 'left' ? 'Vänsterställ' : a === 'center' ? 'Centrera' : 'Högerställ'}
          aria-label={a === 'left' ? 'Vänsterställ' : a === 'center' ? 'Centrera' : 'Högerställ'}
          aria-pressed={s.align === a}
          disabled={disabled}
          onMouseDown={keepFocus}
          onClick={() => actions.align(a)}
        >
          <Icon name={`align-${a}`} size={13} />
        </button>
      ))}
      <button type="button" className={btn(s.wrap)} title="Radbryt text" aria-label="Radbryt text" aria-pressed={!!s.wrap} disabled={disabled} onMouseDown={keepFocus} onClick={() => actions.toggle('wrap')}>
        <Icon name="wrap" size={13} />
      </button>
      <span className={SEP} />
      <button type="button" className={BTN} title="Autosumma: summera talen ovanför eller till vänster" aria-label="Autosumma" disabled={disabled} onMouseDown={keepFocus} onClick={actions.autoSum}>
        <Icon name="sigma" size={13} />
        <span className="hidden xl:inline">Summa</span>
      </button>
      <button type="button" className={BTN} title="Sortera stigande (A–Ö, minst först) på den markerade kolumnen" aria-label="Sortera stigande" disabled={disabled} onMouseDown={keepFocus} onClick={() => actions.sort(false)}>
        <Icon name="sort-asc" size={13} />
      </button>
      <button type="button" className={BTN} title="Sortera fallande (Ö–A, störst först) på den markerade kolumnen" aria-label="Sortera fallande" disabled={disabled} onMouseDown={keepFocus} onClick={() => actions.sort(true)}>
        <Icon name="sort-desc" size={13} />
      </button>
      <button
        type="button"
        className={btn(state.filterOn)}
        title={state.header ? 'Filter: visa bara vissa rader' : 'Filter kräver en rubrikrad'}
        aria-label="Filter"
        aria-pressed={state.filterOn}
        disabled={!state.header}
        onMouseDown={keepFocus}
        onClick={actions.toggleFilter}
      >
        <Icon name="filter" size={13} />
      </button>
      <span className={SEP} />
      <Dropdown title="Infoga rader och kolumner" disabled={disabled} label={<><Icon name="plus" size={12} /><span>Infoga</span></>}>
        {(close) =>
          (
            [
              ['row-above', 'Rad ovanför'],
              ['row-below', 'Rad nedanför'],
              ['col-left', 'Kolumn till vänster'],
              ['col-right', 'Kolumn till höger']
            ] as const
          ).map(([what, label]) => (
            <button
              key={what}
              type="button"
              role="menuitem"
              className={MENU_ITEM}
              onClick={() => {
                actions.insert(what);
                close();
              }}
            >
              {label}
            </button>
          ))
        }
      </Dropdown>
      <Dropdown title="Ta bort och rensa" disabled={disabled} label={<><Icon name="trash" size={12} /><span>Ta bort</span></>}>
        {(close) => (
          <>
            <button type="button" role="menuitem" className={MENU_ITEM} onClick={() => { actions.remove('rows'); close(); }}>
              Markerade rader
            </button>
            <button type="button" role="menuitem" className={MENU_ITEM} onClick={() => { actions.remove('cols'); close(); }}>
              Markerade kolumner
            </button>
            <div className="my-1 border-t border-default" />
            <button type="button" role="menuitem" className={MENU_ITEM} onClick={() => { actions.clear('values'); close(); }}>
              Rensa innehåll
            </button>
            <button type="button" role="menuitem" className={MENU_ITEM} onClick={() => { actions.clear('formats'); close(); }}>
              Rensa format
            </button>
            <button type="button" role="menuitem" className={MENU_ITEM} onClick={() => { actions.clear('all'); close(); }}>
              Rensa allt
            </button>
          </>
        )}
      </Dropdown>
      <span className={SEP} />
      <button type="button" className={btn(state.header)} title="Rubrikrad: rad 1 är rubriker (låst, med filter i Excel-filen)" aria-label="Rubrikrad" aria-pressed={state.header} disabled={disabled} onMouseDown={keepFocus} onClick={actions.toggleHeader}>
        <Icon name="table" size={13} />
        <span className="hidden xl:inline">Rubrikrad</span>
      </button>
      <button type="button" className={btn(state.frozen)} title="Lås första kolumnen så att den står kvar när man rullar i sidled" aria-label="Lås första kolumnen" aria-pressed={state.frozen} disabled={disabled} onMouseDown={keepFocus} onClick={actions.toggleFreeze}>
        <Icon name="lock" size={13} />
        <span className="hidden xl:inline">Lås kolumn A</span>
      </button>
      {children ? (
        <>
          <span className={SEP} />
          <div className="shrink-0">{children}</div>
        </>
      ) : null}
    </div>
  );
}
