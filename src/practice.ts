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
}

export function setupPractice(getGreen: () => GreenSettings, onChanged: () => void): Practice {
  const modeBtns = [...document.querySelectorAll<HTMLButtonElement>('.mode')];
  const targetEl = $('target');
  const noteEl = $('target-note');
  const minus = $<HTMLButtonElement>('target-minus');
  const plus = $<HTMLButtonElement>('target-plus');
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
    modeBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === c.mode)));
    minus.hidden = plus.hidden = c.mode !== 'fixed';
    targetEl.innerHTML = `${session.target.toFixed(1)}<small>m</small>`;
    noteEl.textContent = c.mode === 'ladder'
      ? (session.ladder.justCompleted
        ? t('practice.ladderDone', { start: fmtM(c.ladder.start) })
        : t('practice.noteLadder', { rung: fmtM(session.ladder.rung), n: session.ladder.successes, k: c.ladder.successesToAdvance, step: fmtM(c.ladder.step), max: fmtM(c.ladder.max) }))
      : t('practice.noteFixed');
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

  function setMode(mode: Mode) {
    if (mode === session.config.mode) return;
    const c = { ...session.config, mode };
    saveConfig(c);
    const attempts = session.attempts; // keep this practice's putts; restart the target sequence
    session = newSession(c);
    session.attempts = attempts;
    saveSession();
    render();
  }

  function stepTarget(d: number) {
    const v = Math.min(20, Math.max(0.5, Math.round((session.config.fixedTarget + d) * 2) / 2));
    session.config = { ...session.config, fixedTarget: v };
    session.target = v;
    saveConfig(session.config);
    saveSession();
    render();
  }

  modeBtns.forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode as Mode)));
  minus.addEventListener('click', () => stepTarget(-0.5));
  plus.addEventListener('click', () => stepTarget(0.5));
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
