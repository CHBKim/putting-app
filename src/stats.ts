// Step 4-3: statistics over saved putts. Pure code, tested.
import type { Attempt } from './training';

/** One saved putt: the training attempt plus what was measured. */
export interface PuttRecord extends Attempt {
  id?: number;
  sessionId: string;
  launchSpeed: number;
  rollSpeed: number;
  rollMeasured: boolean;
  /** green speed used for the distance */
  stimpM: number;
  stimpValue: number;
  stimpUnit: 'ft' | 'm';
  diameterPx: number;
}

export interface GroupStats {
  count: number;
  successes: number;
  successRate: number;
  /** mean actual distance (m) */
  meanActual: number;
  /** standard deviation of the actual distance (m) — consistency at one target */
  sdActual: number;
  /** mean signed error ÷ target: negative = short */
  meanErrorFrac: number;
  /** standard deviation of error ÷ target — consistency across targets */
  sdErrorFrac: number;
  meanAbsErrorFrac: number;
  short: number;
  long: number;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const sd = (xs: number[]) => {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
};

export function groupStats(rs: Attempt[]): GroupStats {
  const successes = rs.filter((r) => r.outcome === 'success').length;
  return {
    count: rs.length,
    successes,
    successRate: rs.length ? successes / rs.length : 0,
    meanActual: mean(rs.map((r) => r.actual)),
    sdActual: sd(rs.map((r) => r.actual)),
    meanErrorFrac: mean(rs.map((r) => r.errorFrac)),
    sdErrorFrac: sd(rs.map((r) => r.errorFrac)),
    meanAbsErrorFrac: mean(rs.map((r) => Math.abs(r.errorFrac))),
    short: rs.filter((r) => r.outcome === 'short').length,
    long: rs.filter((r) => r.outcome === 'long').length,
  };
}

export interface TargetRow extends GroupStats { target: number }

/** Statistics per target distance, nearest first. */
export function byTarget(rs: Attempt[]): TargetRow[] {
  const groups = new Map<number, Attempt[]>();
  for (const r of rs) {
    const k = Math.round(r.target * 100) / 100;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  return [...groups.entries()].sort((a, b) => a[0] - b[0]).map(([target, g]) => ({ target, ...groupStats(g) }));
}

/** Local calendar date, YYYY-MM-DD. */
export function localDate(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export interface DayRow extends GroupStats { date: string }

/** Statistics per local day, oldest first. */
export function byDay(rs: Attempt[]): DayRow[] {
  const groups = new Map<string, Attempt[]>();
  for (const r of rs) {
    const k = localDate(r.at);
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  return [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([date, g]) => ({ date, ...groupStats(g) }));
}

const MODE_NAME = { fixed: '목표 거리', random: '랜덤', ladder: '사다리' } as const;

export function toCsv(rs: PuttRecord[]): string {
  const head = 'date_time,session,mode,target_m,green_distance_m,error_m,error_pct,result,launch_speed_mps,roll_speed_mps,roll_measured,stimp,stimp_unit,video';
  const q = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const rows = rs.map((r) => {
    const d = new Date(r.at);
    const dt = `${localDate(r.at)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
    return [dt, r.sessionId, MODE_NAME[r.mode], r.target.toFixed(2), r.actual.toFixed(3), r.error.toFixed(3),
      (r.errorFrac * 100).toFixed(1), r.outcome, r.launchSpeed.toFixed(3), r.rollSpeed.toFixed(3), r.rollMeasured ? 1 : 0,
      r.stimpValue, r.stimpUnit, q((r.video ?? '').split('|')[0])].join(',');
  });
  return [head, ...rows].join('\n') + '\n';
}
