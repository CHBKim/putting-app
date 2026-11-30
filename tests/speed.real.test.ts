// Step 2 check on the real video (test-videos/IMG_1631.MOV, not in git).
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { demux } from '../src/demux';
import { detectBalls } from '../src/pipeline';
import { findPutts, type FrameObs } from '../src/track';
import { forEachFrame } from './rawframes';

const path = 'test-videos/IMG_1631.MOV';
let ok = existsSync(path);
try { execFileSync('ffmpeg', ['-version']); } catch { ok = false; }

describe.skipIf(!ok)('IMG_1631.MOV ball speed', () => {
  it('finds exactly one putt at about 1.45 m/s', async () => {
    const buf = readFileSync(path);
    const track = await demux(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    const frames: FrameObs[] = [];
    await forEachFrame(path, track.codedWidth, track.codedHeight, (i, fa) => {
      frames.push({ frame: i, time: track.frames[i].time, balls: detectBalls(fa) });
    });
    const putts = findPutts(frames);
    console.log(putts.map((p) => `launch ${p.launchSpeed.toFixed(3)} m/s, avg ${p.averageSpeed.toFixed(3)}, ` +
      `D ${p.diameterPx.toFixed(2)} px, impact frame ${p.impactFrame}, n ${p.pointsUsed}, resid ${p.residualMm.toFixed(2)} mm`).join('\n'));
    expect(putts).toHaveLength(1); // no putter/feet/shadow false putts
    const [p] = putts;
    // Step 3 made the ruler more accurate (checked against a tape measure on
    // 24 videos, within ±1.6 %): the ball measures 92.1 px, not 89.3 px.
    expect(p.diameterPx).toBeGreaterThan(91);
    expect(p.diameterPx).toBeLessThan(93);
    expect(p.launchSpeed).toBeGreaterThan(1.40);
    expect(p.launchSpeed).toBeLessThan(1.50);
    expect(p.impactFrame).toBeGreaterThanOrEqual(446);
    expect(p.impactFrame).toBeLessThanOrEqual(449);
    // every frame before the putt sees exactly one ball (the still one)
    expect(frames.slice(0, 446).every((f) => f.balls.length === 1)).toBe(true);
  }, 300000);
});
