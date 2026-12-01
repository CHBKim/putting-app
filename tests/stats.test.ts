import { describe, expect, it } from 'vitest';
import { byDay, byTarget, groupStats, localDate, toCsv, type PuttRecord } from '../src/stats';
import { judge } from '../src/training';

const rec = (target: number, actual: number, at: number, extra: Partial<PuttRecord> = {}): PuttRecord => ({
  ...judge(target, actual), mode: 'fixed', at, sessionId: 's1', launchSpeed: 2, rollSpeed: 1.43, rollMeasured: false,
  stimpM: 2.4384, stimpValue: 8, stimpUnit: 'ft', diameterPx: 63, ...extra,
});

const day = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).getTime();

describe('statistics', () => {
  it('mean, spread, success rate and tendency at one target', () => {
    const g = groupStats([rec(4.5, 4.5, 0), rec(4.5, 4.0, 0), rec(4.5, 4.3, 0), rec(4.5, 5.0, 0)]);
    expect(g.count).toBe(4);
    expect(g.successes).toBe(2); // 4.5 and 4.3 (−4 %)
    expect(g.successRate).toBe(0.5);
    expect(g.meanActual).toBeCloseTo(4.45, 10);
    expect(g.sdActual).toBeCloseTo(Math.sqrt(((0.05) ** 2 + 0.45 ** 2 + 0.15 ** 2 + 0.55 ** 2) / 3), 10);
    expect(g.short).toBe(1);
    expect(g.long).toBe(1);
  });

  it('empty input gives zeros, not NaN', () => {
    const g = groupStats([]);
    expect(g).toMatchObject({ count: 0, successRate: 0, meanActual: 0, sdActual: 0 });
  });

  it('groups by target, nearest first', () => {
    const rows = byTarget([rec(6, 5, 0), rec(3, 3, 0), rec(6, 6, 0)]);
    expect(rows.map((r) => [r.target, r.count])).toEqual([[3, 1], [6, 2]]);
  });

  it('groups by local day, oldest first', () => {
    const rows = byDay([rec(3, 3, day(2026, 12, 2)), rec(3, 2, day(2026, 12, 1, 23)), rec(3, 3, day(2026, 12, 2, 8))]);
    expect(rows.map((r) => [r.date, r.count, r.successes])).toEqual([['2026-12-01', 1, 0], ['2026-12-02', 2, 2]]);
    expect(localDate(day(2026, 1, 5, 0))).toBe('2026-01-05');
  });

  it('CSV has a header and one row per putt, with the video name only', () => {
    const csv = toCsv([rec(4.5, 4.2, day(2026, 12, 1, 9), { video: 'IMG_1.mov|123|456' })]);
    const lines = csv.trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('target_m,green_distance_m');
    expect(lines[1]).toContain('2026-12-01 09:00:00,s1,목표 거리,4.50,4.200');
    expect(lines[1].endsWith(',IMG_1.mov')).toBe(true);
  });
});
