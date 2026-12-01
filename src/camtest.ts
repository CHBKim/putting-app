// Developer tool: how many frames per second does this browser's live camera
// really give? Decides whether a hands-free (no record button) mode can run
// in the web app or needs a native iPhone app.
//
// For each request (resolution × frame rate) it reports:
//  - what the camera says it supports (getCapabilities)
//  - what was granted (getSettings)
//  - frames actually captured: 3 s recorded with MediaRecorder, then the
//    file's own frame timestamps are counted (screen-refresh independent)
//  - frames shown on screen per second (requestVideoFrameCallback; capped by
//    the 60 Hz display, so only a hint)
import { demux } from './demux';
import { summarize } from './timing';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

interface Row {
  request: string;
  granted: string;
  capsMax: string;
  recorded: string;
  shown: string;
  note: string;
}

const COMBOS: { w: number; h: number; fps: number }[] = [
  { w: 1920, h: 1080, fps: 240 },
  { w: 1920, h: 1080, fps: 120 },
  { w: 1280, h: 720, fps: 240 },
  { w: 1280, h: 720, fps: 120 },
  { w: 1920, h: 1080, fps: 60 },
  { w: 1920, h: 1080, fps: 30 },
];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function pickMime(): string | undefined {
  for (const m of ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm']) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m)) return m;
  }
  return undefined;
}

async function shownFps(video: HTMLVideoElement, ms: number): Promise<number | null> {
  const v = video as HTMLVideoElement & { requestVideoFrameCallback?: (cb: (now: number, meta: { presentedFrames: number }) => void) => number };
  if (!v.requestVideoFrameCallback) return null;
  return new Promise((resolve) => {
    let first: { t: number; n: number } | null = null;
    const tick = (now: number, meta: { presentedFrames: number }) => {
      if (!first) first = { t: now, n: meta.presentedFrames };
      if (now - first.t >= ms) { resolve(((meta.presentedFrames - first.n) * 1000) / (now - first.t)); return; }
      v.requestVideoFrameCallback!(tick);
    };
    v.requestVideoFrameCallback(tick);
  });
}

async function recordedFps(stream: MediaStream, ms: number): Promise<{ text: string; note: string }> {
  const mime = pickMime();
  if (!mime) return { text: '녹화 불가', note: 'MediaRecorder 없음' };
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 25_000_000 });
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  const done = new Promise<void>((r) => { rec.onstop = () => r(); });
  rec.start();
  await sleep(ms);
  rec.stop();
  await done;
  const blob = new Blob(chunks, { type: mime });
  if (!mime.startsWith('video/mp4')) return { text: `${(blob.size / 1e6).toFixed(1)} MB (webm, 셀 수 없음)`, note: mime };
  try {
    const track = await demux(await blob.arrayBuffer());
    const s = summarize(track.frames);
    return {
      text: `${s.avgFps.toFixed(1)} fps (${s.frameCount}장 / ${s.span.toFixed(2)} s)`,
      note: `간격 ${(s.minInterval * 1000).toFixed(1)}–${(s.maxInterval * 1000).toFixed(1)} ms · ${track.codedWidth}×${track.codedHeight}`,
    };
  } catch (e) {
    return { text: '파일 읽기 실패', note: String((e as Error).message ?? e) };
  }
}

export function setupCamTest() {
  const btn = $<HTMLButtonElement>('camtest');
  const out = $('camtest-out');
  const video = $<HTMLVideoElement>('camtest-video');

  btn.addEventListener('click', async () => {
    btn.disabled = true;
    const rows: Row[] = [];
    const render = (status = '') => {
      const ua = navigator.userAgent.match(/(iPhone OS [\d_]+|Version\/[\d.]+|Chrome\/[\d.]+)/g)?.join(' ') ?? navigator.userAgent;
      const extra = [
        `MediaStreamTrackProcessor: ${'MediaStreamTrackProcessor' in window ? '있음' : '없음'}`,
        `녹화 형식: ${pickMime() ?? '없음'}`,
        `브라우저: ${ua}`,
      ].join(' · ');
      out.innerHTML = `<p class="status">${status}</p>
        <div class="table-wrap"><table><thead><tr><th>요청</th><th>받은 설정</th><th>지원 최대 fps</th><th>실제 녹화</th><th>화면 표시</th></tr></thead>
        <tbody>${rows.map((r) => `<tr><td>${r.request}</td><td>${r.granted}</td><td>${r.capsMax}</td><td>${r.recorded}<br><small>${r.note}</small></td><td>${r.shown}</td></tr>`).join('')}</tbody></table></div>
        <p class="hint">${extra}</p>`;
    };
    try {
      for (const [n, c] of COMBOS.entries()) {
        render(`시험 중… ${n + 1}/${COMBOS.length} (${c.w}×${c.h} @ ${c.fps}fps). 카메라를 바닥 쪽으로 두세요.`);
        let stream: MediaStream | null = null;
        const row: Row = { request: `${c.w}×${c.h} @ ${c.fps}`, granted: '–', capsMax: '–', recorded: '–', shown: '–', note: '' };
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: { facingMode: 'environment', width: { ideal: c.w }, height: { ideal: c.h }, frameRate: { ideal: c.fps } },
          });
          const track = stream.getVideoTracks()[0];
          // ask again more firmly; a failure here is informative, not fatal
          try { await track.applyConstraints({ width: { ideal: c.w }, height: { ideal: c.h }, frameRate: { min: c.fps } }); }
          catch { row.note = `min ${c.fps} 거절됨 · `; }
          const s = track.getSettings();
          row.granted = `${s.width}×${s.height} @ ${s.frameRate !== undefined ? Number(s.frameRate).toFixed(0) : '?'}`;
          const caps = (track.getCapabilities?.() ?? {}) as MediaTrackCapabilities;
          row.capsMax = caps.frameRate?.max !== undefined ? `${caps.frameRate.max}` : '알 수 없음';
          video.srcObject = stream;
          await video.play().catch(() => undefined);
          await sleep(500); // let exposure settle
          const [shown, rec] = await Promise.all([shownFps(video, 2000), recordedFps(stream, 3000)]);
          row.shown = shown === null ? '–' : `${shown.toFixed(0)}`;
          row.recorded = rec.text;
          row.note += rec.note;
        } catch (e) {
          row.recorded = '실패';
          row.note = String((e as Error).name ?? e);
        } finally {
          stream?.getTracks().forEach((t) => t.stop());
          video.srcObject = null;
        }
        rows.push(row);
        render();
      }
      render('끝났어요. 이 표를 캡처해서 보내 주세요.');
    } finally {
      btn.disabled = false;
    }
  });
}
