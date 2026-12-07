import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deckPoints, framePath, maskPath, pathArea, pointsToSvgPath, reversePath, svgPath, SYMBOL_ASPECT } from './deck-shapes';

test('symbolen passas in i rutan utan att förvrängas', () => {
  const cmds = maskPath('symbol', 10, 4);
  const xs = cmds.filter((c) => c[0] !== 'Z').map((c) => c[1] as number);
  const ys = cmds.filter((c) => c[0] !== 'Z').map((c) => c[2] as number);
  const w = Math.max(...xs) - Math.min(...xs);
  const h = Math.max(...ys) - Math.min(...ys);
  assert.ok(Math.abs(h - 4) < 1e-9);
  assert.ok(Math.abs(w / h - SYMBOL_ASPECT) < 1e-6);
  // Centrerad i sidled.
  assert.ok(Math.abs(Math.min(...xs) - (10 - w) / 2) < 1e-9);
  assert.deepEqual(cmds[cmds.length - 1], ['Z']);
});

test('bågen har halvcirkel upptill och rak botten', () => {
  const cmds = maskPath('arch', 4, 6);
  assert.deepEqual(cmds[0], ['M', 0, 6]);
  assert.deepEqual(cmds[1], ['L', 0, 2]);
  assert.equal(cmds.filter((c) => c[0] === 'C').length, 2);
  assert.equal(svgPath(maskPath('plain', 2, 1)), 'M 0 0 L 2 0 L 2 1 L 0 1 Z');
});

test('reversePath byter riktning men behåller formen', () => {
  for (const mask of ['symbol', 'arch', 'plain'] as const) {
    const a = maskPath(mask, 5, 5);
    const b = reversePath(a);
    assert.ok(Math.abs(pathArea(a) + pathArea(b)) < 1e-9, mask);
    assert.equal(b.filter((c) => c[0] === 'C').length, a.filter((c) => c[0] === 'C').length);
  }
});

test('ramen har formen som hål: ytterkant och hål ritas åt olika håll', () => {
  for (const mask of ['symbol', 'arch'] as const) {
    const frame = framePath(mask, 5, 5, 0.1);
    const firstClose = frame.findIndex((c) => c[0] === 'Z');
    const outer = frame.slice(0, firstClose + 1);
    const inner = frame.slice(firstClose + 1);
    assert.deepEqual(outer[2], ['L', 5.2, 5.2]);
    assert.ok(Math.sign(pathArea(outer)) === -Math.sign(pathArea(inner)), mask);
    // Hålet ligger innanför ramen, förskjutet med marginalen.
    for (const c of inner) {
      if (c[0] === 'Z') continue;
      const [x, y] = c[0] === 'C' ? [c[5], c[6]] : [c[1], c[2]];
      assert.ok(x >= 0.1 - 1e-9 && x <= 5.1 + 1e-9 && y >= 0.1 - 1e-9 && y <= 5.1 + 1e-9);
    }
  }
});

test('pptx-punkter och SVG-bana beskriver samma kontur', () => {
  const cmds = framePath('arch', 4, 6, 0);
  const points = deckPoints(cmds);
  assert.equal(points.filter((p) => 'close' in p).length, 2);
  assert.equal(pointsToSvgPath(points as unknown as Array<Record<string, unknown>>, 72), svgPath(cmds, 72));
});
