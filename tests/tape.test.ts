import { describe, expect, it } from 'vitest';
import { expectedBallPx, measureTape, period } from '../src/tape';
import { judge, type VideoCheck } from '../src/accuracy';

/** Yellow tape across a green frame: inch labels on one edge, cm on the other. */
function tapeImage(pxPerMm: number, inchOnTop: boolean) {
  const W = 1600, H = 200, data = new Uint8Array(W * H * 3);
  for (let i = 0; i < W * H; i++) { data[i * 3] = 60; data[i * 3 + 1] = 120; data[i * 3 + 2] = 70; }
  const y0 = 90, y1 = 110, ym = 100;
  for (let y = y0; y <= y1; y++) for (let x = 0; x < W; x++) {
    const inchRow = inchOnTop ? y < ym : y >= ym;
    const spacing = inchRow ? 25.4 * pxPerMm : 10 * pxPerMm;
    // a dark label a few px wide at each mark
    const ph = ((x + 13.7) % spacing + spacing) % spacing;
    // labels are small text: a few rows tall in the middle of each half
    const inLabelRows = (y >= y0 + 3 && y <= y0 + 7) || (y >= ym + 3 && y <= ym + 7);
    const dark = inLabelRows && ph < 3.2 ? 1 : 0;
    const o = (y * W + x) * 3;
    data[o] = dark ? 120 : 235; data[o + 1] = dark ? 100 : 210; data[o + 2] = dark ? 30 : 40;
  }
  return { data, width: W, height: H, channels: 3 };
}

describe('tape ruler', () => {
  for (const top of [true, false]) {
    it(`measures the scale to 0.3 % (inch labels ${top ? 'on top' : 'below'})`, () => {
      const t = measureTape(tapeImage(1.4537, top), 1.47)!;
      expect(t).not.toBeNull();
      expect(Math.abs(t.pxPerMm / 1.4537 - 1)).toBeLessThan(0.003);
      expect(t.disagreement).toBeLessThan(0.005);
    });
  }

  it('finds no tape where there is none', () => {
    const img = tapeImage(1.45, true);
    for (let i = 0; i < img.data.length; i += 3) { img.data[i] = 60; img.data[i + 1] = 120; img.data[i + 2] = 70; }
    expect(measureTape(img, 1.45)).toBeNull();
  });

  it('comb period finds a sub-pixel spacing', () => {
    const P = 14.537, p = new Float64Array(1200);
    for (let i = 0; i < p.length; i++) p[i] = Math.cos((2 * Math.PI * i) / P);
    expect(period(p, 14.4)!).toBeCloseTo(P, 2);
  });

  it('expected ball size includes the ball sitting one radius closer', () => {
    const d = expectedBallPx({ pxPerMm: 1.4535 } as never, 1070);
    expect(d).toBeCloseTo(42.67 * 1.4535 * 1070 / (1070 - 21.335), 6);
  });
});

describe('accuracy verdict', () => {
  const v = (name: string, n: number, err?: number): VideoCheck =>
    ({ name, putts: Array.from({ length: n }, () => ({} as never)), tape: null, speedError: err });
  it('passes only when every rule holds', () => {
    const vids = Array.from({ length: 20 }, (_, i) => v(`v${i}`, 1, 0.01));
    expect(judge(vids, [true]).pass).toBe(true);
    expect(judge([...vids.slice(1), v('x', 2, 0.01)], [true]).falseDetections.pass).toBe(false);
    expect(judge([...vids.slice(1), v('x', 1, 0.06)], [true]).speed.pass).toBe(false);
    expect(judge([...vids.slice(2), v('a', 0), v('b', 0)], [true]).detection.pass).toBe(false); // 18/20 = 90 %
    expect(judge(vids, [false]).repeat.pass).toBe(false);
  });
});
