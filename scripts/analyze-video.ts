// Analyse one video with ffmpeg + the app's own code; write JSON.
// Usage: npx tsx scripts/analyze-video.ts <video> <out.json> [--twice] [--camera-height-mm 1070]
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import type { Img } from '../src/ball';
import { demux } from '../src/demux';
import { detectBalls } from '../src/pipeline';
import { findPutts, type FrameObs } from '../src/track';
import { checkVideo, samePutts } from '../src/accuracy';
import { forEachFrame } from '../tests/rawframes';

const args = process.argv.slice(2);
const [path, out] = args;
const twice = args.includes('--twice');
const hIdx = args.indexOf('--camera-height-mm');
const cameraHeightMm = hIdx >= 0 ? Number(args[hIdx + 1]) : 1070;

const buf = readFileSync(path);
const track = await demux(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));

async function analyse(): Promise<{ frames: FrameObs[]; first: Img | null }> {
  const frames: FrameObs[] = [];
  let first: Img | null = null;
  await forEachFrame(path, track.codedWidth, track.codedHeight, (i, fa) => {
    if (i === 0) first = fa.region(0, 0, fa.width, fa.height);
    frames.push({ frame: i, time: track.frames[i].time, balls: detectBalls(fa) });
  });
  return { frames, first };
}

const t0 = Date.now();
const a = await analyse();
const putts = findPutts(a.frames);
const check = checkVideo(basename(path), putts, a.first, cameraHeightMm);
let repeatSame: boolean | undefined;
if (twice) repeatSame = samePutts(putts, findPutts((await analyse()).frames));
writeFileSync(out, JSON.stringify({ name: basename(path), seconds: (Date.now() - t0) / 1000, frames: a.frames, check, repeatSame }));
