import * as db from './db.js';
import { TYPES, typeOf, isIncome, iconSVG } from './types.js';
import { computeFuel, computeOverall, averageFuel } from './fuel.js';
import { summarize, monthChartSVG } from './stats.js';
import { saveFile, toJSON, parseJSON, toCSV } from './backup.js';

const $ = sel => document.querySelector(sel);
const form = $('#form');
const F = form.elements;

let records = [];
let fuel = { segments: [], byId: new Map() };
let currentType = 'fuel';
let activeView = 'add';
let filterType = '';
let selectedYear = null;
let selectedMonth = -1;
let lastSummary = null;
let dirty = { list: true, stats: true };
let editing = null;          // 正在编辑的记录
let derived = 'liters';      // 当前由程序自动计算的字段：amount / price / liters

// ---------- 工具 ----------
const money = v => '¥' + (Math.round(v * 100) / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const moneyNum = v => (Math.round(v * 100) / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = v => { const n = parseFloat(String(v).trim().replace(',', '.')); return Number.isFinite(n) ? n : null; };
const round = (v, d = 2) => Math.round(v * 10 ** d) / 10 ** d;
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const today = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
}

// ---------- 页面切换 ----------
const TITLES = { add: '记一笔', list: '明细', stats: '统计', settings: '设置' };
function show(view) {
  activeView = view;
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + view));
  document.querySelectorAll('.tabbar button').forEach(b => b.classList.toggle('active', b.dataset.view === view));
  $('#title').textContent = view === 'add' && editing ? '编辑记录' : TITLES[view];
  if (view === 'list' && dirty.list) { renderList(); dirty.list = false; }
  if (view === 'stats' && dirty.stats) { renderStats(); dirty.stats = false; }
  if (view === 'settings') renderMetaStrip();
  window.scrollTo(0, 0);
}
document.querySelectorAll('.tabbar button').forEach(b => b.addEventListener('click', () => { b.blur(); show(b.dataset.view); }));

// ---------- 移动端键盘收起与视口回正 ----------
const isTextInput = el => el && ((el.tagName === 'INPUT' && el.type !== 'checkbox' && el.type !== 'file') || el.tagName === 'TEXTAREA');

document.addEventListener('pointerdown', e => {
  const active = document.activeElement;
  if (!isTextInput(active)) return;
  if (!e.target.closest('input, textarea, select, label:not(.toggle)')) {
    active.blur();
  }
});

let resetScrollTimer;
document.addEventListener('focusout', () => {
  clearTimeout(resetScrollTimer);
  resetScrollTimer = setTimeout(() => {
    if (isTextInput(document.activeElement)) return;
    const maxY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    if (maxY <= 24) {
      if (window.scrollX !== 0 || window.scrollY !== 0) window.scrollTo(0, 0);
    } else if (window.scrollX !== 0 || window.scrollY > maxY) {
      window.scrollTo(0, Math.min(window.scrollY, maxY));
    }
  }, 120);
});

const isEnterKey = e => e.key === 'Enter' || e.key === 'NumpadEnter' || e.keyCode === 13;
form.addEventListener('keydown', e => {
  if (isEnterKey(e) && isTextInput(e.target)) {
    e.preventDefault();
    e.target.blur();
  }
});
$('#carName').addEventListener('keydown', e => {
  if (isEnterKey(e)) { e.preventDefault(); e.target.blur(); }
});

// ---------- 记账表单 ----------
$('#typeGrid').innerHTML = TYPES.map(t =>
  `<button type="button" data-type="${t.id}" style="--c:${t.color}"><span class="ico-wrap">${iconSVG(t)}</span><span class="lbl">${t.label}</span></button>`
).join('');
$('#typeGrid').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (b) setType(b.dataset.type);
});

function updateDerivedBadges() {
  const isFuel = currentType === 'fuel';
  ['amount', 'price', 'liters'].forEach(k => {
    const el = $('#badge-' + k);
    if (el) el.hidden = !(isFuel && derived === k);
  });
}

function setType(type) {
  currentType = type;
  const t = typeOf(type);
  document.querySelectorAll('#typeGrid button').forEach(b => b.classList.toggle('active', b.dataset.type === type));
  const isFuel = type === 'fuel';
  $('#fuelFields').hidden = !isFuel;
  $('#fullRow').hidden = !isFuel;
  $('#fuelTip').hidden = !isFuel;
  F.odometer.placeholder = isFuel ? '必填' : '选填';
  $('#amountLabel').textContent = t.income ? '收入金额 (元)' : '支出金额 (元)';
  $('#amountBox').classList.toggle('is-income', !!t.income);
  updateDerivedBadges();
  updateOdoHint();
}

function updateOdoHint() {
  const last = records.filter(r => r.odometer > 0 && (!editing || r.id !== editing.id))
    .sort((a, b) => b.odometer - a.odometer)[0];
  const hint = $('#odoHint');
  if (last) {
    hint.textContent = `上次 ${last.odometer}`;
    hint.hidden = false;
  } else {
    hint.hidden = true;
  }
}

// 金额 = 单价 × 升数：任意改一个输入字段，就重算当前派生字段
const FUEL_KEYS = ['amount', 'price', 'liters'];

function recalcFuel() {
  const v = { amount: num(F.amount.value), price: num(F.price.value), liters: num(F.liters.value) };
  const [x, y] = FUEL_KEYS.filter(k => k !== derived);
  if (!(v[x] > 0 && v[y] > 0)) return;
  const out = derived === 'amount' ? v.price * v.liters
    : derived === 'liters' ? v.amount / v.price
    : v.amount / v.liters;
  if (out > 0) F[derived].value = round(out);
}

FUEL_KEYS.forEach(k => F[k].addEventListener('input', () => {
  if (currentType !== 'fuel') return;
  if (k === derived) {
    derived = k === 'liters' ? 'amount' : 'liters';
    updateDerivedBadges();
  }
  recalcFuel();
}));

function resetForm() {
  editing = null;
  derived = 'liters';
  form.reset();
  F.date.value = today();
  F.full.checked = true;
  $('#editBtns').hidden = true;
  $('#saveBtn').textContent = '保存记录';
  setType(currentType);
}

function startEdit(id) {
  const r = records.find(x => x.id === id);
  if (!r) return;
  editing = r;
  derived = r.price > 0 ? 'liters' : 'price';
  form.reset();
  F.date.value = r.date;
  F.amount.value = r.amount;
  F.price.value = r.price ?? '';
  F.liters.value = r.liters ?? '';
  F.odometer.value = r.odometer ?? '';
  F.full.checked = r.full !== false;
  F.note.value = r.note || '';
  $('#editBtns').hidden = false;
  $('#saveBtn').textContent = '保存修改';
  setType(r.type);
  show('add');
}

form.addEventListener('submit', e => {
  e.preventDefault();
  if (isTextInput(document.activeElement)) document.activeElement.blur();
});

async function saveRecord() {
  const amount = num(F.amount.value);
  const odometer = num(F.odometer.value);
  if (!F.date.value) return toast('请选择日期');
  if (!(amount > 0)) return toast('请输入有效金额');
  if (odometer !== null && odometer < 0) return toast('里程不能为负数');

  const rec = {
    id: editing ? editing.id : uid(),
    date: F.date.value,
    type: currentType,
    amount: round(amount),
    odometer: odometer || null,
    note: F.note.value.trim(),
    createdAt: editing ? editing.createdAt : Date.now(),
  };
  if (currentType === 'fuel') {
    rec.price = num(F.price.value);
    rec.liters = num(F.liters.value);
    if (!rec.liters && rec.price > 0) rec.liters = round(amount / rec.price);
    if (!rec.price && rec.liters > 0) rec.price = round(amount / rec.liters);
    rec.full = F.full.checked;
    if (!(rec.liters > 0)) return toast('请填写单价或加油量');
    if (!(rec.odometer > 0)) return toast('加油需填写里程表读数以计算油耗');
  }

  await db.put(rec);
  const wasEdit = !!editing;
  resetForm();
  await refresh();
  toast(wasEdit ? '已保存修改' : '已记录');
  if (wasEdit) show('list');
}

$('#saveBtn').addEventListener('click', saveRecord);

$('#cancelEdit').addEventListener('click', () => { resetForm(); show('list'); });
$('#deleteBtn').addEventListener('click', async () => {
  if (!editing || !confirm('确定删除这条记录？')) return;
  await db.remove(editing.id);
  resetForm();
  await refresh();
  toast('已删除');
  show('list');
});

// ---------- 明细 ----------
function renderFilterBar() {
  const pills = [{ id: '', label: '全部' }, ...TYPES.map(t => ({ id: t.id, label: t.label }))];
  $('#filterBar').innerHTML = pills.map(p =>
    `<button type="button" class="pill${filterType === p.id ? ' active' : ''}" data-filter="${p.id}" role="tab" aria-selected="${filterType === p.id}">${p.label}</button>`
  ).join('');
}
renderFilterBar();

$('#filterBar').addEventListener('click', e => {
  const b = e.target.closest('button[data-filter]');
  if (!b) return;
  filterType = b.dataset.filter;
  $('#filterBar').querySelectorAll('.pill').forEach(p => {
    const active = p.dataset.filter === filterType;
    p.classList.toggle('active', active);
    p.setAttribute('aria-selected', active);
  });
  renderList();
});

$('#list').addEventListener('click', e => {
  const b = e.target.closest('.item');
  if (b) startEdit(b.dataset.id);
});

function renderList() {
  const list = filterType ? records.filter(r => r.type === filterType) : records;
  if (!list.length) {
    $('#list').innerHTML = `<div class="empty">${records.length ? '该分类下暂无记录' : '还没有记录，去“记一笔”开始记录吧'}</div>`;
    return;
  }
  const groups = new Map();
  for (const r of list) {
    const k = r.date.slice(0, 7);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  let html = '';
  for (const [k, rs] of groups) {
    const out = rs.filter(r => !isIncome(r)).reduce((a, r) => a + r.amount, 0);
    const inc = rs.filter(isIncome).reduce((a, r) => a + r.amount, 0);
    html += `<div class="month-head"><b>${k.slice(0, 4)}年${Number(k.slice(5))}月</b><span class="month-sum">支出 ${money(out)}${inc ? ` · <em>收入 ${money(inc)}</em>` : ''}</span></div><div class="group">`;
    for (const r of rs) {
      const t = typeOf(r.type);
      const seg = fuel.byId.get(r.id);
      const sub = [r.date.slice(5)];
      if (r.type === 'fuel') {
        sub.push(`${r.liters}L${r.full ? ' 满' : ''}`);
        if (seg) sub.push(`${seg.l100.toFixed(2)} L/100km`);
      } else {
        if (r.note) sub.unshift(t.label);
        if (r.odometer) sub.push(`${r.odometer}km`);
      }
      html += `<button type="button" class="item" data-id="${esc(r.id)}">
        <span class="ico" style="--c:${t.color}">${iconSVG(t)}</span>
        <div class="mid">
          <div class="item-title">${esc(r.note || t.label)}</div>
          <div class="item-sub">${esc(sub.join(' · '))}</div>
        </div>
        <span class="amt${isIncome(r) ? ' in' : ''}">${isIncome(r) ? '+' : '-'}${money(r.amount)}</span>
        <svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>
      </button>`;
    }
    html += '</div>';
  }
  $('#list').innerHTML = html;
}

// ---------- 统计 ----------
function getYears() {
  return [...new Set([today().slice(0, 4), ...records.map(r => r.date.slice(0, 4))])].sort().reverse();
}

$('#yearPrev').addEventListener('click', () => {
  const years = getYears();
  const idx = years.indexOf(selectedYear);
  if (idx >= 0 && idx < years.length - 1) {
    selectedYear = years[idx + 1];
    selectedMonth = -1;
    renderStats();
  }
});

$('#yearNext').addEventListener('click', () => {
  const years = getYears();
  const idx = years.indexOf(selectedYear);
  if (idx > 0) {
    selectedYear = years[idx - 1];
    selectedMonth = -1;
    renderStats();
  }
});

$('#monthChart').addEventListener('click', e => {
  const hit = e.target.closest('.bar-hit');
  if (!hit || !lastSummary) return;
  const m = Number(hit.dataset.month);
  selectedMonth = selectedMonth === m ? -1 : m;
  renderMonthChart();
});

function renderMonthChart() {
  if (!lastSummary || !lastSummary.expense) {
    $('#chartReadout').textContent = '';
    $('#monthChart').innerHTML = '<div class="empty compact">本年暂无支出</div>';
    return;
  }
  const months = lastSummary.months;
  let active = selectedMonth;
  if (active < 0) {
    // 默认高亮支出最高的月份
    let maxV = 0;
    months.forEach((m, i) => { if (m.expense > maxV) { maxV = m.expense; active = i; } });
  }
  const mData = months[active];
  $('#chartReadout').innerHTML = `<strong>${active + 1}月</strong> ${money(mData.expense)}`;
  $('#monthChart').innerHTML = monthChartSVG(months, active);
}

const fuelStat = (label, value, sub) =>
  `<div class="fuel-stat"><div class="label">${label}</div><div class="value">${value}</div><div class="sub">${sub}</div></div>`;

function renderStats() {
  const years = getYears();
  if (!selectedYear || !years.includes(selectedYear)) selectedYear = years[0];
  const year = selectedYear;
  const yIdx = years.indexOf(year);
  $('#yearLabel').textContent = `${year} 年`;
  $('#yearPrev').disabled = yIdx >= years.length - 1;
  $('#yearNext').disabled = yIdx <= 0;

  const s = summarize(records, year);
  lastSummary = s;
  const segs = fuel.segments.filter(x => x.date.startsWith(year));
  const avg = averageFuel(segs);
  const est = computeOverall(records.filter(r => r.date.startsWith(year)));
  const net = s.expense - s.income;

  $('#heroCard').innerHTML = `
    <div class="hero">
      <div class="hero-top">
        <div>
          <div class="hero-label">${year} 年净支出</div>
          <div class="hero-val"><span>¥</span>${moneyNum(net)}</div>
        </div>
        ${avg ? `<div class="hero-pill"><span>${avg.l100.toFixed(2)}</span><small>L/100km</small></div>` : ''}
      </div>
      <div class="hero-grid">
        <div class="hero-cell"><span>总支出</span><b>${money(s.expense)}</b></div>
        <div class="hero-cell"><span>顺风车收入</span><b class="inc">${s.income > 0 ? '+' : ''}${money(s.income)}</b></div>
        <div class="hero-cell"><span>油费成本</span><b>${avg ? `¥${avg.costPerKm.toFixed(2)}/km` : '—'}</b></div>
      </div>
    </div>`;

  renderMonthChart();

  const cats = Object.entries(s.byType).sort((a, b) => b[1] - a[1]);
  $('#catList').innerHTML = cats.length ? cats.map(([id, v]) => {
    const t = typeOf(id), pct = v / s.expense * 100;
    return `<div class="cat">
      <div class="top">
        <span class="cat-name"><span class="cat-dot" style="background:${t.color}"></span>${t.label}</span>
        <span class="cat-val"><b>${money(v)}</b><em>${pct.toFixed(1)}%</em></span>
      </div>
      <div class="track"><div class="fill" style="width:${pct.toFixed(1)}%;background:${t.color}"></div></div>
    </div>`;
  }).join('') : '<div class="empty compact">本年暂无支出</div>';

  $('#fuelSummary').innerHTML = `<div class="fuel-summary">${
    fuelStat('加满法平均',
      avg ? `${avg.l100.toFixed(2)}<small> L/100km</small>` : '—',
      avg ? `¥${avg.costPerKm.toFixed(2)}/km · ${segs.length} 段` : '需两次加满')
  }${
    fuelStat('累计估算',
      est ? `${est.l100.toFixed(2)}<small> L/100km</small>` : '—',
      est ? `${est.distance.toLocaleString('zh-CN')} km · ${est.count} 次加油` : '需至少两次加油')
  }</div>${est && est.distance < 1500
    ? '<p class="hint inner-hint">累计法里程较短时误差较大，偶尔勾选一次“本次加满”即可精确计算。</p>'
    : ''}`;

  $('#fuelList').innerHTML = segs.length
    ? `<table><thead><tr><th>日期</th><th>里程</th><th>油量</th><th>L/100km</th><th>¥/km</th></tr></thead><tbody>${
        segs.slice().reverse().map(x => `<tr><td>${x.date.slice(5)}</td><td>${x.distance}km</td><td>${round(x.liters)}L</td><td class="strong">${x.l100.toFixed(2)}</td><td>¥${x.costPerKm.toFixed(2)}</td></tr>`).join('')
      }</tbody></table>`
    : '<p class="hint inner-hint">两次勾选“本次加满”后，此处会显示每一段精确油耗。</p>';
}

// ---------- 设置与备份 ----------
function renderCarBadge(name) {
  const b = $('#carBadge');
  if (name) {
    b.textContent = name;
    b.hidden = false;
  } else {
    b.hidden = true;
  }
}

function renderMetaStrip() {
  const maxOdo = records.reduce((m, r) => (r.odometer > m ? r.odometer : m), 0);
  $('#metaStrip').innerHTML = `
    <div><span>累计记录</span><b>${records.length} 笔</b></div>
    <div><span>最新里程</span><b>${maxOdo ? maxOdo.toLocaleString('zh-CN') + ' km' : '—'}</b></div>
  `;
}

$('#carName').addEventListener('change', async e => {
  const v = e.target.value.trim();
  await db.setMeta('carName', v);
  renderCarBadge(v);
  toast('已保存车辆名称');
});

async function renderBackupInfo() {
  const t = await db.getMeta('lastBackup');
  const el = $('#backupInfo');
  if (!t) {
    el.className = 'backup-status warn';
    el.textContent = '尚未导出过备份，建议每月导出一次存至“文件”或 iCloud';
    return;
  }
  const days = Math.floor((Date.now() - t) / 86400000);
  el.className = days >= 30 ? 'backup-status warn' : 'backup-status ok';
  el.textContent = days >= 30
    ? `距上次备份已过 ${days} 天，建议尽快导出备份`
    : `上次备份：${new Date(t).toLocaleString('zh-CN')}`;
}

const stamp = () => today().replace(/-/g, '');

$('#exportJson').addEventListener('click', async () => {
  const settings = { carName: await db.getMeta('carName') || '' };
  const ok = await saveFile(`车账本备份_${stamp()}.json`, toJSON(records, settings), 'application/json');
  if (ok) { await db.setMeta('lastBackup', Date.now()); renderBackupInfo(); toast('备份已导出'); }
});

$('#exportCsv').addEventListener('click', async () => {
  if (!records.length) return toast('暂无数据');
  await saveFile(`车账本_${stamp()}.csv`, toCSV(records, fuel.byId), 'text/csv');
});

$('#importJson').addEventListener('click', () => $('#importFile').click());
$('#importFile').addEventListener('change', async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const { records: recs, settings } = parseJSON(await file.text());
    if (!confirm(`备份中有 ${recs.length} 条记录。恢复后将替换当前全部 ${records.length} 条记录，确定继续？`)) return;
    await db.replaceAll(recs);
    if (settings.carName !== undefined) {
      await db.setMeta('carName', settings.carName);
      $('#carName').value = settings.carName;
      renderCarBadge(settings.carName);
    }
    await refresh();
    toast(`已恢复 ${recs.length} 条记录`);
  } catch (err) {
    toast('导入失败：' + err.message);
  }
});

$('#clearAll').addEventListener('click', async () => {
  if (!records.length) return toast('暂无数据');
  if (!confirm(`将永久删除全部 ${records.length} 条记录，且无法恢复。建议先导出备份。确定清空？`)) return;
  await db.clear();
  resetForm();
  await refresh();
  toast('已清空');
});

// ---------- 启动 ----------
async function refresh() {
  records = (await db.getAll()).sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);
  fuel = computeFuel(records);
  dirty.list = true;
  dirty.stats = true;
  if (activeView === 'list') { renderList(); dirty.list = false; }
  if (activeView === 'stats') { renderStats(); dirty.stats = false; }
  if (activeView === 'settings') renderMetaStrip();
  updateOdoHint();
}

(async () => {
  resetForm();
  const carName = (await db.getMeta('carName')) || '';
  $('#carName').value = carName;
  renderCarBadge(carName);
  renderBackupInfo();
  await refresh();
  const isLocal = location.protocol === 'file:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  if ('serviceWorker' in navigator && !isLocal) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
})();
