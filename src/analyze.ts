// Browser glue for step 2: decode every frame, detect the ball, find putts.
import type { Img } from './ball';
import type { VideoTrack } from './demux';
import { forEachFrame } from './decoder';
import { COARSE_SCALE, detectBalls, type FrameAccess } from './pipeline';
import { findPutts, type FrameObs, type Putt } from './track';
import { planesOf, yuvAccess } from './yuv';

export interface Diagnostics {
  /** how pixels were read: 'NV12', 'I420' (direct) or 'canvas' */
  pixelSource: string;
  frameFormat: string;
  framesWithBall: number;
  framesAnalysed: number;
  /** the downscaled first frame exactly as the detector saw it */
  firstSmall: Img | null;
  /** average RGB of that image — all zeros means the browser returned a blank frame */
  firstMeanRgb: [number, number, number];
}

export interface Analysis {
  frames: FrameObs[];
  putts: Putt[];
  seconds: number;
  diag: Diagnostics;
  /** first frame at full resolution (coded orientation), when requested */
  firstFrame?: Img;
}

function ctx2d(w: number, h: number): CanvasRenderingContext2D {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c.getContext('2d', { willReadFrequently: true })!;
}

const toImg = (d: ImageData): Img => ({ data: d.data, width: d.width, height: d.height, channels: 4 });

function meanRgb(img: Img): [number, number, number] {
  const s = [0, 0, 0], n = img.width * img.height;
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) s[c] += img.data[i * img.channels + c];
  return [s[0] / n, s[1] / n, s[2] / n].map(Math.round) as [number, number, number];
}

export async function analyzeVideo(
  track: VideoTrack,
  data: Uint8Array,
  onProgress: (done: number, total: number) => void,
  opts: { captureFirstFrame?: boolean } = {},
): Promise<Analysis> {
  let firstFrame: Img | undefined;
  const t0 = performance.now();
  const frames: FrameObs[] = new Array(track.frames.length);
  const diag: Diagnostics = {
    pixelSource: '', frameFormat: '', framesWithBall: 0, framesAnalysed: 0, firstSmall: null, firstMeanRgb: [0, 0, 0],
  };
  let small: CanvasRenderingContext2D | null = null;
  let roi: CanvasRenderingContext2D | null = null;

  const canvasAccess = (frame: VideoFrame): FrameAccess => {
    const W = frame.displayWidth, H = frame.displayHeight;
    const sw = Math.floor(W / COARSE_SCALE), sh = Math.floor(H / COARSE_SCALE);
    small ??= ctx2d(sw, sh);
    roi ??= ctx2d(400, 400);
    const s = small, r = roi;
    return {
      width: W, height: H,
      small: () => { s.drawImage(frame, 0, 0, sw, sh); return toImg(s.getImageData(0, 0, sw, sh)); },
      region: (x, y, w, h) => {
        if (r.canvas.width < w || r.canvas.height < h) {
          r.canvas.width = Math.max(r.canvas.width, w);
          r.canvas.height = Math.max(r.canvas.height, h);
        }
        r.drawImage(frame, x, y, w, h, 0, 0, w, h);
        return toImg(r.getImageData(0, 0, w, h));
      },
    };
  };

  await forEachFrame(track, data, async (frame, i) => {
    diag.frameFormat ||= String(frame.format);
    let fa: FrameAccess;
    const planes = await planesOf(frame).catch(() => null);
    if (planes) { fa = yuvAccess(planes); diag.pixelSource ||= frame.format!; }
    else { fa = canvasAccess(frame); diag.pixelSource ||= 'canvas'; }
    if (opts.captureFirstFrame && i === 0) firstFrame = fa.region(0, 0, fa.width, fa.height);
    if (!diag.firstSmall) {
      diag.firstSmall = fa.small(COARSE_SCALE);
      diag.firstMeanRgb = meanRgb(diag.firstSmall);
    }
    const balls = detectBalls(fa);
    frames[i] = { frame: i, time: track.frames[i].time, balls };
    diag.framesAnalysed++;
    if (balls.length) diag.framesWithBall++;
  }, onProgress);

  const done = frames.filter(Boolean);
  return { frames: done, putts: findPutts(done), seconds: (performance.now() - t0) / 1000, diag, firstFrame };
}
