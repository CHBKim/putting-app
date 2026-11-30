import { demux, type VideoTrack } from './demux';
import { checkSupport, FrameSource, verifyAllFrames } from './decoder';
import { framesToCsv, summarize, type TimingSummary } from './timing';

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

let track: VideoTrack | null = null;
let data: Uint8Array | null = null;
let source: FrameSource | null = null;
let fileName = '';
let wanted = 0;
let drawing = false;

const sec = (t: number) => `${t.toFixed(4)} s`;
const ms = (t: number) => `${(t * 1000).toFixed(3)} ms`;

fileInput.addEventListener('change', async () => {
  const file = fileInput.files?.[0];
  if (!file) return;
  reset();
  fileName = file.name;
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
}

function setControls(on: boolean) {
  for (const id of ['prev', 'next', 'verify']) $<HTMLButtonElement>(id).disabled = !on;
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
  ctx.restore();
}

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
  const blob = new Blob([framesToCsv(track.frames)], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = fileName.replace(/\.[^.]+$/, '') + '_frames.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});
