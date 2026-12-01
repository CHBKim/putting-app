// Step 4-2: practice modes. Pure logic — no browser APIs — so it is tested.
// One putt per video: each analysed video is one attempt at the current target.

export type Mode = 'fixed' | 'random' | 'ladder';

export interface TrainingConfig {
  mode: Mode;
  /** fixed-distance mode target (m) */
  fixedTarget: number;
  random: { min: number; max: number; step: number };
  ladder: { start: number; step: number; max: number; successesToAdvance: number };
  /** success band: |actual − target| ≤ tolerance × target */
  tolerance: number;
}

export const DEFAULT_TRAINING: TrainingConfig = {
  mode: 'fixed',
  fixedTarget: 4.5, // about 5 paces of 90 cm
  random: { min: 1, max: 9, step: 0.5 },
  ladder: { start: 3, step: 3, max: 9, successesToAdvance: 3 },
  tolerance: 0.1,
};

export type Outcome = 'success' | 'short' | 'long';

export interface Attempt {
  mode: Mode;
  target: number;
  actual: number;
  /** actual − target (m) */
  error: number;
  /** error ÷ target */
  errorFrac: number;
  outcome: Outcome;
  /** when it was recorded (ms since 1970) */
  at: number;
  video?: string;
}

export interface Ladder {
  /** current rung distance (m) */
  rung: number;
  /** successes so far on this rung */
  successes: number;
  /** finished the top rung on the previous attempt */
  justCompleted: boolean;
}

export interface Session {
  config: TrainingConfig;
  attempts: Attempt[];
  target: number;
  ladder: Ladder;
}

/** Random number source in [0, 1); injectable for tests. */
export type Rng = () => number;

export function judge(target: number, actual: number, tolerance = DEFAULT_TRAINING.tolerance): Omit<Attempt, 'mode' | 'at' | 'video'> {
  const error = actual - target;
  const errorFrac = error / target;
  // small epsilon so exactly ±10 % counts as success despite rounding
  const outcome: Outcome = Math.abs(errorFrac) <= tolerance + 1e-9 ? 'success' : error < 0 ? 'short' : 'long';
  return { target, actual, error, errorFrac, outcome };
}

export function newSession(config: TrainingConfig, rng: Rng = Math.random): Session {
  const s: Session = {
    config,
    attempts: [],
    target: 0,
    ladder: { rung: config.ladder.start, successes: 0, justCompleted: false },
  };
  s.target = firstTarget(s, rng);
  return s;
}

function firstTarget(s: Session, rng: Rng): number {
  const c = s.config;
  if (c.mode === 'fixed') return c.fixedTarget;
  if (c.mode === 'ladder') return s.ladder.rung;
  return randomTarget([], c, rng);
}

/** Record one putt at the current target and move to the next target. */
export function record(s: Session, actual: number, rng: Rng = Math.random, video?: string, at = Date.now()): Attempt {
  const a: Attempt = { ...judge(s.target, actual, s.config.tolerance), mode: s.config.mode, at, video };
  s.attempts.push(a);
  const c = s.config;
  s.ladder.justCompleted = false;
  if (c.mode === 'fixed') s.target = c.fixedTarget;
  else if (c.mode === 'ladder') {
    if (a.outcome === 'success') s.ladder.successes++;
    if (s.ladder.successes >= c.ladder.successesToAdvance) {
      const next = s.ladder.rung + c.ladder.step;
      if (next > c.ladder.max + 1e-9) {
        s.ladder.justCompleted = true;
        s.ladder.rung = c.ladder.start;
      } else s.ladder.rung = next;
      s.ladder.successes = 0;
    }
    s.target = s.ladder.rung;
  } else s.target = randomTarget(s.attempts, c, rng, s.target);
  return a;
}

/** All distances random mode can pick (m). */
export function randomChoices(c: TrainingConfig): number[] {
  const out: number[] = [];
  for (let d = c.random.min; d <= c.random.max + 1e-9; d += c.random.step) out.push(Math.round(d * 100) / 100);
  return out;
}

/**
 * Pick a random target. Distances where recent putts missed by more get picked
 * more often: weight = 1 + (average |error| of the last 3 putts there ÷ 10 %),
 * capped at 4. Never the same distance twice in a row.
 */
export function randomTarget(attempts: Attempt[], c: TrainingConfig, rng: Rng, previous?: number): number {
  const choices = randomChoices(c).filter((d) => choices1(d, previous, c));
  const weights = choices.map((d) => targetWeight(attempts, d, c.tolerance));
  const total = weights.reduce((a, b) => a + b, 0);
  let r = rng() * total;
  for (let i = 0; i < choices.length; i++) { r -= weights[i]; if (r < 0) return choices[i]; }
  return choices[choices.length - 1];
}

function choices1(d: number, previous: number | undefined, c: TrainingConfig): boolean {
  if (previous === undefined) return true;
  // only exclude the previous distance if something else is left
  return Math.abs(d - previous) > 1e-9 || randomChoices(c).length === 1;
}

export function targetWeight(attempts: Attempt[], distance: number, tolerance = DEFAULT_TRAINING.tolerance): number {
  const recent = attempts.filter((a) => Math.abs(a.target - distance) < 1e-9).slice(-3);
  if (!recent.length) return 1;
  const mean = recent.reduce((s, a) => s + Math.abs(a.errorFrac), 0) / recent.length;
  return Math.min(4, 1 + mean / tolerance);
}

export interface Summary {
  count: number;
  successes: number;
  /** average signed error (m): negative = short */
  meanError: number;
  /** average |error| ÷ target */
  meanAbsErrorFrac: number;
  short: number;
  long: number;
}

export function summarize(attempts: Attempt[]): Summary {
  const n = attempts.length;
  return {
    count: n,
    successes: attempts.filter((a) => a.outcome === 'success').length,
    meanError: n ? attempts.reduce((s, a) => s + a.error, 0) / n : 0,
    meanAbsErrorFrac: n ? attempts.reduce((s, a) => s + Math.abs(a.errorFrac), 0) / n : 0,
    short: attempts.filter((a) => a.outcome === 'short').length,
    long: attempts.filter((a) => a.outcome === 'long').length,
  };
}
