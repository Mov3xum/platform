'use client';

import { useEffect, useRef, useState } from 'react';
import { Icon } from '@/components/proto/Icon';

// Bladflikarna längst ned (§ 70.3): byta blad, lägga till, byta namn
// (dubbelklick), kopiera, flytta och ta bort — samt statusraden till höger
// (summa, medel och antal för det markerade).

export interface SheetTabActions {
  add: () => void;
  rename: (index: number, name: string) => void;
  duplicate: (index: number) => void;
  move: (index: number, delta: -1 | 1) => void;
  remove: (index: number) => void;
}

export function SheetTabs({
  names,
  active,
  onSelect,
  actions,
  status
}: {
  names: string[];
  active: number;
  onSelect: (index: number) => void;
  /** Saknas = skrivskyddat. */
  actions?: SheetTabActions;
  status?: React.ReactNode;
}) {
  const [renaming, setRenaming] = useState<number | null>(null);
  const [draft, setDraft] = useState('');
  const [menu, setMenu] = useState<{ index: number; left: number; bottom: number } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menu) return;
    const onDown = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenu(null);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [menu]);

  const startRename = (i: number) => {
    if (!actions) return;
    setMenu(null);
    setDraft(names[i]);
    setRenaming(i);
  };
  const commitRename = () => {
    if (renaming === null) return;
    const name = draft.trim();
    if (name && name !== names[renaming]) actions?.rename(renaming, name);
    setRenaming(null);
  };
  const item = 'flex w-full items-center gap-2 px-3 py-1.5 text-left transition hover:bg-canvas-muted disabled:opacity-40';

  return (
    <div className="flex shrink-0 items-stretch gap-2 border-t border-default bg-surface pl-2 pr-3 text-[12px]">
      {actions && (
        <button
          type="button"
          onClick={actions.add}
          title="Nytt blad"
          aria-label="Nytt blad"
          className="my-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-foreground-muted transition hover:bg-canvas-muted hover:text-foreground"
        >
          <Icon name="plus" size={13} />
        </button>
      )}
      <div className="flex min-w-0 flex-1 items-stretch gap-0.5 overflow-x-auto" role="tablist" aria-label="Blad">
        {names.map((name, i) =>
          renaming === i ? (
            <input
              key={i}
              autoFocus
              value={draft}
              maxLength={31}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commitRename}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitRename();
                if (e.key === 'Escape') setRenaming(null);
                e.stopPropagation();
              }}
              aria-label="Bladets namn"
              className="my-1 w-36 shrink-0 rounded-md border border-strong bg-surface px-2 text-[12px] text-foreground outline-none focus:ring-2 focus:ring-movexum-pastell-lila dark:focus:ring-movexum-morklila"
            />
          ) : (
            <button
              key={i}
              type="button"
              role="tab"
              aria-selected={i === active}
              title={actions ? `${name} — dubbelklicka för att byta namn, högerklicka för fler val` : name}
              onClick={() => onSelect(i)}
              onDoubleClick={() => startRename(i)}
              onContextMenu={(e) => {
                if (!actions) return;
                e.preventDefault();
                onSelect(i);
                const r = e.currentTarget.getBoundingClientRect();
                setMenu({ index: i, left: Math.min(r.left, window.innerWidth - 200), bottom: window.innerHeight - r.top + 4 });
              }}
              className={`shrink-0 whitespace-nowrap border-t-2 px-3 py-1.5 transition ${
                i === active ? 'border-brand bg-canvas-subtle font-medium text-foreground' : 'border-transparent text-foreground-muted hover:bg-canvas-subtle hover:text-foreground'
              }`}
            >
              {name}
            </button>
          )
        )}
      </div>
      {status ? <div className="flex shrink-0 items-center gap-3 text-[11.5px] text-foreground-muted">{status}</div> : null}
      {menu && actions && (
        <div
          ref={menuRef}
          role="menu"
          className="fixed z-[80] w-48 overflow-hidden rounded-xl border border-default bg-surface py-1 text-[12.5px] text-foreground shadow-md shadow-movexum-svart/10"
          style={{ left: menu.left, bottom: menu.bottom }}
        >
          <button type="button" role="menuitem" className={item} onClick={() => startRename(menu.index)}>
            Byt namn
          </button>
          <button
            type="button"
            role="menuitem"
            className={item}
            onClick={() => {
              actions.duplicate(menu.index);
              setMenu(null);
            }}
          >
            Kopiera bladet
          </button>
          <button
            type="button"
            role="menuitem"
            className={item}
            disabled={menu.index === 0}
            onClick={() => {
              actions.move(menu.index, -1);
              setMenu(null);
            }}
          >
            Flytta åt vänster
          </button>
          <button
            type="button"
            role="menuitem"
            className={item}
            disabled={menu.index === names.length - 1}
            onClick={() => {
              actions.move(menu.index, 1);
              setMenu(null);
            }}
          >
            Flytta åt höger
          </button>
          <div className="my-1 border-t border-default" />
          <button
            type="button"
            role="menuitem"
            className={`${item} text-movexum-morkorange dark:text-movexum-orange`}
            disabled={names.length < 2}
            onClick={() => {
              if (window.confirm(`Ta bort bladet "${names[menu.index]}"? Formler som pekar på det slutar fungera.`)) actions.remove(menu.index);
              setMenu(null);
            }}
          >
            Ta bort bladet
          </button>
        </div>
      )}
    </div>
  );
}
