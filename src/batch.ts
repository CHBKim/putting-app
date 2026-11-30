// Step 3 page section: analyse several test videos and judge accuracy.
import { analyzeVideo } from './analyze';
import { checkVideo, judge, samePutts, type VideoCheck, type Verdict } from './accuracy';
import { checkSupport } from './decoder';
import { demux } from './demux';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export function setupBatch() {
  const input = $<HTMLInputElement>('batch-files');
  const heightIn = $<HTMLInputElement>('cam-h');
  const status = $('batch-status');
  const verdictBox = $('batch-verdict');
  const table = $<HTMLTableElement>('batch-table');
  const csvBtn = $<HTMLButtonElement>('batch-csv');
  let checks: VideoCheck[] = [];

  input.addEventListener('change', async () => {
    const files = [...(input.files ?? [])];
    if (!files.length) return;
    const heightMm = Number(heightIn.value) * 10;
    if (!(heightMm > 200 && heightMm < 5000)) { status.textContent = '카메라 높이를 cm로 넣어 주세요 (예: 107.5).'; return; }
    input.disabled = true;
    csvBtn.hidden = true;
    verdictBox.replaceChildren();
    checks = [];
    const repeats: boolean[] = [];
    renderTable(table, checks);
    const t0 = performance.now();
    for (const [n, file] of files.entries()) {
      try {
        const buf = await file.arrayBuffer();
        const track = await demux(buf);
        const data = new Uint8Array(buf);
        const support = await checkSupport(track);
        if (!support.ok) throw new Error(support.reason);
        const progress = (pass: string) => (done: number, total: number) => {
          status.textContent = `${n + 1}/${files.length} · ${file.name} ${pass}… ${done}/${total}`;
        };
        const a = await analyzeVideo(track, data, progress('분석 중'), { captureFirstFrame: true });
        checks.push(checkVideo(file.name, a.putts, a.firstFrame ?? null, heightMm));
        // repeat check on the first video: analyse again, numbers must match
        if (n === 0) {
          const b = await analyzeVideo(track, data, progress('반복 측정'));
          repeats.push(samePutts(a.putts, b.putts));
        }
      } catch (e) {
        checks.push({ name: `${file.name} (오류: ${(e as Error).message ?? e})`, putts: [], tape: null });
      }
      renderTable(table, checks);
      // a short pause lets the phone free the previous video's memory
      await new Promise((r) => setTimeout(r, 100));
    }
    const v = judge(checks, repeats);
    status.textContent = `${files.length}개 영상 분석 끝 (${((performance.now() - t0) / 1000).toFixed(0)}초).`;
    renderVerdict(verdictBox, v);
    csvBtn.hidden = false;
    input.disabled = false;
    input.value = '';
  });

  csvBtn.addEventListener('click', () => {
    const head = 'video,putts,launch_speed_mps,method,roll_speed_mps,ball_px,tape_expected_px,speed_error_pct';
    const rows = checks.map((c) => {
      const p = c.putts[0];
      return [c.name, c.putts.length, p?.launchSpeed.toFixed(4) ?? '', p?.launchMethod ?? '', p?.rollSpeed?.toFixed(4) ?? '',
        p?.diameterPx.toFixed(3) ?? '', c.expectedDiameterPx?.toFixed(3) ?? '', c.speedError !== undefined ? (c.speedError * 100).toFixed(3) : ''].join(',');
    });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([[head, ...rows].join('\n') + '\n'], { type: 'text/csv' }));
    a.download = 'accuracy.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
}

function renderTable(table: HTMLTableElement, checks: VideoCheck[]) {
  const pct = (x?: number) => (x === undefined ? '–' : `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}%`);
  const head = '<thead><tr><th>영상</th><th>퍼트</th><th>볼 스피드</th><th>구름 시작</th><th>속도 오차<br><small>줄자 기준</small></th></tr></thead>';
  const body = checks.map((c) => {
    const p = c.putts[0];
    const bad = c.putts.length !== 1 || (c.speedError !== undefined && Math.abs(c.speedError) > 0.05);
    return `<tr${bad ? ' class="bad"' : ''}><td>${escape(c.name)}</td><td>${c.putts.length}</td>` +
      `<td>${p ? p.launchSpeed.toFixed(2) + ' m/s' : '–'}</td><td>${p?.rollSpeed ? p.rollSpeed.toFixed(2) + ' m/s' : '–'}</td>` +
      `<td>${c.tape ? pct(c.speedError) : p ? '줄자 없음' : '–'}</td></tr>`;
  }).join('');
  table.innerHTML = head + `<tbody>${body}</tbody>`;
}

function renderVerdict(box: HTMLElement, v: Verdict) {
  const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
  const row = (name: string, result: string, rule: string, pass: boolean) =>
    `<tr><td>${name}</td><td>${result}</td><td>${rule}</td><td>${pass ? '✅' : '❌'}</td></tr>`;
  box.innerHTML = `
    <p class="verdict ${v.pass ? 'ok' : 'err'}">${v.pass ? '3단계 통과: 모든 기준을 만족해요.' : '아직 통과하지 못한 기준이 있어요.'}</p>
    <div class="table-wrap"><table class="judge"><thead><tr><th>항목</th><th>결과</th><th>기준</th><th></th></tr></thead><tbody>
      ${row('공 감지율', `${v.detection.found}/${v.detection.total} (${pct(v.detection.found / Math.max(1, v.detection.total))})`, '95% 이상', v.detection.pass)}
      ${row('오감지', `${v.falseDetections.videos.length}건`, '0건', v.falseDetections.pass)}
      ${row('볼 스피드 오차', `${v.speed.within}/${v.speed.checked}개 ±5% 안<br><small>평균 ${pct(v.speed.mean)} · 최대 ${pct(v.speed.worst)}</small>`, '모두 ±5%', v.speed.pass)}
      ${row('반복 측정', `${v.repeat.same}/${v.repeat.checked} 같음`, '같은 결과', v.repeat.pass)}
    </tbody></table></div>`;
}

function escape(s: string) {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}
