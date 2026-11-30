// Turns per-frame ball measurements into putts with a launch speed.
import type { BallObs } from './ball';

export const BALL_DIAMETER_MM = 42.67;

export interface FrameObs {
  frame: number; // presentation index
  time: number;  // seconds, from the file
  balls: BallObs[];
}

export interface TrackPoint extends BallObs { frame: number; time: number }

export interface Putt {
  impactFrame: number;
  /** seconds; sub-frame, from extrapolating the fit back to the rest position */
  impactTime: number;
  rest: { x: number; y: number };
  /** ball diameter while at rest (px) and the resulting scale */
  diameterPx: number;
  mmPerPx: number;
  /** speed at impact from a quadratic fit (m/s) — the main number */
  launchSpeed: number;
  /** straight-line fit speed over the same window (m/s) */
  averageSpeed: number;
  /** deceleration over the window (m/s², positive = slowing) */
  deceleration: number;
  /** fitted window, mm travelled from rest */
  windowMm: [number, number];
  pointsUsed: number;
  /** RMS of fit residuals (mm) — a quality signal */
  residualMm: number;
  /** direction of travel in coded-frame pixels (unit vector) */
  direction: { x: number; y: number };
  /** all track points from rest through the end of the roll */
  path: TrackPoint[];
  /** frames used in the fit */
  fitFrames: number[];
}

export interface TrackOptions {
  /** start of the fit window, mm from rest (skips contact frames) */
  fitStartMm: number;
  /** end of the fit window, mm from rest */
  fitEndMm: number;
  /** frames without a ball before a track ends */
  maxMissed: number;
}

export const DEFAULT_TRACK: TrackOptions = { fitStartMm: 10, fitEndMm: 300, maxMissed: 12 };

const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);
const median = (v: number[]) => { const s = [...v].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : NaN; };

/** Follow one ball from frame to frame. Returns separate tracks. */
export function buildTracks(frames: FrameObs[], maxMissed = DEFAULT_TRACK.maxMissed): TrackPoint[][] {
  const tracks: TrackPoint[][] = [];
  let cur: TrackPoint[] = [];
  let missed = 0;
  for (const fr of frames) {
    if (!cur.length) {
      // start on the roundest full ball in view
      const round = fr.balls.filter((b) => !b.atEdge && b.major / b.minor < 1.25);
      if (round.length) {
        const b = round.reduce((a, c) => (c.areaDiameter > a.areaDiameter ? c : a));
        cur = [{ ...b, frame: fr.frame, time: fr.time }];
        missed = 0;
      }
      continue;
    }
    const last = cur[cur.length - 1];
    const prev = cur.length > 1 ? cur[cur.length - 2] : last;
    const dtPrev = last.time - prev.time;
    const dt = fr.time - last.time;
    const vx = dtPrev > 0 ? (last.x - prev.x) / dtPrev : 0;
    const vy = dtPrev > 0 ? (last.y - prev.y) / dtPrev : 0;
    const pred = { x: last.x + vx * dt, y: last.y + vy * dt };
    const d = last.minor || last.areaDiameter;
    const gate = 0.6 * d + Math.hypot(vx, vy) * dt * 0.5;
    let best: BallObs | null = null, bestD = Infinity;
    for (const b of fr.balls) {
      const dd = dist(b, pred);
      if (dd < bestD) { bestD = dd; best = b; }
    }
    // a still ball can be kicked hard: also accept a jump along any direction up to 1.5 D
    const ok = best && (bestD <= gate || (Math.hypot(vx, vy) * dt < 0.05 * d && dist(best, last) <= 1.5 * d));
    if (ok && best) {
      cur.push({ ...best, frame: fr.frame, time: fr.time });
      missed = 0;
    } else if (++missed > maxMissed) {
      tracks.push(cur);
      cur = [];
    }
  }
  if (cur.length) tracks.push(cur);
  return tracks;
}

/** Least squares polynomial fit (degree 1 or 2). Returns coefficients c0 + c1 t + c2 t². */
export function polyfit(t: number[], y: number[], degree: 1 | 2): number[] {
  const n = degree + 1;
  const A = Array.from({ length: n }, () => new Array(n + 1).fill(0));
  for (let k = 0; k < t.length; k++) {
    const p = [1, t[k], t[k] * t[k]];
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) A[i][j] += p[i] * p[j];
      A[i][n] += p[i] * y[k];
    }
  }
  for (let i = 0; i < n; i++) { // Gauss-Jordan
    let piv = i;
    for (let r = i + 1; r < n; r++) if (Math.abs(A[r][i]) > Math.abs(A[piv][i])) piv = r;
    [A[i], A[piv]] = [A[piv], A[i]];
    for (let r = 0; r < n; r++) {
      if (r === i) continue;
      const m = A[r][i] / A[i][i];
      for (let c = i; c <= n; c++) A[r][c] -= m * A[i][c];
    }
  }
  const c = A.map((row, i) => row[n] / row[i]);
  return degree === 1 ? [c[0], c[1], 0] : c;
}

/** Find putts in one track: a still ball that starts moving away. */
export function puttsInTrack(track: TrackPoint[], opt: TrackOptions = DEFAULT_TRACK): Putt[] {
  const putts: Putt[] = [];
  let i = 0;
  while (i < track.length) {
    // 1) a still run: ≥ 8 points within 2% of a diameter of their median
    let j = i;
    const still: TrackPoint[] = [];
    while (j < track.length) {
      const run = track.slice(Math.max(i, j - 7), j + 1);
      const mx = median(run.map((p) => p.x)), my = median(run.map((p) => p.y));
      const d = median(run.map((p) => p.areaDiameter));
      if (run.length >= 8 && run.every((p) => Math.hypot(p.x - mx, p.y - my) < 0.02 * d && !p.atEdge)) {
        still.length = 0;
        still.push(...run);
        // extend the still run as far as it goes
        let k = j + 1;
        while (k < track.length && Math.hypot(track[k].x - mx, track[k].y - my) < 0.04 * d) { still.push(track[k]); k++; }
        j = k;
        break;
      }
      j++;
    }
    if (!still.length || j >= track.length) break;

    const restX = median(still.map((p) => p.x)), restY = median(still.map((p) => p.y));
    const rest = { x: restX, y: restY };
    // the ruler: sub-pixel circle fits of the still ball (fallback: mask area)
    const fits = still.map((p) => p.circleDiameter).filter((d): d is number => d !== undefined);
    const diameterPx = fits.length >= 3 ? median(fits) : median(still.map((p) => p.areaDiameter));
    const mmPerPx = BALL_DIAMETER_MM / diameterPx;

    // 2) the roll: points after the still run, while moving away from rest
    const roll: TrackPoint[] = [];
    let k = j;
    let far = 0;
    while (k < track.length) {
      const p = track[k];
      const r = dist(p, rest);
      if (r + 0.1 * diameterPx < far) break; // came back / new rest elsewhere handled by next loop
      far = Math.max(far, r);
      roll.push(p);
      k++;
      if (roll.length > 8 && dist(track[k - 1], track[k - 9] ?? p) < 0.02 * diameterPx) break; // stopped
    }
    if (far < diameterPx) { i = k; continue; } // nudge, not a putt

    // direction from rest to the farthest good point within the window
    const good = (p: TrackPoint) => !p.atEdge && p.minor > 0.85 * diameterPx && p.minor < 1.15 * diameterPx;
    const inWin = roll.filter((p) => good(p) && dist(p, rest) * mmPerPx <= opt.fitEndMm);
    const ref = inWin[inWin.length - 1] ?? roll[roll.length - 1];
    const L = dist(ref, rest) || 1;
    const dir = { x: (ref.x - rest.x) / L, y: (ref.y - rest.y) / L };
    const sMm = (p: TrackPoint) => ((p.x - rest.x) * dir.x + (p.y - rest.y) * dir.y) * mmPerPx;

    const fit = roll.filter((p) => good(p) && sMm(p) >= opt.fitStartMm && sMm(p) <= opt.fitEndMm);
    const impactFrame = roll[0].frame;
    if (fit.length >= 4) {
      const t0 = fit[0].time;
      const ts = fit.map((p) => p.time - t0);
      const ss = fit.map((p) => sMm(p) / 1000); // metres
      const q = polyfit(ts, ss, 2);
      const l = polyfit(ts, ss, 1);
      // impact: where the quadratic reaches s = 0 (closest root before the window)
      let tImp: number;
      const [c0, c1, c2] = q;
      if (Math.abs(c2) < 1e-9) tImp = -c0 / c1;
      else {
        const disc = c1 * c1 - 4 * c2 * c0;
        const roots = disc >= 0 ? [(-c1 + Math.sqrt(disc)) / (2 * c2), (-c1 - Math.sqrt(disc)) / (2 * c2)] : [-c0 / c1];
        tImp = roots.filter((r) => r <= 0).sort((a, b) => b - a)[0] ?? -c0 / c1;
      }
      const resid = Math.sqrt(ts.reduce((s, t, n) => s + (q[0] + q[1] * t + q[2] * t * t - ss[n]) ** 2, 0) / ts.length) * 1000;
      putts.push({
        impactFrame,
        impactTime: t0 + tImp,
        rest,
        diameterPx,
        mmPerPx,
        launchSpeed: c1 + 2 * c2 * tImp,
        averageSpeed: l[1],
        deceleration: -2 * c2,
        windowMm: [sMm(fit[0]), sMm(fit[fit.length - 1])],
        pointsUsed: fit.length,
        residualMm: resid,
        direction: dir,
        path: [still[still.length - 1], ...roll],
        fitFrames: fit.map((p) => p.frame),
      });
    }
    i = k;
  }
  return putts;
}

export function findPutts(frames: FrameObs[], opt: TrackOptions = DEFAULT_TRACK): Putt[] {
  return buildTracks(frames, opt.maxMissed).flatMap((t) => puttsInTrack(t, opt));
}
