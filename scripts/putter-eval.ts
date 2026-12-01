// Putter head tracking on test videos (S1–S2), using cached ball analyses.
// Usage: npx tsx scripts/putter-eval.ts <dir with videos and .analysis/> [--out <dir>]
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { demux } from '../src/demux';
import { findAddress, grayOf, PUTTER_SCALE, PutterTracker, registerPutter, type HeadPoint } from '../src/putter';
import { strokeWindow } from '../src/stroke';
import type { FrameObs, Putt } from '../src/track';
import { forEachFrame } from '../tests/rawframes';

const args = process.argv.slice(2);
const dir = args[0];
const oIdx = args.indexOf('--out');
const outDir = oIdx >= 0 ? args[oIdx + 1] : null;
if (outDir) mkdirSync(outDir, { recursive: true });
const only = args.indexOf('--only') >= 0 ? args[args.indexOf('--only') + 1] : null;

const videos = readdirSync(dir).filter((f) => /\.(mov|mp4)$/i.test(f) && (!only || f.includes(only))).sort();
const rows: string[] = [];
let totTracked = 0, totFrames = 0;
for (const v of videos) {
  const cache = join(dir, '.analysis', `${v}.json`);
  if (!existsSync(cache)) { console.log(v, 'no analysis cache'); continue; }
  const a = JSON.parse(readFileSync(cache, 'utf8')) as { frames: FrameObs[]; check: { putts: Putt[] } };
  const p = a.check.putts[0];
  if (!p) { console.log(v, 'no putt'); continue; }
  const hint = findAddress(a.frames, p);
  if (!hint) { console.log(v, 'no address found'); rows.push(`${v},no address`); continue; }
  const buf = readFileSync(join(dir, v));
  const track = await demux(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  const end = Math.min(track.frames.length - 1, p.impactFrame + 60);
  let tracker: PutterTracker | null = null;
  let failed = '';
  const t0 = Date.now();
  await forEachFrame(join(dir, v), track.codedWidth, track.codedHeight, (i, fa) => {
    if (i < hint.frame || i > end || failed) return;
    const g = grayOf(fa.small(PUTTER_SCALE));
    if (!tracker) {
      const m = registerPutter(g, hint, p);
      if (!m) { failed = 'register failed'; return; }
      tracker = new PutterTracker(m);
    }
    tracker.push(i, track.frames[i].time, g);
  });
  if (!tracker) { console.log(v, failed); rows.push(`${v},${failed}`); continue; }
  const tr = tracker as PutterTracker;
  const pts = tr.points;
  const win = strokeWindow(pts, p, tr.model);
  const inWin = pts.filter((q) => q.frame >= win.from && q.frame <= win.to);
  const tracked = inWin.filter((q) => q.ok).length;
  const outOfPic = inWin.filter((q) => !q.ok && q.visible < 0.6).length;
  totTracked += tracked; totFrames += inWin.length;
  const minScore = Math.min(...inWin.map((q) => q.score));
  const atImp = pts.find((q) => q.frame === p.impactFrame);
  // gap between the head anchor at impact and at address, along the roll, in ball diameters
  const impGap = atImp?.ok ? ((atImp.x - tr.model.anchor.x) * p.direction.x + (atImp.y - tr.model.anchor.y) * p.direction.y) / p.diameterPx : NaN;
  const line = `${v},reg ${hint.frame},win ${win.from}-${win.to} (${inWin.length}),tracked ${tracked} (${(100 * tracked / inWin.length).toFixed(1)}%),out ${outOfPic},minNCC ${minScore.toFixed(2)},head ${(tr.model.lengthPx / p.diameterPx).toFixed(2)}x${(tr.model.widthPx / p.diameterPx).toFixed(2)}D,impactGap ${impGap.toFixed(2)}D,${((Date.now() - t0) / 1000).toFixed(1)}s`;
  console.log(line); rows.push(line);
  if (outDir) {
    writeFileSync(join(outDir, `${v}.json`), JSON.stringify({ model: { ...tr.model, tpl: Array.from(tr.model.tpl), mask: Array.from(tr.model.mask), coarse: undefined }, window: win, putt: { impactFrame: p.impactFrame, rest: p.rest, direction: p.direction, D: p.diameterPx }, points: pts satisfies HeadPoint[] }));
  }
}
const sum = `TOTAL tracked ${totTracked}/${totFrames} = ${(100 * totTracked / Math.max(1, totFrames)).toFixed(1)}%`;
console.log(sum);
if (outDir) writeFileSync(join(outDir, 'summary.csv'), [...rows, sum].join('\n'));
