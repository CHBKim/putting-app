// Step 3: accuracy check over a set of test videos (one putt per video).
// Pure code — the browser page and the command-line report both use it.
import type { Img } from './ball';
import { expectedBallPx, measureTape, type TapeScale } from './tape';
import { BALL_DIAMETER_MM, type Putt } from './track';

export interface VideoCheck {
  name: string;
  putts: Putt[];
  tape: TapeScale | null;
  /** ball diameter the tape predicts (px) */
  expectedDiameterPx?: number;
  /** speed error implied by the ball ruler vs the tape ruler (fraction) */
  speedError?: number;
}

export interface Criteria {
  detectionRate: number; // e.g. 0.95
  speedTolerance: number; // e.g. 0.05
}

export const DEFAULT_CRITERIA: Criteria = { detectionRate: 0.95, speedTolerance: 0.05 };

export interface Verdict {
  detection: { found: number; total: number; pass: boolean };
  falseDetections: { videos: string[]; pass: boolean };
  speed: { within: number; checked: number; worst: number; mean: number; sd: number; pass: boolean };
  repeat: { checked: number; same: number; pass: boolean };
  pass: boolean;
}

/**
 * Compare the ball ruler with the tape ruler for one video. Speed is
 * proportional to mm per pixel, so a ball measured 1 % small gives a speed
 * 1 % high.
 */
export function checkVideo(name: string, putts: Putt[], firstFrame: Img | null, cameraHeightMm: number): VideoCheck {
  const out: VideoCheck = { name, putts, tape: null };
  const p = putts[0];
  if (!p || !firstFrame) return out;
  const lift = cameraHeightMm / (cameraHeightMm - BALL_DIAMETER_MM / 2);
  out.tape = measureTape(firstFrame, p.diameterPx / BALL_DIAMETER_MM / lift);
  if (out.tape && out.tape.disagreement < 0.01) {
    out.expectedDiameterPx = expectedBallPx(out.tape, cameraHeightMm);
    out.speedError = out.expectedDiameterPx / p.diameterPx - 1;
  }
  return out;
}

/** Two analyses of the same video should give identical numbers. */
export function samePutts(a: Putt[], b: Putt[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((p, i) => p.launchSpeed === b[i].launchSpeed && p.diameterPx === b[i].diameterPx && p.impactFrame === b[i].impactFrame);
}

export function judge(videos: VideoCheck[], repeats: boolean[], c: Criteria = DEFAULT_CRITERIA): Verdict {
  const found = videos.filter((v) => v.putts.length >= 1).length;
  const extra = videos.filter((v) => v.putts.length > 1).map((v) => v.name);
  const errs = videos.map((v) => v.speedError).filter((e): e is number => e !== undefined);
  const within = errs.filter((e) => Math.abs(e) <= c.speedTolerance).length;
  const mean = errs.length ? errs.reduce((a, b) => a + b, 0) / errs.length : 0;
  const sd = errs.length ? Math.sqrt(errs.reduce((a, b) => a + (b - mean) ** 2, 0) / errs.length) : 0;
  const v: Verdict = {
    detection: { found, total: videos.length, pass: videos.length > 0 && found / videos.length >= c.detectionRate },
    falseDetections: { videos: extra, pass: extra.length === 0 },
    speed: { within, checked: errs.length, worst: errs.length ? Math.max(...errs.map(Math.abs)) : 0, mean, sd,
      pass: errs.length > 0 && within === errs.length },
    repeat: { checked: repeats.length, same: repeats.filter(Boolean).length, pass: repeats.length > 0 && repeats.every(Boolean) },
    pass: false,
  };
  v.pass = v.detection.pass && v.falseDetections.pass && v.speed.pass && v.repeat.pass;
  return v;
}
