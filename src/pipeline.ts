// Per-frame ball detection, shared by the browser and the tests.
import { findCandidates, measureCircle, refine, roiFor, type BallObs, type Img } from './ball';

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
  const cands = findCandidates(fa.small(scale), scale).sort((a, b) => b.diameter - a.diameter).slice(0, 6);
  const out: BallObs[] = [];
  for (const c of cands) {
    const r = roiFor(c, fa.width, fa.height);
    if (r.w < 4 || r.h < 4) continue;
    const roi = fa.region(r.x, r.y, r.w, r.h);
    const obs = refine(roi, r.x, r.y, fa.width, fa.height, c.x, c.y);
    if (obs && !obs.atEdge && obs.major / obs.minor < 1.15) {
      const circle = measureCircle(roi, r.x, r.y, obs.x, obs.y, obs.minor);
      if (circle) obs.circleDiameter = circle.diameter;
    }
    if (obs && !out.some((o) => Math.hypot(o.x - obs.x, o.y - obs.y) < 0.5 * obs.minor)) out.push(obs);
  }
  return out;
}
