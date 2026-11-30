// Independent ruler for testing: a yellow tape measure lying in the frame.
// Its inch and centimetre labels repeat at a fixed spacing; measuring that
// spacing over the whole visible tape gives pixels per mm to a fraction of a
// percent, without trusting the ball.
import type { Img } from './ball';

export interface TapeScale {
  pxPerMm: number;
  /** from the inch labels and from the cm labels (should agree) */
  pxPerMmInch: number;
  pxPerMmCm: number;
  /** |inch − cm| / mean, as a fraction — large means the reading is unreliable */
  disagreement: number;
  /** tape position: rows and the clean (unblocked) column range used */
  rows: [number, number];
  cols: [number, number];
}

const isYellow = (r: number, g: number, b: number) => r > 150 && g > 130 && b < 90;

/**
 * Find a horizontal yellow tape and measure its scale. `expectPxPerMm` (from
 * the ball) only sets the search window (±8 %), so a wrong ball size cannot
 * pull the answer; a reading outside the window fails the inch/cm agreement.
 */
export function measureTape(img: Img, expectPxPerMm: number, debug?: (m: string) => void): TapeScale | null {
  const { width: W, height: H, data, channels: c } = img;
  const yellowAt = (x: number, y: number) => { const p = (y * W + x) * c; return isYellow(data[p], data[p + 1], data[p + 2]); };

  // rows that are mostly yellow
  const rowFrac = new Float32Array(H);
  for (let y = 0; y < H; y++) { let n = 0; for (let x = 0; x < W; x++) if (yellowAt(x, y)) n++; rowFrac[y] = n / W; }
  let best: [number, number] | null = null;
  for (let y = 0; y < H;) {
    if (rowFrac[y] < 0.5) { y++; continue; }
    let e = y; while (e + 1 < H && rowFrac[e + 1] >= 0.5) e++;
    if (!best || e - y > best[1] - best[0]) best = [y, e];
    y = e + 1;
  }
  if (!best || best[1] - best[0] < 4) return null;
  const [y0, y1] = best, ym = (y0 + y1) >> 1;

  // columns where the tape is visible (not covered by the putter, feet...)
  const bad = new Uint8Array(W);
  for (let x = 0; x < W; x++) { let n = 0; for (let y = y0; y <= y1; y++) if (yellowAt(x, y)) n++; bad[x] = n < 0.5 * (y1 - y0 + 1) ? 1 : 0; }
  const grown = new Uint8Array(W);
  for (let x = 0; x < W; x++) if (bad[x]) for (let k = Math.max(0, x - 7); k <= Math.min(W - 1, x + 7); k++) grown[k] = 1;
  let run: [number, number] = [0, 0];
  for (let x = 0; x < W;) {
    if (grown[x]) { x++; continue; }
    let e = x; while (e + 1 < W && !grown[e + 1]) e++;
    if (e - x > run[1] - run[0]) run = [x, e];
    x = e + 1;
  }
  const x0 = run[0] + 5, x1 = run[1] - 5;
  debug?.(`band rows ${y0}-${y1}, clean cols ${x0}-${x1}`);
  if (x1 - x0 < 300) return null;

  const profile = (ya: number, yb: number): Float64Array => {
    const n = x1 - x0, p = new Float64Array(n);
    for (let x = x0; x < x1; x++) {
      let s = 0;
      for (let y = ya; y <= yb; y++) { const q = (y * W + x) * c; s += data[q] + data[q + 1] + data[q + 2]; }
      p[x - x0] = s / (3 * (yb - ya + 1));
    }
    // remove slow brightness changes (41 px moving average)
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let s = 0, m = 0;
      for (let k = Math.max(0, i - 20); k <= Math.min(n - 1, i + 20); k++) { s += p[k]; m++; }
      out[i] = p[i] - s / m;
    }
    return out;
  };

  // inch labels run along one edge, cm along the other; which is on top
  // depends on how the video is stored, so try both and keep the one where
  // the two scales agree
  const top = profile(y0, ym), bottom = profile(ym, y1);
  let pick: [number, number] | null = null;
  for (const [pi, pc] of [[top, bottom], [bottom, top]] as const) {
    const inch = period(pi, 25.4 * expectPxPerMm), cm = period(pc, 10 * expectPxPerMm, debug);
    debug?.(`inch ${inch} cm ${cm}`);
    if (!inch || !cm) continue;
    const ab: [number, number] = [inch / 25.4, cm / 10];
    const dis = (x: [number, number]) => Math.abs(x[0] - x[1]) / ((x[0] + x[1]) / 2);
    if (!pick || dis(ab) < dis(pick)) pick = ab;
  }
  if (!pick) return null;
  const [a, b] = pick;
  return {
    pxPerMm: (a + b) / 2, pxPerMmInch: a, pxPerMmCm: b,
    disagreement: Math.abs(a - b) / ((a + b) / 2),
    rows: [y0, y1], cols: [x0, x1],
  };
}

/**
 * Repeat spacing of a 1-D signal near `expect` (±8 %). Every candidate
 * spacing P is scored by the autocorrelation summed at P, 2P, 3P, … (a
 * "comb"); the best-scoring P is the spacing. Using all multiples at once
 * gives sub-pixel precision and cannot drift.
 */
export function period(p: Float64Array, expect: number, debug?: (m: string) => void): number | null {
  const n = p.length, L = Math.floor(n * 0.8);
  if (L < 3 * expect) { debug?.(`too short: L ${L}`); return null; }
  const ac = new Float64Array(L);
  for (let l = 0; l < L; l++) { let s = 0; for (let i = 0; i + l < n; i++) s += p[i] * p[i + l]; ac[l] = s / (n - l); }
  const at = (x: number) => { const i = Math.floor(x), f = x - i; return i + 1 < L ? ac[i] * (1 - f) + ac[i + 1] * f : 0; };
  const score = (P: number) => { let s = 0; const K = Math.floor((L - 2) / P); for (let k = 1; k <= K; k++) s += at(k * P); return s / K; };
  let best = -1, bestS = -Infinity;
  const step = 0.002;
  for (let P = expect * 0.92; P <= expect * 1.08; P += step) { const sc = score(P); if (sc > bestS) { bestS = sc; best = P; } }
  if (best < 0 || bestS <= 0) { debug?.('no repeating pattern'); return null; }
  // parabolic refinement around the best grid point
  const sm = score(best - step), sp = score(best + step), den = sm - 2 * bestS + sp;
  const P = den < 0 ? best + (0.5 * step * (sm - sp)) / den : best;
  debug?.(`period ${P.toFixed(4)} (score ${bestS.toFixed(2)})`);
  return P;
}

function slope(x: number[], y: number[]): number {
  const n = x.length, mx = x.reduce((a, b) => a + b) / n, my = y.reduce((a, b) => a + b) / n;
  let sxy = 0, sxx = 0;
  for (let i = 0; i < n; i++) { sxy += (x[i] - mx) * (y[i] - my); sxx += (x[i] - mx) ** 2; }
  return sxy / sxx;
}

/** Ball diameter (px) the tape predicts, allowing for the ball centre sitting
 *  one radius above the surface (closer to the camera). */
export function expectedBallPx(tape: TapeScale, cameraHeightMm: number, ballMm = 42.67): number {
  return ballMm * tape.pxPerMm * cameraHeightMm / (cameraHeightMm - ballMm / 2);
}
