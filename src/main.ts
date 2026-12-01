import { demux, type VideoTrack } from './demux';
import { checkSupport, FrameSource, playRange, verifyAllFrames } from './decoder';
import { framesToCsv, summarize, type TimingSummary } from './timing';
import { analyzeVideo, trackPutter, type Analysis } from './analyze';
import { PUTTER_SCALE } from './putter';
import { strokeStart } from './stroke';
import { setupBatch } from './batch';
import { fmtCm, fmtM, fmtPct, setupPractice, type PracticeOutcome } from './practice';
import { setupHistory } from './history';
import { setupCamTest } from './camtest';
import { parseGreenSettings, rollingSpeed, stimpMeters, type GreenSettings } from './green';
import { applyStatic, lang, setLang, t } from './i18n';
import type { Mode } from './training';

applyStatic();

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const fileInput = $<HTMLInputElement>('file');
const status = $('status');
const progress = $('progress');
const progressBar = progress.firstElementChild as HTMLElement;
const verdict = $('verdict');
const summaryBox = $('summary');
const detailsBox = $('result-details');
const viewScreen = $('view');
const canvas = $<HTMLCanvasElement>('canvas');
const ctx = canvas.getContext('2d')!;
const slider = $<HTMLInputElement>('slider');
const label = $('frame-label');
const playBtn = $<HTMLButtonElement>('play');
const icoPlay = $('ico-play');
const icoPause = $('ico-pause');
const devinfo = $('devinfo');
const verifyBtn = $<HTMLButtonElement>('verify');
const verifyOut = $('verify-result');
const analyzeBtn = $<HTMLButtonElement>('analyze');
const analyzeOut = $('analyze-status');
const diagBox = $('diag');
const stimpIn = $<HTMLInputElement>('stimp');
const unitIn = $<HTMLSelectElement>('stimp-unit');
const settings = $<HTMLDialogElement>('settings');
const langSelect = $<HTMLSelectElement>('lang-select');

// ---------- settings ----------
$('open-settings').addEventListener('click', () => settings.showModal());
$('close-settings').addEventListener('click', () => settings.close());
settings.addEventListener('click', (e) => { if (e.target === settings) settings.close(); }); // tap outside the sheet
langSelect.value = lang;
langSelect.addEventListener('change', () => setLang(langSelect.value === 'en' ? 'en' : 'ko'));

const GREEN_KEY = 'putting.green';
let green: GreenSettings = (() => { try { return parseGreenSettings(localStorage.getItem(GREEN_KEY)); } catch { return parseGreenSettings(null); } })();
stimpIn.value = String(green.stimp);
unitIn.value = green.unit;
function onGreenChange() {
  const v = Number(stimpIn.value);
  const unit = unitIn.value === 'm' ? 'm' : 'ft';
  if (unit !== green.unit) {
    const m = stimpMeters(green);
    stimpIn.value = (unit === 'm' ? m : m / 0.3048).toFixed(unit === 'm' ? 2 : 1);
  } else if (!(v > 0 && v < 30)) return;
  green = { ...green, unit, stimp: Number(stimpIn.value) };
  try { localStorage.setItem(GREEN_KEY, JSON.stringify(green)); } catch { /* private mode */ }
}
stimpIn.addEventListener('input', onGreenChange);
unitIn.addEventListener('change', onGreenChange);
// mat correction factor k (the 2nd-phase automatic calibration will set this later)
const kIn = $<HTMLInputElement>('kfactor');
kIn.value = green.k.toFixed(2);
function setK(k: number) {
  green = { ...green, k };
  try { localStorage.setItem(GREEN_KEY, JSON.stringify(green)); } catch { /* private mode */ }
}
kIn.addEventListener('input', () => { const v = Number(kIn.value); if (v >= 0.5 && v <= 2) setK(v); });
$('k-reset').addEventListener('click', () => { kIn.value = '1.00'; setK(1); });

const historyView = setupHistory();
const practice = setupPractice(() => green, () => void historyView.refresh());

// ---------- screens: home → (target setting) → album → analysis ----------
type Screen = 'home' | 'setup' | 'view';
const screens: Record<Screen, HTMLElement> = { home: $('home'), setup: $('setup'), view: viewScreen };
const backBtn = $<HTMLButtonElement>('back');
const barTitle = $('bar-title');
function showScreen(s: Screen) {
  stopPlayback();
  (Object.keys(screens) as Screen[]).forEach((k) => (screens[k].hidden = k !== s));
  backBtn.hidden = s === 'home';
  barTitle.textContent = s === 'home' ? t('app.title') : s === 'setup' ? t('setup.title')
    : t(practice.mode() === 'ladder' ? 'view.titleLadder' : 'view.titleFixed');
  document.body.dataset.screen = s;
}
backBtn.addEventListener('click', () => showScreen('home'));

// the album opens only straight from a tap, so every caller is a click handler
function openAlbum(mode: Mode, fixedTarget?: number) {
  practice.start(mode, fixedTarget);
  fileInput.click();
}

$('card-fixed').addEventListener('click', () => { setupValue = practice.fixedTarget(); renderSetup(); showScreen('setup'); });
$('card-ladder').addEventListener('click', () => openAlbum('ladder'));
$('card-stroke').addEventListener('click', () => alert(t('stroke.notYet')));

let setupValue = practice.fixedTarget();
const setupTarget = $('setup-target');
function renderSetup() {
  setupTarget.innerHTML = `${setupValue.toFixed(1)}<small>m</small>`;
  document.querySelectorAll<HTMLButtonElement>('.quick button').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.v) === setupValue)));
}
const stepSetup = (d: number) => { setupValue = Math.min(20, Math.max(0.5, Math.round((setupValue + d) * 2) / 2)); renderSetup(); };
$('setup-minus').addEventListener('click', () => stepSetup(-0.5));
$('setup-plus').addEventListener('click', () => stepSetup(0.5));
document.querySelectorAll<HTMLButtonElement>('.quick button').forEach((b) => b.addEventListener('click', () => { setupValue = Number(b.dataset.v); renderSetup(); }));
$('setup-done').addEventListener('click', () => openAlbum('fixed', setupValue));
$('next-video').addEventListener('click', () => openAlbum(practice.mode(), practice.mode() === 'fixed' ? practice.fixedTarget() : undefined));

// ---------- state ----------
let track: VideoTrack | null = null;
let data: Uint8Array | null = null;
let source: FrameSource | null = null;
let fileName = '';
let fileKey = '';
let analysis: Analysis | null = null;
let lastBitmap: ImageBitmap | null = null;
let ownedBitmap: ImageBitmap | null = null; // from playback; closed when replaced
let wanted = 0;
let drawing = false;
let playing = false;
let stopPlay = false;

const sec = (x: number) => `${x.toFixed(4)} s`;
const ms = (x: number) => `${(x * 1000).toFixed(3)} ms`;

// ---------- load & analyse ----------
fileInput.addEventListener('change', async () => {
  const file = fileInput.files?.[0];
  fileInput.value = ''; // picking the same file again still fires
  if (!file) return;
  stopPlayback();
  reset();
  showScreen('view');
  summaryBox.innerHTML = `<div class="sum-row"><span>${t('result.target')}</span><b>${fmtM(practice.target())}</b></div><p class="status">${t('result.analyzing')}</p>`;
  detailsBox.replaceChildren();
  fileName = file.name;
  fileKey = `${file.name}|${file.size}|${file.lastModified}`;
  try {
    status.textContent = t('status.reading', { name: file.name, mb: (file.size / 1e6).toFixed(1) });
    const buf = await file.arrayBuffer();
    track = await demux(buf);
    data = new Uint8Array(buf);
    showInfo(track, summarize(track.frames));
    const support = await checkSupport(track);
    if (!support.ok) { status.textContent = t('status.cannotDraw', { e: support.reason ?? '' }); return; }
    source = new FrameSource(track, data);
    slider.max = String(track.frames.length - 1);
    slider.value = '0';
    devinfo.hidden = false;
    analyzeBtn.disabled = false;
    await runAnalysis();
  } catch (e) {
    status.textContent = t('status.error', { e: String((e as Error).message ?? e) });
  }
});

function reset() {
  source?.dispose();
  source = null;
  track = null;
  data = null;
  analysis = null;
  lastBitmap = null;
  ownedBitmap?.close();
  ownedBitmap = null;
  verdict.hidden = true;
  verifyOut.textContent = '';
  analyzeOut.textContent = '';
  diagBox.replaceChildren();
  label.textContent = '';
}

async function runAnalysis() {
  if (!track || !data) return;
  analyzeBtn.disabled = true;
  progress.hidden = false;
  progressBar.style.width = '0%';
  try {
    analysis = await analyzeVideo(track, data, (done, total) => {
      progressBar.style.width = `${(100 * done) / total}%`;
      status.textContent = t('status.finding', { d: done, t: total });
    });
    // S1–S2: follow the putter head (a second, shorter decode)
    const p0 = analysis.putts[0];
    if (p0) {
      progressBar.style.width = '0%';
      const a = analysis;
      a.head = await trackPutter(track, data, a.frames, p0, (done, total) => {
        progressBar.style.width = `${(100 * done) / total}%`;
        status.textContent = t('status.putter', { d: done, t: total });
      }).catch(() => null);
    }
    const seen = analysis.frames.filter((f) => f.balls.length).length;
    analyzeOut.textContent = t('status.found', { t: analysis.frames.length, n: seen, s: analysis.seconds.toFixed(1) });
    status.textContent = '';
    const outcome = practice.onAnalysis(analysis.putts, fileKey);
    renderResult(analysis, outcome);
    void historyView.refresh();
    // show the ball at rest, just before impact
    const p = analysis.putts[0];
    show(p ? Math.max(0, p.impactFrame - 12) : 0);
  } catch (e) {
    status.textContent = t('status.analysisError', { e: String((e as Error).message ?? e) });
  } finally {
    progress.hidden = true;
    analyzeBtn.disabled = false;
  }
}
analyzeBtn.addEventListener('click', () => void runAnalysis());

// ---------- result ----------
function renderResult(a: Analysis, o: PracticeOutcome) {
  diagBox.replaceChildren(diagnosticsBlock(a, !a.putts.length));
  const target = o.kind === 'recorded' ? o.attempt.target : practice.target();
  if (!a.putts.length || o.kind === 'none') {
    summaryBox.className = 'summary none';
    summaryBox.innerHTML = `<div class="sum-row"><span>${t('result.target')}</span><b>${fmtM(target)}</b></div><p>${t('practice.noPutt')}</p>`;
    detailsBox.replaceChildren();
    return;
  }
  const p = a.putts[0];
  const roll = rollingSpeed(p);
  const fmt = (v: number, d = 2) => v.toFixed(d);
  let verdictHtml = '';
  let cls = 'neutral';
  if (o.kind === 'recorded') {
    const at = o.attempt;
    cls = at.outcome;
    verdictHtml = at.outcome === 'success'
      ? t('practice.success', { e: `${at.error >= 0 ? '+' : '−'}${fmtCm(at.error)}`, p: fmtPct(at.errorFrac) })
      : t('practice.miss', { e: fmtCm(at.error), dir: t(`outcome.${at.outcome}` as const), p: fmtPct(at.errorFrac) });
    if (o.multi > 1) verdictHtml += `<small>${t('practice.multi', { n: o.multi })}</small>`;
  } else verdictHtml = `<small>${t('result.alreadyRecorded')}</small>`;
  summaryBox.className = `summary ${cls}`;
  summaryBox.innerHTML = `
    <div class="sum-row"><span>${t('result.target')}</span><b>${fmtM(target)}</b></div>
    <div class="sum-row actual"><span>${t('result.actual')}</span><b>${fmt(o.distance)}<small>m</small></b></div>
    <p class="sum-verdict">${verdictHtml}</p>`;
  const rows: [string, string][] = [
    [t('card.launch'), `${fmt(p.launchSpeed)} m/s`],
    [`${t('card.roll')} ${roll.measured ? t('card.measured') : t('card.computed')}`, `${fmt(roll.speed)} m/s`],
    [t('card.stimp', { s: '' }).trim(), `${green.stimp} ${green.unit}${green.k !== 1 ? ` · k ${green.k.toFixed(2)}` : ''}`],
    [t('card.rollStart'), p.rollSpeed !== undefined ? t('card.rollStartAfter', { ms: fmt(p.rollStartTime! * 1000, 0) }) : t('card.rollOffscreen')],
    [t('card.method'), p.launchMethod === 'two-phase' ? t('card.methodTwo') : t('card.methodQuad')],
    [t('card.skidDecel'), `${fmt(p.skidDecel ?? p.deceleration)} m/s²`],
    [t('card.rollDecel'), p.rollDecel !== undefined ? `${fmt(p.rollDecel)} m/s²` : '–'],
    [t('card.ruler'), `${fmt(p.diameterPx, 1)} px · ${fmt(p.mmPerPx, 3)} mm/px`],
    [t('card.fit'), `${fmt(p.residualMm)} mm`],
  ];
  detailsBox.innerHTML = `<dl class="details">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>`;
}

function diagnosticsBlock(a: Analysis, open: boolean): HTMLElement {
  const d = a.diag;
  const box = document.createElement('details');
  box.className = 'diag';
  box.open = open;
  const sum = document.createElement('summary');
  sum.textContent = '분석 정보';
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
  return box;
}

function showInfo(vt: VideoTrack, s: TimingSummary) {
  $('i-count').textContent = `${s.frameCount}장`;
  $('i-fps').textContent = `${s.nominalFps} (평균 ${s.avgFps.toFixed(2)})`;
  $('i-first').textContent = sec(s.firstTime);
  $('i-last').textContent = sec(s.lastTime);
  $('i-interval').textContent = s.minInterval === s.maxInterval ? ms(s.minInterval) : `${ms(s.minInterval)} ~ ${ms(s.maxInterval)}`;
  const w = vt.rotation % 180 ? vt.codedHeight : vt.codedWidth;
  const h = vt.rotation % 180 ? vt.codedWidth : vt.codedHeight;
  $('i-codec').textContent = `${vt.codec.split('.')[0]} · ${w}×${h}${vt.rotation ? ` · ${vt.rotation}° 회전` : ''}`;
  // only a problem is shown; a good slow-motion file needs no banner
  verdict.hidden = s.nominalFps >= 100;
  verdict.textContent = t('verdict.notSlowmo', { fps: s.nominalFps });
}

// ---------- frame viewer ----------
function setLabel(i: number) {
  if (track) label.textContent = `${i + 1} / ${track.frames.length}`;
}

function show(i: number) {
  wanted = i;
  slider.value = String(i);
  setLabel(i);
  if (!drawing) void drawLoop();
}

async function drawLoop() {
  drawing = true;
  try {
    while (source && track) {
      const i = wanted;
      const bmp = await source.get(i);
      if (wanted === i) { draw(bmp, track.rotation, false); break; }
    }
  } catch (e) {
    status.textContent = t('status.error', { e: String((e as Error).message ?? e) });
  } finally {
    drawing = false;
  }
}

function draw(bmp: ImageBitmap, rotation: number, owned: boolean) {
  if (ownedBitmap && ownedBitmap !== bmp) { ownedBitmap.close(); ownedBitmap = null; }
  if (owned) ownedBitmap = bmp;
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
    const k = bmp.width / track.codedWidth;
    ctx.translate(-bmp.width / 2, -bmp.height / 2);
    ctx.scale(k, k);
    drawOverlay(Number(slider.value), 1 / k);
  }
  ctx.restore();
}

function drawOverlay(i: number, px: number) {
  const p = analysis?.putts[0];
  if (!p) return;
  // putter head: its path so far (cyan) and a mark on the head now
  const head = analysis?.head;
  if (head) {
    const pts = head.points.filter((q) => q.ok && q.frame <= i);
    if (pts.length > 1) {
      ctx.lineWidth = 3 * px;
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.9)';
      ctx.beginPath();
      pts.forEach((q, n) => (n ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
      ctx.stroke();
    }
    const now = head.points.find((q) => q.frame === i && q.ok);
    if (now) {
      const m = head.model, S = PUTTER_SCALE;
      ctx.lineWidth = 2 * px;
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.95)';
      ctx.strokeRect(now.x - m.tx * S, now.y - m.ty * S, m.w * S, m.h * S);
    }
  }
  // the path travelled so far (yellow), and the putted ball itself (green)
  const upTo = p.path.filter((q) => q.frame <= i);
  if (upTo.length > 1) {
    ctx.lineWidth = 3 * px;
    ctx.strokeStyle = 'rgba(255, 214, 10, 0.9)';
    ctx.beginPath();
    upTo.forEach((q, n) => (n ? ctx.lineTo(q.cx ?? q.x, q.cy ?? q.y) : ctx.moveTo(q.cx ?? q.x, q.cy ?? q.y)));
    ctx.stroke();
  }
  const q = i < p.path[0].frame ? { x: p.rest.x, y: p.rest.y } : p.path.find((r) => r.frame === i);
  if (!q) return;
  const cx = 'cx' in q && q.cx !== undefined ? q.cx : q.x, cy = 'cy' in q && q.cy !== undefined ? q.cy : q.y;
  ctx.lineWidth = 3 * px;
  ctx.strokeStyle = 'rgba(52, 211, 153, 0.95)';
  ctx.beginPath(); ctx.arc(cx, cy, p.diameterPx / 2 + 2 * px, 0, 2 * Math.PI); ctx.stroke();
}

const step = (d: number) => {
  if (!track) return;
  stopPlayback();
  show(Math.min(track.frames.length - 1, Math.max(0, Number(slider.value) + d)));
};
slider.addEventListener('input', () => { stopPlayback(); show(Number(slider.value)); });
$('prev').addEventListener('click', () => step(-1));
$('next').addEventListener('click', () => step(1));
document.addEventListener('keydown', (e) => {
  if (viewScreen.hidden || settings.open || e.target instanceof HTMLInputElement) return;
  if (e.key === 'ArrowLeft') step(-1);
  if (e.key === 'ArrowRight') step(1);
  if (e.key === ' ') { e.preventDefault(); playBtn.click(); }
});

// ---------- playback: from just before impact until the ball leaves ----------
const PLAY_FPS = 30; // 120 fps video shown at 30 pictures a second = 1/4 speed

function playSpan(): [number, number] {
  const n = track!.frames.length;
  const p = analysis?.putts[0];
  if (!p) return [0, n - 1];
  // start a little before the backswing when the head was followed
  const start = analysis?.head ? strokeStart(analysis.head.points, analysis.head.model) : null;
  const from = start !== null ? Math.min(p.impactFrame - 24, start - 12) : p.impactFrame - 24;
  return [Math.max(0, from), Math.min(n - 1, p.path[p.path.length - 1].frame + 8)];
}

function setPlaying(on: boolean) {
  playing = on;
  icoPlay.hidden = on;
  icoPause.hidden = !on;
  playBtn.setAttribute('aria-label', t(on ? 'player.pause' : 'player.play'));
}

function stopPlayback() { if (playing) stopPlay = true; }

playBtn.addEventListener('click', async () => {
  if (!track || !data) return;
  if (playing) { stopPlay = true; return; }
  const [a, b] = playSpan();
  const cur = Number(slider.value);
  const from = cur >= a && cur < b ? cur : a;
  stopPlay = false;
  setPlaying(true);
  const vt = track;
  let next = performance.now();
  try {
    await playRange(vt, data, from, b, async (bmp, i) => {
      if (stopPlay) { bmp.close(); return; }
      const wait = next - performance.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      next = Math.max(performance.now(), next) + 1000 / PLAY_FPS;
      if (stopPlay) { bmp.close(); return; }
      slider.value = String(i);
      setLabel(i);
      wanted = i;
      draw(bmp, vt.rotation, true);
    }, () => stopPlay);
  } finally {
    setPlaying(false);
    stopPlay = false;
  }
});

// ---------- developer tools ----------
verifyBtn.addEventListener('click', async () => {
  if (!track || !data) return;
  verifyBtn.disabled = true;
  try {
    const r = await verifyAllFrames(track, data, (done, total) => { verifyOut.textContent = `디코딩 중… ${done} / ${total}`; });
    const pass = r.decoded === r.expected && r.timestampsMatch;
    verifyOut.textContent = pass
      ? `통과: ${r.expected}장 모두 디코딩했고, 프레임마다 파일의 시각과 일치해요. (${r.seconds.toFixed(1)}초 걸림)`
      : `문제 있음: 파일 ${r.expected}장 중 ${r.decoded}장 디코딩, 시각이 안 맞는 프레임 ${r.missing.length}개`;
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
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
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

// keep lastBitmap referenced for redraws after layout changes
window.addEventListener('resize', () => { if (lastBitmap && track) draw(lastBitmap, track.rotation, lastBitmap === ownedBitmap); });

// start on the home screen (after everything above is set up)
showScreen('home');
