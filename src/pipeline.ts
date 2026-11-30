// Per-frame ball detection, shared by the browser and the tests.
import { findCandidates, measureCircle, refine, roiFor, type BallObs, type Circle, type Img } from './ball';

export interface FrameAccess {
  width: number;
  height: number;
  /** whole frame downscaled by `scale` */
  small(scale: number): Img;
  /** full-resolution crop */
  region(x: number, y: number, w: number, h: number): Img;
}

export const COARSE_SCALE = 4;

export function detectBalls(fa: FrameAccess, scale = COARSE_SCALE): BallObs[] {
  const cands = findCandidates(fa.small(scale), scale).sort((a, b) => b.diameter - a.diameter).slice(0, 12);
  const out: BallObs[] = [];
  for (const c of cands) {
    const r = roiFor(c, fa.width, fa.height);
    if (r.w < 4 || r.h < 4) continue;
    const roi = fa.region(r.x, r.y, r.w, r.h);
    const obs = refine(roi, r.x, r.y, fa.width, fa.height, c.x, c.y);
    if (obs && !obs.atEdge && obs.major / obs.minor < 2.5) {
      // fit a circle to the edge; refit from the fitted centre once, because a
      // putter stuck to the ball pulls the blob centre off the ball
      // A shaded or logo side can make the blob look smaller than the ball, so
      // try a few starting sizes and keep the cleanest fit.
      // Prefer a clean fit (rms ≤ 1) backed by the most rays: more of the edge
      // agrees, so it is less likely to be pulled by a stripe or a nearby line.
      // A blurred moving ball has no clean fit; then take the lowest rms.
      let c: Circle | null = null;
      const better = (t: Circle, b: Circle | null) => {
        if (!b) return true;
        const tc = t.rms <= 1, bc = b.rms <= 1;
        if (tc !== bc) return tc;
        return tc ? t.rays > b.rays || (t.rays === b.rays && t.rms < b.rms) : t.rms < b.rms;
      };
      for (const guess of [obs.minor, obs.areaDiameter, obs.major]) {
        const t1 = measureCircle(roi, r.x, r.y, obs.x, obs.y, guess);
        const t2 = t1 && measureCircle(roi, r.x, r.y, t1.x, t1.y, t1.diameter);
        for (const t of [t1, t2]) if (t && t.rays >= 36 && better(t, c)) c = t;
        if (c && c.rms <= 0.7 && c.rays >= 60) break;
      }
      // second stage: on each ray take the edge nearest the robust circle
      if (c && c.rms <= 1) {
        const n = measureCircle(roi, r.x, r.y, c.x, c.y, c.diameter, 'near');
        if (n && n.rays >= 36 && n.rms <= 1) c = n;
      }
      if (c && c.rms <= 2.5 && c.diameter > 0.8 * obs.minor && c.diameter < 1.15 * obs.major) {
        obs.circleDiameter = c.diameter;
        obs.cx = c.x;
        obs.cy = c.y;
        obs.circleRms = c.rms;
      }
    }
    if (obs && !out.some((o) => Math.hypot(o.x - obs.x, o.y - obs.y) < 0.5 * obs.minor)) out.push(obs);
  }
  return out;
}
