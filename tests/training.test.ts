import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TRAINING, judge, newSession, randomChoices, randomTarget, record, summarize, targetWeight,
  type Attempt, type TrainingConfig,
} from '../src/training';

const cfg = (mode: TrainingConfig['mode']): TrainingConfig => ({ ...DEFAULT_TRAINING, mode });
// deterministic "random" numbers
const seq = (...xs: number[]) => { let i = 0; return () => xs[i++ % xs.length]; };

describe('judging a putt', () => {
  it('±10 % of the target is a success, including the edge', () => {
    expect(judge(4.5, 4.5).outcome).toBe('success');
    expect(judge(4.5, 4.05).outcome).toBe('success'); // exactly −10 %
    expect(judge(4.5, 4.95).outcome).toBe('success'); // exactly +10 %
    expect(judge(4.5, 4.0).outcome).toBe('short');
    expect(judge(4.5, 5.0).outcome).toBe('long');
  });

  it('reports the error in metres and as a fraction', () => {
    const j = judge(6, 5.4);
    expect(j.error).toBeCloseTo(-0.6, 10);
    expect(j.errorFrac).toBeCloseTo(-0.1, 10);
  });
});

describe('fixed distance', () => {
  it('starts at 4.5 m and stays there', () => {
    const s = newSession(cfg('fixed'));
    expect(s.target).toBe(4.5);
    record(s, 3.0); record(s, 5.0);
    expect(s.target).toBe(4.5);
    expect(s.attempts).toHaveLength(2);
  });
});

describe('ladder', () => {
  it('3 m → 6 m → 9 m after 3 successes on each rung, then starts over', () => {
    const s = newSession(cfg('ladder'));
    expect(s.target).toBe(3);
    record(s, 3.0); record(s, 2.0 /* miss */); record(s, 3.1);
    expect(s.target).toBe(3); // 2 successes so far
    record(s, 2.9);
    expect(s.target).toBe(6);
    expect(s.ladder.successes).toBe(0);
    for (let i = 0; i < 3; i++) record(s, 6);
    expect(s.target).toBe(9);
    record(s, 9); record(s, 9);
    expect(s.ladder.justCompleted).toBe(false);
    record(s, 9);
    expect(s.ladder.justCompleted).toBe(true);
    expect(s.target).toBe(3);
    record(s, 1);
    expect(s.ladder.justCompleted).toBe(false);
  });
});

describe('random', () => {
  it('picks from 1–9 m in 0.5 m steps', () => {
    const c = randomChoices(cfg('random'));
    expect(c[0]).toBe(1);
    expect(c[c.length - 1]).toBe(9);
    expect(c).toHaveLength(17);
  });

  it('never repeats the previous distance', () => {
    const s = newSession(cfg('random'), seq(0.0));
    expect(s.target).toBe(1);
    record(s, 1, seq(0.0));
    expect(s.target).not.toBe(1);
  });

  it('distances missed by more are picked more often', () => {
    const att = (target: number, errorFrac: number): Attempt =>
      ({ mode: 'random', target, actual: target * (1 + errorFrac), error: target * errorFrac, errorFrac, outcome: 'short', at: 0 });
    const attempts = [att(6, -0.3), att(6, -0.3), att(3, 0)];
    expect(targetWeight(attempts, 6)).toBeCloseTo(4, 10);
    expect(targetWeight(attempts, 3)).toBe(1);
    expect(targetWeight(attempts, 8)).toBe(1);
    // over many draws 6 m comes up about 4× as often as an untried distance
    let n6 = 0, n8 = 0, seed = 12345;
    const rng = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (let i = 0; i < 20000; i++) { const t = randomTarget(attempts, cfg('random'), rng); if (t === 6) n6++; if (t === 8) n8++; }
    expect(n6 / n8).toBeGreaterThan(3.3);
    expect(n6 / n8).toBeLessThan(4.8);
  });
});

describe('summary', () => {
  it('counts successes and the average miss', () => {
    const s = newSession(cfg('fixed'));
    record(s, 4.5); record(s, 3.6); record(s, 5.4);
    const m = summarize(s.attempts);
    expect(m).toMatchObject({ count: 3, successes: 1, short: 1, long: 1 });
    expect(m.meanError).toBeCloseTo(0, 10);
    expect(m.meanAbsErrorFrac).toBeCloseTo(0.4 / 3, 10);
  });
});
