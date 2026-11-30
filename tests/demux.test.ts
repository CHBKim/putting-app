// Compares the app's container reader with ffprobe for every video in
// test-videos/. Videos are not in git, so this runs only where they exist.
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { demux } from '../src/demux';
import { summarize } from '../src/timing';

const dir = join(process.cwd(), 'test-videos');
const videos = existsSync(dir) ? readdirSync(dir).filter((f) => /\.(mov|mp4|m4v)$/i.test(f)) : [];
let hasFfprobe = true;
try { execFileSync('ffprobe', ['-version']); } catch { hasFfprobe = false; }

function ffprobePts(path: string): { pts: number[]; tb: number } {
  const tbStr = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'stream=time_base', '-of', 'csv=p=0', path]).toString().trim();
  const [num, den] = tbStr.replace(/,.*$/, '').split('/').map(Number);
  const out = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'packet=pts', '-of', 'csv=p=0', path], { maxBuffer: 1 << 26 }).toString();
  const pts = out.split('\n').map((l) => l.trim().replace(/,$/, '')).filter(Boolean).map(Number).sort((a, b) => a - b);
  return { pts, tb: num / den };
}

describe.skipIf(!hasFfprobe || videos.length === 0)('demux vs ffprobe', () => {
  for (const name of videos) {
    it(name, async () => {
      const path = join(dir, name);
      const buf = readFileSync(path);
      const track = await demux(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
      const ref = ffprobePts(path);
      const s = summarize(track.frames);
      console.log(`${name}: ${s.frameCount} frames, nominal ${s.nominalFps} fps, avg ${s.avgFps.toFixed(3)} fps, ` +
        `span ${s.span.toFixed(4)} s, keyframes ${s.keyframeCount}, codec ${track.codec}, rotation ${track.rotation}`);
      expect(track.frames.length).toBe(ref.pts.length);
      // every frame time matches ffprobe within 0.1 ms
      const t0 = ref.pts[0];
      track.frames.forEach((f, i) => {
        expect(Math.abs(f.time - (ref.pts[i] - t0) * ref.tb)).toBeLessThan(1e-4);
      });
    });
  }
});
