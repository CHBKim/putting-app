import { describe, expect, it } from 'vitest';
import { findCandidates, measureCircle, refine, roiFor, type Img } from '../src/ball';

/** Wood-coloured floor with a shaded, red-lined ball of known size (4x supersampled). */
function scene(w: number, h: number, cx: number, cy: number, d: number, opts: { shade?: boolean; line?: boolean; blur?: number } = {}): Img {
  const data = new Uint8Array(w * h * 3);
  const SS = 4, R = d / 2, blur = opts.blur ?? 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let r = 0, g = 0, b = 0;
    for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
      const px = x + (sx + 0.5) / SS - 0.5, py = y + (sy + 0.5) / SS - 0.5;
      // floor + soft cast shadow to the lower right
      let fr = 150 + 10 * Math.sin(px / 9), fg = fr - 22, fb = fr - 48;
      const sd = Math.hypot(px - cx - 0.18 * d, py - cy - 0.18 * d);
      if (opts.shade && sd < R * 1.05) { fr *= 0.45; fg *= 0.45; fb *= 0.45; }
      // ball, optionally smeared horizontally by `blur` px (motion)
      let cover = 0;
      const n = blur ? 6 : 1;
      for (let k = 0; k < n; k++) {
        const ox = blur ? (k / (n - 1) - 0.5) * blur : 0;
        if (Math.hypot(px - cx - ox, py - cy) <= R) cover++;
      }
      const c = cover / n;
      let br = 230, bg = 232, bb = 238;
      if (opts.shade) {
        // lit from the upper left: grey on the lower right
        const t = Math.max(0, ((px - cx) + (py - cy)) / (2 * R));
        br = bg = bb = 230 - 105 * t;
      }
      if (opts.line && Math.abs(px - cx) < 2.5 && py < cy - 0.2 * R) { br = 200; bg = 40; bb = 40; }
      r += fr * (1 - c) + br * c; g += fg * (1 - c) + bg * c; b += fb * (1 - c) + bb * c;
    }
    const o = (y * w + x) * 3;
    data[o] = r / SS / SS; data[o + 1] = g / SS / SS; data[o + 2] = b / SS / SS;
  }
  return { data, width: w, height: h, channels: 3 };
}

function downscale(img: Img, s: number): Img {
  const w = Math.floor(img.width / s), h = Math.floor(img.height / s), out = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) {
    let t = 0;
    for (let dy = 0; dy < s; dy++) for (let dx = 0; dx < s; dx++) t += img.data[((y * s + dy) * img.width + x * s + dx) * 3 + c];
    out[(y * w + x) * 3 + c] = t / s / s;
  }
  return { data: out, width: w, height: h, channels: 3 };
}

function crop(img: Img, x0: number, y0: number, w: number, h: number): Img {
  const out = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) out.set(img.data.subarray(((y0 + y) * img.width + x0) * 3, ((y0 + y) * img.width + x0 + w) * 3), y * w * 3);
  return { data: out, width: w, height: h, channels: 3 };
}

describe('ball measurement', () => {
  const W = 320, H = 240, CX = 151.37, CY = 117.62, D = 86.3;

  for (const [name, opts] of [['plain', {}], ['shaded side + cast shadow + red line', { shade: true, line: true }]] as const) {
    it(`finds the true diameter and centre (${name})`, () => {
      const img = scene(W, H, CX, CY, D, opts);
      const cands = findCandidates(downscale(img, 4), 4);
      expect(cands.length).toBe(1);
      const r = roiFor(cands[0], W, H);
      const obs = refine(crop(img, r.x, r.y, r.w, r.h), r.x, r.y, W, H, cands[0].x, cands[0].y)!;
      const c = measureCircle(crop(img, r.x, r.y, r.w, r.h), r.x, r.y, obs.x, obs.y, obs.minor)!;
      expect(Math.abs(c.diameter - D)).toBeLessThan(0.5); // ≤ 0.6 % scale error
      expect(Math.hypot(c.x - CX, c.y - CY)).toBeLessThan(0.5);
      if (!('shade' in opts)) expect(Math.hypot(obs.x - CX, obs.y - CY)).toBeLessThan(0.3);
    });
  }

  it('keeps width across motion for a blurred ball', () => {
    const img = scene(W, H, CX, CY, D, { blur: 20 });
    const cands = findCandidates(downscale(img, 4), 4);
    const r = roiFor(cands[0], W, H);
    const obs = refine(crop(img, r.x, r.y, r.w, r.h), r.x, r.y, W, H, cands[0].x, cands[0].y)!;
    expect(Math.abs(obs.x - CX)).toBeLessThan(0.3);
    expect(Math.abs(obs.minor - D) / D).toBeLessThan(0.03);
    // at the half level a smeared disk stays about one diameter long, so no check on major
  });
});
