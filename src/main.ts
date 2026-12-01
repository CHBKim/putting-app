import { demux, type VideoTrack } from './demux';
import { checkSupport, FrameSource, verifyAllFrames } from './decoder';
import { framesToCsv, summarize, type TimingSummary } from './timing';
import { analyzeVideo, type Analysis } from './analyze';
import type { Putt } from './track';
import { setupBatch } from './batch';
import { setupPractice } from './practice';
import { setupHistory } from './history';
import { setupCamTest } from './camtest';
import { parseGreenSettings, puttGreenDistance, rollingSpeed, stimpMeters, type GreenSettings } from './green';
import { applyStatic, lang, setLang, t } from './i18n';

applyStatic();
const langBtn = document.getElementById('lang') as HTMLButtonElement;
langBtn.textContent = lang === 'ko' ? 'EN' : '한국어';
langBtn.addEventListener('click', () => setLang(lang === 'ko' ? 'en' : 'ko'));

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
    status.textContent = t('status.reading', { name: file.name, mb: (file.size / 1e6).toFixed(1) });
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
      status.textContent = t('status.cannotDraw', { e: support.reason ?? '' });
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
    status.textContent = t('status.error', { e: String((e as Error).message ?? e) });
  }
});

function reset() {
  source?.dispose();
  source = null;
  track = null;
  data = null;
  result.hidden = true;
  verdict.hidden = true;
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

function showInfo(vt: VideoTrack, s: TimingSummary) {
  $('i-count').textContent = `${s.frameCount}장`;
  $('i-fps').textContent = `${s.nominalFps} (평균 ${s.avgFps.toFixed(2)})`;
  $('i-first').textContent = sec(s.firstTime);
  $('i-last').textContent = sec(s.lastTime);
  $('i-interval').textContent = s.minInterval === s.maxInterval
    ? ms(s.minInterval)
    : `${ms(s.minInterval)} ~ ${ms(s.maxInterval)}`;
  const w = vt.rotation % 180 ? vt.codedHeight : vt.codedWidth;
  const h = vt.rotation % 180 ? vt.codedWidth : vt.codedHeight;
  $('i-codec').textContent = `${vt.codec.split('.')[0]} · ${w}×${h}${vt.rotation ? ` · ${vt.rotation}° 회전` : ''}`;

  // only a problem is shown in the practice flow; a good slow-motion file needs no banner
  verdict.hidden = s.nominalFps >= 100;
  verdict.className = 'verdict warn';
  verdict.textContent = t('verdict.notSlowmo', { fps: s.nominalFps });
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
  (document.querySelector('details.devtools') as HTMLDetailsElement).open = true;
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
    p.textContent = t('card.noPutt');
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
      [t('card.rollStart'), p.rollSpeed !== undefined ? t('card.rollStartAfter', { ms: fmt(p.rollStartTime! * 1000, 0) }) : t('card.rollOffscreen')],
      [t('card.method'), p.launchMethod === 'two-phase' ? t('card.methodTwo') : t('card.methodQuad')],
      [t('card.skidDecel'), p.skidDecel !== undefined ? `${fmt(p.skidDecel)} m/s²` : `${fmt(p.deceleration)} m/s²`],
      [t('card.rollDecel'), p.rollDecel !== undefined ? `${fmt(p.rollDecel)} m/s²` : '–'],
      [t('card.impact'), t('card.impactAt', { f: p.impactFrame + 1, t: fmt(p.impactTime, 4) })],
      [t('card.window'), t('card.windowVal', { a: Math.round(p.windowMm[0]), b: Math.round(p.windowMm[1]), n: p.pointsUsed })],
      [t('card.ruler'), `${fmt(p.diameterPx, 1)} px → ${fmt(p.mmPerPx, 3)} mm/px`],
      [t('card.fit'), `${fmt(p.residualMm)} mm`],
    ];
    card.innerHTML = `
      <h2>${t('card.putt', { n: n + 1 })}</h2>
      <div class="big">${fmt(dist)}<small>m</small></div>
      <p class="note">${t('card.distance')}${green.unit === 'ft' ? ` (${fmt(dist / 0.3048, 1)} ft)` : ''} · ${t('card.stimp', { s: stimpText })}</p>
      <div class="sub-speeds">
        <div><span>${t('card.launch')}</span><b>${fmt(p.launchSpeed)} m/s</b></div>
        <div><span>${t('card.roll')} ${roll.measured ? t('card.measured') : t('card.computed')}</span><b>${fmt(roll.speed)} m/s</b></div>
      </div>
      <details><summary>${t('card.details')}</summary><dl>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl></details>`;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'secondary';
    btn.textContent = t('card.showImpact');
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
      analyzeOut.textContent = t('status.finding', { d: done, t: total });
    });
    const seen = analysis.frames.filter((f) => f.balls.length).length;
    analyzeOut.textContent = t('status.found', { t: analysis.frames.length, n: seen, s: analysis.seconds.toFixed(1) });
    renderPutts(analysis);
    redraw();
    practice.onAnalysis(analysis.putts, fileKey);
  } catch (e) {
    analyzeOut.textContent = t('status.analysisError', { e: String((e as Error).message ?? e) });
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
setupCamTest();

// offline support / home-screen app (only on the real site, not during development)
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => { navigator.serviceWorker.register('./sw.js').catch(() => { /* optional */ }); });
}
