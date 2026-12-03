'use client';

import type { ChartSpec } from '@/lib/documents/types';
import { chartDecimals, niceMax, seriesColors, shareRows, valueLabel } from '@/lib/documents/chart-design';
import { formatChartValue } from '@/lib/documents/deck-layout';

// Diagram i dokumentpanelen (§ 64). Samma regler som i filerna
// (lib/documents/chart-design.ts): accent + gråskala, rundade staplar, andelar
// som liggande staplar — aldrig cirklar. Ritas som React-SVG (ingen
// innerHTML); all text är vanliga textnoder.

const ACCENT = 'var(--doc-accent)';
const INK = 'var(--doc-ink)';
const MUTED = 'var(--doc-muted)';
const RULE = 'var(--doc-rule)';

function fit(label: string, max: number): string {
  return label.length > max ? `${label.slice(0, Math.max(1, max - 1))}…` : label;
}

function Legend({ names, colors, width }: { names: string[]; colors: string[]; width: number }) {
  let x = width;
  const items = [];
  for (let i = names.length - 1; i >= 0; i--) {
    const label = fit(names[i], 24);
    const w = 22 + label.length * 6.6 + 16;
    x -= w;
    items.push(
      <g key={i}>
        <rect x={x} y={5} width={14} height={5} rx={2.5} fill={colors[i]} />
        <text x={x + 20} y={12} fontSize={11} fill={MUTED}>
          {label}
        </text>
      </g>
    );
  }
  return <>{items}</>;
}

export function DocChart({ chart, dark = false, ratio = 2.2 }: { chart: ChartSpec; dark?: boolean; ratio?: number }) {
  const W = 640;
  const isRows = chart.type === 'hbar' || chart.type === 'pie' || chart.type === 'donut';
  // Liggande staplar tar bara den höjd raderna behöver — annars blir det en
  // tom yta under diagrammet när kategorierna är få.
  const rowsH = (chart.type === 'hbar' ? (chart.series.length > 1 ? 26 : 0) : 46) + Math.max(1, chart.categories.length) * 38;
  const H = isRows ? Math.min(Math.round(W / ratio), rowsH) : Math.round(W / ratio);
  const all = chart.series.flatMap((s) => s.values);
  const decimals = chartDecimals(all);
  const ns = chart.series.length;
  const colors = seriesColors(ACCENT, ns, dark);
  const isShare = chart.type === 'pie' || chart.type === 'donut';
  let body: React.ReactNode;

  if (isShare) {
    const { rows, total } = shareRows(chart);
    const dec = chartDecimals([...rows.map((r) => r.value), total]);
    const top = 46;
    const rowH = Math.min(40, (H - top) / Math.max(1, rows.length));
    const labelW = W * 0.32;
    const valueW = 150;
    const barW = W - labelW - valueW - 14;
    body = (
      <>
        <text x={0} y={30} fontSize={30} fill={INK} className="mx-doc-chart-val">
          {valueLabel(total, dec)}
          <tspan fontSize={12} fill={MUTED} dx={8} style={{ fontFamily: 'var(--font-body)' }}>
            {chart.unit ? `${chart.unit} totalt` : 'totalt'}
          </tspan>
        </text>
        {rows.map((r, i) => {
          const cy = top + i * rowH + rowH / 2;
          return (
            <g key={i}>
              <text x={0} y={cy + 4} fontSize={13} fill={INK}>
                {fit(r.label, 30)}
              </text>
              <rect x={labelW} y={cy - 5} width={barW} height={10} rx={5} fill={RULE} />
              <rect x={labelW} y={cy - 5} width={Math.max(10, barW * r.share)} height={10} rx={5} fill={ACCENT} />
              <text x={W - 46} y={cy + 4} fontSize={13} fill={INK} textAnchor="end" className="mx-doc-chart-val">
                {valueLabel(r.value, dec, chart.unit)}
              </text>
              <text x={W} y={cy + 4} fontSize={12} fill={MUTED} textAnchor="end">
                {r.pct} %
              </text>
            </g>
          );
        })}
      </>
    );
  } else if (chart.type === 'line' || chart.type === 'area' || (chart.type === 'bar' && chart.categories.length > 16)) {
    const max = niceMax(Math.max(0, ...all));
    const left = 46;
    const top = ns > 1 ? 30 : 10;
    const bottom = H - 26;
    const pw = W - left - 10;
    const n = Math.max(1, chart.categories.length - 1);
    const every = Math.ceil(chart.categories.length / 10);
    const px = (i: number) => left + (pw * i) / n;
    const py = (v: number) => bottom - (Math.max(0, v) / max) * (bottom - top);
    body = (
      <>
        {[0, 1, 2, 3, 4].map((g) => {
          const y = bottom - ((bottom - top) * g) / 4;
          return (
            <g key={g}>
              <line x1={left} y1={y} x2={W} y2={y} stroke={RULE} />
              <text x={left - 8} y={y + 4} fontSize={10} fill={MUTED} textAnchor="end">
                {formatChartValue((max * g) / 4, 0)}
              </text>
            </g>
          );
        })}
        {chart.series.map((s, si) => {
          const pts = s.values.map((v, i) => `${px(i).toFixed(1)},${py(v).toFixed(1)}`);
          return (
            <g key={si}>
              {chart.type === 'area' && pts.length > 1 && (
                <polygon
                  points={`${px(0).toFixed(1)},${bottom} ${pts.join(' ')} ${px(s.values.length - 1).toFixed(1)},${bottom}`}
                  fill={colors[si]}
                  opacity={0.18}
                />
              )}
              <polyline points={pts.join(' ')} fill="none" stroke={colors[si]} strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />
            </g>
          );
        })}
        {chart.categories.map((c, i) =>
          i % every === 0 ? (
            <text key={i} x={px(i)} y={H - 6} fontSize={10} fill={MUTED} textAnchor="middle">
              {fit(c, 12)}
            </text>
          ) : null
        )}
        {ns > 1 && <Legend names={chart.series.map((s) => s.name)} colors={colors} width={W} />}
      </>
    );
  } else if (chart.type === 'hbar') {
    const y0 = ns > 1 ? 26 : 0;
    const rowH = Math.min(40, (H - y0) / Math.max(1, chart.categories.length));
    const labelW = Math.min(W * 0.32, 12 + 7 * Math.max(4, ...chart.categories.map((c) => Math.min(30, c.length))));
    const valueW = 96;
    const plotW = W - labelW - valueW;
    const max = Math.max(...all.map((v) => Math.abs(v)), 1);
    const bh = Math.min(14, (rowH * 0.6) / ns);
    body = (
      <>
        {chart.categories.map((c, ci) => {
          const cy = y0 + ci * rowH + rowH / 2;
          return (
            <g key={ci}>
              <text x={0} y={cy + 4} fontSize={12} fill={INK}>
                {fit(c, 30)}
              </text>
              {chart.series.map((s, si) => {
                const v = Math.abs(s.values[ci] ?? 0);
                const by = cy - (bh * ns) / 2 + si * bh;
                const bw = Math.max(bh, (v / max) * plotW);
                return (
                  <g key={si}>
                    <rect x={labelW} y={by + 1} width={bw} height={Math.max(2, bh - 2)} rx={(bh - 2) / 2} fill={colors[si]} />
                    {ns === 1 && (
                      <text x={labelW + bw + 8} y={cy + 4} fontSize={12} fill={INK} className="mx-doc-chart-val">
                        {valueLabel(s.values[ci] ?? 0, decimals, chart.unit)}
                      </text>
                    )}
                  </g>
                );
              })}
            </g>
          );
        })}
        {ns > 1 && <Legend names={chart.series.map((s) => s.name)} colors={colors} width={W} />}
      </>
    );
  } else {
    const cats = chart.categories.length || 1;
    const stacked = !!chart.stacked && ns > 1;
    const totals = chart.categories.map((_, ci) => chart.series.reduce((a, s) => a + Math.abs(s.values[ci] ?? 0), 0));
    const top = ns > 1 ? 40 : 22;
    const bottom = H - 26;
    const max = Math.max(...(stacked ? totals : all.map((v) => Math.abs(v))), 1);
    const band = W / cats;
    const group = Math.min(band * 0.62, stacked ? 70 : 56 * ns);
    const bw = stacked ? group : group / ns;
    body = (
      <>
        <line x1={0} y1={bottom} x2={W} y2={bottom} stroke={RULE} />
        {chart.categories.map((c, ci) => {
          const gx = ci * band + (band - group) / 2;
          let stackTop = bottom;
          return (
            <g key={ci}>
              {chart.series.map((s, si) => {
                const v = Math.abs(s.values[ci] ?? 0);
                const h = Math.max(2, (v / max) * (bottom - top));
                const x = stacked ? gx : gx + si * bw + 2;
                const y = stacked ? stackTop - h : bottom - h;
                const w = stacked ? bw : bw - 4;
                if (stacked) stackTop -= h;
                return (
                  <g key={si}>
                    <rect x={x} y={y} width={Math.max(2, w)} height={h} rx={Math.min(6, w / 2, h / 2)} fill={colors[si]} />
                    {ns === 1 && (
                      <text x={x + w / 2} y={y - 7} fontSize={11} fill={INK} textAnchor="middle" className="mx-doc-chart-val">
                        {valueLabel(s.values[ci] ?? 0, decimals, chart.unit)}
                      </text>
                    )}
                  </g>
                );
              })}
              {stacked && (
                <text x={ci * band + band / 2} y={stackTop - 7} fontSize={11} fill={INK} textAnchor="middle" className="mx-doc-chart-val">
                  {valueLabel(totals[ci], decimals, chart.unit)}
                </text>
              )}
              <text x={ci * band + band / 2} y={H - 6} fontSize={11} fill={MUTED} textAnchor="middle">
                {fit(c, Math.max(6, Math.floor(band / 7)))}
              </text>
            </g>
          );
        })}
        {ns > 1 && <Legend names={chart.series.map((s) => s.name)} colors={colors} width={W} />}
      </>
    );
  }

  return (
    <svg className="mx-doc-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={chart.title || 'Diagram'} preserveAspectRatio="xMidYMin meet">
      {body}
    </svg>
  );
}
