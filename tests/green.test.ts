import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GREEN, FOOT, greenDistance, parseGreenSettings, puttGreenDistance, rollingSpeed, stimpMeters,
} from '../src/green';
import type { Putt } from '../src/track';

const putt = (launchSpeed: number, rollSpeed?: number) => ({ launchSpeed, rollSpeed } as Putt);

describe('green distance', () => {
  it('a ball rolling at the Stimpmeter speed goes exactly the stimp distance', () => {
    expect(greenDistance(1.83, 3.0)).toBeCloseTo(3.0, 10);
  });

  it('twice the speed goes four times as far', () => {
    expect(greenDistance(2 * 1.2, 3) / greenDistance(1.2, 3)).toBeCloseTo(4, 10);
  });

  it('scales with stimp and with the mat factor k', () => {
    expect(greenDistance(1.5, 2.4) / greenDistance(1.5, 3.0)).toBeCloseTo(0.8, 10);
    expect(greenDistance(1.5, 3, 1.1) / greenDistance(1.5, 3)).toBeCloseTo(1.1, 10);
  });

  it('feet and metres give the same answer', () => {
    expect(stimpMeters({ stimp: 8, unit: 'ft', k: 1 })).toBeCloseTo(8 * 0.3048, 10);
    const p = putt(2.0, 1.4);
    expect(puttGreenDistance(p, { stimp: 10, unit: 'ft', k: 1 }))
      .toBeCloseTo(puttGreenDistance(p, { stimp: 10 * FOOT, unit: 'm', k: 1 }), 10);
  });

  it('uses the measured rolling speed, else launch × 5/7', () => {
    expect(rollingSpeed(putt(1.2, 0.83))).toEqual({ speed: 0.83, measured: true });
    const r = rollingSpeed(putt(2.1));
    expect(r.measured).toBe(false);
    expect(r.speed).toBeCloseTo(1.5, 10);
  });

  it('default is 8 ft and bad saved values fall back to it', () => {
    expect(DEFAULT_GREEN).toEqual({ stimp: 8, unit: 'ft', k: 1 });
    expect(parseGreenSettings(null)).toEqual(DEFAULT_GREEN);
    expect(parseGreenSettings('not json')).toEqual(DEFAULT_GREEN);
    expect(parseGreenSettings('{"stimp":-3,"unit":"ft"}').stimp).toBe(8);
    expect(parseGreenSettings('{"stimp":2.9,"unit":"m"}')).toEqual({ stimp: 2.9, unit: 'm', k: 1 });
  });
});
