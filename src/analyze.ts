// Browser glue for step 2: decode every frame, detect the ball, find putts.
import type { Img } from './ball';
import type { VideoTrack } from './demux';
import { forEachFrame } from './decoder';
import { COARSE_SCALE, detectBalls, type FrameAccess } from './pipeline';
import { findPutts, type FrameObs, type Putt } from './track';

export interface Analysis {
  frames: FrameObs[];
  putts: Putt[];
  seconds: number;
}

function ctx2d(w: number, h: number): CanvasRenderingContext2D {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c.getContext('2d', { willReadFrequently: true })!;
}

function toImg(d: ImageData): Img {
  return { data: d.data, width: d.width, height: d.height, channels: 4 };
}

export async function analyzeVideo(
  track: VideoTrack,
  data: Uint8Array,
  onProgress: (done: number, total: number) => void,
): Promise<Analysis> {
  const t0 = performance.now();
  const W = track.codedWidth, H = track.codedHeight;
  const sw = Math.floor(W / COARSE_SCALE), sh = Math.floor(H / COARSE_SCALE);
  const small = ctx2d(sw, sh);
  small.imageSmoothingQuality = 'high';
  const roi = ctx2d(400, 400);
  const frames: FrameObs[] = new Array(track.frames.length);

  await forEachFrame(track, data, (frame, i) => {
    const fa: FrameAccess = {
      width: W,
      height: H,
      small: () => {
        small.drawImage(frame, 0, 0, W, H, 0, 0, sw, sh);
        return toImg(small.getImageData(0, 0, sw, sh));
      },
      region: (x, y, w, h) => {
        if (roi.canvas.width < w || roi.canvas.height < h) {
          roi.canvas.width = Math.max(roi.canvas.width, w);
          roi.canvas.height = Math.max(roi.canvas.height, h);
        }
        roi.drawImage(frame, x, y, w, h, 0, 0, w, h);
        return toImg(roi.getImageData(0, 0, w, h));
      },
    };
    frames[i] = { frame: i, time: track.frames[i].time, balls: detectBalls(fa) };
  }, onProgress);

  const done = frames.filter(Boolean);
  return { frames: done, putts: findPutts(done), seconds: (performance.now() - t0) / 1000 };
}
