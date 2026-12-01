// Stroke analysis helpers (S2 → S3). Pure maths, no DOM.
import type { HeadPoint, PutterModel } from './putter';
import type { Putt } from './track';

/** frames of follow-through checked after impact (0.3 s at 120 fps) */
export const FOLLOW_FRAMES = 36;

/**
 * The frames the stroke lives in: from the address frame used for
 * registration to a little after impact (the follow-through).
 */
export function strokeWindow(_pts: HeadPoint[], p: Putt, m: PutterModel): { from: number; to: number } {
  return { from: m.frame, to: p.impactFrame + FOLLOW_FRAMES };
}

/**
 * First frame of the backswing: the head has moved more than 5% of its
 * length from where it stood at registration and keeps moving. Null if never.
 */
export function strokeStart(pts: HeadPoint[], m: PutterModel): number | null {
  const thr = 0.05 * m.lengthPx;
  for (let k = 0; k < pts.length; k++) {
    const q = pts[k];
    if (!q.ok || Math.hypot(q.x - m.anchor.x, q.y - m.anchor.y) < thr) continue;
    // must keep going away for a few frames (not a waggle)
    const ahead = pts.slice(k, k + 6).filter((r) => r.ok);
    if (ahead.length >= 4 && ahead.every((r) => Math.hypot(r.x - m.anchor.x, r.y - m.anchor.y) >= thr)) return q.frame;
  }
  return null;
}
