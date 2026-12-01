// Browser glue for step 2: decode every frame, detect the ball, find putts.
import type { Img } from './ball';
import type { VideoTrack } from './demux';
import { decodeFrames, forEachFrame } from './decoder';
import { COARSE_SCALE, detectBalls, type FrameAccess } from './pipeline';
import { findPutts, type FrameObs, type Putt } from './track';
import { findAddress, grayOf, PUTTER_SCALE, PutterTracker, registerPutter, type HeadPoint, type PutterModel } from './putter';
import { FOLLOW_FRAMES } from './stroke';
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

/** Canvas fallback for browsers that cannot copy YUV planes out of a VideoFrame. */
function makeCanvasAccess() {
  let small: CanvasRenderingContext2D | null = null;
  let roi: CanvasRenderingContext2D | null = null;
  return (frame: VideoFrame): FrameAccess => {
    const W = frame.displayWidth, H = frame.displayHeight;
    return {
      width: W, height: H,
      small: (scale: number) => {
        const sw = Math.floor(W / scale), sh = Math.floor(H / scale);
        if (!small || small.canvas.width !== sw || small.canvas.height !== sh) small = ctx2d(sw, sh);
        small.drawImage(frame, 0, 0, sw, sh);
        return toImg(small.getImageData(0, 0, sw, sh));
      },
      region: (x, y, w, h) => {
        roi ??= ctx2d(400, 400);
        if (roi.canvas.width < w || roi.canvas.height < h) {
          roi.canvas.width = Math.max(roi.canvas.width, w);
          roi.canvas.height = Math.max(roi.canvas.height, h);
        }
        roi.drawImage(frame, x, y, w, h, 0, 0, w, h);
        return toImg(roi.getImageData(0, 0, w, h));
      },
    };
  };
}

async function accessOf(frame: VideoFrame, canvas: (f: VideoFrame) => FrameAccess): Promise<{ fa: FrameAccess; source: string }> {
  const planes = await planesOf(frame).catch(() => null);
  return planes ? { fa: yuvAccess(planes), source: String(frame.format) } : { fa: canvas(frame), source: 'canvas' };
}

export interface Analysis {
  frames: FrameObs[];
  putts: Putt[];
  seconds: number;
  diag: Diagnostics;
  /** first frame at full resolution (coded orientation), when requested */
  firstFrame?: Img;
  /** putter head, when it was found (S1–S2) */
  head?: { model: PutterModel; points: HeadPoint[] } | null;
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
  const canvas = makeCanvasAccess();

  await forEachFrame(track, data, async (frame, i) => {
    diag.frameFormat ||= String(frame.format);
    const { fa, source } = await accessOf(frame, canvas);
    diag.pixelSource ||= source;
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

/**
 * S1–S2: remember the putter head at address and follow it to the end of the
 * follow-through. Decodes only that part of the video a second time.
 * Returns null when no address scene or no head is found.
 */
export async function trackPutter(
  track: VideoTrack,
  data: Uint8Array,
  frames: FrameObs[],
  putt: Putt,
  onProgress: (done: number, total: number) => void,
): Promise<{ model: PutterModel; points: HeadPoint[] } | null> {
  const hint = findAddress(frames, putt);
  if (!hint) return null;
  const from = hint.frame, to = Math.min(track.frames.length - 1, putt.impactFrame + FOLLOW_FRAMES);
  const canvas = makeCanvasAccess();
  let tracker: PutterTracker | null = null;
  let failed = false;
  // the decoder gives frames in presentation order; keep a small buffer anyway
  const pending = new Map<number, ReturnType<typeof grayOf>>();
  let next = from;
  await decodeFrames(track, data, from, to, async (frame, i) => {
    const { fa } = await accessOf(frame, canvas);
    pending.set(i, grayOf(fa.small(PUTTER_SCALE)));
    while (pending.has(next)) {
      const g = pending.get(next)!;
      pending.delete(next);
      if (!tracker) {
        const m = registerPutter(g, hint, putt);
        if (!m) { failed = true; return; }
        tracker = new PutterTracker(m);
      }
      tracker.push(next, track.frames[next].time, g);
      next++;
    }
    onProgress(i - from + 1, to - from + 1);
  }, () => failed);
  const tr = tracker as PutterTracker | null;
  return tr ? { model: tr.model, points: tr.points } : null;
}
