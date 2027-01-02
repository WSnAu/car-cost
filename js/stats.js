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

// 12 个月支出柱状图（含月均参考线、柱顶选中值、收入标记、键盘与点击切换）
export function monthChartSVG(months, activeIdx = -1) {
  const max = Math.max(...months.map(m => m.expense), 0);
  const nice = niceMax(max);
  const activeMonths = months.filter(m => m.expense > 0);
  const avgVal = activeMonths.length >= 2
    ? activeMonths.reduce((a, m) => a + m.expense, 0) / activeMonths.length
    : 0;
  const labelWidth = s => [...s].reduce((w, ch) => w + (ch.charCodeAt(0) > 127 ? 11.5 : 7), 0);
  const maxLabelW = Math.max(labelWidth(short(nice)), labelWidth(short(nice / 2)), labelWidth('0'));
  const left = Math.max(38, Math.ceil(maxLabelW) + 10);
  const W = 344, H = 190, right = 8, bottom = 26, top = 22;
  const plotW = W - left - right;
  const plotH = H - bottom - top;
  const step = plotW / 12;
  const bw = Math.min(18, step * 0.56);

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
      const bh = Math.max(h, 4);
      const barY = top + plotH - bh;
      s += `<rect class="${cls}" data-month="${i}" x="${x.toFixed(1)}" y="${barY.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="4.5"/>`;
      const valX = Math.max(left + 16, Math.min(W - right - 16, cx));
      const valY = Math.max(12, barY - 6);
      s += `<text class="bar-val${isActive ? ' active' : ''}" data-month="${i}" x="${valX.toFixed(1)}" y="${valY.toFixed(1)}" text-anchor="middle">¥${shortVal(m.expense)}</text>`;
    } else {
      s += `<rect class="bar empty-bar" data-month="${i}" x="${x.toFixed(1)}" y="${(top + plotH - 2.5).toFixed(1)}" width="${bw.toFixed(1)}" height="2.5" rx="1.25"/>`;
    }
    s += `<text class="month-lbl${isActive ? ' active' : ''}" data-month="${i}" x="${cx.toFixed(1)}" y="${H - 10}" text-anchor="middle">${i + 1}</text>`;
    if (m.income > 0) {
      s += `<circle class="inc-dot" cx="${cx.toFixed(1)}" cy="${H - 3.5}" r="2"/>`;
    }
    const amtText = (Math.round(m.expense * 100) / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const incNote = m.income > 0 ? `，收入 ¥${(Math.round(m.income * 100) / 100).toFixed(2)}` : '';
    s += `<rect class="bar-hit" data-month="${i}" tabindex="0" role="button" aria-pressed="${isActive}" aria-label="${i + 1}月支出 ¥${amtText}${incNote}" x="${(left + i * step).toFixed(1)}" y="${top}" width="${step.toFixed(1)}" height="${plotH + bottom}" fill="transparent"/>`;
  });

  if (avgVal > 0 && nice > 0) {
    const avgY = top + plotH - plotH * avgVal / nice;
    const lblY = avgY < top + 16 ? avgY + 12 : avgY - 4;
    s += `<line class="avg-line" x1="${left}" x2="${W - right}" y1="${avgY.toFixed(1)}" y2="${avgY.toFixed(1)}"/>`;
    s += `<text class="avg-lbl" x="${W - right}" y="${lblY.toFixed(1)}" text-anchor="end">均 ¥${shortVal(avgVal)}</text>`;
  }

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
  svgEl.querySelectorAll('.bar-val').forEach(el => {
    el.classList.toggle('active', Number(el.dataset.month) === activeIdx);
  });
  svgEl.querySelectorAll('.month-lbl').forEach(el => {
    el.classList.toggle('active', Number(el.dataset.month) === activeIdx);
  });
  svgEl.querySelectorAll('.bar-hit').forEach(el => {
    el.setAttribute('aria-pressed', String(Number(el.dataset.month) === activeIdx));
  });
}

// 加满区间油耗趋势折线图（至少 2 段时渲染，标注均值线与最省/最高区间）
export function fuelTrendSVG(segments, avgL100) {
  if (!segments || segments.length < 2) return '';
  const vals = segments.map(x => x.l100);
  const rawMin = Math.min(...vals);
  const rawMax = Math.max(...vals);
  const span = Math.max(rawMax - rawMin, 0.8);
  const pad = span * 0.24;
  const yMin = Math.max(0, rawMin - pad);
  const yMax = rawMax + pad;
  const yRange = yMax - yMin || 1;

  const W = 344, H = 122, left = 36, right = 14, top = 16, bottom = 22;
  const plotW = W - left - right;
  const plotH = H - top - bottom;

  const minIdx = vals.indexOf(rawMin);
  const maxIdx = vals.lastIndexOf(rawMax);
  const pts = segments.map((seg, i) => {
    const x = left + (segments.length === 1 ? plotW / 2 : (plotW * i) / (segments.length - 1));
    const y = top + plotH - ((seg.l100 - yMin) / yRange) * plotH;
    return { x, y, seg, i };
  });

  const linePts = pts.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const areaPath = `M ${pts[0].x.toFixed(1)} ${(top + plotH).toFixed(1)} `
    + pts.map(p => `L ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ')
    + ` L ${pts[pts.length - 1].x.toFixed(1)} ${(top + plotH).toFixed(1)} Z`;

  const avgY = top + plotH - ((avgL100 - yMin) / yRange) * plotH;

  let s = `<svg class="trend-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="百公里油耗趋势图，均值 ${avgL100.toFixed(2)}，最低 ${rawMin.toFixed(2)}，最高 ${rawMax.toFixed(2)}">`;
  s += `<defs><linearGradient id="fuelAreaGrad" x1="0" y1="0" x2="0" y2="1">`
    + `<stop offset="0%" stop-color="var(--cat-fuel)" stop-opacity="0.22"/>`
    + `<stop offset="100%" stop-color="var(--cat-fuel)" stop-opacity="0.01"/>`
    + `</linearGradient></defs>`;

  // 上下边界参考线与刻度
  s += `<line class="grid" x1="${left}" x2="${W - right}" y1="${top}" y2="${top}"/>`;
  s += `<line class="grid base" x1="${left}" x2="${W - right}" y1="${(top + plotH).toFixed(1)}" y2="${(top + plotH).toFixed(1)}"/>`;
  s += `<text class="axis" x="${left - 6}" y="${(top + 3.5).toFixed(1)}" text-anchor="end">${yMax.toFixed(1)}</text>`;
  s += `<text class="axis" x="${left - 6}" y="${(top + plotH + 3.5).toFixed(1)}" text-anchor="end">${yMin.toFixed(1)}</text>`;

  // 面积与折线
  s += `<path class="trend-area" d="${areaPath}"/>`;
  if (Number.isFinite(avgY)) {
    const clampedAvgY = Math.max(top + 2, Math.min(top + plotH - 2, avgY));
    s += `<line class="avg-line" x1="${left}" x2="${W - right}" y1="${clampedAvgY.toFixed(1)}" y2="${clampedAvgY.toFixed(1)}"/>`;
    const avgLblY = clampedAvgY < top + 14 ? clampedAvgY + 11 : clampedAvgY - 4;
    s += `<text class="avg-lbl" x="${W - right}" y="${avgLblY.toFixed(1)}" text-anchor="end">均 ${avgL100.toFixed(2)}</text>`;
  }
  s += `<polyline class="trend-line" fill="none" points="${linePts}"/>`;

  // 节点标记（突出最省与最高点）
  pts.forEach(p => {
    const isBest = p.i === minIdx && rawMin < rawMax;
    const isHigh = p.i === maxIdx && rawMin < rawMax;
    const dotCls = isBest ? 'trend-dot best' : isHigh ? 'trend-dot high' : 'trend-dot';
    const r = (isBest || isHigh) ? 4 : (segments.length > 14 ? 2.4 : 3.1);
    s += `<circle class="${dotCls}" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${r}"/>`;
  });

  // 首尾与中段日期标注
  const first = pts[0];
  const last = pts[pts.length - 1];
  s += `<text class="axis" x="${first.x.toFixed(1)}" y="${H - 5}" text-anchor="start">${first.seg.date.slice(5)}</text>`;
  if (pts.length >= 5) {
    const mid = pts[Math.floor((pts.length - 1) / 2)];
    s += `<text class="axis" x="${mid.x.toFixed(1)}" y="${H - 5}" text-anchor="middle">${mid.seg.date.slice(5)}</text>`;
  }
  s += `<text class="axis" x="${last.x.toFixed(1)}" y="${H - 5}" text-anchor="end">${last.seg.date.slice(5)}</text>`;

  return s + '</svg>';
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
const shortVal = v => {
  if (v >= 10000) return (v / 10000).toFixed(1).replace(/\.0$/, '') + '万';
  return Math.round(v).toLocaleString('zh-CN');
};
