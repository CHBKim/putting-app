// Pure frame-timing logic (no browser APIs) so it can be unit tested.

export interface RawSample {
  /** decode order index */
  decodeIndex: number;
  /** composition (presentation) time in track timescale units */
  cts: number;
  isSync: boolean;
  offset: number;
  size: number;
}

export interface Frame {
  /** presentation order index (0..n-1) — this is "frame number" in the UI */
  index: number;
  decodeIndex: number;
  /** seconds since the first frame, from the file's own timestamps */
  time: number;
  /** raw cts, used as the decoder timestamp key */
  cts: number;
  isSync: boolean;
}

export interface TimingSummary {
  frameCount: number;
  firstTime: number;
  lastTime: number;
  span: number;
  /** (n-1)/span */
  avgFps: number;
  /** 1 / median frame interval, rounded to a common capture rate if close */
  nominalFps: number;
  minInterval: number;
  maxInterval: number;
  keyframeCount: number;
}

export function buildFrames(samples: RawSample[], timescale: number): Frame[] {
  const sorted = [...samples].sort((a, b) => a.cts - b.cts);
  const base = sorted.length ? sorted[0].cts : 0;
  return sorted.map((s, i) => ({
    index: i,
    decodeIndex: s.decodeIndex,
    time: (s.cts - base) / timescale,
    cts: s.cts,
    isSync: s.isSync,
  }));
}

const COMMON_RATES = [24, 25, 30, 48, 50, 60, 120, 240];

export function summarize(frames: Frame[]): TimingSummary {
  const n = frames.length;
  const intervals: number[] = [];
  for (let i = 1; i < n; i++) intervals.push(frames[i].time - frames[i - 1].time);
  const span = n > 1 ? frames[n - 1].time - frames[0].time : 0;
  const sortedIv = [...intervals].sort((a, b) => a - b);
  const median = sortedIv.length ? sortedIv[Math.floor(sortedIv.length / 2)] : 0;
  let nominal = median > 0 ? 1 / median : 0;
  const near = COMMON_RATES.find((r) => Math.abs(r - nominal) / r < 0.02);
  if (near) nominal = near;
  return {
    frameCount: n,
    firstTime: n ? frames[0].time : 0,
    lastTime: n ? frames[n - 1].time : 0,
    span,
    avgFps: span > 0 ? (n - 1) / span : 0,
    nominalFps: nominal,
    minInterval: sortedIv.length ? sortedIv[0] : 0,
    maxInterval: sortedIv.length ? sortedIv[sortedIv.length - 1] : 0,
    keyframeCount: frames.filter((f) => f.isSync).length,
  };
}

/** Decode-order indices of sync samples, ascending. */
export function syncDecodeIndices(samples: RawSample[]): number[] {
  return samples.filter((s) => s.isSync).map((s) => s.decodeIndex).sort((a, b) => a - b);
}

/**
 * Decode range [start, end] (decode order, inclusive) that produces the frame
 * at decode index `d`. `back` steps further back by whole GOPs (for open-GOP
 * streams where leading frames need the previous GOP).
 */
export function gopRange(syncs: number[], total: number, d: number, back = 0): [number, number] {
  let k = 0;
  for (let i = 0; i < syncs.length; i++) if (syncs[i] <= d) k = i;
  const startIdx = Math.max(0, k - back);
  const start = syncs.length ? syncs[startIdx] : 0;
  const nextSync = k + 1 < syncs.length ? syncs[k + 1] : total;
  const end = Math.max(d, nextSync - 1);
  return [start, Math.min(end, total - 1)];
}

export function framesToCsv(frames: Frame[]): string {
  const lines = ['frame,time_s,interval_ms,keyframe'];
  frames.forEach((f, i) => {
    const iv = i ? ((f.time - frames[i - 1].time) * 1000).toFixed(3) : '';
    lines.push(`${f.index},${f.time.toFixed(6)},${iv},${f.isSync ? 1 : 0}`);
  });
  return lines.join('\n') + '\n';
}
