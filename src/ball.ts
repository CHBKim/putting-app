// Temporary ball detector (design step 2): finds a white, round blob.
// Pure pixel code — no browser APIs — so it runs the same in tests.

export interface Img {
  data: Uint8Array | Uint8ClampedArray;
  width: number;
  height: number;
  /** 3 (RGB) or 4 (RGBA) */
  channels: number;
}

/** One ball measurement in full-resolution coded-frame pixels. */
export interface BallObs {
  x: number;
  y: number;
  /** diameter from area (px) — accurate for a still ball */
  areaDiameter: number;
  /** ellipse axes from second moments (px); minor ≈ width across motion */
  major: number;
  minor: number;
  /** blob touches the frame border (centre unreliable) */
  atEdge: boolean;
  /** sub-pixel circle fit (px): diameter and centre. Present when the edge is a
   * clean circle — robust to a putter or line touching the ball. */
  circleDiameter?: number;
  cx?: number;
  cy?: number;
  /** RMS of the circle fit (px). ≤ 1: clean still ball (usable as the ruler);
   * up to 2.5: blurred moving ball (centre still good, size approximate). */
  circleRms?: number;
}

/**
 * "Whiteness": bright in every channel and not warm. A golf ball is neutral or
 * slightly blue; wood, skin and most floors are warm (blue < red).
 */
export function whiteness(r: number, g: number, b: number): number {
  const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
  return mn + 2 * (b - r);
}

/**
 * Feature for the fine edge: brightness of the darkest channel, minus a
 * penalty for warm colours (wood, skin, floor shadow). Blue is not rewarded,
 * so a ball lit bluish on one side and grey on the other stays one level, and
 * green grass (dark in red) stays low.
 */
export function ballness(r: number, g: number, b: number): number {
  const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
  // a ball lit by warm room light is slightly yellow (blue a little below
  // red); only clearly warm colours (wood, skin, shadows on wood) are penalised
  const warm = b - r + 15;
  return mn + 3 * (warm < 0 ? warm : 0);
}

function featureMap(img: Img, fn: (r: number, g: number, b: number) => number): Float32Array {
  const { data, width, height, channels: c } = img;
  const out = new Float32Array(width * height);
  for (let i = 0, p = 0; i < out.length; i++, p += c) out[i] = fn(data[p], data[p + 1], data[p + 2]);
  return out;
}

/**
 * Box blur (radius r, separable). Removes fine texture such as grass blades
 * or carpet pile; a symmetric blur keeps an edge at the same half-level spot.
 */
export function boxBlur(f: Float32Array, w: number, h: number, r = 2): Float32Array {
  const tmp = new Float32Array(f.length), out = new Float32Array(f.length);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let s = 0, n = 0;
      for (let k = Math.max(0, x - r); k <= Math.min(w - 1, x + r); k++) { s += f[row + k]; n++; }
      tmp[row + x] = s / n;
    }
  }
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      let s = 0, n = 0;
      for (let k = Math.max(0, y - r); k <= Math.min(h - 1, y + r); k++) { s += tmp[k * w + x]; n++; }
      out[y * w + x] = s / n;
    }
  }
  return out;
}

interface Blob {
  label: number;
  area: number;
  sx: number; sy: number; sxx: number; syy: number; sxy: number;
  minX: number; maxX: number; minY: number; maxY: number;
}

/** 4-connected components of mask; returns blobs and the label image. */
function components(mask: Uint8Array, w: number, h: number): { blobs: Blob[]; labels: Int32Array } {
  const labels = new Int32Array(w * h);
  const blobs: Blob[] = [];
  const stack: number[] = [];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || labels[start]) continue;
    const label = blobs.length + 1;
    const b: Blob = { label, area: 0, sx: 0, sy: 0, sxx: 0, syy: 0, sxy: 0, minX: w, maxX: -1, minY: h, maxY: -1 };
    labels[start] = label;
    stack.push(start);
    while (stack.length) {
      const i = stack.pop()!;
      const x = i % w, y = (i - x) / w;
      b.area++; b.sx += x; b.sy += y; b.sxx += x * x; b.syy += y * y; b.sxy += x * y;
      if (x < b.minX) b.minX = x; if (x > b.maxX) b.maxX = x;
      if (y < b.minY) b.minY = y; if (y > b.maxY) b.maxY = y;
      if (x > 0 && mask[i - 1] && !labels[i - 1]) { labels[i - 1] = label; stack.push(i - 1); }
      if (x < w - 1 && mask[i + 1] && !labels[i + 1]) { labels[i + 1] = label; stack.push(i + 1); }
      if (y > 0 && mask[i - w] && !labels[i - w]) { labels[i - w] = label; stack.push(i - w); }
      if (y < h - 1 && mask[i + w] && !labels[i + w]) { labels[i + w] = label; stack.push(i + w); }
    }
    blobs.push(b);
  }
  return { blobs, labels };
}

function shape(b: Blob) {
  const cx = b.sx / b.area, cy = b.sy / b.area;
  const vxx = b.sxx / b.area - cx * cx, vyy = b.syy / b.area - cy * cy, vxy = b.sxy / b.area - cx * cy;
  const tr = (vxx + vyy) / 2, det = Math.sqrt(Math.max(0, ((vxx - vyy) / 2) ** 2 + vxy * vxy));
  // filled ellipse: variance along an axis = (axis length)^2 / 16
  const major = 4 * Math.sqrt(Math.max(0, tr + det));
  const minor = 4 * Math.sqrt(Math.max(0, tr - det));
  const fill = b.area / ((Math.PI / 4) * Math.max(1, major * minor));
  return { cx, cy, major, minor, fill };
}

export interface Candidate { x: number; y: number; diameter: number }

/** Binary erosion with a (2r+1)² square, separable. */
function erode(m: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const t = new Uint8Array(m.length), o = new Uint8Array(m.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = 1;
    for (let k = x - r; k <= x + r && v; k++) v = k >= 0 && k < w ? m[y * w + k] : 0;
    t[y * w + x] = v;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = 1;
    for (let k = y - r; k <= y + r && v; k++) v = k >= 0 && k < h ? t[k * w + x] : 0;
    o[y * w + x] = v;
  }
  return o;
}

/** Binary dilation with a (2r+1)² square, separable. */
function dilate(m: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const t = new Uint8Array(m.length), o = new Uint8Array(m.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = 0;
    for (let k = Math.max(0, x - r); k <= Math.min(w - 1, x + r) && !v; k++) v = m[y * w + k];
    t[y * w + x] = v;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = 0;
    for (let k = Math.max(0, y - r); k <= Math.min(h - 1, y + r) && !v; k++) v = t[k * w + x];
    o[y * w + x] = v;
  }
  return o;
}

/**
 * Coarse search on a downscaled frame. Returns ball-like blobs in
 * full-resolution coordinates (multiply by `scale`).
 */
export function findCandidates(small: Img, scale: number, threshold = 140): Candidate[] {
  const { width: w, height: h } = small;
  const f = featureMap(small, whiteness);
  const raw = new Uint8Array(w * h);
  for (let i = 0; i < f.length; i++) raw[i] = f[i] >= threshold ? 1 : 0;
  // Opening (erode, then dilate) removes thin white things — mat lines, tape
  // edges — and cuts thin bridges that join the ball to a line or the putter.
  const mask = dilate(erode(raw, w, h, 2), w, h, 2);
  const { blobs } = components(mask, w, h);
  const out: Candidate[] = [];
  for (const b of blobs) {
    if (b.area < 12) continue; // < ~4 px across at this scale
    const s = shape(b);
    if (s.minor < 3 || s.major > 80) continue;
    if (s.major / Math.max(1, s.minor) > 3) continue;
    if (s.fill < 0.55 || s.fill > 1.4) continue;
    out.push({ x: (s.cx + 0.5) * scale - 0.5, y: (s.cy + 0.5) * scale - 0.5, diameter: s.minor * scale });
  }
  return out;
}

/** Convex hull (monotone chain) of points given as [x, y] pairs. */
function hull(pts: [number, number][]): [number, number][] {
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: number[], a: number[], b: number[]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo: [number, number][] = [], hi: [number, number][] = [];
  for (const p of pts) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
  for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (hi.length >= 2 && cross(hi[hi.length - 2], hi[hi.length - 1], p) <= 0) hi.pop(); hi.push(p); }
  return lo.slice(0, -1).concat(hi.slice(0, -1));
}

/**
 * Blob `label` filled to its convex hull, so notches (the red alignment line,
 * a logo, glare) do not move the centre.
 */
function hullFill(labels: Int32Array, w: number, h: number, label: number): Uint8Array {
  const pts: [number, number][] = [];
  for (let y = 0; y < h; y++) {
    let x0 = -1, x1 = -1;
    for (let x = 0; x < w; x++) if (labels[y * w + x] === label) { if (x0 < 0) x0 = x; x1 = x; }
    if (x0 >= 0) { pts.push([x0, y]); if (x1 !== x0) pts.push([x1, y]); }
  }
  const poly = hull(pts);
  const out = new Uint8Array(w * h);
  if (poly.length < 3) { for (let i = 0; i < out.length; i++) out[i] = labels[i] === label ? 1 : 0; return out; }
  // convex: each row is one interval, found by intersecting the row with the hull edges
  let minY = h, maxY = 0;
  for (const p of poly) { minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]); }
  for (let y = minY; y <= maxY; y++) {
    let xl = Infinity, xr = -Infinity;
    for (let k = 0; k < poly.length; k++) {
      const a = poly[k], b = poly[(k + 1) % poly.length];
      if ((a[1] - y) * (b[1] - y) > 0) continue;
      if (a[1] === b[1]) { xl = Math.min(xl, a[0], b[0]); xr = Math.max(xr, a[0], b[0]); continue; }
      const x = a[0] + ((y - a[1]) * (b[0] - a[0])) / (b[1] - a[1]);
      xl = Math.min(xl, x); xr = Math.max(xr, x);
    }
    for (let x = Math.max(0, Math.ceil(xl - 1e-9)); x <= Math.min(w - 1, Math.floor(xr + 1e-9)); x++) out[y * w + x] = 1;
  }
  return out;
}

/** Percentile via a 1-unit histogram (features are bounded: about -765..1020). */
function percentile(arr: Float32Array, p: number): number {
  const LO = -800, N = 1900;
  const hist = new Uint32Array(N);
  for (let i = 0; i < arr.length; i++) {
    const b = Math.round(arr[i]) - LO;
    hist[b < 0 ? 0 : b >= N ? N - 1 : b]++;
  }
  const target = Math.floor(p * (arr.length - 1));
  let acc = 0;
  for (let b = 0; b < N; b++) { acc += hist[b]; if (acc > target) return b + LO; }
  return N - 1 + LO;
}

/**
 * Precise measurement in a full-resolution crop around a candidate.
 * The edge is put halfway between ball and floor brightness, so the
 * diameter does not depend on a fixed threshold.
 */
export function refine(
  roi: Img,
  offsetX: number,
  offsetY: number,
  frameW: number,
  frameH: number,
  hintX: number,
  hintY: number,
): BallObs | null {
  const { width: w, height: h } = roi;
  const f = boxBlur(featureMap(roi, ballness), roi.width, roi.height);
  const ball = percentile(f, 0.97);
  const floor = percentile(f, 0.25);
  if (ball - floor < 60) return null;
  const thr = (ball + floor) / 2;
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < f.length; i++) mask[i] = f[i] >= thr ? 1 : 0;
  const { blobs, labels } = components(mask, w, h);
  if (!blobs.length) return null;
  // the blob nearest the hint, ignoring specks
  const hx = hintX - offsetX, hy = hintY - offsetY;
  let best: Blob | null = null, bestD = Infinity;
  for (const b of blobs) {
    if (b.area < 20) continue;
    const d = (b.sx / b.area - hx) ** 2 + (b.sy / b.area - hy) ** 2;
    if (d < bestD) { bestD = d; best = b; }
  }
  if (!best) return null;
  const filled = hullFill(labels, w, h, best.label);
  const fb: Blob = { label: 1, area: 0, sx: 0, sy: 0, sxx: 0, syy: 0, sxy: 0, minX: w, maxX: -1, minY: h, maxY: -1 };
  for (let i = 0; i < filled.length; i++) {
    if (!filled[i]) continue;
    const x = i % w, y = (i - x) / w;
    fb.area++; fb.sx += x; fb.sy += y; fb.sxx += x * x; fb.syy += y * y; fb.sxy += x * y;
    if (x < fb.minX) fb.minX = x; if (x > fb.maxX) fb.maxX = x;
    if (y < fb.minY) fb.minY = y; if (y > fb.maxY) fb.maxY = y;
  }
  const s = shape(fb);
  const touchesRoi = fb.minX === 0 || fb.minY === 0 || fb.maxX === w - 1 || fb.maxY === h - 1;
  const gx0 = offsetX + fb.minX, gy0 = offsetY + fb.minY, gx1 = offsetX + fb.maxX, gy1 = offsetY + fb.maxY;
  const atEdge = gx0 <= 0 || gy0 <= 0 || gx1 >= frameW - 1 || gy1 >= frameH - 1 || touchesRoi;
  return {
    x: offsetX + s.cx,
    y: offsetY + s.cy,
    areaDiameter: 2 * Math.sqrt(fb.area / Math.PI),
    major: s.major,
    minor: s.minor,
    atEdge,
  };
}

/** Crop rectangle (clamped to the frame) for refining a candidate. */
export function roiFor(c: Candidate, frameW: number, frameH: number): { x: number; y: number; w: number; h: number } {
  const half = Math.ceil(c.diameter * 1.6 + 8);
  const x = Math.max(0, Math.floor(c.x - half));
  const y = Math.max(0, Math.floor(c.y - half));
  return { x, y, w: Math.min(frameW, Math.ceil(c.x + half)) - x, h: Math.min(frameH, Math.ceil(c.y + half)) - y };
}

export interface Circle { x: number; y: number; diameter: number; rays: number; rms: number }

function bilinear(f: Float32Array, w: number, h: number, x: number, y: number): number {
  const x0 = Math.floor(x), y0 = Math.floor(y);
  if (x0 < 0 || y0 < 0 || x0 >= w - 1 || y0 >= h - 1) return NaN;
  const fx = x - x0, fy = y - y0, i = y0 * w + x0;
  return f[i] * (1 - fx) * (1 - fy) + f[i + 1] * fx * (1 - fy) + f[i + w] * (1 - fx) * fy + f[i + w + 1] * fx * fy;
}

/** Algebraic least-squares circle (Kåsa). */
function fitCircle(pts: [number, number][]): { x: number; y: number; r: number } {
  let sx = 0, sy = 0; for (const [x, y] of pts) { sx += x; sy += y; }
  const mx = sx / pts.length, my = sy / pts.length;
  let suu = 0, svv = 0, suv = 0, suuu = 0, svvv = 0, suvv = 0, svuu = 0;
  for (const [x, y] of pts) {
    const u = x - mx, v = y - my;
    suu += u * u; svv += v * v; suv += u * v;
    suuu += u * u * u; svvv += v * v * v; suvv += u * v * v; svuu += v * u * u;
  }
  const a = (suuu + suvv) / 2, b = (svvv + svuu) / 2, det = suu * svv - suv * suv;
  const uc = (a * svv - b * suv) / det, vc = (b * suu - a * suv) / det;
  return { x: mx + uc, y: my + vc, r: Math.sqrt(uc * uc + vc * vc + (suu + svv) / pts.length) };
}

/**
 * Diameter of a still ball to sub-pixel accuracy: along 72 rays from the
 * centre, find where the feature crosses halfway between that ray's inside and
 * outside levels, then fit a circle and drop outliers (red line, glare).
 */
/** Small deterministic random generator, so the same video always gives the same answer. */
function rng(seed: number) {
  let x = seed >>> 0 || 1;
  return () => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return (x >>> 0) / 4294967296; };
}

function circleFrom3(a: [number, number], b: [number, number], c: [number, number]) {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-9) return null;
  const a2 = a[0] ** 2 + a[1] ** 2, b2 = b[0] ** 2 + b[1] ** 2, c2 = c[0] ** 2 + c[1] ** 2;
  const x = (a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d;
  const y = (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d;
  return { x, y, r: Math.hypot(a[0] - x, a[1] - y) };
}

/**
 * Sub-pixel circle of a still ball.
 *
 * Along 72 rays from the guessed centre, every strong drop in the feature is
 * an edge candidate (the ball's silhouette, but also carpet speckles, mat
 * lines, a putter, shading inside the ball). The circle that the most rays
 * agree on wins (RANSAC); ties go to the larger circle, because the
 * silhouette is outside any shading arc. A drop is steepest exactly at a
 * blurred step, so the edge is not biased by the blur.
 *
 * mode 'near': keep only the candidate nearest the guessed radius on each
 * ray — used to refine a circle already found (a thin rim outside a stripe
 * counts, far-off speckles do not).
 */
export function measureCircle(roi: Img, offsetX: number, offsetY: number, cx: number, cy: number, dGuess: number,
  mode: 'consensus' | 'near' = 'consensus'): Circle | null {
  const { width: w, height: h } = roi;
  const f = boxBlur(featureMap(roi, ballness), w, h);
  const R = dGuess / 2, x0 = cx - offsetX, y0 = cy - offsetY;
  const cands: [number, number][][] = []; // per ray
  for (let k = 0; k < 72; k++) {
    const a = (k / 72) * 2 * Math.PI, dx = Math.cos(a), dy = Math.sin(a);
    const at = (r: number) => bilinear(f, w, h, x0 + dx * r, y0 + dy * r);
    const ins: number[] = [], outs: number[] = [];
    for (let r = 0.45 * R; r <= 0.75 * R; r += 1) ins.push(at(r));
    for (let r = 1.3 * R; r <= 1.55 * R; r += 1) outs.push(at(r));
    if (ins.some(isNaN) || outs.some(isNaN)) { cands.push([]); continue; }
    ins.sort((p, q) => p - q); outs.sort((p, q) => p - q);
    const inside = ins[ins.length >> 1], outside = outs[outs.length >> 1];
    if (inside - outside < 60) { cands.push([]); continue; }
    const g = (r: number) => at(r - 1) - at(r + 1);
    const lo = mode === 'near' ? R - Math.max(3, 0.12 * R) : 0.55 * R;
    const hi = mode === 'near' ? R + Math.max(3, 0.12 * R) : 1.45 * R;
    let maxG = 0;
    for (let r = lo; r <= hi; r += 0.5) maxG = Math.max(maxG, g(r));
    const need = mode === 'near' ? 0.1 * (inside - outside) : Math.max(0.25 * maxG, 0.15 * (inside - outside));
    const peaks: { r: number; v: number }[] = [];
    for (let r = lo; r <= hi; r += 0.5) {
      const v = g(r);
      if (v >= need && v >= g(r + 0.5) && v > g(r - 0.5)) {
        const gm = g(r - 0.5), gp = g(r + 0.5), den = gm - 2 * v + gp;
        peaks.push({ r: r + (den < 0 ? (0.25 * (gm - gp)) / den : 0), v });
      }
    }
    let keep = peaks;
    if (mode === 'near') keep = peaks.length ? [peaks.reduce((p, q) => (Math.abs(q.r - R) < Math.abs(p.r - R) ? q : p))] : [];
    else keep = peaks.sort((p, q) => q.v - p.v).slice(0, 4); // strongest few
    cands.push(keep.map((p) => [x0 + dx * p.r, y0 + dy * p.r] as [number, number]));
  }
  const rays = cands.map((c, i) => [i, c] as const).filter(([, c]) => c.length);
  if (rays.length < 24) return null;

  // consensus: the circle most rays agree on (within 1.2 px)
  let best: { x: number; y: number; r: number } | null = null, bestScore = -1;
  const score = (c: { x: number; y: number; r: number }) => {
    let n = 0;
    for (const [, cs] of rays) if (cs.some(([x, y]) => Math.abs(Math.hypot(x - c.x, y - c.y) - c.r) < 1.2)) n++;
    return n + c.r * 1e-3; // tie → larger circle (the silhouette)
  };
  if (mode === 'near') best = { x: x0, y: y0, r: R };
  else {
    const rand = rng(7919);
    for (let it = 0; it < 250; it++) {
      const i = Math.floor(rand() * rays.length);
      let j = Math.floor(rand() * rays.length), l = Math.floor(rand() * rays.length);
      if (i === j || j === l || i === l) continue;
      const pick = (q: number) => rays[q][1][Math.floor(rand() * rays[q][1].length)];
      const c = circleFrom3(pick(i), pick(j), pick(l));
      if (!c || c.r < 0.6 * R || c.r > 1.5 * R || Math.hypot(c.x - x0, c.y - y0) > 0.5 * R) continue;
      const sc = score(c);
      if (sc > bestScore) { bestScore = sc; best = c; }
    }
  }
  if (!best) return null;

  // one point per ray: the candidate nearest the chosen circle; then refine
  let c = best;
  let pts: [number, number][] = [];
  for (let it = 0; it < 4; it++) {
    pts = [];
    for (const [, cs] of rays) {
      let bp: [number, number] | null = null, bd = Infinity;
      for (const q of cs) { const d = Math.abs(Math.hypot(q[0] - c.x, q[1] - c.y) - c.r); if (d < bd) { bd = d; bp = q; } }
      if (bp && bd < 1.5) pts.push(bp);
    }
    if (pts.length < 24) return null;
    c = fitCircle(pts);
  }
  const rms = Math.sqrt(pts.reduce((s, [x, y]) => s + (Math.hypot(x - c.x, y - c.y) - c.r) ** 2, 0) / pts.length);
  return { x: c.x + offsetX, y: c.y + offsetY, diameter: 2 * c.r, rays: pts.length, rms };
}
