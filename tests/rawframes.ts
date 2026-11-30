// Test helper: decode a video with ffmpeg into raw RGB frames (coded orientation,
// like WebCodecs) and expose them through FrameAccess.
import { spawn } from 'node:child_process';
import type { Img } from '../src/ball';
import type { FrameAccess } from '../src/pipeline';
import { yuvAccess } from '../src/yuv';

export function rawAccess(buf: Uint8Array, width: number, height: number): FrameAccess {
  return {
    width, height,
    small(scale: number): Img {
      const w = Math.floor(width / scale), h = Math.floor(height / scale);
      const out = new Uint8Array(w * h * 3);
      const n = scale * scale;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        let r = 0, g = 0, b = 0;
        for (let dy = 0; dy < scale; dy++) {
          let p = ((y * scale + dy) * width + x * scale) * 3;
          for (let dx = 0; dx < scale; dx++, p += 3) { r += buf[p]; g += buf[p + 1]; b += buf[p + 2]; }
        }
        const o = (y * w + x) * 3;
        out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n;
      }
      return { data: out, width: w, height: h, channels: 3 };
    },
    region(x0: number, y0: number, w: number, h: number): Img {
      const out = new Uint8Array(w * h * 3);
      for (let y = 0; y < h; y++) out.set(buf.subarray(((y0 + y) * width + x0) * 3, ((y0 + y) * width + x0 + w) * 3), y * w * 3);
      return { data: out, width: w, height: h, channels: 3 };
    },
  };
}

/**
 * Calls onFrame(index, access) for each frame in presentation order. Frames come
 * as raw YUV 4:2:0 and go through the same converter the browser uses.
 */
export function forEachFrame(path: string, width: number, height: number,
  onFrame: (i: number, fa: FrameAccess) => void): Promise<number> {
  return new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', ['-v', 'error', '-noautorotate', '-i', path, '-map', '0:v:0',
      '-fps_mode', 'passthrough', '-f', 'rawvideo', '-pix_fmt', 'yuv420p', '-']);
    const cw = width >> 1, ch = height >> 1;
    const size = width * height + 2 * cw * ch;
    let pending = Buffer.alloc(0);
    let n = 0;
    p.stdout.on('data', (chunk: Buffer) => {
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      while (pending.length >= size) {
        const f = new Uint8Array(pending.buffer, pending.byteOffset, size);
        onFrame(n++, yuvAccess({
          width, height,
          y: f, yStride: width,
          u: f.subarray(width * height), uStride: cw,
          v: f.subarray(width * height + cw * ch), vStride: cw,
          nv12: false, fullRange: false, bt601: false,
        }));
        pending = pending.subarray(size);
      }
    });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve(n) : reject(new Error(`ffmpeg exited ${code}`))));
  });
}
