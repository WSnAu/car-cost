import { isIncome } from './types.js';

export function summarize(records, year) {
  const months = Array.from({ length: 12 }, () => ({
    expense: 0,
    income: 0,
    expenseCount: 0,
    byType: {},
    countByType: {},
  }));
  const byType = {};
  const countByType = {};
  let expense = 0, income = 0, expenseCount = 0;
  for (const r of records) {
    if (!r.date.startsWith(year)) continue;
    const m = months[Number(r.date.slice(5, 7)) - 1];
    if (!m) continue;
    if (isIncome(r)) {
      income += r.amount;
      m.income += r.amount;
    } else {
      expense += r.amount;
      expenseCount += 1;
      byType[r.type] = (byType[r.type] || 0) + r.amount;
      countByType[r.type] = (countByType[r.type] || 0) + 1;
      m.expense += r.amount;
      m.expenseCount += 1;
      m.byType[r.type] = (m.byType[r.type] || 0) + r.amount;
      m.countByType[r.type] = (m.countByType[r.type] || 0) + 1;
    }
  }
  const activeMonths = months.filter(m => m.expense > 0).length;
  return { expense, income, expenseCount, activeMonths, months, byType, countByType };
}

// 计算某年累计行驶里程（可衔接上年最后一条里程；遇到里程回退时断开分段）
export function computeYearDistance(records, year) {
  const ordered = records
    .filter(r => r.odometer > 0)
    .sort((a, b) =>
      a.date.localeCompare(b.date) ||
      (a.odometer || 0) - (b.odometer || 0) ||
      (a.createdAt || 0) - (b.createdAt || 0));
  const inYear = ordered.filter(r => r.date.startsWith(year));
  if (!inYear.length) return 0;

  let prevYearLast = null;
  for (const r of ordered) {
    if (r.date.slice(0, 4) < year) prevYearLast = r;
    else break;
  }
  const seq = (prevYearLast && prevYearLast.odometer <= inYear[0].odometer)
    ? [prevYearLast, ...inYear]
    : inYear;

  let distance = 0;
  for (let i = 1; i < seq.length; i++) {
    const diff = seq[i].odometer - seq[i - 1].odometer;
    if (diff > 0) distance += diff;
  }
  return distance;
}

// 12 个月支出柱状图（可点击和键盘切换高亮月份）
export function monthChartSVG(months, activeIdx = -1) {
  const max = Math.max(...months.map(m => m.expense), 0);
  const nice = niceMax(max);
  const labelWidth = s => [...s].reduce((w, ch) => w + (ch.charCodeAt(0) > 127 ? 12 : 7.5), 0);
  const maxLabelW = Math.max(labelWidth(short(nice)), labelWidth(short(nice / 2)), labelWidth('0'));
  const left = Math.max(38, Math.ceil(maxLabelW) + 10);
  const W = 340, H = 172, right = 6, bottom = 22, top = 14;
  const plotW = W - left - right;
  const plotH = H - bottom - top;
  const step = plotW / 12;
  const bw = step * 0.54;

  let s = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="group" aria-label="每月支出柱状图">`;
  for (let i = 0; i <= 2; i++) {
    const v = nice * i / 2;
    const y = top + plotH - plotH * i / 2;
    const cls = i === 0 ? 'grid base' : 'grid';
    s += `<line class="${cls}" x1="${left}" x2="${W - right}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}"/>`;
    s += `<text class="axis" x="${left - 6}" y="${(y + 3.5).toFixed(1)}" text-anchor="end">${short(v)}</text>`;
  }

  months.forEach((m, i) => {
    const cx = left + i * step + step / 2;
    const x = cx - bw / 2;
    const h = nice ? plotH * m.expense / nice : 0;
    const isActive = i === activeIdx;
    const cls = isActive ? 'bar active' : (activeIdx >= 0 ? 'bar muted' : 'bar');
    if (h > 0) {
      const bh = Math.max(h, 3);
      s += `<rect class="${cls}" data-month="${i}" x="${x.toFixed(1)}" y="${(top + plotH - bh).toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="3.5"/>`;
    } else {
      s += `<rect class="bar empty-bar" data-month="${i}" x="${x.toFixed(1)}" y="${(top + plotH - 2).toFixed(1)}" width="${bw.toFixed(1)}" height="2" rx="1"/>`;
    }
    s += `<text class="month-lbl${isActive ? ' active' : ''}" data-month="${i}" x="${cx.toFixed(1)}" y="${H - 6}" text-anchor="middle">${i + 1}</text>`;
    const amtText = (Math.round(m.expense * 100) / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    s += `<rect class="bar-hit" data-month="${i}" tabindex="0" role="button" aria-pressed="${isActive}" aria-label="${i + 1}月支出 ¥${amtText}" x="${(left + i * step).toFixed(1)}" y="${top}" width="${step.toFixed(1)}" height="${plotH + bottom}" fill="transparent"/>`;
  });

  return s + '</svg>';
}

export function updateMonthChartSelection(svgEl, activeIdx) {
  if (!svgEl) return;
  svgEl.querySelectorAll('.bar').forEach(el => {
    if (el.classList.contains('empty-bar')) return;
    const isActive = Number(el.dataset.month) === activeIdx;
    el.classList.toggle('active', isActive);
    el.classList.toggle('muted', activeIdx >= 0 && !isActive);
  });
  svgEl.querySelectorAll('.month-lbl').forEach(el => {
    el.classList.toggle('active', Number(el.dataset.month) === activeIdx);
  });
  svgEl.querySelectorAll('.bar-hit').forEach(el => {
    el.setAttribute('aria-pressed', String(Number(el.dataset.month) === activeIdx));
  });
}

function niceMax(v) {
  if (v <= 0) return 0;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const k of [1, 2, 2.5, 5, 10]) if (k * p >= v) return k * p;
  return 10 * p;
}
const short = v => {
  if (v >= 10000) return (v / 10000).toFixed(v % 10000 ? 1 : 0) + '万';
  if (v > 0 && v < 10 && !Number.isInteger(v)) return v.toFixed(1);
  return String(Math.round(v));
};
