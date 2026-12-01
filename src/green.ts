// Step 4-1: how far a putt would roll on a real green.
//
//   distance = stimp × k × (rolling speed ÷ 1.83)²
//
// A Stimpmeter releases the ball rolling at 1.83 m/s, and on a flat green a
// rolling ball slows at a steady rate, so distance grows with speed squared.
// A putted ball first skids, then rolls at about 5/7 of its launch speed
// (seen in every test video where rolling started on screen: 0.68–0.74), so
// the rolling speed is what matches the Stimpmeter, not the launch speed.
// Assumes a flat green; slope and grain are ignored, as is the few cm the
// ball travels while skidding.
import type { Putt } from './track';

export const STIMP_RELEASE_SPEED = 1.83; // m/s
export const ROLL_RATIO = 5 / 7;
export const FOOT = 0.3048; // m

export type SpeedUnit = 'ft' | 'm';

export interface GreenSettings {
  /** green speed (Stimpmeter reading) in `unit` */
  stimp: number;
  unit: SpeedUnit;
  /** mat correction factor (2nd phase; 1 = none) */
  k: number;
}

export const DEFAULT_GREEN: GreenSettings = { stimp: 8, unit: 'ft', k: 1 };

export function stimpMeters(s: GreenSettings): number {
  return s.unit === 'ft' ? s.stimp * FOOT : s.stimp;
}

export interface RollingSpeed {
  speed: number;
  /** true: measured on screen; false: launch speed × 5/7 */
  measured: boolean;
}

export function rollingSpeed(p: Putt): RollingSpeed {
  return p.rollSpeed !== undefined
    ? { speed: p.rollSpeed, measured: true }
    : { speed: p.launchSpeed * ROLL_RATIO, measured: false };
}

/** Distance on the green (m) for a ball rolling at `rollSpeed` m/s. */
export function greenDistance(rollSpeed: number, stimpM: number, k = 1): number {
  return stimpM * k * (rollSpeed / STIMP_RELEASE_SPEED) ** 2;
}

export function puttGreenDistance(p: Putt, s: GreenSettings): number {
  return greenDistance(rollingSpeed(p).speed, stimpMeters(s), s.k);
}

/** Parse saved settings, falling back to defaults for anything missing or odd. */
export function parseGreenSettings(raw: string | null): GreenSettings {
  try {
    const o = raw ? JSON.parse(raw) : {};
    const unit: SpeedUnit = o.unit === 'm' ? 'm' : 'ft';
    const stimp = Number(o.stimp);
    const k = Number(o.k);
    return {
      unit,
      stimp: stimp > 0 && stimp < 30 ? stimp : unit === 'm' ? +(DEFAULT_GREEN.stimp * FOOT).toFixed(2) : DEFAULT_GREEN.stimp,
      k: k > 0.2 && k < 5 ? k : 1,
    };
  } catch {
    return { ...DEFAULT_GREEN };
  }
}
