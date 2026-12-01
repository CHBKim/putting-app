// Step 4-2 page section: practice modes, current target, result of the last putt.
import type { GreenSettings } from './green';
import { puttGreenDistance, rollingSpeed, stimpMeters } from './green';
import type { PuttRecord } from './stats';
import { addPutt, allPutts, memoryOnly } from './store';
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
        ? t('practice.ladderDone', { start: m(c.ladder.start) })
        : t('practice.noteLadder', { rung: m(session.ladder.rung), n: session.ladder.successes, k: c.ladder.successesToAdvance, step: m(c.ladder.step), max: m(c.ladder.max) });
    } else if (c.mode === 'random') {
      noteEl.textContent = t('practice.noteRandom', { min: m(c.random.min), max: m(c.random.max) });
    } else noteEl.textContent = t('practice.noteFixed');
    renderSummary();
  }

  function renderSummary() {
    const s = summarize(session.attempts);
    if (!s.count) { sumEl.replaceChildren(); return; }
    const trend = Math.abs(s.meanError) < 0.005 ? t('practice.trendZero')
      : t(s.meanError < 0 ? 'practice.trendShort' : 'practice.trendLong', { x: cm(s.meanError) });
    const rows = session.attempts.slice(-8).reverse().map((a) =>
      `<tr class="${a.outcome}"><td>${m(a.target)}</td><td>${a.actual.toFixed(2)} m</td><td>${a.error >= 0 ? '+' : '−'}${cm(a.error)}</td><td>${label(a)}</td></tr>`).join('');
    sumEl.innerHTML = `
      <p>${t('practice.summary', { n: s.count, s: s.successes, p: Math.round((100 * s.successes) / s.count), trend })}</p>
      <div class="table-wrap"><table><thead><tr><th>${t('practice.colTarget')}</th><th>${t('practice.colResult')}</th><th>${t('practice.colError')}</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
      ${memoryOnly() ? `<p class="hint">${t('practice.memoryOnly')}</p>` : ''}`;
  }

  function label(a: Attempt) {
    return t(`outcome.${a.outcome}` as const);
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
        lastEl.textContent = t('practice.already');
        return;
      }
      if (!putts.length) {
        lastEl.className = 'last warn';
        lastEl.textContent = t('practice.noPutt');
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
      const head = t('practice.head', { t: m(a.target), d: `${dist.toFixed(2)} m` });
      const verdict = a.outcome === 'success'
        ? t('practice.success', { e: `${a.error >= 0 ? '+' : '−'}${cm(a.error)}`, p: pct(a.errorFrac) })
        : t('practice.miss', { e: cm(a.error), dir: t(`outcome.${a.outcome}` as const), p: pct(a.errorFrac) });
      lastEl.className = `last ${a.outcome === 'success' ? 'ok' : a.outcome === 'short' ? 'warn' : 'err'}`;
      lastEl.innerHTML = `${head}<br>${verdict}` +
        (putts.length > 1 ? `<br><small>${t('practice.multi', { n: putts.length })}</small>` : '');
      render();
    },
  };
}
