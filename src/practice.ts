// Step 4-2 page section: practice modes, current target, result of the last putt.
import type { GreenSettings } from './green';
import { puttGreenDistance, rollingSpeed, stimpMeters } from './green';
import type { PuttRecord } from './stats';
import { addPutt, allPutts, memoryOnly } from './store';
import type { Putt } from './track';
import {
  DEFAULT_TRAINING, newSession, record, summarize, type Attempt, type Mode, type Session, type TrainingConfig,
} from './training';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const KEY = 'putting.training';
const SESSION_KEY = 'putting.session';
/** a practice continues after a reload if the last putt was this recent */
const SESSION_GAP_MS = 3 * 60 * 60 * 1000;

interface SavedSession { id: string; target: number; ladder: Session['ladder']; lastAt: number }

function loadSaved(): SavedSession | null {
  try {
    const o = JSON.parse(localStorage.getItem(SESSION_KEY) ?? 'null');
    return o && typeof o.id === 'string' && Date.now() - o.lastAt < SESSION_GAP_MS ? o : null;
  } catch { return null; }
}

const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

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

export function setupPractice(getGreen: () => GreenSettings, onRecorded: () => void): Practice {
  const modeBtns = [...document.querySelectorAll<HTMLButtonElement>('.mode')];
  const fixedRow = $('fixed-row');
  const fixedIn = $<HTMLInputElement>('fixed-target');
  const targetEl = $('target');
  const noteEl = $('target-note');
  const lastEl = $('last-result');
  const sumEl = $('session-summary');
  const newBtn = $<HTMLButtonElement>('new-session');

  let session: Session = newSession(loadConfig());
  let sessionId = newId();
  // videos already counted in this practice (picking one again must not count twice)
  const recorded = new Set<string>();
  fixedIn.value = String(session.config.fixedTarget);

  function saveSession() {
    try {
      const v: SavedSession = { id: sessionId, target: session.target, ladder: session.ladder, lastAt: Date.now() };
      localStorage.setItem(SESSION_KEY, JSON.stringify(v));
    } catch { /* private mode */ }
  }

  // continue the last practice after a reload (same target, ladder step, putts)
  const saved = loadSaved();
  if (saved) {
    sessionId = saved.id;
    session.target = saved.target;
    session.ladder = saved.ladder;
    void allPutts().then((rs) => {
      const mine = rs.filter((r) => r.sessionId === saved.id);
      session.attempts = mine;
      mine.forEach((r) => r.video && recorded.add(r.video));
      render();
    });
  }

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
      ${memoryOnly() ? '<p class="hint">이 브라우저는 저장을 막고 있어서, 기록이 이번에만 남아요.</p>' : ''}`;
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
    saveSession();
    render();
  }

  modeBtns.forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode as Mode)));
  fixedIn.addEventListener('input', () => {
    const v = Number(fixedIn.value);
    if (!(v >= 0.5 && v <= 20)) return;
    session.config = { ...session.config, fixedTarget: v };
    saveConfig(session.config);
    if (session.config.mode === 'fixed') session.target = v;
    saveSession();
    render();
  });
  newBtn.addEventListener('click', () => {
    session = newSession(session.config);
    sessionId = newId();
    recorded.clear();
    lastEl.replaceChildren();
    saveSession();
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
      const green = getGreen();
      const p = putts[0];
      const dist = puttGreenDistance(p, green);
      const a = record(session, dist, Math.random, video);
      const roll = rollingSpeed(p);
      const rec: PuttRecord = {
        ...a, sessionId, launchSpeed: p.launchSpeed, rollSpeed: roll.speed, rollMeasured: roll.measured,
        stimpM: stimpMeters(green), stimpValue: green.stimp, stimpUnit: green.unit, diameterPx: p.diameterPx,
      };
      session.attempts[session.attempts.length - 1] = rec;
      saveSession();
      void addPutt(rec).then(onRecorded);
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
