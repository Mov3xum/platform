import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimateLines, splitKpiValue, chartNumberFormat, formatChartValue } from './deck-layout';
import { seriesColors, shareRows, chartDecimals, valueLabel, niceMax, minimalChartSvg, NEUTRALS_LIGHT } from './chart-design';
import { readImageInfo, coverCrop } from './image-size';

test('estimateLines bryter på ord och räknar långa ord', () => {
  assert.equal(estimateLines('kort', 5, 12), 1);
  assert.ok(estimateLines('ett två tre fyra fem sex sju åtta nio tio elva tolv', 1, 18) > 2);
  assert.equal(estimateLines('rad ett\nrad två', 10, 12), 2);
  assert.ok(estimateLines('x'.repeat(200), 1, 12) >= 3);
});

test('splitKpiValue delar siffra och enhet', () => {
  assert.deepEqual(splitKpiValue('83,8 Mkr'), { number: '83,8', suffix: 'Mkr' });
  assert.deepEqual(splitKpiValue('12 %'), { number: '12', suffix: '%' });
  assert.deepEqual(splitKpiValue('177'), { number: '177', suffix: '' });
  assert.deepEqual(splitKpiValue('Fas 3'), { number: 'Fas 3', suffix: '' });
});

test('talformat: decimaler, enhet och procent som redan är procent', () => {
  assert.equal(chartNumberFormat(0), '#,##0');
  assert.equal(chartNumberFormat(1, 'Mkr'), '#,##0.0" Mkr"');
  assert.equal(chartNumberFormat(0, '%'), '#,##0" %"');
  assert.equal(chartNumberFormat(0, 'a"b'), '#,##0" ab"');
  assert.equal(formatChartValue(56.6, 1), '56,6');
  assert.equal(formatChartValue(Number.NaN, 0), '–');
});

test('seriefärger: en accent, sedan bara gråskala — aldrig hela paletten', () => {
  const c = seriesColors('#6138b5', 4);
  assert.equal(c[0], '#6138b5');
  assert.deepEqual(c.slice(1), NEUTRALS_LIGHT.slice(0, 3));
  // Andra serien får inte vara svart (en mörkblå accent går inte att skilja från svart).
  assert.notEqual(seriesColors('#002c40', 2)[1], '#121212');
  assert.equal(seriesColors('#002c40', 1).length, 1);
});

test('andelar ersätter cirkeldiagram och summerar till 100 %', () => {
  const { rows, total } = shareRows({ type: 'pie', categories: ['A', 'B', 'C'], series: [{ name: 'x', values: [50, 30, 20] }] });
  assert.equal(total, 100);
  assert.deepEqual(rows.map((r) => r.pct), [50, 30, 20]);
  const neg = shareRows({ type: 'donut', categories: ['A', 'B'], series: [{ name: 'x', values: [-5, 5] }] });
  assert.equal(neg.total, 5);
  assert.equal(chartDecimals([1, 2.5]), 1);
  assert.equal(chartDecimals([1, 2]), 0);
  assert.equal(valueLabel(9.1, 1, 'Mkr'), '9,1 Mkr');
  assert.equal(niceMax(170), 200);
  assert.equal(niceMax(0), 1);
});

test('minimal SVG: inga cirklar, inga gradienter, en accent', () => {
  for (const type of ['bar', 'hbar', 'line', 'pie', 'donut'] as const) {
    const svg = minimalChartSvg(
      { type, categories: ['A', 'B<'], series: [{ name: 'x', values: [3, 4.5] }], unit: 'Mkr' },
      { width: 400, height: 200, accent: '#6138b5' }
    );
    assert.doesNotMatch(svg, /<circle|Gradient|<path/);
    assert.match(svg, /#6138b5/);
    assert.doesNotMatch(svg, /B</);
    assert.doesNotMatch(svg, /#00a8de|#4a7d4a|#d67e47/);
  }
});

test('bildmått ur PNG- och JPEG-huvuden', () => {
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64'
  );
  assert.deepEqual(readImageInfo(png), { type: 'png', width: 1, height: 1 });
  // Minimal JPEG: SOI + APP0 (len 16) + SOF0 med 300×200.
  const jpg = Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0xc8, 0x01, 0x2c, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01
  ]);
  assert.deepEqual(readImageInfo(jpg), { type: 'jpeg', width: 300, height: 200 });
  assert.equal(readImageInfo(Buffer.from('inte en bild, bara text som är lång nog')), null);
  const c = coverCrop({ width: 2000, height: 1000 }, 4, 3);
  assert.ok(c.l > 0 && c.t === 0);
});
