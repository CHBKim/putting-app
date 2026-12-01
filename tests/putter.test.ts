// S1–S2: putter head registration and tracking.
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { demux } from '../src/demux';
import { detectBalls } from '../src/pipeline';
import { findAddress, grayOf, PUTTER_SCALE, PutterTracker, registerPutter, type Gray } from '../src/putter';
import { strokeStart, strokeWindow } from '../src/stroke';
import { findPutts, type FrameObs, type Putt } from '../src/track';
import { forEachFrame } from './rawframes';

// synthetic scene at working scale (1/2): noisy turf, a white mat line,
// a black mallet head with a white T insert, a white ball
const W = 480, H = 270, D = 31; // ball diameter at working scale
function rng(seed: number) { let s = seed >>> 0 || 1; return () => ((s ^= s << 13, s ^= s >>> 17, s ^= s << 5) >>> 0) / 4294967296; }
const turf = (() => { const r = rng(42), a = new Uint8Array(W * H); for (let i = 0; i < a.length; i++) a[i] = 60 + r() * 60; return a; })();

function scene(hx: number, hy: number, ball = { x: 300, y: 135 }): Gray {
  const g = new Uint8Array(turf);
  for (let x = 0; x < W; x++) for (let dy = 0; dy < 3; dy++) g[(100 + dy) * W + x] = 200; // mat line
  // head: 62 × 64 rectangle, insert = bar along x plus a stem
  for (let y = -32; y < 32; y++) for (let x = -40; x < 22; x++) {
    const px = Math.round(hx + x), py = Math.round(hy + y);
    if (px < 0 || py < 0 || px >= W || py >= H) continue;
    const bar = Math.abs(y) < 8 && x > -30 && x < 18;
    const stem = x > -30 && x < -18 && Math.abs(y) < 22;
    g[py * W + px] = bar || stem ? 235 : 25;
  }
  for (let y = -D; y <= D; y++) for (let x = -D; x <= D; x++)
    if (x * x + y * y <= (D / 2) ** 2) g[(ball.y + y) * W + ball.x + x] = 240;
  return { data: g, width: W, height: H };
}

const S = PUTTER_SCALE;
const putt = {
  rest: { x: 300 * S, y: 135 * S }, direction: { x: 1, y: 0 }, diameterPx: D * S, impactFrame: 60,
} as unknown as Putt;

describe('putter registration', () => {
  it('cuts the head around the insert, not the ball or the mat line', () => {
    const m = registerPutter(scene(250, 135), { frame: 0, x: 245 * S, y: 135 * S }, putt)!;
    expect(m).not.toBeNull();
    // head is 62 px long, 64 px wide at working scale
    expect(m.lengthPx / S).toBeGreaterThan(58);
    expect(m.lengthPx / S).toBeLessThan(66);
    expect(m.widthPx / S).toBeGreaterThan(58);
    expect(m.widthPx / S).toBeLessThan(68);
    // anchor = insert centre (bar + stem), a little behind the bar centre
    expect(Math.abs(m.anchor.y / S - 135)).toBeLessThan(1);
  });

  it('gives up when there is no dark head', () => {
    const g = scene(250, 135);
    g.data.set(turf); // empty mat
    expect(registerPutter(g, { frame: 0, x: 245 * S, y: 135 * S }, putt)).toBeNull();
  });
});

describe('putter tracking', () => {
  it('follows a backswing and forward stroke to within 0.3 px', () => {
    const m = registerPutter(scene(250, 135), { frame: 0, x: 245 * S, y: 135 * S }, putt)!;
    const tr = new PutterTracker(m);
    const ax = m.anchor.x / S;
    let maxErr = 0;
    for (let f = 0; f <= 60; f++) {
      // smooth stroke: back 60 px and through, with a slight arc in y, fractional positions
      const t = f / 60;
      const dx = -60 * Math.sin(Math.PI * t) + 15 * t * t, dy = 2 * Math.sin(Math.PI * t);
      const pt = tr.push(f, f / 120, scene(250 + dx, 135 + dy));
      expect(pt.ok).toBe(true);
      // the scene rounds the head to whole pixels
      maxErr = Math.max(maxErr, Math.abs(pt.x / S - (ax + Math.round(250 + dx) - 250)), Math.abs(pt.y / S - (135 + Math.round(135 + dy) - 135)));
    }
    expect(maxErr).toBeLessThan(0.3);
    expect(strokeStart(tr.points, m)).toBeGreaterThan(0);
  });

  it('reports the head as lost when it leaves the picture', () => {
    const m = registerPutter(scene(250, 135), { frame: 0, x: 245 * S, y: 135 * S }, putt)!;
    const tr = new PutterTracker(m);
    for (let f = 0; f < 12; f++) tr.push(f, f / 120, scene(250 - 24 * f, 135));
    expect(tr.points.at(-1)!.ok).toBe(false);
    expect(tr.points.at(-1)!.visible).toBeLessThan(0.6);
  });
});

describe('address frame', () => {
  const obs = (x: number) => ({ x, y: 270, major: 2 * D * S * 0.9, minor: D * S, areaDiameter: D * S, atEdge: false });
  it('picks the still moment closest behind the ball, not the top of the backswing', () => {
    const frames: FrameObs[] = [];
    for (let f = 0; f < 60; f++) {
      // still at address (f < 20), back to 400, pause (30–40), forward
      const x = f < 20 ? 490 : f < 30 ? 490 - 9 * (f - 20) : f < 40 ? 400 : 400 + 10 * (f - 40);
      frames.push({ frame: f, time: f / 120, balls: [obs(x)] });
    }
    const a = findAddress(frames, putt)!;
    expect(a.frame).toBeLessThan(20);
    expect(a.x).toBeCloseTo(490, 0);
  });
});

// real video from the 24-video test set (not in git)
const real = 'test-videos/set1/IMG_1637.mov';
let ok = existsSync(real);
try { execFileSync('ffmpeg', ['-version']); } catch { ok = false; }

describe.skipIf(!ok)('IMG_1637.mov putter head', () => {
  it('follows the head in at least 95% of stroke frames', async () => {
    const buf = readFileSync(real);
    const track = await demux(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    const frames: FrameObs[] = [];
    const grays: Gray[] = [];
    await forEachFrame(real, track.codedWidth, track.codedHeight, (i, fa) => {
      frames.push({ frame: i, time: track.frames[i].time, balls: detectBalls(fa) });
      grays.push(grayOf(fa.small(PUTTER_SCALE)));
    });
    const [p] = findPutts(frames);
    const hint = findAddress(frames, p)!;
    const m = registerPutter(grays[hint.frame], hint, p)!;
    expect(m).not.toBeNull();
    const tr = new PutterTracker(m);
    const win = strokeWindow(tr.points, p, m);
    for (let f = win.from; f <= win.to; f++) tr.push(f, track.frames[f].time, grays[f]);
    const okFrac = tr.points.filter((q) => q.ok).length / tr.points.length;
    console.log(`address ${hint.frame}, window ${win.from}-${win.to}, tracked ${(100 * okFrac).toFixed(1)}%`);
    expect(okFrac).toBeGreaterThanOrEqual(0.95);
    // at impact the head has come back to the ball
    const atImp = tr.points.find((q) => q.frame === p.impactFrame)!;
    const gap = (atImp.x - m.anchor.x) / p.diameterPx;
    expect(gap).toBeGreaterThan(0);
    expect(gap).toBeLessThan(1.2);
  }, 300000);
});
