import { describe, expect, it } from 'vitest';
import type { BallObs } from '../src/ball';
import { findPutts, polyfit, type FrameObs } from '../src/track';

const D = 89; // px
const MM = 42.67 / D;
const ball = (x: number, y: number, extra: Partial<BallObs> = {}): BallObs =>
  ({ x, y, areaDiameter: D, major: D, minor: D, atEdge: false, circleDiameter: D, cx: x, cy: y, ...extra });

/** 120 fps: still ball, then a roll with launch v0 (m/s) and constant deceleration a (m/s²). */
function synth(v0: number, a: number, impactAt = 0.5, jitterPx = 0): FrameObs[] {
  const out: FrameObs[] = [];
  let seed = 1;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2 * jitterPx;
  for (let i = 0; i < 180; i++) {
    const t = i / 120;
    const dt = Math.max(0, t - impactAt);
    const s = Math.max(0, v0 * dt - 0.5 * a * dt * dt) * 1000; // mm
    const ang = 0.1; // slightly diagonal path; s is distance along it
    const x = 900 + Math.cos(ang) * s / MM + rnd(), y = 500 - Math.sin(ang) * s / MM + rnd();
    out.push({ frame: i, time: t, balls: x < 1900 ? [ball(x, y)] : [] });
  }
  return out;
}

describe('putt speed from a track', () => {
  it('recovers launch speed, deceleration and impact time', () => {
    const [p] = findPutts(synth(1.5, 1.3, 0.5));
    expect(p.launchSpeed).toBeCloseTo(1.5, 3);
    expect(p.deceleration).toBeCloseTo(1.3, 2);
    expect(p.impactTime).toBeCloseTo(0.5, 4);
    expect(p.mmPerPx).toBeCloseTo(MM, 6);
  });

  it('stays within 2 % with 0.5 px position noise', () => {
    const [p] = findPutts(synth(1.5, 1.3, 0.5, 0.5));
    expect(Math.abs(p.launchSpeed - 1.5) / 1.5).toBeLessThan(0.02);
  });

  it('finds nothing when the ball never moves', () => {
    expect(findPutts(synth(0, 0))).toHaveLength(0);
  });

  it('fits polynomials exactly', () => {
    const t = [0, 1, 2, 3], y = t.map((x) => 2 + 3 * x - 0.5 * x * x);
    const c = polyfit(t, y, 2);
    expect(c[0]).toBeCloseTo(2); expect(c[1]).toBeCloseTo(3); expect(c[2]).toBeCloseTo(-0.5);
  });
});

describe('skid then roll', () => {
  it('finds the rolling speed and when rolling starts', async () => {
    const { fitTwoPhase } = await import('../src/track');
    // v0 1.4 m/s, skid decel 1.8 until 0.22 s, then rolling decel 0.3
    const t: number[] = [], s: number[] = [];
    for (let i = 1; i < 70; i++) {
      const ti = i / 120, tr = 0.22, a1 = 1.8, a2 = 0.3, v0 = 1.4;
      const before = Math.min(ti, tr), after = Math.max(0, ti - tr);
      t.push(ti); s.push(v0 * ti - (0.5 * a1 * before * before + a1 * tr * after) - 0.5 * a2 * after * after);
    }
    const r = fitTwoPhase(t, s)!;
    expect(r.v0).toBeCloseTo(1.4, 2);
    expect(r.vr).toBeCloseTo(1.4 - 1.8 * 0.22, 1);
    expect(Math.abs(r.tr - 0.22)).toBeLessThan(0.02);
  });

  it('reports nothing for a plain constant-deceleration roll', async () => {
    const { fitTwoPhase } = await import('../src/track');
    const t: number[] = [], s: number[] = [];
    for (let i = 1; i < 60; i++) { const ti = i / 120; t.push(ti); s.push(1.2 * ti - 0.5 * 0.4 * ti * ti); }
    expect(fitTwoPhase(t, s)).toBeNull();
  });
});
