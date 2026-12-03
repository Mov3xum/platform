'use client';

import { useState } from 'react';
import type { CellType, DocumentSpec, SheetSpec } from '@/lib/documents/types';
import { newSheetRow, parseCellInput, withRows } from '@/lib/documents/doc-layout';
import { Icon } from '@/components/proto/Icon';
import { EditableText } from './EditableText';
import { KpiRow } from './DocBlocks';
import { AppearanceBar } from './DeckView';

// Kalkylblad i dokumentpanelen (§ 64): blad som flikar, celler som går att
// skriva i. Tal känns igen ("1 240,5" blir 1240,5) så summor och format i den
// nedladdade Excel-filen stämmer.

const PAGE = 200;
const NUMERIC: CellType[] = ['number', 'currency', 'percent'];

/** Tal visas på svenska ("1 200 000", "83,8") — och tolkas tillbaka av parseCellInput. */
function shown(v: string | number | undefined): string {
  if (typeof v === 'number') return v.toLocaleString('sv-SE', { maximumFractionDigits: 6 });
  return String(v ?? '');
}

export function SheetView({
  spec,
  onChange,
  epoch = 0
}: {
  spec: DocumentSpec;
  onChange?: (next: DocumentSpec) => void;
  /** Ökar när dokumentet byts utifrån (ångra, ny version) — cellerna läses om. */
  epoch?: number;
}) {
  const sheets = spec.sheets ?? [];
  const [tab, setTab] = useState(0);
  const [limit, setLimit] = useState(PAGE);
  const active = Math.min(tab, sheets.length - 1);
  const sheet = sheets[active];
  if (!sheet) return null;

  const setSheet = (next: SheetSpec) => onChange?.({ ...spec, sheets: sheets.map((s, i) => (i === active ? next : s)) });
  const setCell = (ri: number, ci: number, raw: string) =>
    setSheet(
      withRows(
        sheet,
        sheet.rows.map((r, j) => {
          if (j !== ri) return r;
          const next = [...r];
          while (next.length < sheet.columns.length) next.push('');
          next[ci] = parseCellInput(raw, r[ci]);
          return next;
        })
      )
    );
  const rows = sheet.rows.slice(0, limit);

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-canvas-subtle">
      <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-default bg-surface px-3 pt-2" role="tablist" aria-label="Blad">
        {sheets.map((s, i) => (
          <button
            key={i}
            type="button"
            role="tab"
            aria-selected={i === active}
            onClick={() => {
              setTab(i);
              setLimit(PAGE);
            }}
            className={`whitespace-nowrap rounded-t-lg border border-b-0 px-3 py-1.5 text-[12.5px] transition ${
              i === active ? 'border-default bg-canvas-subtle font-medium text-foreground' : 'border-transparent text-foreground-muted hover:text-foreground'
            }`}
          >
            {s.name}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <div className="font-heading text-[16px] font-semibold text-foreground">
            <EditableText value={sheet.name} onChange={onChange ? (v) => setSheet({ ...sheet, name: v.slice(0, 80) || sheet.name }) : undefined} placeholder="Bladets namn" />
          </div>
          <span className="text-[12px] text-foreground-subtle">
            {sheet.rows.length} rader · {sheet.columns.length} kolumner
          </span>
          {onChange && (
            <div className="ml-auto">
              <AppearanceBar spec={spec} onChange={(patch) => onChange({ ...spec, ...patch })} />
            </div>
          )}
        </div>
        {!!sheet.kpis?.length && (
          <div className="mb-4 rounded-xl border border-default p-4 text-[13px]" style={{ background: 'var(--doc-bg)' }}>
            <KpiRow kpis={sheet.kpis} onChange={onChange ? (next) => setSheet({ ...sheet, kpis: next }) : undefined} valueEm={2} widthEm={44} />
          </div>
        )}
        <div className="mx-sheet-wrap">
          <table className="mx-sheet">
            <thead>
              <tr>
                <th className="mx-sheet-rowno" />
                {sheet.columns.map((c, ci) => (
                  <th key={ci}>
                    <EditableText
                      value={c.label}
                      onChange={
                        onChange
                          ? (v) => setSheet({ ...sheet, columns: sheet.columns.map((x, j) => (j === ci ? { ...x, label: v.slice(0, 100) } : x)) })
                          : undefined
                      }
                      placeholder="Kolumn"
                    />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri}>
                  <td className="mx-sheet-rowno">
                    {onChange ? (
                      <button
                        type="button"
                        className="w-full py-1.5 text-foreground-subtle transition hover:text-movexum-morkorange"
                        title={`Ta bort rad ${ri + 1}`}
                        aria-label={`Ta bort rad ${ri + 1}`}
                        onClick={() => setSheet(withRows(sheet, sheet.rows.filter((_, j) => j !== ri)))}
                      >
                        {ri + 1}
                      </button>
                    ) : (
                      ri + 1
                    )}
                  </td>
                  {sheet.columns.map((c, ci) => (
                    <td key={ci} data-num={NUMERIC.includes(c.type ?? 'text') || typeof r[ci] === 'number' ? 'true' : undefined}>
                      <input
                        // Okontrollerat fält: värdet tolkas vid varje ändring men
                        // skrivs inte tillbaka medan man skriver ("1," ska inte bli "1").
                        key={`${epoch}-${active}-${ri}-${ci}-${sheet.rows.length}`}
                        defaultValue={shown(r[ci])}
                        readOnly={!onChange}
                        onChange={(e) => setCell(ri, ci, e.target.value)}
                        aria-label={`${c.label}, rad ${ri + 1}`}
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
            {!!sheet.totals?.length && (
              <tfoot>
                <tr>
                  <td className="mx-sheet-rowno">Σ</td>
                  {sheet.columns.map((c, ci) => (
                    <td key={ci} data-num={typeof sheet.totals?.[ci] === 'number' ? 'true' : undefined} style={{ padding: 0 }}>
                      <input
                        key={`t-${epoch}-${active}-${ci}-${shown(sheet.totals?.[ci])}`}
                        defaultValue={shown(sheet.totals?.[ci])}
                        readOnly={!onChange}
                        onBlur={(e) => {
                          const totals = [...(sheet.totals ?? [])];
                          while (totals.length < sheet.columns.length) totals.push('');
                          totals[ci] = parseCellInput(e.target.value, totals[ci]);
                          setSheet({ ...sheet, totals });
                        }}
                        aria-label={`Summa ${c.label}`}
                      />
                    </td>
                  ))}
                </tr>
              </tfoot>
            )}
          </table>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2 text-[12px] text-foreground-muted">
          {sheet.rows.length > rows.length && (
            <button type="button" className="rounded-lg border border-default bg-surface px-3 py-1.5 transition hover:border-strong hover:text-foreground" onClick={() => setLimit(limit + PAGE)}>
              Visa {Math.min(PAGE, sheet.rows.length - rows.length)} rader till ({sheet.rows.length - rows.length} dolda)
            </button>
          )}
          {onChange && (
            <button
              type="button"
              className="inline-flex items-center gap-1.5 rounded-lg border border-default bg-surface px-3 py-1.5 transition hover:border-strong hover:text-foreground"
              onClick={() => {
                setSheet(withRows(sheet, [...sheet.rows, newSheetRow(sheet)]));
                setLimit(Math.max(limit, sheet.rows.length + 1));
              }}
            >
              <Icon name="plus" size={12} /> Ny rad
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
