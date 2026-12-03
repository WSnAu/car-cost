import { isIncome } from './types.js';

export function summarize(records, year) {
  const months = Array.from({ length: 12 }, () => ({ expense: 0, income: 0 }));
  const byType = {};
  let expense = 0, income = 0;
  for (const r of records) {
    if (!r.date.startsWith(year)) continue;
    const m = months[Number(r.date.slice(5, 7)) - 1];
    if (isIncome(r)) { income += r.amount; m.income += r.amount; }
    else {
      expense += r.amount; m.expense += r.amount;
      byType[r.type] = (byType[r.type] || 0) + r.amount;
    }
  }
  return { expense, income, months, byType };
}

// 12 个月支出柱状图（可点击切换高亮月份）
export function monthChartSVG(months, activeIdx = -1) {
  const W = 340, H = 172, left = 36, right = 6, bottom = 22, top = 14;
  const max = Math.max(...months.map(m => m.expense), 0);
  const nice = niceMax(max);
  const plotW = W - left - right;
  const plotH = H - bottom - top;
  const step = plotW / 12;
  const bw = step * 0.54;

  let s = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="每月支出柱状图">`;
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
      s += `<rect class="${cls}" x="${x.toFixed(1)}" y="${(top + plotH - bh).toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="3.5"/>`;
    } else {
      s += `<rect class="bar empty-bar" x="${x.toFixed(1)}" y="${(top + plotH - 2).toFixed(1)}" width="${bw.toFixed(1)}" height="2" rx="1"/>`;
    }
    s += `<text class="month-lbl${isActive ? ' active' : ''}" x="${cx.toFixed(1)}" y="${H - 6}" text-anchor="middle">${i + 1}</text>`;
    // 可点击热区
    s += `<rect class="bar-hit" data-month="${i}" x="${(left + i * step).toFixed(1)}" y="${top}" width="${step.toFixed(1)}" height="${plotH + bottom}" fill="transparent"/>`;
  });

  return s + '</svg>';
}

function niceMax(v) {
  if (v <= 0) return 0;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const k of [1, 2, 2.5, 5, 10]) if (k * p >= v) return k * p;
  return 10 * p;
}
const short = v => v >= 10000 ? (v / 10000).toFixed(v % 10000 ? 1 : 0) + '万' : String(Math.round(v));
