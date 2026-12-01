// Putter head: remember its look at address (S1), then find it in every frame (S2).
// Pure maths on grey images, shared by the browser and the tests.
//
// Registration: at address the head stands still just behind the ball. Its
// white alignment insert is already found by the ball detector as a large
// non-round blob. Around it we cut the head: the dark body plus the white
// insert, as a mask, so the mat and its lines are not part of the pattern.
//
// Tracking: masked normalised cross-correlation (NCC), coarse on a 1/2-size
// copy of the working image, then fine with a sub-pixel peak.
import type { Img } from './ball';
import type { FrameObs, Putt } from './track';

/** Grey image, one byte per pixel. */
export interface Gray { data: Uint8Array; width: number; height: number }

/** Working scale for the putter (1/2 of the full frame). */
export const PUTTER_SCALE = 2;

export function grayOf(img: Img): Gray {
  const n = img.width * img.height, out = new Uint8Array(n), c = img.channels;
  for (let i = 0, p = 0; i < n; i++, p += c) out[i] = (img.data[p] * 77 + img.data[p + 1] * 150 + img.data[p + 2] * 29) >> 8;
  return { data: out, width: img.width, height: img.height };
}

export function halve(g: Gray): Gray {
  const w = g.width >> 1, h = g.height >> 1, out = new Uint8Array(w * h), W = g.width;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = 2 * y * W + 2 * x;
    out[y * w + x] = (g.data[i] + g.data[i + 1] + g.data[i + W] + g.data[i + W + 1] + 2) >> 2;
  }
  return { data: out, width: w, height: h };
}

export interface PutterModel {
  /** frame used for registration (address) */
  frame: number;
  /** anchor = centre of the white insert at address, full-resolution pixels */
  anchor: { x: number; y: number };
  /** template at working scale; tx,ty = anchor position inside it */
  tpl: Float32Array; mask: Uint8Array; w: number; h: number; tx: number; ty: number;
  /** same at half the working scale, for the coarse search */
  coarse: { tpl: Float32Array; mask: Uint8Array; w: number; h: number; tx: number; ty: number };
  /** head size along / across the roll direction, full-resolution px */
  lengthPx: number; widthPx: number;
  /** ball diameter, full-resolution px (the ruler) */
  ballPx: number;
  /** roll direction (unit) */
  dir: { x: number; y: number };
}

export interface InsertHint { frame: number; x: number; y: number }

const isInsert = (b: { major: number; cx?: number; x: number; y: number }, p: Putt) => {
  const D = p.diameterPx;
  if (b.cx !== undefined || b.major < 1.2 * D || b.major > 4 * D) return false;
  const dx = b.x - p.rest.x, dy = b.y - p.rest.y;
  const along = dx * p.direction.x + dy * p.direction.y;
  const across = -dx * p.direction.y + dy * p.direction.x;
  return Math.abs(across) < 1.6 * D && along < -0.6 * D && along > -4 * D;
};

/**
 * Pick the address frame: the last stretch before impact where the insert blob
 * stands still behind the ball. Returns the insert centre in that frame.
 */
export function findAddress(frames: FrameObs[], p: Putt): InsertHint | null {
  const D = p.diameterPx;
  const pos: ({ x: number; y: number } | null)[] = [];
  for (let f = 0; f < p.impactFrame; f++) {
    const fr = frames[f];
    const c = fr?.balls.filter((b) => isInsert(b, p)).sort((a, b) => b.major - a.major)[0];
    pos.push(c ? { x: c.x, y: c.y } : null);
  }
  // a frame is "still" when the insert seen in the frames around it stays put
  const along = (q: { x: number; y: number }) => (q.x - p.rest.x) * p.direction.x + (q.y - p.rest.y) * p.direction.y;
  let best: InsertHint | null = null, bestAlong = -Infinity;
  for (let f = 4; f < pos.length - 4; f++) {
    const c = pos[f];
    if (!c) continue;
    const near = pos.slice(f - 4, f + 5).filter(Boolean) as { x: number; y: number }[];
    if (near.length < 6 || near.some((q) => Math.hypot(q.x - c.x, q.y - c.y) > 0.1 * D)) continue;
    // address = the still moment closest behind the ball; later wins a near tie
    // (the top of a slow backswing is also still, but farther from the ball)
    const a = along(c);
    if (a > bestAlong - 0.3 * D) {
      const x = near.reduce((s, q) => s + q.x, 0) / near.length, y = near.reduce((s, q) => s + q.y, 0) / near.length;
      if (a > bestAlong + 0.3 * D || !best || f > best.frame) best = { frame: f, x, y };
      bestAlong = Math.max(bestAlong, a);
    }
  }
  return best;
}

function boxBlur1(g: Gray): Float32Array {
  const { width: w, height: h, data } = g, out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0, n = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
      s += data[yy * w + xx]; n++;
    }
    out[y * w + x] = s / n;
  }
  return out;
}

function median(a: number[]): number { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1] ?? 0; }

/**
 * Cut the head out of the address frame `g` (working scale) around the insert.
 * Returns null when no dark head is found around the insert.
 */
export function registerPutter(g: Gray, hint: InsertHint, p: Putt): PutterModel | null {
  const S = PUTTER_SCALE, D = p.diameterPx / S;
  const hx = hint.x / S, hy = hint.y / S;
  // search box: 3.4 D around the insert, never past the ball
  const half = Math.ceil(1.7 * D);
  const x0 = Math.max(0, Math.floor(hx - half)), y0 = Math.max(0, Math.floor(hy - half));
  const x1 = Math.min(g.width - 1, Math.ceil(hx + half)), y1 = Math.min(g.height - 1, Math.ceil(hy + half));
  const w = x1 - x0 + 1, h = y1 - y0 + 1;
  const crop: Gray = { data: new Uint8Array(w * h), width: w, height: h };
  for (let y = 0; y < h; y++) crop.data.set(g.data.subarray((y0 + y) * g.width + x0, (y0 + y) * g.width + x0 + w), y * w);
  const f = boxBlur1(crop);
  // mat level from the box border
  const border: number[] = [];
  for (let x = 0; x < w; x++) { border.push(f[x], f[(h - 1) * w + x]); }
  for (let y = 0; y < h; y++) { border.push(f[y * w], f[y * w + w - 1]); }
  const mat = median(border);
  const darkThr = 0.5 * mat;
  const brightThr = Math.min(250, mat + 0.5 * (255 - mat));
  // ball area to leave out (a disc a bit larger than the ball)
  const bx = p.rest.x / S - x0, by = p.rest.y / S - y0, br = 0.62 * D;
  const cls = new Uint8Array(w * h); // 1 dark, 2 bright
  for (let i = 0; i < w * h; i++) {
    const x = i % w, y = (i - x) / w;
    if (Math.hypot(x - bx, y - by) < br) continue;
    cls[i] = f[i] < darkThr ? 1 : f[i] > brightThr ? 2 : 0;
  }
  // flood from the insert centre through bright, then grow into touching dark
  const sx = Math.round(hx - x0), sy = Math.round(hy - y0);
  let seed = -1;
  for (let r = 0; r <= 8 && seed < 0; r++) for (let dy = -r; dy <= r && seed < 0; dy++) for (let dx = -r; dx <= r; dx++) {
    const xx = sx + dx, yy = sy + dy;
    if (xx >= 0 && yy >= 0 && xx < w && yy < h && cls[yy * w + xx] === 2) { seed = yy * w + xx; break; }
  }
  if (seed < 0) return null;
  // 1. the white insert: bright pixels connected to the seed, near it
  const insert = new Uint8Array(w * h);
  flood(seed, (j, xx, yy) => cls[j] === 2 && Math.hypot(xx - sx, yy - sy) <= 1.3 * D, insert, w, h);
  // the anchor is the centre of the insert as cut here (the ball detector's
  // blob can be clipped by its search box)
  let ix = 0, iy = 0, ni = 0;
  for (let i = 0; i < w * h; i++) if (insert[i]) { const x = i % w; ix += x; iy += (i - x) / w; ni++; }
  if (ni < 0.2 * D * D) return null;
  const ax = ix / ni, ay = iy / ni;
  // 2. the dark body: dark pixels connected to a ring just outside the insert
  //    (blur leaves a thin band of middle values between white and black)
  const ring = dilate(insert, w, h, 2);
  const body = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) if (ring[i] && cls[i] === 1 && !body[i]) flood(i, (j) => cls[j] === 1, body, w, h);
  let nDark = 0;
  for (let i = 0; i < w * h; i++) nDark += body[i];
  if (nDark < 0.3 * D * D) return null;
  // 3. head = insert ∪ body, seams and small holes closed
  const seen = new Uint8Array(w * h);
  // keep the head itself: the shaft above it bends and leans during the stroke
  for (let i = 0; i < w * h; i++) {
    const x = i % w, y = (i - x) / w, dx = x - sx, dy = y - sy;
    const across = -dx * p.direction.y + dy * p.direction.x;
    seen[i] = Math.abs(across) <= 1.15 * D ? insert[i] | body[i] : 0;
  }
  const m = erode(dilate(seen, w, h, 2), w, h, 2);
  // bounding box of the mask → template
  let mx0 = w, my0 = h, mx1 = -1, my1 = -1;
  for (let i = 0; i < w * h; i++) if (m[i]) {
    const x = i % w, y = (i - x) / w;
    if (x < mx0) mx0 = x; if (x > mx1) mx1 = x; if (y < my0) my0 = y; if (y > my1) my1 = y;
  }
  const tw = mx1 - mx0 + 1, th = my1 - my0 + 1;
  const tpl = new Float32Array(tw * th), mask = new Uint8Array(tw * th);
  for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) {
    tpl[y * tw + x] = crop.data[(my0 + y) * w + mx0 + x];
    mask[y * tw + x] = m[(my0 + y) * w + mx0 + x];
  }
  const tx = ax - mx0, ty = ay - my0;
  // head extent along / across the roll direction
  let aMin = Infinity, aMax = -Infinity, cMin = Infinity, cMax = -Infinity;
  for (let i = 0; i < tw * th; i++) if (mask[i]) {
    const x = i % tw, y = (i - x) / tw;
    const a = x * p.direction.x + y * p.direction.y, c = -x * p.direction.y + y * p.direction.x;
    aMin = Math.min(aMin, a); aMax = Math.max(aMax, a); cMin = Math.min(cMin, c); cMax = Math.max(cMax, c);
  }
  return {
    frame: hint.frame,
    anchor: { x: (x0 + ax) * S, y: (y0 + ay) * S },
    tpl, mask, w: tw, h: th, tx, ty,
    coarse: halveTemplate(tpl, mask, tw, th, tx, ty),
    lengthPx: (aMax - aMin + 1) * S, widthPx: (cMax - cMin + 1) * S,
    ballPx: p.diameterPx,
    dir: { ...p.direction },
  };
}

function flood(seed: number, ok: (j: number, x: number, y: number) => boolean, out: Uint8Array, w: number, h: number) {
  const stack = [seed]; out[seed] = 1;
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % w, y = (i - x) / w;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const xx = x + dx, yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
      const j = yy * w + xx;
      if (out[j] || !ok(j, xx, yy)) continue;
      out[j] = 1; stack.push(j);
    }
  }
}

/** Square (2r+1)² dilation / erosion of a 0/1 mask. */
function morph(m: Uint8Array, w: number, h: number, r: number, grow: boolean): Uint8Array {
  const o = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = grow ? 0 : 1;
    for (let dy = -r; dy <= r && v === (grow ? 0 : 1); dy++) for (let dx = -r; dx <= r; dx++) {
      const xx = x + dx, yy = y + dy;
      const inside = xx >= 0 && yy >= 0 && xx < w && yy < h ? m[yy * w + xx] : grow ? 0 : 1;
      if (grow && inside) { v = 1; break; }
      if (!grow && !inside) { v = 0; break; }
    }
    o[y * w + x] = v;
  }
  return o;
}
const dilate = (m: Uint8Array, w: number, h: number, r: number) => morph(m, w, h, r, true);
const erode = (m: Uint8Array, w: number, h: number, r: number) => morph(m, w, h, r, false);

function halveTemplate(tpl: Float32Array, mask: Uint8Array, w: number, h: number, tx: number, ty: number) {
  const cw = w >> 1, ch = h >> 1, ct = new Float32Array(cw * ch), cm = new Uint8Array(cw * ch);
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
    let s = 0, n = 0;
    for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
      const i = (2 * y + dy) * w + 2 * x + dx;
      s += tpl[i]; n += mask[i];
    }
    ct[y * cw + x] = s / 4;
    cm[y * cw + x] = n >= 3 ? 1 : 0;
  }
  return { tpl: ct, mask: cm, w: cw, h: ch, tx: (tx - 0.5) / 2, ty: (ty - 0.5) / 2 };
}

interface Tpl { tpl: Float32Array; mask: Uint8Array; w: number; h: number; tx: number; ty: number }

/** Precomputed zero-mean template values over the mask. */
interface Prepared { idx: Int32Array; dx: Int16Array; dy: Int16Array; t: Float32Array; tnorm: number; n: number }

function prepare(T: Tpl): Prepared {
  let n = 0, s = 0;
  for (let i = 0; i < T.mask.length; i++) if (T.mask[i]) { n++; s += T.tpl[i]; }
  const mean = s / n;
  const dx = new Int16Array(n), dy = new Int16Array(n), t = new Float32Array(n), idx = new Int32Array(n);
  let k = 0, ss = 0;
  for (let i = 0; i < T.mask.length; i++) if (T.mask[i]) {
    const x = i % T.w; dx[k] = x; dy[k] = (i - x) / T.w; t[k] = T.tpl[i] - mean; ss += t[k] * t[k]; idx[k] = i; k++;
  }
  return { idx, dx, dy, t, tnorm: Math.sqrt(ss), n };
}

/**
 * NCC of the template with its top-left corner at (ox, oy). Mask pixels that
 * fall outside the image are skipped; `vis` reports the fraction inside.
 */
function nccAt(g: Gray, P: Prepared, ox: number, oy: number): { s: number; vis: number } {
  const { width: W, height: H, data } = g;
  let n = 0, si = 0, sii = 0, sti = 0, stt = 0, st = 0;
  for (let k = 0; k < P.n; k++) {
    const x = ox + P.dx[k], y = oy + P.dy[k];
    if (x < 0 || y < 0 || x >= W || y >= H) continue;
    const v = data[y * W + x], t = P.t[k];
    n++; si += v; sii += v * v; sti += t * v; stt += t * t; st += t;
  }
  if (n < 0.5 * P.n) return { s: -1, vis: n / P.n };
  // with a partial mask, re-centre the template part too
  const vi = sii - (si * si) / n, vt = stt - (st * st) / n, cov = sti - (st * si) / n;
  return { s: vi > 1e-6 && vt > 1e-6 ? cov / Math.sqrt(vi * vt) : -1, vis: n / P.n };
}

export interface HeadPoint {
  frame: number;
  time: number;
  /** anchor (insert centre) position, full-resolution px; NaN when lost */
  x: number;
  y: number;
  /** NCC peak, -1..1 */
  score: number;
  /** fraction of the head inside the picture */
  visible: number;
  ok: boolean;
}

export const TRACK_MIN_SCORE = 0.5;

/** Tracks the head frame by frame. Feed frames in presentation order, starting at the model's frame. */
export class PutterTracker {
  private fine: Prepared;
  private coarse: Prepared;
  private last: { x: number; y: number } | null = null; // working scale, anchor
  private vel = { x: 0, y: 0 };
  private lostFor = 0;
  readonly points: HeadPoint[] = [];

  constructor(readonly model: PutterModel) {
    this.fine = prepare(model);
    this.coarse = prepare(model.coarse);
  }

  /** `g` is the frame at working scale (1/PUTTER_SCALE of full resolution). */
  push(frame: number, time: number, g: Gray): HeadPoint {
    const M = this.model, S = PUTTER_SCALE;
    if (!this.last) this.last = { x: M.anchor.x / S, y: M.anchor.y / S };
    const pred = { x: this.last.x + this.vel.x, y: this.last.y + this.vel.y };
    // coarse search on a half-size copy; wider after a miss
    const c = halve(g);
    const C = M.coarse;
    const ra = 14 + 6 * Math.min(4, this.lostFor), rc = 8 + 3 * Math.min(4, this.lostFor);
    const pcx = pred.x / 2 - C.tx, pcy = pred.y / 2 - C.ty;
    let best = -2, bx = 0, by = 0;
    const d = M.dir;
    for (let a = -ra; a <= ra; a++) for (let b = -rc; b <= rc; b++) {
      const ox = Math.round(pcx + a * d.x - b * d.y), oy = Math.round(pcy + a * d.y + b * d.x);
      const r = nccAt(c, this.coarse, ox, oy);
      if (r.s > best) { best = r.s; bx = ox; by = oy; }
    }
    // fine search ±2 px around the coarse peak
    const fx0 = Math.round((bx + C.tx) * 2 - M.tx), fy0 = Math.round((by + C.ty) * 2 - M.ty);
    const grid = new Float32Array(25);
    let fb = -2, fbx = fx0, fby = fy0, vis = 0;
    for (let yy = -2; yy <= 2; yy++) for (let xx = -2; xx <= 2; xx++) {
      const r = nccAt(g, this.fine, fx0 + xx, fy0 + yy);
      grid[(yy + 2) * 5 + xx + 2] = r.s;
      if (r.s > fb) { fb = r.s; fbx = fx0 + xx; fby = fy0 + yy; vis = r.vis; }
    }
    // sub-pixel: parabola through the peak and its neighbours
    const gi = (fby - fy0 + 2) * 5 + (fbx - fx0 + 2);
    const sub = (l: number, m: number, r: number) => { const den = l - 2 * m + r; return den < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (l - r)) / den)) : 0; };
    const gxI = fbx - fx0 + 2, gyI = fby - fy0 + 2;
    const ox = gxI > 0 && gxI < 4 ? sub(grid[gi - 1], grid[gi], grid[gi + 1]) : 0;
    const oy = gyI > 0 && gyI < 4 ? sub(grid[gi - 5], grid[gi], grid[gi + 5]) : 0;
    const ax = fbx + ox + M.tx, ay = fby + oy + M.ty;
    const ok = fb >= TRACK_MIN_SCORE && vis >= 0.6;
    if (ok) {
      if (this.points.length && this.lostFor === 0) this.vel = { x: ax - this.last.x, y: ay - this.last.y };
      else this.vel = { x: 0, y: 0 };
      this.last = { x: ax, y: ay };
      this.lostFor = 0;
    } else {
      this.last = pred;
      this.lostFor++;
    }
    const pt: HeadPoint = {
      frame, time, x: ok ? ax * S : NaN, y: ok ? ay * S : NaN, score: fb, visible: vis, ok,
    };
    this.points.push(pt);
    return pt;
  }
}
