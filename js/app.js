import * as db from './db.js';
import { TYPES, typeOf, isIncome, iconSVG } from './types.js';
import { computeFuel, computeOverall, averageFuel } from './fuel.js';
import { summarize, computeYearDistance, monthChartSVG } from './stats.js';
import { saveFile, toJSON, parseJSON, toCSV } from './backup.js';

const $ = sel => document.querySelector(sel);
const form = $('#form');
const F = form.elements;

let records = [];
let fuel = { segments: [], byId: new Map() };
const LAST_TYPE_KEY = 'lastType';
const LAST_PRICE_KEY = 'lastFuelPrice';
const savedType = () => { const t = localStorage.getItem(LAST_TYPE_KEY); return TYPES.some(x => x.id === t) ? t : 'fuel'; };
let currentType = savedType();
let activeView = 'add';
let filterType = '';
let searchQuery = '';
let selectedYear = null;
let selectedMonth = -1;
let lastSummary = null;
let dirty = { list: true, stats: true };
let editing = null;          // 正在编辑的记录
let editSnapshot = '';
let listScroll = 0;
let derived = 'liters';      // 当前由程序自动计算的字段：amount / price / liters
let fuelEdited = [];         // 最近手动修改的字段（最多 2 个）

// ---------- 工具 ----------
const money = v => '¥' + (Math.round(v * 100) / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = v => { const n = parseFloat(String(v).trim().replace(',', '.')); return Number.isFinite(n) ? n : null; };
const round = (v, d = 2) => Math.round(v * 10 ** d) / 10 ** d;
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const today = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

let toastTimer;
function toast(msg, ms = 2200) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

// ---------- 页头滚动高亮 ----------
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
function syncTopbarScroll() {
  $('#pageHeader').classList.toggle('scrolled', window.scrollY > 8);
}
let scrollRaf = 0;
window.addEventListener('scroll', () => {
  if (scrollRaf) return;
  scrollRaf = requestAnimationFrame(() => { scrollRaf = 0; syncTopbarScroll(); });
}, { passive: true });

// ---------- 页面切换与底栏 ----------
const VIEWS = ['add', 'list', 'stats', 'settings'];
const TITLES = { add: '记一笔', list: '明细', stats: '统计', settings: '设置' };
const tabbar = $('#tabbar');

function show(view, scrollY = 0) {
  activeView = view;
  document.body.dataset.view = view;
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + view));
  const isEdit = view === 'add' && !!editing;
  document.body.classList.toggle('is-editing', isEdit);
  const navView = isEdit ? 'list' : view;
  tabbar.querySelectorAll('button').forEach(b => b.classList.toggle('active', b.dataset.view === navView));
  $('#backBtn').hidden = !isEdit;
  $('#deleteBtn').hidden = !isEdit;
  $('#carBadge').hidden = isEdit || view === 'settings';
  $('#title').textContent = isEdit ? '编辑记录' : TITLES[view];
  if (view === 'list') {
    if (dirty.list) { renderList(); dirty.list = false; }
    requestAnimationFrame(syncFilterFade);
  }
  if (view === 'stats' && dirty.stats) { renderStats(); dirty.stats = false; }
  if (view === 'settings') renderMetaStrip();
  window.scrollTo(0, scrollY);
  syncTopbarScroll();
}

function backToList() {
  resetForm();
  show('list', listScroll);
}

tabbar.querySelectorAll('button').forEach(b => b.addEventListener('click', () => {
  b.blur();
  if (editing) {
    if (b.dataset.view === 'list') return backToList();
    resetForm();
  }
  show(b.dataset.view);
}));

// ---------- iOS 底部操作菜单 ----------
let sheetResolve = null;
let sheetCloseTimer = 0;
function confirmSheet(message, okLabel = '确定', destructive = true) {
  if (sheetResolve) {
    sheetResolve(false);
    sheetResolve = null;
  }
  clearTimeout(sheetCloseTimer);
  const prevFocus = document.activeElement;
  const backdrop = $('#sheetBackdrop');
  const okBtn = $('#sheetOk');
  const cancelBtn = $('#sheetCancel');
  $('#sheetMsg').textContent = message;
  okBtn.textContent = okLabel;
  okBtn.classList.toggle('danger', destructive);
  document.body.classList.add('sheet-open');
  backdrop.hidden = false;
  requestAnimationFrame(() => {
    backdrop.classList.add('open');
    (destructive ? cancelBtn : okBtn).focus();
  });

  return new Promise(resolve => {
    sheetResolve = resolve;
    const close = result => {
      if (!sheetResolve) return;
      const done = sheetResolve;
      sheetResolve = null;
      backdrop.classList.remove('open');
      document.body.classList.remove('sheet-open');
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      backdrop.removeEventListener('click', onBackdrop);
      document.removeEventListener('keydown', onKey);
      sheetCloseTimer = setTimeout(() => { backdrop.hidden = true; }, 320);
      if (prevFocus && prevFocus.isConnected && typeof prevFocus.focus === 'function') {
        prevFocus.focus();
      }
      done(result);
    };
    const onOk = () => close(true);
    const onCancel = () => close(false);
    const onBackdrop = e => { if (e.target === backdrop) close(false); };
    const onKey = e => { if (e.key === 'Escape') { e.preventDefault(); close(false); } };
    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    backdrop.addEventListener('click', onBackdrop);
    document.addEventListener('keydown', onKey);
  });
}

// ---------- 移动端键盘收起与视口回正 ----------
// 键盘弹起时隐藏底栏，并把保存条抬到键盘上方（iOS 布局视口不随键盘缩小）
if (window.visualViewport) {
  const vv = window.visualViewport;
  const syncKb = () => {
    const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
    const open = kb > 120 || (vv.height < window.innerHeight * 0.75 && isTextInput(document.activeElement));
    document.body.classList.toggle('kb-open', open);
    document.body.style.setProperty('--kb', open ? kb + 'px' : '0px');
  };
  vv.addEventListener('resize', syncKb);
  vv.addEventListener('scroll', syncKb);
}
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
  `<button type="button" data-type="${t.id}">${t.income ? '<span class="tile-badge">收入</span>' : ''}<span class="ico-wrap">${iconSVG(t)}</span><span class="lbl">${t.label}</span></button>`
).join('');
$('#typeGrid').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (b) {
    localStorage.setItem(LAST_TYPE_KEY, b.dataset.type);
    setType(b.dataset.type);
  }
});

function setType(type) {
  currentType = type;
  const t = typeOf(type);
  document.querySelectorAll('#typeGrid button').forEach(b => b.classList.toggle('active', b.dataset.type === type));
  const isFuel = type === 'fuel';
  const fuelWrap = $('#fuelFieldsWrap');
  fuelWrap.classList.toggle('collapsed', !isFuel);
  fuelWrap.inert = !isFuel;
  fuelWrap.setAttribute('aria-hidden', String(!isFuel));
  $('#amountLabel').textContent = t.income ? '收入' : '金额';
  $('#amountBox').classList.toggle('is-income', !!t.income);
  markAuto();
  clearErrors();
  updateOdoHint();
  if (isFuel) prefillFuelPrice();
}

function serializeForm() {
  return JSON.stringify({
    type: currentType,
    date: F.date.value,
    amount: F.amount.value.trim(),
    price: F.price.value.trim(),
    liters: F.liters.value.trim(),
    odometer: F.odometer.value.trim(),
    full: F.full.checked,
    note: F.note.value.trim(),
  });
}

function getLastFuelPrice() {
  const lastFuel = records.find(r => r.type === 'fuel' && r.price > 0);
  if (lastFuel) return lastFuel.price;
  const saved = num(localStorage.getItem(LAST_PRICE_KEY));
  return saved > 0 ? saved : null;
}

function prefillFuelPrice() {
  if (editing || currentType !== 'fuel') return;
  if (F.price.value || F.amount.value || F.liters.value) return;
  const lastPrice = getLastFuelPrice();
  if (!lastPrice) return;
  F.price.value = lastPrice;
  fuelEdited = ['price'];
  derived = 'liters';
  markAuto();
}

function markAuto() {
  form.querySelectorAll('[data-key]').forEach(el =>
    el.classList.toggle('auto', currentType === 'fuel' && el.dataset.key === derived));
}

function clearErrors() {
  form.querySelectorAll('.error').forEach(el => el.classList.remove('error'));
  form.querySelectorAll('.field-msg').forEach(el => el.remove());
}

function fail(input, msg) {
  clearErrors();
  const box = input.closest('.field, .amount-frame');
  box.classList.add('error');
  box.insertAdjacentHTML('afterend', `<p class="field-msg">${esc(msg)}</p>`);
  input.focus();
}

form.addEventListener('input', e => {
  const box = e.target.closest('.error');
  if (!box) return;
  box.classList.remove('error');
  if (box.nextElementSibling?.classList.contains('field-msg')) box.nextElementSibling.remove();
});

function updateOdoHint() {
  const last = records.filter(r => r.odometer > 0 && (!editing || r.id !== editing.id))
    .sort((a, b) => b.odometer - a.odometer)[0];
  F.odometer.placeholder = last
    ? `上次 ${last.odometer.toLocaleString('zh-CN')}`
    : (currentType === 'fuel' ? '必填' : '选填');
}

// 金额 = 单价 × 升数：记住最近输入的两个字段，自动算第三个
const FUEL_KEYS = ['amount', 'price', 'liters'];

function recalcFuel() {
  const v = { amount: num(F.amount.value), price: num(F.price.value), liters: num(F.liters.value) };
  const [x, y] = FUEL_KEYS.filter(k => k !== derived);
  if (!(v[x] > 0 && v[y] > 0)) {
    if (!fuelEdited.includes(derived)) F[derived].value = '';
    return;
  }
  const out = derived === 'amount' ? v.price * v.liters
    : derived === 'liters' ? v.amount / v.price
    : v.amount / v.liters;
  if (out > 0) F[derived].value = round(out);
}

FUEL_KEYS.forEach(k => F[k].addEventListener('input', () => {
  if (currentType !== 'fuel') return;
  if (num(F[k].value) > 0) {
    fuelEdited = [...fuelEdited.filter(x => x !== k), k].slice(-2);
  } else {
    fuelEdited = fuelEdited.filter(x => x !== k);
  }
  if (fuelEdited.length === 2) {
    derived = FUEL_KEYS.find(x => !fuelEdited.includes(x));
  } else if (k === derived) {
    derived = k === 'liters' ? 'amount' : 'liters';
  }
  markAuto();
  recalcFuel();
}));

function resetForm() {
  editing = null;
  editSnapshot = '';
  derived = 'liters';
  fuelEdited = [];
  form.reset();
  F.date.value = today();
  F.full.checked = true;
  $('#deleteBtn').hidden = true;
  $('#saveBtn').textContent = '保存';
  setType(savedType());
}

function startEdit(id) {
  const r = records.find(x => x.id === id);
  if (!r) return;
  listScroll = window.scrollY;
  editing = r;
  derived = r.price > 0 ? 'liters' : 'price';
  fuelEdited = FUEL_KEYS.filter(k => k !== derived);
  form.reset();
  F.date.value = r.date;
  F.amount.value = r.amount;
  F.price.value = r.price ?? '';
  F.liters.value = r.liters ?? '';
  F.odometer.value = r.odometer ?? '';
  F.full.checked = r.full !== false;
  F.note.value = r.note || '';
  $('#deleteBtn').hidden = false;
  $('#saveBtn').textContent = '保存修改';
  setType(r.type);
  editSnapshot = serializeForm();
  show('add');
}

form.addEventListener('submit', e => {
  e.preventDefault();
  if (isTextInput(document.activeElement)) document.activeElement.blur();
});

async function saveRecord() {
  const amount = num(F.amount.value);
  const odometer = num(F.odometer.value);
  if (!F.date.value) return fail(F.date, '选一下日期');
  if (!(amount > 0)) return fail(F.amount, '填上金额，要大于 0');
  if (odometer !== null && odometer < 0) return fail(F.odometer, '里程不能是负数');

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
    if (!(rec.liters > 0)) return fail(F.liters, '单价和油量至少填一个');
    if (!(rec.odometer > 0)) return fail(F.odometer, '填上里程表读数，用来算油耗');
  }

  if (rec.odometer > 0) {
    const byDate = records
      .filter(r => r.odometer > 0 && (!editing || r.id !== editing.id))
      .sort((a, b) => a.date.localeCompare(b.date) || a.createdAt - b.createdAt);
    const prev = byDate.filter(r => r.date <= rec.date).pop();
    const next = byDate.find(r => r.date > rec.date);
    if (prev && rec.odometer < prev.odometer) {
      const ok = await confirmSheet(
        `填写的里程（${rec.odometer.toLocaleString('zh-CN')} km）小于 ${prev.date} 的记录（${prev.odometer.toLocaleString('zh-CN')} km），确定没少输数字吗？`,
        '仍然保存',
        false
      );
      if (!ok) return F.odometer.focus();
    } else if (next && rec.odometer > next.odometer) {
      const ok = await confirmSheet(
        `填写的里程（${rec.odometer.toLocaleString('zh-CN')} km）大于后续 ${next.date} 的记录（${next.odometer.toLocaleString('zh-CN')} km），确定保存吗？`,
        '仍然保存',
        false
      );
      if (!ok) return F.odometer.focus();
    }
  }

  if (currentType === 'fuel' && rec.price > 0) {
    localStorage.setItem(LAST_PRICE_KEY, String(rec.price));
  }

  await db.put(rec);
  const wasEdit = !!editing;
  if (wasEdit) {
    await refresh();
    backToList();
    return toast('已保存修改');
  }
  resetForm();
  await refresh();
  toast('已记录');
}

$('#saveBtn').addEventListener('click', saveRecord);

$('#backBtn').addEventListener('click', async () => {
  if (editing && serializeForm() !== editSnapshot) {
    if (!(await confirmSheet('修改还没保存，确定放弃吗？', '放弃修改', true))) return;
  }
  backToList();
});
$('#deleteBtn').addEventListener('click', async () => {
  if (!editing || !(await confirmSheet('确定删除这条记录？', '删除记录', true))) return;
  await db.remove(editing.id);
  await refresh();
  backToList();
  toast('已删除');
});

// ---------- 明细 ----------
function fmtDay(d) {
  const t = today();
  if (d === t) return '今天';
  const y = new Date();
  y.setMinutes(y.getMinutes() - y.getTimezoneOffset());
  y.setDate(y.getDate() - 1);
  if (d === y.toISOString().slice(0, 10)) return '昨天';
  return d.slice(5);
}

function syncFilterFade() {
  const bar = $('#filterBar');
  const wrap = $('#filterWrap');
  if (!bar || !wrap) return;
  const atEnd = bar.scrollWidth <= bar.clientWidth + 2 || bar.scrollLeft + bar.clientWidth >= bar.scrollWidth - 4;
  wrap.classList.toggle('at-end', atEnd);
}

function syncFilterPills() {
  $('#filterBar').querySelectorAll('.pill').forEach(p => {
    const active = p.dataset.filter === filterType;
    p.classList.toggle('active', active);
    p.setAttribute('aria-selected', active);
  });
}

function renderFilterBar() {
  const pills = [{ id: '', label: '全部' }, ...TYPES.map(t => ({ id: t.id, label: t.label }))];
  $('#filterBar').innerHTML = pills.map(p =>
    `<button type="button" class="pill${filterType === p.id ? ' active' : ''}" data-filter="${p.id}" role="tab" aria-selected="${filterType === p.id}">${p.label}</button>`
  ).join('');
  syncFilterFade();
}
renderFilterBar();

$('#filterBar').addEventListener('scroll', syncFilterFade, { passive: true });
window.addEventListener('resize', () => { if (activeView === 'list') syncFilterFade(); });

$('#searchInput').addEventListener('input', e => {
  searchQuery = e.target.value;
  $('#searchClear').hidden = !searchQuery;
  renderList();
});

$('#searchClear').addEventListener('click', () => {
  $('#searchInput').value = '';
  searchQuery = '';
  $('#searchClear').hidden = true;
  renderList();
  $('#searchInput').focus();
});

$('#filterBar').addEventListener('click', e => {
  const b = e.target.closest('button[data-filter]');
  if (!b) return;
  filterType = b.dataset.filter;
  syncFilterPills();
  b.scrollIntoView({ behavior: reducedMotion.matches ? 'auto' : 'smooth', inline: 'center', block: 'nearest' });
  renderList();
});

$('#list').addEventListener('click', e => {
  if (e.target.closest('[data-go="add"]')) return show('add');
  if (e.target.closest('[data-action="reset-filter"]')) {
    filterType = '';
    searchQuery = '';
    $('#searchInput').value = '';
    $('#searchClear').hidden = true;
    syncFilterPills();
    renderList();
    return;
  }
  const b = e.target.closest('.item');
  if (b) startEdit(b.dataset.id);
});

function renderList() {
  const q = searchQuery.trim().toLowerCase();
  const list = records.filter(r => {
    if (filterType && r.type !== filterType) return false;
    if (!q) return true;
    const t = typeOf(r.type);
    return (r.note && r.note.toLowerCase().includes(q))
      || t.label.toLowerCase().includes(q)
      || r.date.includes(q)
      || r.amount.toFixed(2).includes(q)
      || String(r.amount).includes(q);
  });
  if (!list.length) {
    $('#list').innerHTML = records.length
      ? '<div class="empty">没有匹配的记录<br><button type="button" class="btn empty-btn" data-action="reset-filter">清除筛选条件</button></div>'
      : '<div class="empty">还没有记录<br><button type="button" class="btn primary empty-btn" data-go="add">去记一笔</button></div>';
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
      const sub = [fmtDay(r.date)];
      if (r.type === 'fuel') {
        if (r.price > 0) sub.push(`¥${Number(r.price).toFixed(2)}/L`);
        if (r.liters > 0) sub.push(`${r.liters}L${r.full ? ' 满' : ''}`);
        if (seg) sub.push(`${seg.l100.toFixed(2)} L/100km`);
      } else {
        if (r.odometer) sub.push(`${r.odometer.toLocaleString('zh-CN')}km`);
      }
      html += `<button type="button" class="item" data-id="${esc(r.id)}">
        <span class="ico${isIncome(r) ? ' is-in' : ''}">${iconSVG(t)}</span>
        <div class="mid">
          <div class="item-title">${esc(t.label)}${r.note ? `<span class="item-note"> · ${esc(r.note)}</span>` : ''}</div>
          <div class="item-sub">${esc(sub.join(' · '))}</div>
        </div>
        <span class="amt${isIncome(r) ? ' in' : ''}">${isIncome(r) ? '+' : ''}${money(r.amount)}</span>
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
  renderMonthAndCats();
});

$('#chartReadout').addEventListener('click', e => {
  if (!e.target.closest('#clearMonthBtn')) return;
  selectedMonth = -1;
  renderMonthAndCats();
});

$('#catList').addEventListener('click', e => {
  const btn = e.target.closest('.cat-btn');
  if (!btn) return;
  filterType = btn.dataset.cat;
  searchQuery = selectedMonth >= 0
    ? `${selectedYear}-${String(selectedMonth + 1).padStart(2, '0')}`
    : selectedYear;
  $('#searchInput').value = searchQuery;
  $('#searchClear').hidden = !searchQuery;
  syncFilterPills();
  renderList();
  dirty.list = false;
  show('list');
  requestAnimationFrame(() => {
    const activePill = $('#filterBar .pill.active');
    if (activePill) {
      activePill.scrollIntoView({ behavior: reducedMotion.matches ? 'auto' : 'smooth', inline: 'center', block: 'nearest' });
    }
    syncFilterFade();
  });
});

function renderCatRows(byType, countByType, total, emptyText) {
  const cats = Object.entries(byType).sort((a, b) => b[1] - a[1]);
  if (!cats.length || !(total > 0)) {
    $('#catList').innerHTML = `<div class="empty compact">${emptyText}</div>`;
    return;
  }
  $('#catList').innerHTML = cats.map(([id, v]) => {
    const t = typeOf(id);
    const cnt = countByType[id] || 0;
    const pct = v / total * 100;
    return `<button type="button" class="cat cat-btn" data-cat="${id}">
      <div class="top">
        <span class="cat-name">${t.label}<small class="cat-cnt">${cnt} 笔</small></span>
        <span class="cat-val"><b>${money(v)}</b><em>${pct.toFixed(1)}%</em><svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg></span>
      </div>
      <div class="track"><div class="fill" style="width:${pct.toFixed(1)}%"></div></div>
    </button>`;
  }).join('');
}

function renderMonthAndCats() {
  if (!lastSummary || !lastSummary.expense) {
    $('#chartReadout').textContent = '';
    $('#monthChart').innerHTML = '<div class="empty compact">本年暂无支出</div>';
    $('#catHeading').textContent = '分类支出';
    $('#catList').innerHTML = '<div class="empty compact">本年暂无支出</div>';
    return;
  }
  const months = lastSummary.months;
  if (selectedMonth >= 0) {
    const mData = months[selectedMonth];
    $('#chartReadout').innerHTML = `<strong>${selectedMonth + 1}月</strong> ${money(mData.expense)}<button type="button" class="chart-reset" id="clearMonthBtn">看全年</button>`;
    $('#catHeading').textContent = `${selectedMonth + 1}月分类支出`;
    renderCatRows(mData.byType, mData.countByType, mData.expense, `${selectedMonth + 1}月暂无支出`);
  } else {
    $('#chartReadout').innerHTML = '<span class="chart-hint">点柱子看单月</span>';
    $('#catHeading').textContent = '分类支出';
    renderCatRows(lastSummary.byType, lastSummary.countByType, lastSummary.expense, '本年暂无支出');
  }
  $('#monthChart').innerHTML = monthChartSVG(months, selectedMonth);
}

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
  const dist = computeYearDistance(records, year);
  const net = s.expense - s.income;

  const mainSub = [
    s.activeMonths > 0 ? `月均 ${money(s.expense / s.activeMonths)}（${s.activeMonths} 个月）` : '本年暂无支出记录',
    ...(s.income > 0 ? [`<span class="inc">顺风车 +${money(s.income)}</span>`, `净支出 ${money(net)}`] : []),
  ];

  const fuelCard = avg
    ? { val: `${avg.l100.toFixed(2)}<small> L/100km</small>`, sub: `油费 ¥${avg.costPerKm.toFixed(2)}/km · ${segs.length} 段实测` }
    : est
      ? { val: `${est.l100.toFixed(2)}<small> L/100km</small>`, sub: `估算 · 油费 ¥${est.costPerKm.toFixed(2)}/km` }
      : { val: '—', sub: '记两次加油后计算' };

  const distCard = dist > 0
    ? { val: `${dist.toLocaleString('zh-CN')}<small> km</small>`, sub: s.expense > 0 ? `综合 ¥${(s.expense / dist).toFixed(2)}/km` : `共 ${s.expenseCount} 笔` }
    : { val: '—', sub: '记两次里程后计算' };

  $('#statsSummary').innerHTML = `
    <div class="kpi-cell kpi-main">
      <div class="kpi-lbl">${year} 年支出</div>
      <div class="kpi-val">${money(s.expense)}</div>
      <div class="kpi-sub">${mainSub.join(' · ')}</div>
    </div>
    <div class="kpi-cell">
      <div class="kpi-lbl">百公里油耗</div>
      <div class="kpi-val">${fuelCard.val}</div>
      <div class="kpi-sub">${fuelCard.sub}</div>
    </div>
    <div class="kpi-cell">
      <div class="kpi-lbl">本年里程</div>
      <div class="kpi-val">${distCard.val}</div>
      <div class="kpi-sub">${distCard.sub}</div>
    </div>`;

  renderMonthAndCats();

  $('#fuelList').innerHTML = segs.length
    ? `<table><thead><tr><th>结算日期</th><th>行驶里程</th><th>百公里油耗</th><th>每公里油费</th></tr></thead><tbody>${
        segs.slice().reverse().map(x => `<tr><td>${x.date.slice(5)}</td><td>${x.distance.toLocaleString('zh-CN')} km</td><td class="strong">${x.l100.toFixed(2)} L</td><td>¥${x.costPerKm.toFixed(2)}</td></tr>`).join('')
      }</tbody></table>`
    : '<p class="hint inner-hint">暂无完整加满区间</p>';
}

// ---------- 设置与备份 ----------
function renderCarBadge(name) {
  const b = $('#carBadge');
  $('#carBadgeText').textContent = name || '设车名';
  b.classList.toggle('is-empty', !name);
}

$('#carBadge').addEventListener('click', () => {
  show('settings');
  requestAnimationFrame(() => $('#carName').focus());
});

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
  toast(v ? '已保存车辆名称' : '已清除车辆名称');
});

async function renderBackupInfo() {
  const t = await db.getMeta('lastBackup');
  const el = $('#backupInfo');
  const notice = $('#backupNotice');
  const days = t ? Math.floor((Date.now() - t) / 86400000) : 0;
  notice.hidden = !records.length || (t && days < 30);
  notice.textContent = t ? `已 ${days} 天没备份，去导出 ›` : '还没备份过，去导出 ›';
  if (!t) {
    el.className = 'group-note warn';
    el.textContent = '尚未备份，建议每月导出存至文件';
    return;
  }
  const d = new Date(t);
  el.className = days >= 30 ? 'group-note warn' : 'group-note';
  el.textContent = days >= 30
    ? `已 ${days} 天未备份，建议导出`
    : `上次备份 ${d.getMonth() + 1}月${d.getDate()}日`;
}

$('#backupNotice').addEventListener('click', () => show('settings'));

const stamp = () => today().replace(/-/g, '');

$('#exportJson').addEventListener('click', async () => {
  const settings = { carName: await db.getMeta('carName') || '' };
  const ok = await saveFile(`车账本备份_${stamp()}.json`, toJSON(records, settings), 'application/json');
  if (ok) { await db.setMeta('lastBackup', Date.now()); renderBackupInfo(); toast('备份已导出'); }
});

$('#exportCsv').addEventListener('click', async () => {
  if (!records.length) return toast('暂无数据');
  const ok = await saveFile(`车账本_${stamp()}.csv`, toCSV(records, fuel.byId), 'text/csv');
  if (ok) toast('表格已导出');
});

$('#importJson').addEventListener('click', () => $('#importFile').click());
$('#importFile').addEventListener('change', async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const { records: recs, settings } = parseJSON(await file.text());
    if (!(await confirmSheet(`备份中有 ${recs.length} 条记录。恢复后将替换当前全部 ${records.length} 条记录，确定继续？`, '替换并恢复', true))) return;
    await db.replaceAll(recs);
    if (settings.carName !== undefined) {
      await db.setMeta('carName', settings.carName);
      $('#carName').value = settings.carName;
      renderCarBadge(settings.carName);
    }
    await refresh();
    toast(`已恢复 ${recs.length} 条记录`);
  } catch (err) {
    const reason = err instanceof SyntaxError
      ? '文件不是有效的 JSON 备份，请选择从车账本导出的 .json 文件'
      : `${err.message}，请选择从车账本导出的 .json 文件`;
    toast('恢复失败：' + reason, 3400);
  }
});

$('#clearAll').addEventListener('click', async () => {
  if (!records.length) return toast('暂无数据');
  if (!(await confirmSheet(`将永久删除全部 ${records.length} 条记录，且无法恢复。建议先导出备份。确定清空？`, '清空全部数据', true))) return;
  await db.clear();
  resetForm();
  await refresh();
  toast('已清空');
});

$('#aboutToggle').addEventListener('click', () => {
  const panel = $('#aboutPanel');
  const open = panel.classList.toggle('collapsed') === false;
  $('#aboutToggle').setAttribute('aria-expanded', String(open));
  panel.setAttribute('aria-hidden', String(!open));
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
  prefillFuelPrice();
  renderBackupInfo();
}

(async () => {
  resetForm();
  const carName = (await db.getMeta('carName')) || '';
  $('#carName').value = carName;
  renderCarBadge(carName);
  await refresh();
  const isLocal = location.protocol === 'file:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  if ('serviceWorker' in navigator && !isLocal) {
    // 新版缓存接管后自动刷新一次，免得要关两次 App 才看到更新
    if (navigator.serviceWorker.controller) {
      let reloaded = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (reloaded) return;
        reloaded = true;
        location.reload();
      });
    }
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
})();
