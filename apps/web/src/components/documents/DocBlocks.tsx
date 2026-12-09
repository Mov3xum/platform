'use client';

import { useId } from 'react';
import type { CalloutSpec, ChartSpec, KpiSpec, QuoteSpec, TableSpec } from '@/lib/documents/types';
import { splitKpiValue } from '@/lib/documents/deck-layout';
import { parseCellInput, parseNumberInput, reorderList } from '@/lib/documents/doc-layout';
import { valueLabel } from '@/lib/documents/chart-design';
import { Icon } from '@/components/proto/Icon';
import { EditableText, Opt } from './EditableText';
import { DocChart } from './DocChart';
import { Grip, useSortable } from './DocDnd';

// Innehållsblock som delas av bilder och sidor i dokumentpanelen (§ 64).
// Utan `onChange` är blocket skrivskyddat (miniatyrer, äldre versioner).

export function Tool({ onClick, title, children }: { onClick: () => void; title: string; children: React.ReactNode }) {
  return (
    <button
      type="button"
      className="mx-doc-tool"
      title={title}
      aria-label={title}
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
    >
      {children}
    </button>
  );
}

// ── Punktlista ────────────────────────────────────────────────────────────

export function BulletList({
  items,
  onChange,
  variant = 'slide',
  fontEm,
  max = 50
}: {
  items: string[];
  onChange?: (next: string[]) => void;
  variant?: 'slide' | 'page';
  /** Textstorlek i em (bilder). */
  fontEm?: number;
  /** Flest punkter listan får ha (mallar med fast uppställning, § 68). */
  max?: number;
}) {
  const set = (i: number, v: string) => onChange?.(items.map((b, j) => (j === i ? v : b)));
  const remove = (i: number) => onChange?.(items.filter((_, j) => j !== i));
  const addAfter = (i: number) => onChange?.([...items.slice(0, i + 1), '', ...items.slice(i + 1)]);
  const list = useId();
  const sort = useSortable('bullet', list, items.length, onChange ? (from, before) => onChange(reorderList(items, from, before)) : undefined);
  return (
    <ul className={variant === 'page' ? 'mx-paper-bullets' : 'mx-doc-list'} style={fontEm ? { fontSize: `${fontEm}em` } : undefined}>
      {items.map((b, i) => (
        <li key={i} {...sort.itemProps(i)}>
          {/* I en rapport finns bara den egna listan att släppa i — en ensam punkt har ingenstans att ta vägen. */}
          {onChange && (sort.enabled || variant === 'slide') && (
            <Grip item={{ type: 'bullet', index: i, list }} label="punkten" onStep={sort.enabled ? sort.step(i) : undefined} />
          )}
          {variant === 'slide' && <span className="mx-doc-num">{String(i + 1).padStart(2, '0')}</span>}
          <EditableText
            value={b}
            onChange={onChange ? (v) => set(i, v) : undefined}
            placeholder="Skriv en punkt"
            multiline
            onBackspaceEmpty={items.length > 1 ? () => remove(i) : undefined}
          />
          {onChange && (
            <span className="mx-doc-rm">
              {items.length < max && (
                <Tool onClick={() => addAfter(i)} title="Ny punkt under">
                  <Icon name="plus" size={11} />
                </Tool>
              )}
              {items.length > 1 && (
                <Tool onClick={() => remove(i)} title="Ta bort punkten">
                  <Icon name="x" size={11} />
                </Tool>
              )}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

// ── Nyckeltal ─────────────────────────────────────────────────────────────

export function KpiRow({
  kpis,
  onChange,
  valueEm = 3.6,
  widthEm = 70,
  perRow: perRowProp,
  max = 8,
  noun = 'Nyckeltal'
}: {
  kpis: KpiSpec[];
  onChange?: (next: KpiSpec[]) => void;
  /** Siffrans största storlek i em. */
  valueEm?: number;
  /** Radens ungefärliga bredd i em — siffran krymper så att den ryms på en rad. */
  widthEm?: number;
  /** Antal per rad (annars upp till fyra på en rad, fler på två). */
  perRow?: number;
  /** Flest nyckeltal raden får ha. */
  max?: number;
  /** Vad en post kallas ("Nyckeltal", "Fakta"). */
  noun?: string;
}) {
  const perRow = perRowProp ?? (kpis.length <= 4 ? kpis.length : Math.ceil(kpis.length / 2));
  const set = (i: number, patch: Partial<KpiSpec>) => onChange?.(kpis.map((k, j) => (j === i ? { ...k, ...patch } : k)));
  const longest = Math.max(...kpis.map((k) => k.value.length), 1);
  // Krymp siffran när den inte ryms i kolumnen (som renderaren gör).
  const size = Math.max(1.2, Math.min(valueEm, widthEm / perRow / (longest * 0.7)));
  const list = useId();
  const sort = useSortable('kpi', list, kpis.length, onChange ? (from, before) => onChange(reorderList(kpis, from, before)) : undefined, 'x');
  return (
    <div className="mx-doc-hover">
      {onChange && (
        <span className="mx-doc-tools">
          {kpis.length < max && (
            <Tool onClick={() => onChange([...kpis, { label: noun === 'Fakta' ? 'Etikett' : 'Nyckeltal', value: noun === 'Fakta' ? 'Värde' : '0' }])} title={`Lägg till ${noun.toLowerCase()}`}>
              <Icon name="plus" size={11} /> {noun}
            </Tool>
          )}
          {kpis.length > 1 && (
            <Tool onClick={() => onChange(kpis.slice(0, -1))} title="Ta bort sista nyckeltalet">
              <Icon name="x" size={11} />
            </Tool>
          )}
        </span>
      )}
      <div className="mx-doc-kpis" style={{ gridTemplateColumns: `repeat(${perRow}, minmax(0, 1fr))`, rowGap: '2em' }}>
        {kpis.map((k, i) => {
          const parts = splitKpiValue(k.value);
          return (
            <div key={i} className="mx-doc-kpi mx-doc-zone" data-rowstart={i % perRow === 0 ? 'true' : undefined} {...sort.itemProps(i)}>
              {onChange && <Grip item={{ type: 'kpi', index: i, list }} label="nyckeltalet" axis="x" onStep={sort.enabled ? sort.step(i) : undefined} />}
              <EditableText className="mx-doc-kpi-label" value={k.label} onChange={onChange ? (v) => set(i, { label: v }) : undefined} placeholder="Etikett" />
              {onChange ? (
                <div className="mx-doc-kpi-value" style={{ fontSize: `${size}em` }}>
                  <EditableText value={k.value} onChange={(v) => set(i, { value: v })} placeholder="0" ariaLabel="Värde" />
                </div>
              ) : (
                <div className="mx-doc-kpi-value" style={{ fontSize: `${size}em` }}>
                  {parts.number}
                  {parts.suffix && <span style={{ fontSize: '0.42em' }}> {parts.suffix}</span>}
                </div>
              )}
              {/* Fakta (bolagsbilden) har ingen förändring eller kommentar att fylla i. */}
              {(k.delta || k.caption || (onChange && noun !== 'Fakta')) && (
                <Opt empty={!k.delta && !k.caption} className="mx-doc-kpi-meta">
                  {(k.delta || onChange) && (
                    <EditableText
                      inline
                      className="mx-doc-kpi-delta"
                      value={k.delta || ''}
                      onChange={onChange ? (v) => set(i, { delta: v || undefined }) : undefined}
                      placeholder="+0 %"
                      ariaLabel="Förändring"
                    />
                  )}
                  {(k.caption || onChange) && (
                    <EditableText
                      inline
                      value={k.caption || ''}
                      onChange={onChange ? (v) => set(i, { caption: v || undefined }) : undefined}
                      placeholder="Kommentar"
                    />
                  )}
                </Opt>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── Insikt och citat ──────────────────────────────────────────────────────

export function CalloutBox({ callout, onChange, bodyEm = 1.17 }: { callout: CalloutSpec; onChange?: (next: CalloutSpec) => void; bodyEm?: number }) {
  return (
    <div className="mx-doc-callout mx-doc-zone">
      {(callout.title || onChange) && (
        <Opt empty={!callout.title}>
          <EditableText
            className="mx-doc-callout-title"
            value={callout.title || ''}
            onChange={onChange ? (v) => onChange({ ...callout, title: v || undefined }) : undefined}
            placeholder="Rubrik"
          />
        </Opt>
      )}
      <div style={{ fontSize: `${bodyEm}em` }}>
        <EditableText value={callout.body} onChange={onChange ? (v) => onChange({ ...callout, body: v }) : undefined} placeholder="Insikt" multiline />
      </div>
    </div>
  );
}

export function QuoteBlock({ quote, onChange, textEm = 1.83 }: { quote: QuoteSpec; onChange?: (next: QuoteSpec) => void; textEm?: number }) {
  return (
    <div className="mx-doc-zone">
      <div className="mx-doc-h" style={{ fontSize: `${textEm}em`, lineHeight: 1.2 }}>
        <EditableText value={quote.text} onChange={onChange ? (v) => onChange({ ...quote, text: v }) : undefined} placeholder="Citat" multiline />
      </div>
      {(quote.attribution || onChange) && (
        <Opt empty={!quote.attribution} className="mx-doc-eyebrow" style={{ marginTop: '1em', fontSize: '0.75em' }}>
          <EditableText
            value={quote.attribution || ''}
            onChange={onChange ? (v) => onChange({ ...quote, attribution: v || undefined }) : undefined}
            placeholder="Vem sa det"
          />
        </Opt>
      )}
    </div>
  );
}

// ── Tabell ────────────────────────────────────────────────────────────────

function isNumericCell(v: string | number | undefined): boolean {
  if (typeof v === 'number') return true;
  const t = String(v ?? '').trim();
  return /\d/.test(t) && /^[-+−]?[\d\s .,]+(%|\s?[a-zA-ZåäöÅÄÖ]{1,4})?$/.test(t);
}

function cellText(v: string | number | undefined): string {
  if (typeof v === 'number') return valueLabel(v, Number.isInteger(v) ? 0 : 1);
  return String(v ?? '');
}

export function DataTable({
  table,
  onChange,
  maxRows
}: {
  table: TableSpec;
  onChange?: (next: TableSpec) => void;
  /** Visa högst så här många rader (bilder har begränsad höjd). */
  maxRows?: number;
}) {
  const rows = maxRows ? table.rows.slice(0, maxRows) : table.rows;
  const hidden = table.rows.length - rows.length;
  const cols = table.columns.length;
  const numeric = table.columns.map(
    (_, ci) => rows.length > 0 && rows.every((r) => r[ci] === undefined || r[ci] === '' || isNumericCell(r[ci]))
  );
  const emph = table.emphasizeLastColumn ? cols - 1 : -1;
  const setCell = (ri: number, ci: number, raw: string) =>
    onChange?.({
      ...table,
      rows: table.rows.map((r, j) => {
        if (j !== ri) return r;
        const next = [...r];
        while (next.length < cols) next.push('');
        next[ci] = parseCellInput(raw, r[ci]);
        return next;
      })
    });
  const list = useId();
  const sort = useSortable('row', list, rows.length, onChange ? (from, before) => onChange({ ...table, rows: reorderList(table.rows, from, before) }) : undefined);
  return (
    <div className="mx-doc-hover">
      {onChange && (
        <span className="mx-doc-tools">
          <Tool onClick={() => onChange({ ...table, rows: [...table.rows, table.columns.map(() => '')] })} title="Lägg till rad">
            <Icon name="plus" size={11} /> Rad
          </Tool>
          {cols < 8 && (
            <Tool
              onClick={() => onChange({ ...table, columns: [...table.columns, 'Kolumn'], rows: table.rows.map((r) => [...r, '']) })}
              title="Lägg till kolumn"
            >
              <Icon name="plus" size={11} /> Kolumn
            </Tool>
          )}
          {cols > 1 && (
            <Tool
              onClick={() => onChange({ ...table, columns: table.columns.slice(0, -1), rows: table.rows.map((r) => r.slice(0, cols - 1)) })}
              title="Ta bort sista kolumnen"
            >
              <Icon name="x" size={11} /> Kolumn
            </Tool>
          )}
        </span>
      )}
      <table className="mx-doc-table">
        <thead>
          <tr>
            {onChange && <th className="mx-doc-rowgrip" />}
            {table.columns.map((c, ci) => (
              <th key={ci} data-num={numeric[ci] ? 'true' : undefined}>
                <EditableText
                  value={c}
                  onChange={onChange ? (v) => onChange({ ...table, columns: table.columns.map((x, j) => (j === ci ? v : x)) }) : undefined}
                  placeholder="Kolumn"
                />
              </th>
            ))}
            {onChange && <th className="mx-doc-rowtool" />}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, ri) => (
            <tr key={ri} {...sort.itemProps(ri)}>
              {onChange && (
                <td className="mx-doc-rowgrip">
                  {sort.enabled && <Grip item={{ type: 'row', index: ri, list }} label="raden" onStep={sort.step(ri)} />}
                </td>
              )}
              {table.columns.map((_, ci) => (
                <td key={ci} data-first={ci === 0 ? 'true' : undefined} data-num={numeric[ci] ? 'true' : undefined} data-emph={ci === emph ? 'true' : undefined}>
                  <EditableText value={cellText(r[ci])} onChange={onChange ? (v) => setCell(ri, ci, v) : undefined} placeholder="–" />
                </td>
              ))}
              {onChange && (
                <td className="mx-doc-rowtool">
                  {table.rows.length > 1 && (
                    <Tool onClick={() => onChange({ ...table, rows: table.rows.filter((_, j) => j !== ri) })} title="Ta bort raden">
                      <Icon name="x" size={11} />
                    </Tool>
                  )}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {hidden > 0 && (
        <div style={{ fontSize: '0.83em', color: 'var(--doc-muted)', marginTop: '0.8em' }}>+ {hidden} rader till i underlaget</div>
      )}
    </div>
  );
}

// ── Diagram ───────────────────────────────────────────────────────────────

export function ChartBlock({
  chart,
  dark,
  ratio,
  onEdit
}: {
  chart: ChartSpec;
  dark?: boolean;
  ratio?: number;
  /** Öppna dataredigeraren (visas utanför själva dokumentytan). */
  onEdit?: () => void;
}) {
  return (
    <div className="mx-doc-hover" style={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1 }}>
      {onEdit && (
        <span className="mx-doc-tools">
          <Tool onClick={onEdit} title="Ändra diagrammets data">
            <Icon name="pencil" size={11} /> Ändra data
          </Tool>
        </span>
      )}
      {chart.title && (
        <div className="mx-doc-eyebrow" style={{ fontSize: '0.79em', marginBottom: '1em' }}>
          {chart.title}
        </div>
      )}
      <div style={{ flex: 1, minHeight: 0 }}>
        <DocChart chart={chart} dark={dark} ratio={ratio} />
      </div>
    </div>
  );
}

const CHART_TYPES: Array<{ id: ChartSpec['type']; label: string }> = [
  { id: 'bar', label: 'Staplar' },
  { id: 'hbar', label: 'Liggande staplar' },
  { id: 'line', label: 'Linje' },
  { id: 'area', label: 'Yta' },
  { id: 'pie', label: 'Andelar' }
];

const FIELD =
  'rounded-md border border-default bg-surface px-2 py-1 text-[12.5px] text-foreground outline-none focus:border-strong focus:ring-2 focus:ring-movexum-pastell-lila dark:focus:ring-movexum-morklila';

/** Dataredigerare för ett diagram — appens gränssnitt (inte dokumentets yta). */
export function ChartDataEditor({
  chart,
  onChange,
  onClose,
  epoch = 0
}: {
  chart: ChartSpec;
  onChange: (next: ChartSpec) => void;
  onClose: () => void;
  /** Ökar när dokumentet byts utifrån (ångra, ny version) — fälten läses om. */
  epoch?: number;
}) {
  const isShare = chart.type === 'pie' || chart.type === 'donut';
  const setValue = (si: number, ci: number, raw: string) =>
    onChange({
      ...chart,
      series: chart.series.map((s, j) => {
        if (j !== si) return s;
        const values = [...s.values];
        while (values.length < chart.categories.length) values.push(0);
        values[ci] = parseNumberInput(raw);
        return { ...s, values };
      })
    });
  return (
    <div className="rounded-xl border border-default bg-surface p-3 text-[12.5px] text-foreground shadow-sm shadow-movexum-svart/5">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="font-heading text-[13px] font-semibold">Diagrammets data</span>
        <select
          className={FIELD}
          value={chart.type === 'donut' ? 'pie' : chart.type}
          onChange={(e) => onChange({ ...chart, type: e.target.value as ChartSpec['type'] })}
          aria-label="Diagramtyp"
        >
          {CHART_TYPES.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label}
            </option>
          ))}
        </select>
        <input
          className={`${FIELD} w-24`}
          value={chart.unit || ''}
          onChange={(e) => onChange({ ...chart, unit: e.target.value.slice(0, 16) || undefined })}
          placeholder="Enhet"
          aria-label="Enhet"
        />
        <input
          className={`${FIELD} min-w-[140px] flex-1`}
          value={chart.title || ''}
          onChange={(e) => onChange({ ...chart, title: e.target.value.slice(0, 200) || undefined })}
          placeholder="Diagrammets rubrik (valfri)"
          aria-label="Diagrammets rubrik"
        />
        <button type="button" onClick={onClose} className="ml-auto rounded-md px-2 py-1 text-foreground-subtle transition hover:bg-canvas-muted hover:text-foreground">
          Klar
        </button>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full border-separate border-spacing-1">
          <thead>
            <tr>
              <th className="text-left text-[11px] font-medium text-foreground-subtle">Kategori</th>
              {chart.series.map((s, si) => (
                <th key={si} className="min-w-[110px]">
                  <input
                    className={`${FIELD} w-full`}
                    value={s.name}
                    onChange={(e) =>
                      onChange({ ...chart, series: chart.series.map((x, j) => (j === si ? { ...x, name: e.target.value.slice(0, 100) } : x)) })
                    }
                    placeholder="Serie"
                    aria-label={`Serie ${si + 1}`}
                  />
                </th>
              ))}
              <th />
            </tr>
          </thead>
          <tbody>
            {chart.categories.map((c, ci) => (
              <tr key={ci}>
                <td className="min-w-[140px]">
                  <input
                    className={`${FIELD} w-full`}
                    value={c}
                    onChange={(e) =>
                      onChange({ ...chart, categories: chart.categories.map((x, j) => (j === ci ? e.target.value.slice(0, 100) : x)) })
                    }
                    aria-label={`Kategori ${ci + 1}`}
                  />
                </td>
                {chart.series.map((s, si) => (
                  <td key={si}>
                    <input
                      className={`${FIELD} w-full text-right tabular-nums`}
                      inputMode="decimal"
                      defaultValue={String(s.values[ci] ?? 0).replace('.', ',')}
                      key={`${epoch}-${ci}-${si}-${chart.categories.length}-${chart.series.length}`}
                      onChange={(e) => setValue(si, ci, e.target.value)}
                      aria-label={`${s.name || 'Serie'} – ${c}`}
                    />
                  </td>
                ))}
                <td>
                  {chart.categories.length > 1 && (
                    <button
                      type="button"
                      className="rounded p-1 text-foreground-subtle transition hover:bg-canvas-muted hover:text-foreground"
                      title="Ta bort kategorin"
                      aria-label="Ta bort kategorin"
                      onClick={() =>
                        onChange({
                          ...chart,
                          categories: chart.categories.filter((_, j) => j !== ci),
                          series: chart.series.map((x) => ({ ...x, values: x.values.filter((_, j) => j !== ci) }))
                        })
                      }
                    >
                      <Icon name="x" size={12} />
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        {chart.categories.length < 60 && (
          <button
            type="button"
            className="inline-flex items-center gap-1 rounded-md border border-default px-2 py-1 text-foreground-muted transition hover:border-strong hover:text-foreground"
            onClick={() =>
              onChange({
                ...chart,
                categories: [...chart.categories, `Kategori ${chart.categories.length + 1}`],
                series: chart.series.map((x) => ({ ...x, values: [...x.values, 0] }))
              })
            }
          >
            <Icon name="plus" size={11} /> Kategori
          </button>
        )}
        {!isShare && chart.series.length < 4 && (
          <button
            type="button"
            className="inline-flex items-center gap-1 rounded-md border border-default px-2 py-1 text-foreground-muted transition hover:border-strong hover:text-foreground"
            onClick={() =>
              onChange({
                ...chart,
                series: [...chart.series, { name: `Serie ${chart.series.length + 1}`, values: chart.categories.map(() => 0) }]
              })
            }
          >
            <Icon name="plus" size={11} /> Serie
          </button>
        )}
        {chart.series.length > 1 && (
          <button
            type="button"
            className="inline-flex items-center gap-1 rounded-md border border-default px-2 py-1 text-foreground-muted transition hover:border-strong hover:text-foreground"
            onClick={() => onChange({ ...chart, series: chart.series.slice(0, -1) })}
          >
            <Icon name="x" size={11} /> Sista serien
          </button>
        )}
      </div>
    </div>
  );
}
