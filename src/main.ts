import { demux, type VideoTrack } from './demux';
import { checkSupport, FrameSource, verifyAllFrames } from './decoder';
import { framesToCsv, summarize, type TimingSummary } from './timing';
import { analyzeVideo, type Analysis } from './analyze';
import type { Putt } from './track';
import { setupBatch } from './batch';
import { setupPractice } from './practice';
import { setupHistory } from './history';
import { parseGreenSettings, puttGreenDistance, rollingSpeed, stimpMeters, type GreenSettings } from './green';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const fileInput = $<HTMLInputElement>('file');
const status = $('status');
const result = $('result');
const verdict = $('verdict');
const canvas = $<HTMLCanvasElement>('canvas');
const ctx = canvas.getContext('2d')!;
const slider = $<HTMLInputElement>('slider');
const label = $('frame-label');
const verifyBtn = $<HTMLButtonElement>('verify');
const verifyOut = $('verify-result');
const analyzeBtn = $<HTMLButtonElement>('analyze');
const analyzeOut = $('analyze-status');
const puttsBox = $('putts');
const stimpIn = $<HTMLInputElement>('stimp');
const unitIn = $<HTMLSelectElement>('stimp-unit');

// green speed: remembered on this phone (if storage is allowed)
const GREEN_KEY = 'putting.green';
let green: GreenSettings = (() => { try { return parseGreenSettings(localStorage.getItem(GREEN_KEY)); } catch { return parseGreenSettings(null); } })();
stimpIn.value = String(green.stimp);
unitIn.value = green.unit;
function onGreenChange() {
  const v = Number(stimpIn.value);
  const unit = unitIn.value === 'm' ? 'm' : 'ft';
  // switching unit converts the number so the green stays the same
  if (unit !== green.unit) {
    const m = stimpMeters(green);
    stimpIn.value = (unit === 'm' ? m : m / 0.3048).toFixed(unit === 'm' ? 2 : 1);
  } else if (!(v > 0 && v < 30)) return;
  green = { ...green, unit, stimp: Number(stimpIn.value) };
  try { localStorage.setItem(GREEN_KEY, JSON.stringify(green)); } catch { /* private mode: keep in memory */ }
  if (analysis) renderPutts(analysis);
}
stimpIn.addEventListener('input', onGreenChange);
unitIn.addEventListener('change', onGreenChange);
const historyView = setupHistory();
const practice = setupPractice(() => green, () => void historyView.refresh());

let track: VideoTrack | null = null;
let data: Uint8Array | null = null;
let source: FrameSource | null = null;
let fileName = '';
let fileKey = '';
let wanted = 0;
let drawing = false;
let analysis: Analysis | null = null;
let lastBitmap: ImageBitmap | null = null;

const sec = (t: number) => `${t.toFixed(4)} s`;
const ms = (t: number) => `${(t * 1000).toFixed(3)} ms`;

fileInput.addEventListener('change', async () => {
  const file = fileInput.files?.[0];
  if (!file) return;
  reset();
  fileName = file.name;
  fileKey = `${file.name}|${file.size}|${file.lastModified}`;
  try {
    status.textContent = `${file.name} 읽는 중… (${(file.size / 1e6).toFixed(1)} MB)`;
    const buf = await file.arrayBuffer();
    track = await demux(buf);
    data = new Uint8Array(buf);
    const s = summarize(track.frames);
    showInfo(track, s);
    result.hidden = false;
    status.textContent = '';

    const support = await checkSupport(track);
    if (!support.ok) {
      setControls(false);
      verifyOut.textContent = '';
      status.textContent = `프레임 수와 시각은 읽었지만 화면에 그릴 수는 없어요. ${support.reason}`;
      return;
    }
    source = new FrameSource(track, data);
    slider.max = String(track.frames.length - 1);
    slider.value = '0';
    setControls(true);
    show(0);
    // practice: analyse right away, no extra tap
    analyzeBtn.click();
  } catch (e) {
    status.textContent = `오류: ${(e as Error).message ?? e}`;
  }
});

function reset() {
  source?.dispose();
  source = null;
  track = null;
  data = null;
  result.hidden = true;
  verifyOut.textContent = '';
  label.textContent = '';
  analysis = null;
  lastBitmap = null;
  analyzeOut.textContent = '';
  puttsBox.replaceChildren();
}

function setControls(on: boolean) {
  for (const id of ['prev', 'next', 'verify', 'analyze']) $<HTMLButtonElement>(id).disabled = !on;
  slider.disabled = !on;
}

function showInfo(t: VideoTrack, s: TimingSummary) {
  $('i-count').textContent = `${s.frameCount}장`;
  $('i-fps').textContent = `${s.nominalFps} (평균 ${s.avgFps.toFixed(2)})`;
  $('i-first').textContent = sec(s.firstTime);
  $('i-last').textContent = sec(s.lastTime);
  $('i-interval').textContent = s.minInterval === s.maxInterval
    ? ms(s.minInterval)
    : `${ms(s.minInterval)} ~ ${ms(s.maxInterval)}`;
  const w = t.rotation % 180 ? t.codedHeight : t.codedWidth;
  const h = t.rotation % 180 ? t.codedWidth : t.codedHeight;
  $('i-codec').textContent = `${t.codec.split('.')[0]} · ${w}×${h}${t.rotation ? ` · ${t.rotation}° 회전` : ''}`;

  if (s.nominalFps >= 100) {
    verdict.className = 'verdict ok';
    verdict.textContent = `슬로모 원본이에요: ${s.nominalFps}fps, ${s.frameCount}장, ${s.span.toFixed(3)}초 분량`;
  } else {
    verdict.className = 'verdict warn';
    verdict.textContent = `${s.nominalFps}fps 영상이에요. 슬로모 원본이 아니라 변환된 영상일 수 있어요. ` +
      `메신저로 받은 영상 대신 휴대폰에서 찍은 원본을 골라 주세요.`;
  }
}

function show(i: number) {
  wanted = i;
  if (!drawing) void drawLoop();
}

// Draw only the most recent slider position; skip intermediate ones while busy.
async function drawLoop() {
  drawing = true;
  try {
    while (source && track) {
      const i = wanted;
      const f = track.frames[i];
      label.textContent = `프레임 ${i + 1} / ${track.frames.length} · ${sec(f.time)}`;
      const bmp = await source.get(i);
      if (wanted === i) { draw(bmp, track.rotation); break; }
    }
  } catch (e) {
    status.textContent = `오류: ${(e as Error).message ?? e}`;
  } finally {
    drawing = false;
  }
}

function draw(bmp: ImageBitmap, rotation: number) {
  lastBitmap = bmp;
  const swap = rotation % 180 !== 0;
  const w = swap ? bmp.height : bmp.width;
  const h = swap ? bmp.width : bmp.height;
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
    canvas.style.aspectRatio = `${w} / ${h}`;
  }
  ctx.save();
  ctx.translate(w / 2, h / 2);
  ctx.rotate((rotation * Math.PI) / 180);
  ctx.drawImage(bmp, -bmp.width / 2, -bmp.height / 2);
  if (analysis && track) {
    // overlay in coded-frame pixels
    const k = bmp.width / track.codedWidth;
    ctx.translate(-bmp.width / 2, -bmp.height / 2);
    ctx.scale(k, k);
    drawOverlay(Number(slider.value), 1 / k);
  }
  ctx.restore();
}

function drawOverlay(i: number, px: number) {
  if (!analysis) return;
  for (const p of analysis.putts) {
    if (i < p.path[0].frame || i > p.path[p.path.length - 1].frame + 30) continue;
    // path and fitted points
    ctx.lineWidth = 2 * px;
    ctx.strokeStyle = 'rgba(255, 214, 10, 0.9)';
    ctx.beginPath();
    p.path.forEach((q, n) => (n ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
    ctx.stroke();
    ctx.fillStyle = 'rgba(255, 214, 10, 0.95)';
    for (const q of p.path) if (p.fitFrames.includes(q.frame)) { ctx.beginPath(); ctx.arc(q.x, q.y, 3 * px, 0, 2 * Math.PI); ctx.fill(); }
    // rest position
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    const r = p.diameterPx / 2;
    ctx.beginPath(); ctx.arc(p.rest.x, p.rest.y, r, 0, 2 * Math.PI); ctx.setLineDash([6 * px, 6 * px]); ctx.stroke(); ctx.setLineDash([]);
  }
  const fr = analysis.frames[i];
  if (!fr) return;
  for (const b of fr.balls) {
    ctx.lineWidth = 3 * px;
    ctx.strokeStyle = b.atEdge ? 'rgba(255, 99, 71, 0.95)' : 'rgba(52, 211, 153, 0.95)';
    ctx.beginPath(); ctx.arc(b.x, b.y, b.minor / 2, 0, 2 * Math.PI); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(b.x - 6 * px, b.y); ctx.lineTo(b.x + 6 * px, b.y); ctx.moveTo(b.x, b.y - 6 * px); ctx.lineTo(b.x, b.y + 6 * px); ctx.stroke();
  }
}

function redraw() {
  if (lastBitmap && track) draw(lastBitmap, track.rotation);
}

function jumpTo(i: number) {
  slider.value = String(i);
  show(i);
  canvas.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function diagnosticsBlock(a: Analysis, showImage: boolean): HTMLElement {
  const d = a.diag;
  const box = document.createElement('details');
  box.className = 'diag';
  box.open = showImage;
  const sum = document.createElement('summary');
  sum.textContent = '분석 정보 (문제가 있으면 이 부분을 캡처해서 보내 주세요)';
  const ua = navigator.userAgent.match(/(iPhone OS [\d_]+|Version\/[\d.]+|Chrome\/[\d.]+)/g)?.join(' ') ?? '';
  const pre = document.createElement('pre');
  pre.textContent = [
    `픽셀 읽기: ${d.pixelSource} (프레임 형식 ${d.frameFormat})`,
    `공을 찾은 프레임: ${d.framesWithBall} / ${d.framesAnalysed}`,
    `첫 프레임 평균 색 RGB: ${d.firstMeanRgb.join(', ')}`,
    `퍼트: ${a.putts.length}개 · ${a.seconds.toFixed(1)}초`,
    `브라우저: ${ua}`,
  ].join('\n');
  box.append(sum, pre);
  if (showImage && d.firstSmall) {
    const img = d.firstSmall;
    const c = document.createElement('canvas');
    c.width = img.width; c.height = img.height;
    const id = new ImageData(img.width, img.height);
    for (let i = 0; i < img.width * img.height; i++) {
      for (let k = 0; k < 3; k++) id.data[i * 4 + k] = img.data[i * img.channels + k];
      id.data[i * 4 + 3] = 255;
    }
    c.getContext('2d')!.putImageData(id, 0, 0);
    const cap = document.createElement('p');
    cap.textContent = '분석기가 본 첫 프레임 (회전 전):';
    box.append(cap, c);
  }
  return box;
}

function renderPutts(a: Analysis) {
  puttsBox.replaceChildren();
  if (!a.putts.length) {
    const p = document.createElement('p');
    p.className = 'verdict warn';
    p.textContent = '퍼트를 찾지 못했어요. 공이 화면 안에서 멈춰 있다가 굴러가는 장면이 있는지, 공이 흰색인지 확인해 주세요.';
    puttsBox.append(p, diagnosticsBlock(a, true));
    return;
  }
  a.putts.forEach((p: Putt, n: number) => {
    const card = document.createElement('section');
    card.className = 'putt';
    const fmt = (v: number, d = 2) => v.toFixed(d);
    const dist = puttGreenDistance(p, green);
    const roll = rollingSpeed(p);
    const stimpText = `${green.stimp} ${green.unit}`;
    const rows: [string, string][] = [
      ['굴러가기 시작', p.rollSpeed !== undefined ? `임팩트 ${fmt(p.rollStartTime! * 1000, 0)} ms 뒤` : '화면 밖 (임팩트 × 5/7로 계산)'],
      ['볼 스피드 계산 방식', p.launchMethod === 'two-phase' ? '미끄럼→구름 모델' : '처음 30 cm 2차식'],
      ['미끄러질 때 감속', p.skidDecel !== undefined ? `${fmt(p.skidDecel)} m/s²` : `${fmt(p.deceleration)} m/s²`],
      ['구를 때 감속 (매트)', p.rollDecel !== undefined ? `${fmt(p.rollDecel)} m/s²` : '–'],
      ['임팩트', `프레임 ${p.impactFrame + 1} · ${fmt(p.impactTime, 4)} s`],
      ['계산 구간', `${Math.round(p.windowMm[0])}–${Math.round(p.windowMm[1])} mm · ${p.pointsUsed}프레임`],
      ['자 (공 지름)', `${fmt(p.diameterPx, 1)} px → ${fmt(p.mmPerPx, 3)} mm/px`],
      ['맞춤 오차', `${fmt(p.residualMm)} mm`],
    ];
    card.innerHTML = `
      <h2>퍼트 ${n + 1}</h2>
      <div class="big">${fmt(dist)}<small>m</small></div>
      <p class="note">그린에서 굴러갈 거리${green.unit === 'ft' ? ` (${fmt(dist / 0.3048, 1)} ft)` : ''} · 스팀프 ${stimpText}</p>
      <div class="sub-speeds">
        <div><span>볼 스피드 (임팩트)</span><b>${fmt(p.launchSpeed)} m/s</b></div>
        <div><span>구르기 시작 속도 ${roll.measured ? '(측정)' : '(계산)'}</span><b>${fmt(roll.speed)} m/s</b></div>
      </div>
      <details><summary>자세한 측정값</summary><dl>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl></details>`;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'secondary';
    btn.textContent = '임팩트 프레임 보기';
    btn.addEventListener('click', () => jumpTo(p.impactFrame));
    card.append(btn);
    puttsBox.append(card);
  });
  puttsBox.append(diagnosticsBlock(a, false));
}

analyzeBtn.addEventListener('click', async () => {
  if (!track || !data) return;
  analyzeBtn.disabled = true;
  puttsBox.replaceChildren();
  try {
    analysis = await analyzeVideo(track, data, (done, total) => {
      analyzeOut.textContent = `공 찾는 중… ${done} / ${total}`;
    });
    const seen = analysis.frames.filter((f) => f.balls.length).length;
    analyzeOut.textContent = `${analysis.frames.length}프레임 중 ${seen}프레임에서 공을 찾았어요 (${analysis.seconds.toFixed(1)}초 걸림).`;
    renderPutts(analysis);
    redraw();
    practice.onAnalysis(analysis.putts, fileKey);
  } catch (e) {
    analyzeOut.textContent = `분석 오류: ${(e as Error).message ?? e}`;
  } finally {
    analyzeBtn.disabled = false;
  }
});

const step = (d: number) => {
  if (!track) return;
  const i = Math.min(track.frames.length - 1, Math.max(0, Number(slider.value) + d));
  slider.value = String(i);
  show(i);
};
slider.addEventListener('input', () => show(Number(slider.value)));
$('prev').addEventListener('click', () => step(-1));
$('next').addEventListener('click', () => step(1));
document.addEventListener('keydown', (e) => {
  if (result.hidden || e.target === slider) return;
  if (e.key === 'ArrowLeft') step(-1);
  if (e.key === 'ArrowRight') step(1);
});

verifyBtn.addEventListener('click', async () => {
  if (!track || !data) return;
  verifyBtn.disabled = true;
  try {
    const r = await verifyAllFrames(track, data, (done, total) => {
      verifyOut.textContent = `디코딩 중… ${done} / ${total}`;
    });
    const pass = r.decoded === r.expected && r.timestampsMatch;
    verifyOut.textContent = pass
      ? `통과: ${r.expected}장 모두 디코딩했고, 프레임마다 파일의 시각과 일치해요. (${r.seconds.toFixed(1)}초 걸림)`
      : `문제 있음: 파일 ${r.expected}장 중 ${r.decoded}장 디코딩, 시각이 안 맞는 프레임 ${r.missing.length}개` +
        (r.missing.length ? ` (예: ${r.missing.slice(0, 5).map((i) => i + 1).join(', ')}번)` : '');
  } catch (e) {
    verifyOut.textContent = `디코딩 오류: ${(e as Error).message ?? e}`;
  } finally {
    verifyBtn.disabled = false;
  }
});

$('csv').addEventListener('click', () => {
  if (!track) return;
  let csv = framesToCsv(track.frames);
  if (analysis) {
    const a = analysis;
    csv = csv.trimEnd().split('\n').map((line, n) => {
      if (n === 0) return line + ',ball_x_px,ball_y_px,ball_width_px,ball_at_edge';
      const b = a.frames[n - 1]?.balls[0];
      return line + (b ? `,${b.x.toFixed(2)},${b.y.toFixed(2)},${b.minor.toFixed(2)},${b.atEdge ? 1 : 0}` : ',,,,');
    }).join('\n') + '\n';
  }
  const blob = new Blob([csv], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = fileName.replace(/\.[^.]+$/, '') + '_frames.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

setupBatch();
