// Frame pixels straight from decoded YUV planes (no canvas), converted to RGB
// with BT.709 / BT.601 maths. The browser and the tests use this same code, so
// the iPhone and the PC see identical numbers.
import type { Img } from './ball';
import type { FrameAccess } from './pipeline';

export interface YuvPlanes {
  width: number;
  height: number;
  y: Uint8Array; yStride: number;
  /** I420: separate U and V. NV12: interleaved UV in `u`, `v` unused. */
  u: Uint8Array; uStride: number;
  v: Uint8Array | null; vStride: number;
  nv12: boolean;
  fullRange: boolean;
  bt601: boolean;
}

function coeffs(p: YuvPlanes) {
  const ky = p.fullRange ? 1 : 255 / 219, kc = p.fullRange ? 1 : 255 / 224, y0 = p.fullRange ? 0 : 16;
  // BT.709 (HD video) or BT.601
  const [rv, gu, gv, bu] = p.bt601 ? [1.402, 0.344136, 0.714136, 1.772] : [1.5748, 0.187324, 0.468124, 1.8556];
  return { ky, kc, y0, rv, gu, gv, bu };
}

const clamp = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v);

export function yuvAccess(p: YuvPlanes): FrameAccess {
  const c = coeffs(p);
  const uvAt = (cx: number, cy: number): [number, number] => {
    if (p.nv12) { const i = cy * p.uStride + cx * 2; return [p.u[i], p.u[i + 1]]; }
    return [p.u[cy * p.uStride + cx], p.v![cy * p.vStride + cx]];
  };
  const put = (out: Uint8Array, o: number, Y: number, U: number, V: number) => {
    const yy = (Y - c.y0) * c.ky, uu = (U - 128) * c.kc, vv = (V - 128) * c.kc;
    out[o] = clamp(yy + c.rv * vv);
    out[o + 1] = clamp(yy - c.gu * uu - c.gv * vv);
    out[o + 2] = clamp(yy + c.bu * uu);
  };
  return {
    width: p.width,
    height: p.height,
    small(scale: number): Img {
      const w = Math.floor(p.width / scale), h = Math.floor(p.height / scale);
      const out = new Uint8Array(w * h * 3);
      const n = scale * scale, hs = scale >> 1, cn = hs * hs || 1;
      for (let by = 0; by < h; by++) for (let bx = 0; bx < w; bx++) {
        let ys = 0;
        for (let dy = 0; dy < scale; dy++) {
          const row = (by * scale + dy) * p.yStride + bx * scale;
          for (let dx = 0; dx < scale; dx++) ys += p.y[row + dx];
        }
        let us = 0, vs = 0;
        for (let dy = 0; dy < Math.max(1, hs); dy++) for (let dx = 0; dx < Math.max(1, hs); dx++) {
          const [U, V] = uvAt(((bx * scale) >> 1) + dx, ((by * scale) >> 1) + dy);
          us += U; vs += V;
        }
        put(out, (by * w + bx) * 3, ys / n, us / cn, vs / cn);
      }
      return { data: out, width: w, height: h, channels: 3 };
    },
    region(x0: number, y0: number, w: number, h: number): Img {
      const out = new Uint8Array(w * h * 3);
      for (let yy = 0; yy < h; yy++) {
        const gy = y0 + yy;
        for (let xx = 0; xx < w; xx++) {
          const gx = x0 + xx;
          const [U, V] = uvAt(gx >> 1, gy >> 1);
          put(out, (yy * w + xx) * 3, p.y[gy * p.yStride + gx], U, V);
        }
      }
      return { data: out, width: w, height: h, channels: 3 };
    },
  };
}

// One reusable copy buffer. A fresh 3 MB array per frame (10 000+ frames over a
// practice session) left phones short of memory and the decoder failed
// ("Decoder failure"). Frames are processed strictly one at a time, so the
// planes returned below are only valid until the next call.
let shared: Uint8Array | null = null;

/** Copy a decoded frame's planes. Returns null if the browser can't give YUV.
 *  The result shares one buffer: use it before calling again. */
export async function planesOf(frame: VideoFrame): Promise<YuvPlanes | null> {
  const fmt = frame.format;
  if (fmt !== 'I420' && fmt !== 'NV12' && fmt !== 'I420A') return null;
  const rect = frame.visibleRect!;
  const size = frame.allocationSize();
  if (!shared || shared.length < size) shared = new Uint8Array(size);
  const buf = shared.length === size ? shared : shared.subarray(0, size);
  const layout = await frame.copyTo(buf);
  const cs = frame.colorSpace;
  const nv12 = fmt === 'NV12';
  return {
    width: rect.width,
    height: rect.height,
    y: buf.subarray(layout[0].offset), yStride: layout[0].stride,
    u: buf.subarray(layout[1].offset), uStride: layout[1].stride,
    v: nv12 ? null : buf.subarray(layout[2].offset), vStride: nv12 ? 0 : layout[2].stride,
    nv12,
    fullRange: cs?.fullRange === true,
    bt601: cs?.matrix === 'smpte170m' || cs?.matrix === 'bt470bg',
  };
}
