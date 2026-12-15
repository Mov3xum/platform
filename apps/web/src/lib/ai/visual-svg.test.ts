import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildInlineVisualSvg } from './visual-svg';

const KPIS = [
  { label: 'Totalt 2026', value: '589 401 kr', caption: 'Mottaget kapital i portföljen' },
  { label: 'Investeringar', value: '500 000 kr', delta: '+12 %', trend: 'up' as const },
  { label: 'Bidrag', value: '89 401 kr' },
  { label: 'Lån', value: '0 kr' }
];
const CHART = {
  type: 'hbar' as const,
  categories: ['Machindex AB', 'Fixkod AB'],
  series: [
    { name: 'Investeringar', values: [0, 500000] },
    { name: 'Bidrag', values: [8000, 0] }
  ],
  unit: 'kr'
};

test('visualiseringen följer formspråket: Sora och Nunito Sans, inga kort eller skuggor', () => {
  const v = buildInlineVisualSvg({ title: 'Kapital intaget 2026', kpis: KPIS, chart: CHART, date: '2026-12-03' });
  assert.equal(v.width, 1200);
  assert.ok(v.height > 300);
  assert.match(v.svg, /font-family="'Sora'/);
  assert.match(v.svg, /font-family="'Nunito Sans'/);
  // Inga andra typsnitt än profilens (reserven är generisk sans-serif).
  assert.doesNotMatch(v.svg, /Helvetica|Inter|JetBrains/);
  // Inga kort, skuggor eller gradienter.
  assert.doesNotMatch(v.svg, /<filter|feDropShadow|linearGradient|radialGradient/);
  // Rubriken och de stora siffrorna står i normal vikt.
  assert.match(v.svg, /font-size="30" font-weight="400"[^>]*>Kapital intaget 2026</);
  // Enheten står mindre efter siffran.
  assert.match(v.svg, />589\s401<tspan[^>]*>kr<\/tspan>/);
  // AI-märkningen följer med bilden.
  assert.match(v.svg, /Genererat av AI/);
  assert.match(v.svg, /2026-12-03/);
});

test('diagrammet har EN accent och gråskala — aldrig hela paletten', () => {
  const v = buildInlineVisualSvg({ chart: CHART, date: '2026-12-03' });
  // Svart accent + grå andraserie; inte lila, grön, orange eller blå.
  assert.match(v.svg, /fill="#121212"/i);
  assert.match(v.svg, /fill="#a1a1aa"/i);
  assert.doesNotMatch(v.svg, /#6138b5|#4a7d4a|#d67e47|#00a8de|#002c40/i);
  // En serie utan värde i raden ritas inte (ingen ministapel för 0 kr),
  // och värdena står utskrivna vid staplarna.
  assert.equal((v.svg.match(/<rect [^>]*rx="5\.0"/g) || []).length, 2);
  assert.match(v.svg, />500\s000 kr</);
  assert.match(v.svg, />8\s000 kr</);
});

test('text escapas och visualiseringen kräver innehåll', () => {
  const v = buildInlineVisualSvg({ title: '<script>x</script> & "y"', kpis: [{ label: 'A<b>', value: '1' }], date: 'd' });
  assert.doesNotMatch(v.svg, /<script>/);
  assert.match(v.svg, /&lt;script&gt;/);
  assert.throws(() => buildInlineVisualSvg({ title: 'Tom' }));
});
