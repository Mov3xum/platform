import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brandFontFaceCss, embedSvgFonts, svgToDataUrl } from './svg-fonts';

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><text font-family="Sora">a</text></svg>';

test('typsnittsreglerna bär familj, vikt och inbäddad fil', () => {
  const css = brandFontFaceCss([
    { family: 'Sora', weight: '100 800', base64: 'AAAA' },
    { family: 'Nunito Sans', weight: '200 1000', base64: '' }
  ]);
  assert.match(css, /font-family:"Sora"/);
  assert.match(css, /font-weight:100 800/);
  assert.match(css, /url\(data:font\/woff2;base64,AAAA\)/);
  // Ett typsnitt som inte kunde hämtas utelämnas.
  assert.doesNotMatch(css, /Nunito Sans/);
});

test('reglerna läggs direkt efter <svg>-taggen och resten lämnas orört', () => {
  const out = embedSvgFonts(SVG, '@font-face{font-family:"Sora"}');
  assert.ok(out.startsWith('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><defs><style>@font-face'));
  assert.ok(out.endsWith('<text font-family="Sora">a</text></svg>'));
});

test('utan regler eller utan svg-tagg returneras texten oförändrad', () => {
  assert.equal(embedSvgFonts(SVG, ''), SVG);
  assert.equal(embedSvgFonts('inte en bild', 'x'), 'inte en bild');
});

test('data-URL:en kodar svenska tecken', () => {
  assert.ok(svgToDataUrl('<svg>å</svg>').startsWith('data:image/svg+xml;charset=utf-8,%3Csvg%3E%C3%A5'));
});
