// Step 3 accuracy report for a folder of test videos (one putt each).
// Usage: npm run accuracy -- test-videos/set1 [--camera-height-mm 1070] [--jobs 4]
import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { judge, type VideoCheck } from '../src/accuracy';

const run = promisify(execFile);
const args = process.argv.slice(2);
const dir = args[0];
const opt = (k: string, d: string) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const height = opt('--camera-height-mm', '1070');
const jobs = Number(opt('--jobs', '4'));
const outDir = join(dir, '.analysis');
mkdirSync(outDir, { recursive: true });
const videos = readdirSync(dir).filter((f) => /\.(mov|mp4|m4v)$/i.test(f)).sort();

// analyse in parallel; the first two videos twice, for the repeat check
let next = 0;
await Promise.all(Array.from({ length: jobs }, async () => {
  while (next < videos.length) {
    const i = next++;
    const extra = i < 2 ? ['--twice'] : [];
    await run('npx', ['tsx', 'scripts/analyze-video.ts', join(dir, videos[i]), join(outDir, videos[i] + '.json'), '--camera-height-mm', height, ...extra], { maxBuffer: 1 << 26 });
    process.stderr.write(`  analysed ${videos[i]}\n`);
  }
}));

const results = videos.map((v) => JSON.parse(readFileSync(join(outDir, v + '.json'), 'utf8')) as { check: VideoCheck; repeatSame?: boolean });
const checks = results.map((r) => r.check);
const repeats = results.map((r) => r.repeatSame).filter((x): x is boolean => x !== undefined);
const v = judge(checks, repeats);

const pct = (x: number) => `${(x * 100).toFixed(2)}%`;
const lines: string[] = [];
lines.push(`# 정확도 확인 보고서`, '', `영상 폴더: \`${dir}\` · 카메라 높이 ${height} mm · 영상 ${videos.length}개`, '');
lines.push('| 영상 | 퍼트 | 볼 스피드 (m/s) | 계산 방식 | 굴러가기 시작 속도 (m/s) | 공 지름 (px) | 줄자 기준 지름 (px) | 속도 오차 |');
lines.push('|---|---|---|---|---|---|---|---|');
for (const c of checks) {
  const p = c.putts[0];
  lines.push(`| ${c.name} | ${c.putts.length} | ${p ? p.launchSpeed.toFixed(3) : '-'} | ${p ? (p.launchMethod === 'two-phase' ? '미끄럼→구름' : '2차식') : '-'} | ${p?.rollSpeed?.toFixed(3) ?? '-'} | ${p ? p.diameterPx.toFixed(2) : '-'} | ${c.expectedDiameterPx?.toFixed(2) ?? '-'} | ${c.speedError !== undefined ? pct(c.speedError) : '-'} |`);
}
const ok = (b: boolean) => (b ? '✅ 통과' : '❌ 불합격');
lines.push('', '## 판정', '');
lines.push(`| 항목 | 결과 | 기준 | 판정 |`, '|---|---|---|---|');
lines.push(`| 공 감지율 | ${v.detection.found}/${v.detection.total} (${pct(v.detection.found / v.detection.total)}) | 95% 이상 | ${ok(v.detection.pass)} |`);
lines.push(`| 오감지 | ${v.falseDetections.videos.length}건${v.falseDetections.videos.length ? ' (' + v.falseDetections.videos.join(', ') + ')' : ''} | 0건 | ${ok(v.falseDetections.pass)} |`);
lines.push(`| 볼 스피드 오차 | ${v.speed.within}/${v.speed.checked}개가 ±5% 안 · 평균 ${pct(v.speed.mean)} · 표준편차 ${pct(v.speed.sd)} · 최대 ${pct(v.speed.worst)} | 모두 ±5% 이내 | ${ok(v.speed.pass)} |`);
lines.push(`| 반복 측정 | ${v.repeat.same}/${v.repeat.checked}개 같은 결과 | 같은 결과 | ${ok(v.repeat.pass)} |`);
lines.push('', `**종합: ${v.pass ? '✅ 3단계 통과' : '❌ 3단계 불합격'}**`, '');
const report = lines.join('\n');
writeFileSync(join(dir, '정확도_보고서.md'), report + '\n');
console.log(report);
