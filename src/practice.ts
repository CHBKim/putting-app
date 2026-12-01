// Practice: target-distance and ladder modes, the current target, reset.
// Results are shown by the right-hand panel (main.ts); this keeps the session.
import type { GreenSettings } from './green';
import { puttGreenDistance, rollingSpeed, stimpMeters } from './green';
import type { PuttRecord } from './stats';
import { addPutt, allPutts, deleteSession, memoryOnly } from './store';
import { t } from './i18n';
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
    const mode: Mode = o.mode === 'ladder' ? 'ladder' : 'fixed'; // random mode was removed from the app
    const fixed = Number(o.fixedTarget);
    return { ...DEFAULT_TRAINING, mode, fixedTarget: fixed > 0.2 && fixed < 30 ? fixed : DEFAULT_TRAINING.fixedTarget };
  } catch { return { ...DEFAULT_TRAINING }; }
}

function saveConfig(c: TrainingConfig) {
  try { localStorage.setItem(KEY, JSON.stringify({ mode: c.mode, fixedTarget: c.fixedTarget })); } catch { /* private mode */ }
}

export const fmtM = (x: number) => `${x.toFixed(x < 10 ? 1 : 0)} m`;
export const fmtPct = (f: number) => `${f >= 0 ? '+' : '−'}${Math.abs(f * 100).toFixed(0)}%`;
export const fmtCm = (x: number) => (Math.abs(x) < 1 ? `${Math.round(Math.abs(x) * 100)} cm` : `${Math.abs(x).toFixed(2)} m`);

export type PracticeOutcome =
  | { kind: 'recorded'; attempt: Attempt; distance: number; multi: number }
  | { kind: 'already'; distance: number }
  | { kind: 'none' };

export interface Practice {
  /** Call after a video is analysed. Records only once per video. */
  onAnalysis(putts: Putt[], video: string): PracticeOutcome;
  /** Start (or continue) practising in a mode; fixed mode takes its target distance. */
  start(mode: Mode, fixedTarget?: number): void;
  mode(): Mode;
  target(): number;
  fixedTarget(): number;
}

export function setupPractice(getGreen: () => GreenSettings, onChanged: () => void): Practice {
  const ladderInfo = $('ladder-info');
  const sumEl = $('session-summary');
  const resetBtn = $<HTMLButtonElement>('reset');

  let session: Session = newSession(loadConfig());
  let sessionId = newId();
  const recorded = new Set<string>(); // videos already counted in this practice

  function saveSession() {
    try {
      const v: SavedSession = { id: sessionId, target: session.target, ladder: session.ladder, lastAt: Date.now() };
      localStorage.setItem(SESSION_KEY, JSON.stringify(v));
    } catch { /* private mode */ }
  }

  const saved = loadSaved();
  if (saved) {
    sessionId = saved.id;
    session.target = session.config.mode === 'fixed' ? session.config.fixedTarget : saved.target;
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
    // the ladder card on the home screen shows where the ladder stands
    const rung = c.mode === 'ladder' ? session.ladder.rung : c.ladder.start;
    const made = c.mode === 'ladder' ? session.ladder.successes : 0;
    ladderInfo.textContent = t('home.ladderInfo', { rung: fmtM(rung), n: made, k: c.ladder.successesToAdvance });
    renderSummary();
  }

  function renderSummary() {
    const s = summarize(session.attempts);
    if (!s.count) { sumEl.replaceChildren(); return; }
    const trend = Math.abs(s.meanError) < 0.005 ? t('practice.trendZero')
      : t(s.meanError < 0 ? 'practice.trendShort' : 'practice.trendLong', { x: fmtCm(s.meanError) });
    const chips = session.attempts.slice(-12).map((a) =>
      `<span class="chip ${a.outcome}" title="${fmtM(a.target)} → ${a.actual.toFixed(2)} m">${a.error >= 0 ? '+' : '−'}${fmtCm(a.error)}</span>`).join('');
    sumEl.innerHTML = `<p>${t('practice.summary', { n: s.count, s: s.successes, p: Math.round((100 * s.successes) / s.count), trend })}</p>
      <div class="chips">${chips}</div>
      ${memoryOnly() ? `<p class="hint">${t('practice.memoryOnly')}</p>` : ''}`;
  }

  function start(mode: Mode, fixedTarget?: number) {
    let c = { ...session.config, mode };
    if (fixedTarget !== undefined) c = { ...c, fixedTarget: Math.min(20, Math.max(0.5, fixedTarget)) };
    saveConfig(c);
    if (mode !== session.config.mode) {
      const attempts = session.attempts; // keep this practice's putts; restart the target sequence
      const ladder = session.ladder;
      session = newSession(c);
      session.attempts = attempts;
      if (mode === 'ladder') session.ladder = ladder.rung ? ladder : session.ladder;
    } else session.config = c;
    session.target = mode === 'fixed' ? c.fixedTarget : session.ladder.rung;
    saveSession();
    render();
  }

  resetBtn.addEventListener('click', async () => {
    if (!confirm(t('practice.resetConfirm'))) return;
    await deleteSession(sessionId).catch(() => undefined);
    session = newSession(session.config);
    sessionId = newId();
    recorded.clear();
    saveSession();
    render();
    onChanged();
  });

  render();

  return {
    start,
    mode: () => session.config.mode,
    target: () => session.target,
    fixedTarget: () => session.config.fixedTarget,
    onAnalysis(putts, video) {
      if (!putts.length) return { kind: 'none' };
      const green = getGreen();
      const p = putts[0];
      const distance = puttGreenDistance(p, green);
      if (recorded.has(video)) return { kind: 'already', distance };
      recorded.add(video);
      const attempt = record(session, distance, Math.random, video);
      const roll = rollingSpeed(p);
      const rec: PuttRecord = {
        ...attempt, sessionId, launchSpeed: p.launchSpeed, rollSpeed: roll.speed, rollMeasured: roll.measured,
        stimpM: stimpMeters(green), stimpValue: green.stimp, stimpUnit: green.unit, diameterPx: p.diameterPx,
      };
      session.attempts[session.attempts.length - 1] = rec;
      saveSession();
      render();
      void addPutt(rec).then(onChanged);
      return { kind: 'recorded', attempt, distance, multi: putts.length };
    },
  };
}
