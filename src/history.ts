// Step 4-3 page section: saved putts — totals, per-day trend chart, per-distance table, CSV.
import { allPutts, clearPutts, memoryOnly } from './store';
import { byDay, byTarget, groupStats, localDate, toCsv, type DayRow, type PuttRecord } from './stats';
import { t } from './i18n';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const pct = (f: number) => `${Math.round(f * 100)}%`;
const signedPct = (f: number) => `${f >= 0 ? '+' : '−'}${Math.abs(f * 100).toFixed(0)}%`;

export interface History { refresh(): Promise<void> }

export function setupHistory(): History {
  const empty = $('hist-empty');
  const body = $('hist-body');
  const tiles = $('hist-tiles');
  const chart = $('hist-chart');
  const days = $('hist-days');
  const targets = $('hist-targets');
  let records: PuttRecord[] = [];

  $('hist-csv').addEventListener('click', () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + toCsv(records)], { type: 'text/csv' }));
    a.download = `putting_${localDate(Date.now())}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  $('hist-clear').addEventListener('click', async () => {
    if (!confirm(t('hist.clearConfirm', { n: records.length }))) return;
    await clearPutts();
    try { localStorage.removeItem('putting.session'); } catch { /* ignore */ }
    location.reload();
  });

  async function refresh() {
    records = await allPutts();
    empty.hidden = records.length > 0;
    body.hidden = records.length === 0;
    empty.textContent = memoryOnly() ? t('practice.memoryOnly') : t('hist.empty');
    if (!records.length) return;

    const all = groupStats(records);
    const today = groupStats(records.filter((r) => localDate(r.at) === localDate(Date.now())));
    const tendency = t(Math.abs(all.meanErrorFrac) < 0.02 ? 'hist.tendZero' : all.meanErrorFrac < 0 ? 'hist.tendShort' : 'hist.tendLong');
    tiles.innerHTML = [
      tile(t('hist.tileTotal'), t('hist.count', { n: all.count }), t('hist.today', { x: t('hist.count', { n: today.count }) })),
      tile(t('hist.tileSuccess'), pct(all.successRate), today.count ? t('hist.today', { x: pct(today.successRate) }) : t('hist.noToday')),
      tile(t('hist.tileError'), signedPct(all.meanErrorFrac), tendency),
      tile(t('hist.tileConsistency'), `±${(all.sdErrorFrac * 100).toFixed(0)}%`, t('hist.smallerSteadier')),
    ].join('');

    const d = byDay(records).slice(-14);
    chart.replaceChildren(dayChart(d));
    days.innerHTML = table([t('hist.colDate'), t('hist.colPutts'), t('hist.colSuccess'), t('hist.colError'), t('hist.colConsistency')],
      d.slice().reverse().map((r) => [r.date.slice(5).replace('-', '/'), `${r.count}`, pct(r.successRate), signedPct(r.meanErrorFrac), `±${(r.sdErrorFrac * 100).toFixed(0)}%`]));
    targets.innerHTML = table([t('hist.colTarget'), t('hist.colPutts'), t('hist.colMean'), t('hist.colSpread'), t('hist.colSuccess'), t('hist.colTend')],
      byTarget(records).map((r) => [`${r.target.toFixed(1)} m`, `${r.count}`, `${r.meanActual.toFixed(2)} m`,
        r.count > 1 ? `±${Math.round(r.sdActual * 100)} cm` : '–', pct(r.successRate),
        Math.abs(r.meanErrorFrac) < 0.02 ? '–' : t(r.meanErrorFrac < 0 ? 'outcome.short' : 'outcome.long')]));
  }

  void refresh();
  return { refresh };
}

function tile(label: string, value: string, sub: string) {
  return `<div class="tile"><span>${label}</span><b>${value}</b><small>${sub}</small></div>`;
}

function table(head: string[], rows: string[][]) {
  return `<div class="table-wrap"><table><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead>` +
    `<tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}

/** Daily success-rate columns (single series, so no legend; the heading names it). */
function dayChart(rows: DayRow[]): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'chart';
  const W = 340, H = 170, L = 44, R = 8, T = 18, B = 26;
  const pw = W - L - R, ph = H - T - B;
  const band = pw / Math.max(rows.length, 1);
  const bw = Math.min(24, band * 0.6);
  const y = (f: number) => T + ph * (1 - f);
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', t('hist.chartAria', { n: rows.length }));
  let html = '';
  for (const g of [0, 0.5, 1]) {
    html += `<line x1="${L}" x2="${W - R}" y1="${y(g)}" y2="${y(g)}" class="grid"/>` +
      `<text x="${L - 6}" y="${y(g) + 4}" class="axis" text-anchor="end">${g * 100}%</text>`;
  }
  rows.forEach((r, i) => {
    const cx = L + band * (i + 0.5), top = y(r.successRate), h = Math.max(0, y(0) - top);
    // rounded data end (4px), square at the baseline
    const rad = Math.min(4, h / 2, bw / 2);
    html += h > 0
      ? `<path class="col" d="M${cx - bw / 2},${y(0)} V${top + rad} Q${cx - bw / 2},${top} ${cx - bw / 2 + rad},${top} H${cx + bw / 2 - rad} Q${cx + bw / 2},${top} ${cx + bw / 2},${top + rad} V${y(0)} Z"/>`
      : `<line class="zero" x1="${cx - bw / 2}" x2="${cx + bw / 2}" y1="${y(0) - 1}" y2="${y(0) - 1}"/>`;
    // date under every column only when there is room; always the first and last
    if (rows.length <= 7 || i === 0 || i === rows.length - 1) {
      html += `<text x="${cx}" y="${H - 8}" class="axis" text-anchor="middle">${r.date.slice(5).replace('-', '/')}</text>`;
    }
    // hit target wider and taller than the mark
    html += `<rect class="hit" data-i="${i}" x="${cx - band / 2}" y="${T}" width="${band}" height="${ph + 4}"/>`;
  });
  // label only the latest day
  const last = rows[rows.length - 1];
  if (last) html += `<text x="${L + band * (rows.length - 0.5)}" y="${y(last.successRate) - 6}" class="value" text-anchor="middle">${Math.round(last.successRate * 100)}%</text>`;
  svg.innerHTML = html;

  const tip = document.createElement('div');
  tip.className = 'tip';
  tip.hidden = true;
  const show = (i: number, ev: PointerEvent) => {
    const r = rows[i];
    tip.innerHTML = `<b>${r.date}</b><br>${t('hist.tip', { n: r.count, s: r.successes, p: Math.round(r.successRate * 100), e: signedPct(r.meanErrorFrac) })}`;
    tip.hidden = false;
    const box = wrap.getBoundingClientRect();
    const x = Math.min(Math.max(ev.clientX - box.left, 70), box.width - 70);
    tip.style.left = `${x}px`;
    svg.querySelectorAll('.col').forEach((c, k) => c.classList.toggle('dim', k !== i));
  };
  svg.addEventListener('pointermove', (ev) => {
    const t = ev.target as Element;
    if (t.classList.contains('hit')) show(Number(t.getAttribute('data-i')), ev);
  });
  svg.addEventListener('pointerdown', (ev) => {
    const t = ev.target as Element;
    if (t.classList.contains('hit')) show(Number(t.getAttribute('data-i')), ev);
  });
  svg.addEventListener('pointerleave', () => { tip.hidden = true; svg.querySelectorAll('.col').forEach((c) => c.classList.remove('dim')); });
  wrap.append(svg, tip);
  return wrap;
}
