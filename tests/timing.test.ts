import { describe, expect, it } from 'vitest';
import { buildFrames, gopRange, summarize, syncDecodeIndices, type RawSample } from '../src/timing';

// 120 fps, timescale 2400 (20 ticks/frame), B-frame reordered like an iPhone file
function samples(): RawSample[] {
  const order = [0, 4, 2, 1, 3, 8, 6, 5, 7, 9];
  return order.map((p, d) => ({ decodeIndex: d, cts: p * 20, isSync: d === 0 || d === 5 && false, offset: 0, size: 1 }));
}

describe('timing', () => {
  it('sorts into presentation order and uses file timestamps', () => {
    const f = buildFrames(samples(), 2400);
    expect(f.map((x) => x.cts)).toEqual([0, 20, 40, 60, 80, 100, 120, 140, 160, 180]);
    expect(f[1].decodeIndex).toBe(3);
    expect(f[9].time).toBeCloseTo(9 / 120, 9);
  });

  it('summarizes fps and keeps uneven intervals visible', () => {
    const s = buildFrames(samples(), 2400);
    s[9].time += 1 / 2400; // one 21-tick gap, like the real file
    const sum = summarize(s);
    expect(sum.frameCount).toBe(10);
    expect(sum.nominalFps).toBe(120);
    expect(sum.maxInterval).toBeCloseTo(21 / 2400, 9);
    expect(sum.minInterval).toBeCloseTo(20 / 2400, 9);
  });

  it('picks the GOP containing a decode index', () => {
    const syncs = [0, 113, 229];
    expect(gopRange(syncs, 300, 50)).toEqual([0, 112]);
    expect(gopRange(syncs, 300, 113)).toEqual([113, 228]);
    expect(gopRange(syncs, 300, 250)).toEqual([229, 299]);
    expect(gopRange(syncs, 300, 120, 1)).toEqual([0, 228]);
    expect(syncDecodeIndices(samples())).toEqual([0]);
  });
});
