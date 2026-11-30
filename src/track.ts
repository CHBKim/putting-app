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
  /**
   * Speed at impact (m/s) — the main number. From the skid-then-roll fit when
   * the ball starts rolling on screen, otherwise from a quadratic fit of the
   * first 30 cm (the ball is still skidding there, so deceleration is steady).
   */
  launchSpeed: number;
  /** which fit gave launchSpeed */
  launchMethod: 'two-phase' | 'quadratic';
  /** speed at impact from the quadratic fit of the first 30 cm (m/s) */
  launchSpeedQuad: number;
  /** straight-line fit speed over the same window (m/s) */
  averageSpeed: number;
  /** deceleration over the window (m/s², positive = slowing) */
  deceleration: number;
  /** fitted window, mm travelled from rest */
  windowMm: [number, number];
  pointsUsed: number;
  /** RMS of fit residuals (mm) — a quality signal */
  residualMm: number;
  /**
   * Speed when the ball stops skidding and starts rolling (m/s), from a
   * two-phase fit (skid: strong deceleration, then roll: gentle). Undefined
   * when the change is not seen on screen.
   */
  rollSpeed?: number;
  /** time from impact to the start of rolling (s) */
  rollStartTime?: number;
  /** deceleration while skidding and while rolling (m/s²) */
  skidDecel?: number;
  rollDecel?: number;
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
  /** optional: told why a candidate putt was dropped (for debugging) */
  debug?: (msg: string) => void;
}

export const DEFAULT_TRACK: TrackOptions = { fitStartMm: 10, fitEndMm: 300, maxMissed: 12 };

const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);
const median = (v: number[]) => { const s = [...v].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : NaN; };

/**
 * Follow every ball-like object from frame to frame at once. Static things
 * (logos, markers) and the putter get their own tracks; puttsInTrack later
 * keeps only a round object that sits still and then rolls away.
 */
export function buildTracks(frames: FrameObs[], maxMissed = DEFAULT_TRACK.maxMissed): TrackPoint[][] {
  interface Live { pts: TrackPoint[]; missed: number }
  const live: Live[] = [];
  const done: TrackPoint[][] = [];
  for (const frAll of frames) {
    // Blobs touching the frame or crop edge are merged with something or cut
    // off; their centres are unreliable, so they never join a track.
    const fr = { ...frAll, balls: frAll.balls.filter((b) => !b.atEdge) };
    // predicted position for each live track
    const preds = live.map((t) => {
      const last = t.pts[t.pts.length - 1];
      const prev = t.pts.length > 1 ? t.pts[t.pts.length - 2] : last;
      const dtPrev = last.time - prev.time, dt = fr.time - last.time;
      const vx = dtPrev > 0 ? (last.x - prev.x) / dtPrev : 0;
      const vy = dtPrev > 0 ? (last.y - prev.y) / dtPrev : 0;
      const d = last.minor || last.areaDiameter;
      const step = Math.hypot(vx, vy) * dt;
      return { x: last.x + vx * dt, y: last.y + vy * dt, last, d,
        // a (nearly) still ball can be kicked hard: allow a jump up to 1.5 D.
        // Blob centres wobble a few px when the putter touches the ball, so
        // "nearly still" is generous.
        gate: step < 0.2 * d ? 1.5 * d : 0.6 * d + 0.5 * step };
    });
    // greedy nearest assignment
    const pairs: [number, number, number][] = [];
    const sizeOf = (b: BallObs) => b.circleDiameter ?? b.major;
    preds.forEach((p, ti) => fr.balls.forEach((b, bi) => {
      // only something of similar size can be the same object (stops a track
      // jumping from the ball onto a speck or the putter)
      const ratio = sizeOf(b) / sizeOf(p.last);
      if (ratio < 0.5 || ratio > 2) return;
      const dd = Math.min(dist(b, p), dist(b, p.last) <= p.gate && p.gate >= 1.5 * p.d ? dist(b, p.last) : Infinity);
      if (dd <= p.gate) pairs.push([dd, ti, bi]);
    }));
    pairs.sort((a, b) => a[0] - b[0]);
    const usedT = new Set<number>(), usedB = new Set<number>();
    for (const [, ti, bi] of pairs) {
      if (usedT.has(ti) || usedB.has(bi)) continue;
      usedT.add(ti); usedB.add(bi);
      live[ti].pts.push({ ...fr.balls[bi], frame: fr.frame, time: fr.time });
      live[ti].missed = 0;
    }
    for (let ti = live.length - 1; ti >= 0; ti--) {
      if (usedT.has(ti)) continue;
      if (++live[ti].missed > maxMissed) { done.push(live[ti].pts); live.splice(ti, 1); }
    }
    fr.balls.forEach((b, bi) => {
      if (!usedB.has(bi)) live.push({ pts: [{ ...b, frame: fr.frame, time: fr.time }], missed: 0 });
    });
  }
  for (const t of live) done.push(t.pts);
  return stitch(done.sort((a, b) => a[0].frame - b[0].frame)).filter((t) => t.length >= 8);
}

/**
 * Join a track that ends with a track that starts a few frames later close by
 * (the ball is often lost for a frame or two at impact, when the putter touches it).
 */
function stitch(tracks: TrackPoint[][]): TrackPoint[][] {
  const out = tracks.map((t) => [...t]);
  let joined = true;
  while (joined) {
    joined = false;
    for (let a = 0; a < out.length && !joined; a++) {
      const end = out[a][out[a].length - 1];
      const d = end.circleDiameter ?? end.minor;
      for (let b = 0; b < out.length; b++) {
        if (a === b) continue;
        const start = out[b][0];
        const gap = start.frame - end.frame;
        const ratio = (start.circleDiameter ?? start.major) / (end.circleDiameter ?? end.major);
        if (gap >= 1 && gap <= 4 && dist(start, end) <= 2.5 * d * gap && ratio > 0.5 && ratio < 2) {
          out[a].push(...out[b]);
          out.splice(b, 1);
          joined = true;
          break;
        }
      }
    }
  }
  return out;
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

/** Solve a small dense linear system (Gauss-Jordan). */
function solve(A: number[][], b: number[]): number[] | null {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let i = 0; i < n; i++) {
    let p = i;
    for (let r = i + 1; r < n; r++) if (Math.abs(M[r][i]) > Math.abs(M[p][i])) p = r;
    if (Math.abs(M[p][i]) < 1e-12) return null;
    [M[i], M[p]] = [M[p], M[i]];
    for (let r = 0; r < n; r++) {
      if (r === i) continue;
      const m = M[r][i] / M[i][i];
      for (let c = i; c <= n; c++) M[r][c] -= m * M[i][c];
    }
  }
  return M.map((r, i) => r[n] / r[i]);
}

export interface TwoPhase { v0: number; a1: number; a2: number; tr: number; vr: number; sse: number; sseQuad: number }

/**
 * Skid-then-roll fit: s(t) = s0 + v0 t − ∫∫a, with deceleration a1 before tr
 * and a2 after (position and speed continuous). tr is found by search.
 * Returns null unless the two phases are clearly different and both seen.
 */
export function fitTwoPhase(t: number[], s: number[]): TwoPhase | null {
  const n = t.length;
  if (n < 12) return null;
  const q = polyfit(t, s, 2);
  const sseQuad = t.reduce((a, ti, i) => a + (q[0] + q[1] * ti + q[2] * ti * ti - s[i]) ** 2, 0);
  let best: TwoPhase | null = null;
  for (let k = 5; k < n - 5; k++) {
    const tr = t[k];
    const basis = (ti: number) => {
      const before = Math.min(ti, tr), after = Math.max(0, ti - tr);
      return [1, ti, -(0.5 * before * before + tr * after), -0.5 * after * after];
    };
    const A = [0, 1, 2, 3].map(() => [0, 0, 0, 0]), b = [0, 0, 0, 0];
    for (let i = 0; i < n; i++) {
      const f = basis(t[i]);
      for (let r = 0; r < 4; r++) { b[r] += f[r] * s[i]; for (let c = 0; c < 4; c++) A[r][c] += f[r] * f[c]; }
    }
    const x = solve(A, b);
    if (!x) continue;
    const sse = t.reduce((a, ti, i) => { const f = basis(ti); return a + (f[0] * x[0] + f[1] * x[1] + f[2] * x[2] + f[3] * x[3] - s[i]) ** 2; }, 0);
    if (!best || sse < best.sse) best = { v0: x[1], a1: x[2], a2: x[3], tr, vr: x[1] - x[2] * tr, sse, sseQuad };
  }
  // accept only a clear skid→roll change: much better fit, stronger skid decel
  if (!best || best.a1 <= 0 || best.a1 < 2 * Math.max(best.a2, 0.01) || best.sse > 0.5 * sseQuad) return null;
  return best;
}

/** Find putts in one track: a still ball that starts moving away. */
/** A clean circle fit: a still, unobstructed ball — usable as the ruler. */
const clean = (p: BallObs) => p.cx !== undefined && (p.circleRms ?? 0) <= 1;

export function puttsInTrack(track: TrackPoint[], opt: TrackOptions = DEFAULT_TRACK): Putt[] {
  const putts: Putt[] = [];
  let i = 0;
  while (i < track.length) {
    // 1) a still run: ≥ 8 circle-fitted points (others may sit between them,
    //    e.g. while the putter touches the ball) within 2 % of a diameter
    let j = i;
    const still: TrackPoint[] = [];
    let mx = 0, my = 0;
    while (j < track.length) {
      const run: TrackPoint[] = [];
      for (let k = j; k >= i && run.length < 8; k--) if (clean(track[k])) run.unshift(track[k]);
      if (run.length === 8 && run[7].frame - run[0].frame <= 30) {
        mx = median(run.map((p) => p.cx!)); my = median(run.map((p) => p.cy!));
        const d = median(run.map((p) => p.circleDiameter!));
        if (run.every((p) => Math.hypot(p.cx! - mx, p.cy! - my) < 0.03 * d)) {
          still.length = 0;
          still.push(...run);
          // extend while the ball stays put (blob centre may wobble when the putter touches it)
          let k = j + 1;
          while (k < track.length) {
            const p = track[k];
            const near = clean(p) ? Math.hypot(p.cx! - mx, p.cy! - my) < 0.05 * d : Math.hypot(p.x - mx, p.y - my) < 0.3 * d;
            if (!near) break;
            if (clean(p)) still.push(p);
            k++;
          }
          j = k;
          break;
        }
      }
      j++;
    }
    if (!still.length || j >= track.length) { if (track.length > 50) opt.debug?.(`track ${track[0].frame}-${track[track.length-1].frame}: no still run then motion (still ${still.length})`); break; }

    // the ruler: sub-pixel circle fits of the still ball
    const diameterPx = median(still.map((p) => p.circleDiameter!));
    const mmPerPx = BALL_DIAMETER_MM / diameterPx;
    let rest = { x: mx, y: my };

    // Ball-sized? A circle fit gives the size directly. Without one, the blob
    // may be cut on its shaded side (narrow) or stretched by motion blur
    // (long), so only check it loosely.
    const sizeOk = (p: TrackPoint) => p.circleDiameter !== undefined
      ? p.circleDiameter > 0.85 * diameterPx && p.circleDiameter < 1.15 * diameterPx
      : p.major > 0.85 * diameterPx && p.major < 1.8 * diameterPx && p.minor > 0.55 * diameterPx;

    // 2) the roll: points after the still run, while moving away from rest.
    //    It ends when the ball stops, comes back, or stops looking like the
    //    ball for 3 frames in a row (left the frame, merged with a line).
    const roll: TrackPoint[] = [];
    let k = j;
    let far = 0;
    let bad = 0;
    while (k < track.length) {
      const p = track[k];
      const r = dist(p, rest);
      if (r + 0.1 * diameterPx < far) break; // came back / new rest elsewhere handled by next loop
      bad = !p.atEdge && sizeOk(p) ? 0 : bad + 1;
      if (bad >= 3) { roll.splice(roll.length - 2, 2); k++; break; }
      far = Math.max(far, r);
      roll.push(p);
      k++;
      if (roll.length > 8 && dist(track[k - 1], track[k - 9] ?? p) < 0.02 * diameterPx) break; // stopped
    }
    if (far < diameterPx) { opt.debug?.(`frames ${roll[0]?.frame}-${roll[roll.length-1]?.frame}: moved only ${far.toFixed(0)} px`); i = k; continue; } // nudge, not a putt

    // Positions: circle-fit centres when the roll has them (exact even when a
    // shaded half or a rotating logo distorts the blob), otherwise blob centres.
    // Never mix the two in one fit: they can differ by a few pixels.
    const circ = roll.filter((p) => p.cx !== undefined).length;
    const useCircle = circ >= Math.max(6, 0.4 * roll.length);
    const pos = (p: TrackPoint) => (useCircle ? { x: p.cx!, y: p.cy! } : { x: p.x, y: p.y });
    if (!useCircle) {
      const clean = still.filter((p) => Math.hypot(p.x - p.cx!, p.y - p.cy!) < 0.05 * p.circleDiameter!);
      rest = clean.length >= 3 ? { x: median(clean.map((p) => p.x)), y: median(clean.map((p) => p.y)) } : rest;
    }
    const good = (p: TrackPoint) => !p.atEdge && (!useCircle || p.cx !== undefined) && sizeOk(p);

    // direction from rest to the farthest good point within the window
    const inWin = roll.filter((p) => good(p) && dist(pos(p), rest) * mmPerPx <= opt.fitEndMm);
    const ref = pos(inWin[inWin.length - 1] ?? roll[roll.length - 1]);
    const L = dist(ref, rest) || 1;
    const dir = { x: (ref.x - rest.x) / L, y: (ref.y - rest.y) / L };
    const sMm = (p: TrackPoint) => { const q = pos(p); return ((q.x - rest.x) * dir.x + (q.y - rest.y) * dir.y) * mmPerPx; };

    // a real roll keeps the ball's size and goes one way
    const sized = roll.filter((p) => !p.atEdge && sizeOk(p));
    if (sized.length < 0.6 * roll.length) { opt.debug?.(`frames ${roll[0].frame}-${roll[roll.length-1].frame}: size kept in ${sized.length}/${roll.length}`); i = k; continue; }
    const fit = roll.filter((p) => good(p) && sMm(p) >= opt.fitStartMm && sMm(p) <= opt.fitEndMm);
    const impactFrame = roll[0].frame;
    // sanity: a real putt is ball-sized and is measured from near the start
    // over a few centimetres (specks and wobbling marks fail these)
    const span = fit.length ? sMm(fit[fit.length - 1]) - sMm(fit[0]) : 0;
    if (diameterPx < 16 || (fit.length >= 4 && (span < 50 || sMm(fit[0]) > 80))) {
      opt.debug?.(`frames ${roll[0].frame}-${roll[roll.length - 1].frame}: not a putt (D ${diameterPx.toFixed(1)} px, window ${span.toFixed(0)} mm)`);
      i = k; continue;
    }
    if (fit.length < 4) opt.debug?.(`frames ${roll[0].frame}-${roll[roll.length-1].frame}: only ${fit.length} fit points (circle mode ${useCircle})`);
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
      // skid → roll over everything visible (not just the first 30 cm)
      const all = roll.filter((p) => good(p) && sMm(p) >= opt.fitStartMm);
      const tp = all.length >= 12
        ? fitTwoPhase(all.map((p) => p.time - (t0 + tImp)), all.map((p) => sMm(p) / 1000))
        : null;
      putts.push({
        rollSpeed: tp?.vr,
        rollStartTime: tp?.tr,
        skidDecel: tp?.a1,
        rollDecel: tp?.a2,
        impactFrame,
        impactTime: t0 + tImp,
        rest,
        diameterPx,
        mmPerPx,
        launchSpeed: tp ? tp.v0 : c1 + 2 * c2 * tImp,
        launchMethod: tp ? 'two-phase' : 'quadratic',
        launchSpeedQuad: c1 + 2 * c2 * tImp,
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
