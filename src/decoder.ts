// Turns samples into pictures with WebCodecs (Safari 16.4+, Chrome 94+).
// Seeking decodes the GOP that holds the frame and caches nearby frames.
import type { VideoTrack } from './demux';
import { gopRange, syncDecodeIndices } from './timing';

const toUs = (cts: number, timescale: number) => Math.round((cts * 1e6) / timescale);

export async function checkSupport(track: VideoTrack): Promise<{ ok: boolean; reason?: string }> {
  if (typeof VideoDecoder === 'undefined') {
    return { ok: false, reason: '이 브라우저는 WebCodecs를 지원하지 않아요. iOS 16.4 이상 Safari나 최신 크롬을 써 주세요.' };
  }
  try {
    const r = await VideoDecoder.isConfigSupported(configOf(track));
    return r.supported ? { ok: true } : { ok: false, reason: `이 기기는 ${track.codec} 코덱을 디코딩하지 못해요.` };
  } catch (e) {
    return { ok: false, reason: String(e) };
  }
}

function configOf(track: VideoTrack): VideoDecoderConfig {
  return {
    codec: track.codec,
    codedWidth: track.codedWidth,
    codedHeight: track.codedHeight,
    description: track.description,
    optimizeForLatency: true,
  };
}

/**
 * Run a decode of samples [start..end] (decode order). `onFrame` runs for each
 * output, one at a time, and may be async. Feeding pauses while frames wait for
 * it, because phone decoders have only a few output buffers.
 */
async function decodeRange(
  track: VideoTrack,
  data: Uint8Array,
  start: number,
  end: number,
  onFrame: (frame: VideoFrame) => void | Promise<void>,
  onProgress?: (fed: number) => void,
  shouldStop?: () => boolean,
): Promise<void> {
  let error: unknown = null;
  let chain: Promise<void> = Promise.resolve();
  let waiting = 0;
  const dec = new VideoDecoder({
    output: (f) => {
      waiting++;
      chain = chain.then(async () => {
        try { await onFrame(f); } catch (e) { error ??= e; try { f.close(); } catch { /* already closed */ } }
        finally { waiting--; }
      });
    },
    error: (e) => { error ??= e; },
  });
  dec.configure(configOf(track));
  for (let d = start; d <= end; d++) {
    if (error || shouldStop?.()) break;
    const s = track.samples[d];
    dec.decode(new EncodedVideoChunk({
      type: d === start || s.isSync ? 'key' : 'delta',
      timestamp: toUs(s.cts, track.timescale),
      data: data.subarray(s.offset, s.offset + s.size),
    }));
    while ((dec.decodeQueueSize > 8 || waiting > 3) && !error) await new Promise((r) => setTimeout(r, 1));
    onProgress?.(d - start + 1);
  }
  if (!error) { try { await dec.flush(); } catch (e) { error ??= e; } }
  await chain;
  if (dec.state !== 'closed') dec.close();
  if (error) throw error instanceof Error ? error : new Error(String(error));
}

export class FrameSource {
  private cache = new Map<number, ImageBitmap>(); // presentation index -> picture
  private usToIndex = new Map<number, number>();
  private syncs: number[];
  private busy: Promise<unknown> = Promise.resolve();

  constructor(
    private track: VideoTrack,
    private data: Uint8Array,
    private maxWidth = 960,
    private cacheRadius = 12, // 25 pictures ≈ 50 MB at 960 px; phones have little memory
  ) {
    track.frames.forEach((f) => this.usToIndex.set(toUs(f.cts, track.timescale), f.index));
    this.syncs = syncDecodeIndices(track.samples);
  }

  /** Picture for a presentation-order frame index. */
  get(index: number): Promise<ImageBitmap> {
    const run = this.busy.then(() => this.load(index));
    this.busy = run.catch(() => undefined);
    return run;
  }

  private async load(index: number): Promise<ImageBitmap> {
    const hit = this.cache.get(index);
    if (hit) return hit;
    const d = this.track.frames[index].decodeIndex;
    // Normally the frame's own GOP is enough; open-GOP leading frames need one more GOP back.
    for (let back = 0; back <= 2; back++) {
      const [start, end] = gopRange(this.syncs, this.track.samples.length, d, back);
      await decodeRange(this.track, this.data, start, end, async (frame) => {
        const i = this.usToIndex.get(frame.timestamp);
        try {
          if (i !== undefined && Math.abs(i - index) <= this.cacheRadius && !this.cache.has(i)) {
            const scale = Math.min(1, this.maxWidth / frame.displayWidth);
            this.cache.set(i, await createImageBitmap(frame, {
              resizeWidth: Math.round(frame.displayWidth * scale),
              resizeHeight: Math.round(frame.displayHeight * scale),
            }));
          }
        } finally {
          frame.close();
        }
      });
      this.evict(index);
      const got = this.cache.get(index);
      if (got) return got;
    }
    throw new Error(`프레임 ${index}을(를) 디코딩하지 못했어요.`);
  }

  private evict(center: number) {
    for (const [i, bmp] of this.cache) {
      if (Math.abs(i - center) > this.cacheRadius) { bmp.close(); this.cache.delete(i); }
    }
  }

  dispose() {
    for (const bmp of this.cache.values()) bmp.close();
    this.cache.clear();
  }
}

export interface FullCheck {
  expected: number;
  decoded: number;
  timestampsMatch: boolean;
  missing: number[];
  seconds: number;
}

/** Decode every frame once and confirm each file timestamp comes out of the decoder. */
export async function verifyAllFrames(
  track: VideoTrack,
  data: Uint8Array,
  onProgress: (done: number, total: number) => void,
): Promise<FullCheck> {
  const t0 = performance.now();
  const expected = new Map<number, number>();
  track.frames.forEach((f) => expected.set(toUs(f.cts, track.timescale), f.index));
  const seen = new Set<number>();
  let decoded = 0;
  let unknown = 0;
  const total = track.samples.length;
  await decodeRange(track, data, 0, total - 1, (frame) => {
    decoded++;
    const i = expected.get(frame.timestamp);
    if (i === undefined) unknown++; else seen.add(i);
    frame.close();
  }, (fed) => { if (fed % 10 === 0 || fed === total) onProgress(fed, total); });
  const missing = track.frames.filter((f) => !seen.has(f.index)).map((f) => f.index);
  return {
    expected: total,
    decoded,
    timestampsMatch: unknown === 0 && missing.length === 0,
    missing,
    seconds: (performance.now() - t0) / 1000,
  };
}

/** Decode every frame once, in decode order, and hand each to `onFrame` with its presentation index. */
export async function forEachFrame(
  track: VideoTrack,
  data: Uint8Array,
  onFrame: (frame: VideoFrame, index: number) => void | Promise<void>,
  onProgress: (done: number, total: number) => void,
): Promise<void> {
  const index = new Map<number, number>();
  track.frames.forEach((f) => index.set(toUs(f.cts, track.timescale), f.index));
  const total = track.samples.length;
  let done = 0;
  await decodeRange(track, data, 0, total - 1, async (frame) => {
    try {
      const i = index.get(frame.timestamp);
      if (i !== undefined) await onFrame(frame, i);
    } finally {
      frame.close();
      if (++done % 10 === 0 || done === total) onProgress(done, total);
    }
  });
  // let the last progress paint
  await new Promise((r) => setTimeout(r, 0));
}

/**
 * Decode frames [from..to] (presentation order) and hand each VideoFrame with
 * its presentation index to `onFrame`, which must not keep the frame (it is
 * closed afterwards). Decodes from the keyframe before `from`.
 */
export async function decodeFrames(
  track: VideoTrack,
  data: Uint8Array,
  from: number,
  to: number,
  onFrame: (frame: VideoFrame, index: number) => void | Promise<void>,
  shouldStop: () => boolean = () => false,
): Promise<void> {
  const usToIndex = new Map<number, number>();
  track.frames.forEach((f) => usToIndex.set(toUs(f.cts, track.timescale), f.index));
  const syncs = syncDecodeIndices(track.samples);
  // decode order range covering the presentation range
  const dFrom = Math.min(...track.frames.slice(from, to + 1).map((f) => f.decodeIndex));
  const dTo = Math.max(...track.frames.slice(from, to + 1).map((f) => f.decodeIndex));
  let k = syncs[0] ?? 0;
  for (const sIdx of syncs) if (sIdx <= dFrom) k = sIdx;
  await decodeRange(track, data, k, Math.min(track.samples.length - 1, dTo + 4), async (frame) => {
    try {
      const i = usToIndex.get(frame.timestamp);
      if (i === undefined || i < from || i > to || shouldStop()) return;
      await onFrame(frame, i);
    } finally {
      try { frame.close(); } catch { /* already closed */ }
    }
  }, undefined, shouldStop);
}

/**
 * Play frames [from..to] (presentation order) in order: decodes from the
 * keyframe before `from`, hands each picture to `onPicture` as it is decoded.
 * `onPicture` may wait (e.g. to pace playback); decoding waits with it.
 * Stops early when `shouldStop()` returns true.
 */
export async function playRange(
  track: VideoTrack,
  data: Uint8Array,
  from: number,
  to: number,
  onPicture: (bmp: ImageBitmap, index: number) => Promise<void>,
  shouldStop: () => boolean,
  maxWidth = 960,
): Promise<void> {
  await decodeFrames(track, data, from, to, async (frame, i) => {
    const scale = Math.min(1, maxWidth / frame.displayWidth);
    const bmp = await createImageBitmap(frame, {
      resizeWidth: Math.round(frame.displayWidth * scale),
      resizeHeight: Math.round(frame.displayHeight * scale),
    });
    frame.close();
    await onPicture(bmp, i);
  }, shouldStop);
}
