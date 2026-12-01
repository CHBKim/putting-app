// Step 4-2 page section: practice modes, current target, result of the last putt.
import type { GreenSettings } from './green';
import { puttGreenDistance } from './green';
import type { Putt } from './track';
import {
  DEFAULT_TRAINING, newSession, record, summarize, type Attempt, type Mode, type Session, type TrainingConfig,
} from './training';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const KEY = 'putting.training';

function loadConfig(): TrainingConfig {
  try {
    const o = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    const mode: Mode = o.mode === 'random' || o.mode === 'ladder' ? o.mode : 'fixed';
    const fixed = Number(o.fixedTarget);
    return { ...DEFAULT_TRAINING, mode, fixedTarget: fixed > 0.2 && fixed < 30 ? fixed : DEFAULT_TRAINING.fixedTarget };
  } catch { return { ...DEFAULT_TRAINING }; }
}

function saveConfig(c: TrainingConfig) {
  try { localStorage.setItem(KEY, JSON.stringify({ mode: c.mode, fixedTarget: c.fixedTarget })); } catch { /* private mode */ }
}

const m = (x: number) => `${x.toFixed(x < 10 ? 1 : 0)} m`;
const pct = (f: number) => `${f >= 0 ? '+' : '−'}${Math.abs(f * 100).toFixed(0)}%`;
const cm = (x: number) => (Math.abs(x) < 1 ? `${Math.round(Math.abs(x) * 100)} cm` : `${Math.abs(x).toFixed(2)} m`);

export interface Practice {
  /** Call after a video is analysed. Records only once per video. */
  onAnalysis(putts: Putt[], video: string): void;
}

export function setupPractice(getGreen: () => GreenSettings): Practice {
  const modeBtns = [...document.querySelectorAll<HTMLButtonElement>('.mode')];
  const fixedRow = $('fixed-row');
  const fixedIn = $<HTMLInputElement>('fixed-target');
  const targetEl = $('target');
  const noteEl = $('target-note');
  const lastEl = $('last-result');
  const sumEl = $('session-summary');
  const newBtn = $<HTMLButtonElement>('new-session');

  let session: Session = newSession(loadConfig());
  // videos already counted in this practice (picking one again must not count twice)
  const recorded = new Set<string>();
  fixedIn.value = String(session.config.fixedTarget);

  function render() {
    const c = session.config;
    modeBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === c.mode)));
    fixedRow.hidden = c.mode !== 'fixed';
    targetEl.textContent = m(session.target);
    if (c.mode === 'ladder') {
      noteEl.textContent = session.ladder.justCompleted
        ? `사다리 완료! ${m(c.ladder.start)}부터 다시 시작해요.`
        : `사다리 ${m(session.ladder.rung)} · 성공 ${session.ladder.successes}/${c.ladder.successesToAdvance} (3번 성공하면 ${m(c.ladder.step)} 늘어나요, 최대 ${m(c.ladder.max)})`;
    } else if (c.mode === 'random') {
      noteEl.textContent = `${m(c.random.min)}~${m(c.random.max)} 중 무작위 · 많이 틀린 거리가 더 자주 나와요`;
    } else noteEl.textContent = '같은 거리를 반복해요';
    renderSummary();
  }

  function renderSummary() {
    const s = summarize(session.attempts);
    if (!s.count) { sumEl.replaceChildren(); return; }
    const trend = Math.abs(s.meanError) < 0.005 ? '평균 오차 거의 0' : `평균 ${cm(s.meanError)} ${s.meanError < 0 ? '짧음' : '김'}`;
    const rows = session.attempts.slice(-8).reverse().map((a) =>
      `<tr class="${a.outcome}"><td>${m(a.target)}</td><td>${a.actual.toFixed(2)} m</td><td>${a.error >= 0 ? '+' : '−'}${cm(a.error)}</td><td>${label(a)}</td></tr>`).join('');
    sumEl.innerHTML = `
      <p><b>지금 연습:</b> ${s.count}개 · 성공 ${s.successes} (${Math.round((100 * s.successes) / s.count)}%) · ${trend}</p>
      <div class="table-wrap"><table><thead><tr><th>목표</th><th>결과</th><th>오차</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
      <p class="hint">기록은 아직 저장되지 않아요. 새로고침하면 사라져요 (4-3에서 저장 기능을 넣어요).</p>`;
  }

  function label(a: Attempt) {
    return a.outcome === 'success' ? '성공' : a.outcome === 'short' ? '짧음' : '김';
  }

  function setMode(mode: Mode) {
    const c = { ...session.config, mode };
    saveConfig(c);
    // keep this practice's attempts; restart only the target sequence
    const attempts = session.attempts;
    session = newSession(c);
    session.attempts = attempts;
    lastEl.replaceChildren();
    render();
  }

  modeBtns.forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode as Mode)));
  fixedIn.addEventListener('input', () => {
    const v = Number(fixedIn.value);
    if (!(v >= 0.5 && v <= 20)) return;
    session.config = { ...session.config, fixedTarget: v };
    saveConfig(session.config);
    if (session.config.mode === 'fixed') session.target = v;
    render();
  });
  newBtn.addEventListener('click', () => {
    session = newSession(session.config);
    recorded.clear();
    lastEl.replaceChildren();
    render();
  });

  render();

  return {
    onAnalysis(putts, video) {
      if (recorded.has(video)) {
        lastEl.className = 'last warn';
        lastEl.textContent = '이 영상은 이미 기록했어요. 새로 찍은 영상을 골라 주세요.';
        return;
      }
      if (!putts.length) {
        lastEl.className = 'last warn';
        lastEl.textContent = '퍼트를 찾지 못했어요. 같은 목표로 다시 찍어 주세요.';
        return;
      }
      recorded.add(video);
      const dist = puttGreenDistance(putts[0], getGreen());
      const a = record(session, dist, Math.random, video);
      const head = `목표 ${m(a.target)} → <b>${dist.toFixed(2)} m</b>`;
      const verdict = a.outcome === 'success'
        ? `성공 (${a.error >= 0 ? '+' : '−'}${cm(a.error)}, ${pct(a.errorFrac)})`
        : `${cm(a.error)} ${a.outcome === 'short' ? '짧음' : '김'} (${pct(a.errorFrac)})`;
      lastEl.className = `last ${a.outcome === 'success' ? 'ok' : a.outcome === 'short' ? 'warn' : 'err'}`;
      lastEl.innerHTML = `${head}<br>${verdict}` +
        (putts.length > 1 ? `<br><small>퍼트가 ${putts.length}개 보여요. 첫 번째만 판정했어요.</small>` : '');
      render();
    },
  };
}
