import * as db from './db.js';
import { TYPES, typeOf, isIncome, iconSVG } from './types.js';
import { computeFuel, computeOverall, averageFuel } from './fuel.js';
import { summarize, computeYearDistance, monthChartSVG, updateMonthChartSelection } from './stats.js';
import { saveFile, toJSON, parseJSON, toCSV } from './backup.js';

const $ = sel => document.querySelector(sel);
const form = $('#form');
const F = form.elements;

let records = [];
let fuel = { segments: [], byId: new Map() };
const LAST_TYPE_KEY = 'lastType';
const LAST_PRICE_KEY = 'lastFuelPrice';
const DRAFT_KEY = 'carCostDraft';
const savedType = () => { const t = localStorage.getItem(LAST_TYPE_KEY); return TYPES.some(x => x.id === t) ? t : 'fuel'; };
let currentType = savedType();
let activeView = 'add';
let filterType = '';
let filterPeriod = '';
let searchQuery = '';
let selectedYear = null;
let selectedMonth = -1;
let lastSummary = null;
let dirty = { list: true, stats: true };
let editing = null;          // 正在编辑的记录
let editSnapshot = '';
let pendingLeave = null;     // 程序主动调用 history.back() 退出编辑时的挂起目标
let listScroll = 0;
let derived = 'liters';      // 当前由程序自动计算的字段：amount / price / liters
let fuelEdited = [];         // 最近手动修改的字段（最多 2 个）
let pricePrefilled = false;  // 单价是否为程序预填（输入金额+油量时不锁死单价）
let isSaving = false;
let pendingSwRefresh = false;

// ---------- 工具 ----------
const money = v => {
  const n = Math.round(v * 100) / 100;
  const abs = Math.abs(n).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (n < 0 ? '-¥' : '¥') + abs;
};
const num = v => {
  if (v === null || v === undefined) return null;
  const s = String(v).trim().replace(/[,\s]/g, '');
  if (!s || !/^-?(\d+\.?\d*|\.\d+)$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};
const round = (v, d = 2) => Math.round(v * 10 ** d) / 10 ** d;
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtLocalDate = d =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const today = () => fmtLocalDate(new Date());
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const fmtPeriodLabel = p => (p.length === 7 ? `${p.slice(0, 4)}年${Number(p.slice(5))}月` : `${p}年`);

async function safeDb(fn, errTitle = '操作失败') {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    console.error(err);
    const msg = err?.name === 'QuotaExceededError'
      ? '存储空间不足，请导出备份后清理空间'
      : '请检查浏览器存储权限或退出无痕模式';
    toast(`${errTitle}：${msg}`, { ms: 3600 });
    return { ok: false, error: err };
  }
}

let toastTimer;
function toast(msg, opts = 2200) {
  const { ms = 2200, actionLabel = '', onAction = null } = typeof opts === 'number' ? { ms: opts } : opts;
  const t = $('#toast');
  t.innerHTML = '';
  const span = document.createElement('span');
  span.textContent = msg;
  t.appendChild(span);
  t.classList.toggle('has-action', Boolean(actionLabel && onAction));
  if (actionLabel && onAction) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toast-action';
    btn.textContent = actionLabel;
    let acted = false;
    btn.addEventListener('click', () => {
      if (acted) return;
      acted = true;
      clearTimeout(toastTimer);
      t.classList.remove('show', 'has-action');
      onAction();
    });
    t.appendChild(btn);
  }
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show', 'has-action'), ms);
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
const TITLES = { add: '记一笔', list: '明细', stats: '统计', settings: '设置' };
const tabbar = $('#tabbar');

function show(view, scrollY = 0) {
  if (isTextInput(document.activeElement)) document.activeElement.blur();
  activeView = view;
  document.body.dataset.view = view;
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + view));
  const isEdit = view === 'add' && !!editing;
  document.body.classList.toggle('is-editing', isEdit);
  const navView = isEdit ? 'list' : view;
  tabbar.querySelectorAll('button').forEach(b => {
    const active = b.dataset.view === navView;
    b.classList.toggle('active', active);
    if (active) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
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

function backToList(fromPop = false, savedId = null, targetView = 'list') {
  if (!fromPop && history.state && history.state.editId) {
    pendingLeave = { savedId, targetView };
    history.back();
    return;
  }
  pendingLeave = null;
  resetForm({ keepDraft: true });
  if (targetView !== 'list') {
    show(targetView);
    return;
  }
  show('list', savedId ? 0 : listScroll);
  if (savedId) {
    requestAnimationFrame(() => {
      const row = document.querySelector(`#list .item[data-id="${CSS.escape(savedId)}"]`);
      if (row) {
        row.scrollIntoView({ behavior: reducedMotion.matches ? 'auto' : 'smooth', block: 'center' });
        row.classList.add('just-saved');
        setTimeout(() => row.classList.remove('just-saved'), 900);
      } else {
        window.scrollTo(0, listScroll);
      }
    });
  }
}

tabbar.querySelectorAll('button').forEach(b => b.addEventListener('click', () => {
  if (editing) return requestLeaveEdit(false, b.dataset.view);
  show(b.dataset.view);
}));

// ---------- iOS 底部操作菜单 ----------
let closeActiveSheet = null;
let sheetCloseTimer = 0;
function setShellInert(flag) {
  ['#pageHeader', 'main', '#tabbar'].forEach(sel => {
    const el = $(sel);
    if (el) el.inert = flag;
  });
}

function confirmSheet(message, okLabel = '确定', destructive = true, opts = {}) {
  const { defaultFocus = destructive ? 'cancel' : 'ok', extraLabel = '' } = opts;
  if (closeActiveSheet) closeActiveSheet(false);
  clearTimeout(sheetCloseTimer);
  const prevFocus = document.activeElement;
  const backdrop = $('#sheetBackdrop');
  const okBtn = $('#sheetOk');
  const extraBtn = $('#sheetExtra');
  const cancelBtn = $('#sheetCancel');
  $('#sheetMsg').textContent = message;
  okBtn.textContent = okLabel;
  okBtn.classList.toggle('danger', destructive);
  extraBtn.hidden = !extraLabel;
  if (extraLabel) extraBtn.textContent = extraLabel;
  setShellInert(true);
  document.body.classList.add('sheet-open');
  backdrop.hidden = false;
  requestAnimationFrame(() => {
    backdrop.classList.add('open');
    (defaultFocus === 'cancel' ? cancelBtn : okBtn).focus();
  });

  return new Promise(resolve => {
    const close = result => {
      if (closeActiveSheet !== close) return;
      closeActiveSheet = null;
      backdrop.classList.remove('open');
      document.body.classList.remove('sheet-open');
      setShellInert(false);
      okBtn.removeEventListener('click', onOk);
      extraBtn.removeEventListener('click', onExtra);
      cancelBtn.removeEventListener('click', onCancel);
      backdrop.removeEventListener('click', onBackdrop);
      document.removeEventListener('keydown', onKey);
      sheetCloseTimer = setTimeout(() => { backdrop.hidden = true; }, 320);
      if (prevFocus && prevFocus.isConnected && typeof prevFocus.focus === 'function') {
        prevFocus.focus();
      }
      resolve(result);
    };
    closeActiveSheet = close;
    const onOk = () => close(true);
    const onExtra = () => close('export');
    const onCancel = () => close(false);
    const onBackdrop = e => { if (e.target === backdrop) close(false); };
    const onKey = e => {
      if (e.key === 'Escape') { e.preventDefault(); close(false); return; }
      if (e.key === 'Tab') {
        const focusables = [okBtn, ...(extraLabel ? [extraBtn] : []), cancelBtn];
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    okBtn.addEventListener('click', onOk);
    extraBtn.addEventListener('click', onExtra);
    cancelBtn.addEventListener('click', onCancel);
    backdrop.addEventListener('click', onBackdrop);
    document.addEventListener('keydown', onKey);
  });
}

// ---------- 移动端键盘收起与视口回正 ----------
const isTextInput = el => el && ((el.tagName === 'INPUT' && el.type !== 'checkbox' && el.type !== 'file') || el.tagName === 'TEXTAREA');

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

document.addEventListener('pointerdown', e => {
  const active = document.activeElement;
  if (!isTextInput(active)) return;
  if (!e.target.closest('input, textarea, select, button, a, label:not(.toggle)')) {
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
  `<button type="button" class="${t.income ? 'has-badge' : ''}" data-type="${t.id}" aria-pressed="${currentType === t.id}">${t.income ? '<span class="tile-badge">收入</span>' : ''}<span class="ico-wrap">${iconSVG(t)}</span><span class="lbl">${t.label}</span></button>`
).join('');
$('#typeGrid').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  const prevType = currentType;
  const nextType = b.dataset.type;
  if (!editing) localStorage.setItem(LAST_TYPE_KEY, nextType);
  setType(nextType);
  if (nextType === 'fuel' && prevType !== 'fuel') {
    if (num(F.amount.value) > 0) {
      const hasValidPrice = num(F.price.value) > 0;
      const base = (pricePrefilled && hasValidPrice)
        ? ['price']
        : fuelEdited.filter(x => x !== 'amount' && (x !== 'price' || hasValidPrice));
      fuelEdited = [...base, 'amount'].slice(-2);
      if (fuelEdited.length === 2) {
        derived = FUEL_KEYS.find(x => !fuelEdited.includes(x));
      } else if (derived === 'amount') {
        derived = 'liters';
      }
      markAuto();
    }
    recalcFuel();
  }
  saveDraftDebounced();
});

function setType(type) {
  currentType = type;
  const t = typeOf(type);
  document.querySelectorAll('#typeGrid button').forEach(b => {
    const active = b.dataset.type === type;
    b.classList.toggle('active', active);
    b.setAttribute('aria-pressed', String(active));
  });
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

let draftTimer = 0;
function hasUnsavedInput() {
  if (editing) return serializeForm() !== editSnapshot;
  return Boolean(
    F.amount.value.trim() ||
    F.odometer.value.trim() ||
    F.note.value.trim() ||
    (currentType === 'fuel' && (F.liters.value.trim() || (!pricePrefilled && F.price.value.trim())))
  );
}
function clearDraft() {
  clearTimeout(draftTimer);
  sessionStorage.removeItem(DRAFT_KEY);
}
function saveDraftDebounced() {
  if (editing) return;
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => {
    if (hasUnsavedInput()) sessionStorage.setItem(DRAFT_KEY, serializeForm());
    else sessionStorage.removeItem(DRAFT_KEY);
  }, 240);
}
function restoreDraft() {
  const raw = sessionStorage.getItem(DRAFT_KEY);
  if (!raw) return false;
  try {
    const d = JSON.parse(raw);
    if (!d || typeof d !== 'object') return false;
    const t = TYPES.some(x => x.id === d.type) ? d.type : savedType();
    currentType = t;
    F.date.value = d.date || today();
    F.amount.value = d.amount || '';
    F.price.value = d.price || '';
    F.liters.value = d.liters || '';
    F.odometer.value = d.odometer || '';
    F.full.checked = d.full !== false;
    F.note.value = d.note || '';
    pricePrefilled = false;
    fuelEdited = FUEL_KEYS.filter(k => num(F[k].value) > 0).slice(0, 2);
    derived = fuelEdited.length === 2 ? FUEL_KEYS.find(x => !fuelEdited.includes(x)) : 'liters';
    setType(t);
    return hasUnsavedInput();
  } catch {
    sessionStorage.removeItem(DRAFT_KEY);
    return false;
  }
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
  pricePrefilled = true;
  fuelEdited = ['price'];
  derived = 'liters';
  markAuto();
}

function markAuto() {
  form.querySelectorAll('[data-key]').forEach(el => {
    const isAuto = currentType === 'fuel' && el.dataset.key === derived;
    el.classList.toggle('auto', isAuto);
    const tag = el.querySelector('.auto-tag');
    if (tag) tag.hidden = !isAuto;
  });
}

function clearErrors() {
  form.querySelectorAll('.error').forEach(el => el.classList.remove('error'));
  form.querySelectorAll('[aria-invalid]').forEach(el => {
    el.removeAttribute('aria-invalid');
    el.removeAttribute('aria-describedby');
  });
  form.querySelectorAll('.field-msg').forEach(el => el.remove());
}

function fail(input, msg) {
  clearErrors();
  const box = input.closest('.field, .amount-frame');
  const cell = input.closest('.pair-cell');
  box.classList.add('error');
  if (cell) cell.classList.add('error');
  const msgId = `err-${input.name || 'field'}`;
  box.insertAdjacentHTML('afterend', `<p class="field-msg" id="${msgId}" role="alert">${esc(msg)}</p>`);
  input.setAttribute('aria-invalid', 'true');
  input.setAttribute('aria-describedby', msgId);
  input.focus();
}

function clearBoxError(target) {
  const box = target.closest('.field, .amount-frame');
  if (!box) return;
  box.classList.remove('error');
  box.querySelectorAll('.error').forEach(el => el.classList.remove('error'));
  box.querySelectorAll('[aria-invalid]').forEach(el => {
    el.removeAttribute('aria-invalid');
    el.removeAttribute('aria-describedby');
  });
  if (box.nextElementSibling?.classList.contains('field-msg')) box.nextElementSibling.remove();
}

form.addEventListener('input', e => {
  saveDraftDebounced();
  clearBoxError(e.target);
});
form.addEventListener('change', e => {
  saveDraftDebounced();
  clearBoxError(e.target);
});

function getLatestOdometer(excludeId = null) {
  let latestDate = '';
  let maxOdo = 0;
  for (const r of records) {
    if (!(r.odometer > 0) || (excludeId && r.id === excludeId)) continue;
    if (!latestDate) {
      latestDate = r.date;
      maxOdo = r.odometer;
    } else if (r.date === latestDate) {
      if (r.odometer > maxOdo) maxOdo = r.odometer;
    } else if (r.date < latestDate) {
      break;
    } else {
      latestDate = r.date;
      maxOdo = r.odometer;
    }
  }
  return maxOdo;
}

function updateOdoHint() {
  const maxOdo = getLatestOdometer(editing ? editing.id : null);
  const el = $('#odoHint');
  if (maxOdo > 0) {
    el.textContent = `上次 ${maxOdo.toLocaleString('zh-CN')} km`;
    el.hidden = false;
  } else {
    el.textContent = '';
    el.hidden = true;
  }
  F.odometer.placeholder = currentType === 'fuel' ? '必填' : '选填';
}

// 金额 = 单价 × 升数：记住最近输入的两个字段，自动算第三个；预填单价不锁定优先级
const FUEL_KEYS = ['amount', 'price', 'liters'];

function recalcFuel() {
  const v = { amount: num(F.amount.value), price: num(F.price.value), liters: num(F.liters.value) };
  const [x, y] = FUEL_KEYS.filter(k => k !== derived);
  if (!(v[x] > 0 && v[y] > 0)) {
    if (!fuelEdited.includes(derived)) {
      if (derived === 'price') pricePrefilled = false;
      F[derived].value = '';
    }
    return;
  }
  const out = derived === 'amount' ? v.price * v.liters
    : derived === 'liters' ? v.amount / v.price
    : v.amount / v.liters;
  if (out > 0) {
    if (derived === 'price') pricePrefilled = false;
    F[derived].value = round(out);
  }
}

FUEL_KEYS.forEach(k => F[k].addEventListener('input', () => {
  if (currentType !== 'fuel') return;
  if (k === 'price') pricePrefilled = false;
  const val = num(F[k].value);
  if (val > 0) {
    const base = pricePrefilled ? fuelEdited.filter(x => x !== 'price' && x !== k) : fuelEdited.filter(x => x !== k);
    fuelEdited = [...base, k].slice(-2);
    if (pricePrefilled && fuelEdited.length === 1 && !fuelEdited.includes('price')) {
      fuelEdited = ['price', k];
    }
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

function resetForm({ keepDraft = false } = {}) {
  editing = null;
  editSnapshot = '';
  pricePrefilled = false;
  derived = 'liters';
  fuelEdited = [];
  if (!keepDraft) clearDraft();
  form.reset();
  F.date.value = today();
  F.full.checked = true;
  $('#deleteBtn').hidden = true;
  $('#saveBtn').textContent = '保存';
  if (keepDraft && restoreDraft()) return true;
  setType(savedType());
  return false;
}

function startEdit(id) {
  const r = records.find(x => x.id === id);
  if (!r) return;
  listScroll = window.scrollY;
  editing = r;
  pricePrefilled = false;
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
  if (history.state && history.state.editId) history.replaceState({ editId: id }, '');
  else history.pushState({ editId: id }, '');
  show('add');
}

form.addEventListener('submit', e => {
  e.preventDefault();
  if (isTextInput(document.activeElement)) document.activeElement.blur();
});

async function saveRecord() {
  if (isSaving || pendingLeave) return;
  if (isTextInput(document.activeElement)) document.activeElement.blur();
  const amount = num(F.amount.value);
  const roundedAmount = amount !== null ? round(amount) : null;
  const odoRaw = F.odometer.value.trim();
  const odometer = num(odoRaw);
  if (!F.date.value) return fail(F.date, '选一下日期');
  if (!(roundedAmount > 0) || roundedAmount > 10000000) return fail(F.amount, '填上有效金额（至少 0.01 元）');
  if (odoRaw && (odometer === null || odometer <= 0 || !Number.isInteger(odometer))) {
    return fail(F.odometer, '里程请填正整数');
  }

  const rec = {
    id: editing ? editing.id : uid(),
    date: F.date.value,
    type: currentType,
    amount: roundedAmount,
    odometer: odometer || null,
    note: F.note.value.trim().slice(0, 120),
    createdAt: editing ? editing.createdAt : Date.now(),
  };
  if (currentType === 'fuel') {
    const priceRaw = F.price.value.trim();
    const litersRaw = F.liters.value.trim();
    const p = num(priceRaw);
    const l = num(litersRaw);
    if (priceRaw && !(p > 0)) return fail(F.price, '单价需大于 0');
    if (litersRaw && !(l > 0)) return fail(F.liters, '油量需大于 0');
    rec.price = p;
    rec.liters = l;
    if (!rec.liters && rec.price > 0) rec.liters = round(rec.amount / rec.price);
    if (!rec.price && rec.liters > 0) rec.price = round(rec.amount / rec.liters);
    rec.full = F.full.checked;
    if (!(rec.liters > 0)) return fail(F.liters, '单价和油量至少填一个');
    if (!(rec.odometer > 0)) return fail(F.odometer, '填上里程表读数，用来算油耗');
  }

  if (rec.odometer > 0) {
    const cmp = (a, b) => a.date.localeCompare(b.date) || (a.createdAt || 0) - (b.createdAt || 0);
    const byDate = records
      .filter(r => r.odometer > 0 && (!editing || r.id !== editing.id))
      .sort(cmp);
    const prev = byDate.filter(r => cmp(r, rec) < 0).pop();
    const next = byDate.find(r => cmp(r, rec) > 0);
    if (prev && rec.odometer < prev.odometer) {
      const diff = (prev.odometer - rec.odometer).toLocaleString('zh-CN');
      const ok = await confirmSheet(
        `填写的里程比 ${prev.date}（${prev.odometer.toLocaleString('zh-CN')} km）少了 ${diff} km，确定没少输数字吗？`,
        '仍然保存',
        false,
        { defaultFocus: 'cancel' }
      );
      if (!ok) return F.odometer.focus();
    } else if (next && rec.odometer > next.odometer) {
      const diff = (rec.odometer - next.odometer).toLocaleString('zh-CN');
      const ok = await confirmSheet(
        `填写的里程比后续 ${next.date}（${next.odometer.toLocaleString('zh-CN')} km）多了 ${diff} km，确定保存吗？`,
        '仍然保存',
        false,
        { defaultFocus: 'cancel' }
      );
      if (!ok) return F.odometer.focus();
    }
  }

  if (currentType === 'fuel' && rec.price > 0) {
    localStorage.setItem(LAST_PRICE_KEY, String(rec.price));
  }

  isSaving = true;
  const saveBtn = $('#saveBtn');
  saveBtn.disabled = true;
  saveBtn.textContent = '保存中…';
  try {
    const res = await safeDb(() => db.put(rec), '保存失败');
    if (!res.ok) return;
    const wasEdit = !!editing;
    const savedId = rec.id;
    const segLabel = typeOf(rec.type).label;
    const savedSnapshot = !wasEdit ? serializeForm() : '';
    if (wasEdit) {
      await refresh();
      backToList(false, savedId);
      toast('已保存修改');
      return;
    }
    resetForm();
    await refresh();
    const newSeg = fuel.byId.get(savedId);
    const msg = newSeg
      ? `已记 加油 ${money(rec.amount)} · 本箱 ${newSeg.l100.toFixed(2)} L/100km`
      : `已记 ${segLabel} ${money(rec.amount)}`;
    toast(msg, {
      ms: 5000,
      actionLabel: '撤销',
      onAction: async () => {
        const undoRes = await safeDb(() => db.remove(savedId), '撤销失败');
        if (!undoRes.ok) return;
        await refresh();
        if (savedSnapshot && !editing && !hasUnsavedInput()) {
          sessionStorage.setItem(DRAFT_KEY, savedSnapshot);
          restoreDraft();
        }
        toast('已撤销记录');
      },
    });
  } finally {
    isSaving = false;
    saveBtn.disabled = false;
    saveBtn.textContent = editing ? '保存修改' : '保存';
  }
}

$('#saveBtn').addEventListener('click', saveRecord);

async function requestLeaveEdit(fromPop = false, targetView = 'list') {
  if (pendingLeave) return;
  if (editing && serializeForm() !== editSnapshot) {
    const ok = await confirmSheet('修改还没保存，确定放弃吗？', '放弃修改', true);
    if (!ok) {
      if (fromPop && editing) history.pushState({ editId: editing.id }, '');
      return;
    }
  }
  backToList(fromPop, null, targetView);
}

$('#backBtn').addEventListener('click', () => requestLeaveEdit(false));
window.addEventListener('popstate', () => {
  if (pendingLeave) {
    const { savedId, targetView } = pendingLeave;
    pendingLeave = null;
    backToList(true, savedId, targetView);
    return;
  }
  if (editing) requestLeaveEdit(true);
});

$('#deleteBtn').addEventListener('click', async () => {
  if (!editing || isSaving || pendingLeave) return;
  const target = { ...editing };
  const t = typeOf(target.type);
  const msg = `确定删除 ${target.date} ${t.label} ${money(target.amount)}？`;
  if (!(await confirmSheet(msg, '删除记录', true))) return;
  if (!editing || isSaving || pendingLeave) return;
  isSaving = true;
  try {
    const res = await safeDb(() => db.remove(target.id), '删除失败');
    if (!res.ok) return;
    await refresh();
    backToList();
    toast(`已删除 ${t.label} ${money(target.amount)}`, {
      ms: 5000,
      actionLabel: '撤销',
      onAction: async () => {
        const undoRes = await safeDb(() => db.put(target), '恢复失败');
        if (!undoRes.ok) return;
        await refresh();
        toast('已恢复记录');
      },
    });
  } finally {
    isSaving = false;
  }
});

// ---------- 明细 ----------
function fmtDay(d, todayStr, yesterdayStr) {
  if (d === todayStr) return '今天';
  if (d === yesterdayStr) return '昨天';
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
    p.setAttribute('aria-pressed', String(active));
  });
}

function renderPeriodBar() {
  const bar = $('#periodBar');
  if (!filterPeriod) {
    bar.hidden = true;
    bar.innerHTML = '';
    return;
  }
  bar.hidden = false;
  bar.innerHTML = `<button type="button" class="period-chip" id="clearPeriodBtn" aria-label="清除时间筛选 ${esc(fmtPeriodLabel(filterPeriod))}"><span>${esc(fmtPeriodLabel(filterPeriod))}</span><span aria-hidden="true">×</span></button>`;
}

$('#periodBar').addEventListener('click', e => {
  if (!e.target.closest('#clearPeriodBtn')) return;
  filterPeriod = '';
  renderPeriodBar();
  renderList();
});

function renderFilterBar() {
  const pills = [{ id: '', label: '全部' }, ...TYPES.map(t => ({ id: t.id, label: t.label }))];
  $('#filterBar').innerHTML = pills.map(p =>
    `<button type="button" class="pill${filterType === p.id ? ' active' : ''}" data-filter="${p.id}" aria-pressed="${filterType === p.id}">${p.label}</button>`
  ).join('');
  syncFilterFade();
}
renderFilterBar();

$('#filterBar').addEventListener('scroll', syncFilterFade, { passive: true });
window.addEventListener('resize', () => { if (activeView === 'list') syncFilterFade(); });

let searchTimer = 0;
$('#searchInput').addEventListener('input', e => {
  searchQuery = e.target.value;
  $('#searchClear').hidden = !searchQuery;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(renderList, 120);
});

$('#searchClear').addEventListener('click', () => {
  clearTimeout(searchTimer);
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

function clearListFilters() {
  clearTimeout(searchTimer);
  filterType = '';
  filterPeriod = '';
  searchQuery = '';
  $('#searchInput').value = '';
  $('#searchClear').hidden = true;
  renderPeriodBar();
  syncFilterPills();
}

$('#list').addEventListener('click', e => {
  if (e.target.closest('[data-go="add"]')) return show('add');
  if (e.target.closest('[data-action="retry-init"]')) return initApp();
  if (e.target.closest('[data-action="reset-filter"]')) {
    clearListFilters();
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
    if (filterPeriod && !r.date.startsWith(filterPeriod)) return false;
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
  const todayStr = today();
  const yd = new Date();
  yd.setDate(yd.getDate() - 1);
  const yesterdayStr = fmtLocalDate(yd);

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
      const sub = [fmtDay(r.date, todayStr, yesterdayStr)];
      if (r.type === 'fuel') {
        if (r.price > 0) sub.push(`¥${Number(r.price).toFixed(2)}/L`);
        if (r.liters > 0) sub.push(`${r.liters}L${r.full ? ' 满' : ''}`);
      } else if (r.odometer) {
        sub.push(`${r.odometer.toLocaleString('zh-CN')}km`);
      }
      const fuelTag = seg ? `<span class="fuel-tag">${seg.l100.toFixed(2)} L/100km</span>` : '';
      html += `<button type="button" class="item" data-id="${esc(r.id)}">
        <span class="ico${isIncome(r) ? ' is-in' : ''}">${iconSVG(t)}</span>
        <div class="mid">
          <div class="item-title">${esc(t.label)}${r.note ? `<span class="item-note"> · ${esc(r.note)}</span>` : ''}</div>
          <div class="item-sub"><span class="item-sub-text">${esc(sub.join(' · '))}</span>${fuelTag}</div>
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

function toggleMonthBar(hit) {
  if (!hit || !lastSummary) return;
  const m = Number(hit.dataset.month);
  selectedMonth = selectedMonth === m ? -1 : m;
  renderMonthAndCats(true);
}

$('#monthChart').addEventListener('click', e => {
  toggleMonthBar(e.target.closest('.bar-hit'));
});

$('#monthChart').addEventListener('keydown', e => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const hit = e.target.closest('.bar-hit');
  if (!hit) return;
  e.preventDefault();
  toggleMonthBar(hit);
});

$('#chartReadout').addEventListener('click', e => {
  if (!e.target.closest('#clearMonthBtn')) return;
  selectedMonth = -1;
  renderMonthAndCats(true);
});

$('#fuelHelpBtn').addEventListener('click', () => {
  const box = $('#fuelHelpBox');
  const open = box.classList.toggle('collapsed') === false;
  $('#fuelHelpBtn').setAttribute('aria-expanded', String(open));
  box.setAttribute('aria-hidden', String(!open));
});

$('#statsEmpty').addEventListener('click', e => {
  if (e.target.closest('[data-go="add"]')) show('add');
});

$('#catList').addEventListener('click', e => {
  const btn = e.target.closest('.cat-btn');
  if (!btn) return;
  filterType = btn.dataset.cat;
  filterPeriod = selectedMonth >= 0
    ? `${selectedYear}-${String(selectedMonth + 1).padStart(2, '0')}`
    : selectedYear;
  renderPeriodBar();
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
    return `<button type="button" class="cat cat-btn" data-cat="${esc(id)}">
      <div class="top">
        <span class="cat-name">${t.label}<small class="cat-cnt">${cnt} 笔</small></span>
        <span class="cat-val"><b>${money(v)}</b><em>${pct.toFixed(1)}%</em><svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg></span>
      </div>
      <div class="track"><div class="fill" style="width:${pct.toFixed(1)}%"></div></div>
    </button>`;
  }).join('');
}

function renderMonthAndCats(reuseChart = false) {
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
  const existingSvg = reuseChart ? $('#monthChart svg.chart') : null;
  if (existingSvg) updateMonthChartSelection(existingSvg, selectedMonth);
  else $('#monthChart').innerHTML = monthChartSVG(months, selectedMonth);
}

function renderStats() {
  const years = getYears();
  if (!selectedYear || !years.includes(selectedYear)) {
    selectedYear = years[0];
    selectedMonth = -1;
  }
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
    s.activeMonths > 0 ? `<span class="kpi-chip">月均 ${money(s.expense / s.activeMonths)}（${s.activeMonths} 个月）</span>` : '<span class="kpi-chip">本年暂无支出记录</span>',
    ...(s.income > 0 ? [`<span class="kpi-chip inc">顺风车 +${money(s.income)}</span>`, `<span class="kpi-chip">净支出 ${money(net)}</span>`] : []),
  ];

  const fuelCard = avg
    ? { val: `${avg.l100.toFixed(2)}<small> L/100km</small>`, sub: `<span class="kpi-chip">油费 ¥${avg.costPerKm.toFixed(2)}/km</span><span class="kpi-chip">${segs.length} 段实测</span>` }
    : est
      ? { val: `${est.l100.toFixed(2)}<small> L/100km</small>`, sub: `<span class="kpi-chip">累计估算</span><span class="kpi-chip">油费 ¥${est.costPerKm.toFixed(2)}/km</span>` }
      : { val: '—', sub: '<span class="kpi-chip">记两次加油后计算</span>' };

  const distCard = dist > 0
    ? { val: `${dist.toLocaleString('zh-CN')}<small> km</small>`, sub: s.expense > 0 ? `<span class="kpi-chip">综合 ¥${(s.expense / dist).toFixed(2)}/km</span>` : `<span class="kpi-chip">共 ${s.expenseCount} 笔</span>` }
    : { val: '—', sub: '<span class="kpi-chip">记两次里程后计算</span>' };

  $('#statsSummary').innerHTML = `
    <div class="kpi-cell kpi-main">
      <div class="kpi-lbl">${year} 年支出</div>
      <div class="kpi-val">${money(s.expense)}</div>
      <div class="kpi-sub">${mainSub.join('')}</div>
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

  const yearEmpty = s.expense === 0 && s.income === 0 && segs.length === 0;
  $('#statsEmpty').hidden = !yearEmpty;
  $('#statsBody').hidden = yearEmpty;
  if (yearEmpty) {
    $('#statsEmpty').innerHTML = `<div class="empty">${year} 年还没有记账记录<br><button type="button" class="btn primary empty-btn" data-go="add">去记一笔</button></div>`;
    return;
  }

  renderMonthAndCats();

  $('#fuelList').innerHTML = segs.length
    ? `<table><thead><tr><th>日期</th><th>里程</th><th>油耗</th><th>油费</th></tr></thead><tbody>${
        segs.slice().reverse().map(x => `<tr><td>${x.date.slice(5)}</td><td>${x.distance.toLocaleString('zh-CN')} km</td><td class="strong">${x.l100.toFixed(2)} L</td><td>¥${x.costPerKm.toFixed(2)}/km</td></tr>`).join('')
      }</tbody></table>`
    : '<p class="hint inner-hint">连续记两次“加满”后生成区间表</p>';
}

// ---------- 设置与备份 ----------
function renderCarBadge(name) {
  const b = $('#carBadge');
  $('#carBadgeText').textContent = name || '设车名';
  b.classList.toggle('is-empty', !name);
  b.setAttribute('aria-label', name ? `当前车辆：${name}，点击修改` : '设置车辆名称');
}

$('#carBadge').addEventListener('click', () => {
  show('settings');
  requestAnimationFrame(() => $('#carName').focus());
});

function renderMetaStrip() {
  const maxOdo = getLatestOdometer();
  $('#metaStrip').innerHTML = `
    <div><span>累计记录</span><b>${records.length} 笔</b></div>
    <div><span>最新里程</span><b>${maxOdo ? maxOdo.toLocaleString('zh-CN') + ' km' : '—'}</b></div>
  `;
}

$('#carName').addEventListener('change', async e => {
  const v = e.target.value.trim().slice(0, 24);
  e.target.value = v;
  const res = await safeDb(() => db.setMeta('carName', v), '保存车名失败');
  if (!res.ok) return;
  renderCarBadge(v);
  toast(v ? '已保存车辆名称' : '已清除车辆名称');
});

async function renderBackupInfo() {
  const res = await safeDb(() => db.getMeta('lastBackup'), '读取备份状态失败');
  if (!res.ok) return;
  const t = res.data;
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

async function runExportJson() {
  const metaRes = await safeDb(() => db.getMeta('carName'), '读取车名失败');
  const settings = { carName: (metaRes.ok && metaRes.data) || '' };
  const ok = await saveFile(`车账本备份_${stamp()}.json`, toJSON(records, settings), 'application/json');
  if (ok) {
    await safeDb(() => db.setMeta('lastBackup', Date.now()), '更新备份时间失败');
    renderBackupInfo();
    toast('备份已导出');
  }
  return ok;
}

$('#exportJson').addEventListener('click', runExportJson);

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
    const { records: recs, settings, exportedAt } = parseJSON(await file.text());
    const parts = [];
    if (exportedAt) {
      const d = new Date(exportedAt);
      if (!Number.isNaN(d.getTime())) parts.push(`备份时间 ${d.toLocaleDateString('zh-CN')}`);
    }
    const safeName = typeof settings.carName === 'string' ? settings.carName.trim().slice(0, 24) : '';
    if (safeName) parts.push(`车辆「${safeName}」`);
    const metaDesc = parts.length ? `（${parts.join('，')}）` : '';
    const msg = `备份中有 ${recs.length} 条记录${metaDesc}。恢复后将替换当前全部 ${records.length} 条记录，确定继续？`;
    if (!(await confirmSheet(msg, '替换并恢复', true))) return;
    const res = await safeDb(() => db.replaceAll(recs), '恢复失败');
    if (!res.ok) return;
    if (settings.carName !== undefined) {
      await safeDb(() => db.setMeta('carName', safeName), '保存车名失败');
      $('#carName').value = safeName;
      renderCarBadge(safeName);
    }
    clearListFilters();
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
  const ans = await confirmSheet(
    `将永久删除全部 ${records.length} 条记录，且无法恢复。建议先导出备份。确定清空？`,
    '清空全部数据',
    true,
    { defaultFocus: 'cancel', extraLabel: '先导出备份' }
  );
  if (ans === 'export') { await runExportJson(); return; }
  if (ans !== true) return;
  const res = await safeDb(() => db.clear(), '清空失败');
  if (!res.ok) return;
  clearListFilters();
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
  const res = await safeDb(() => db.getAll(), '读取记录失败');
  if (!res.ok) return false;
  records = res.data.sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt || 0) - (a.createdAt || 0));
  fuel = computeFuel(records);
  dirty.list = true;
  dirty.stats = true;
  if (activeView === 'list') { renderList(); dirty.list = false; }
  if (activeView === 'stats') { renderStats(); dirty.stats = false; }
  if (activeView === 'settings') renderMetaStrip();
  updateOdoHint();
  if (!hasUnsavedInput()) prefillFuelPrice();
  renderBackupInfo();
  return true;
}

async function initApp() {
  const restored = resetForm({ keepDraft: true });
  const carRes = await safeDb(() => db.getMeta('carName'), '读取设置失败');
  const carName = (carRes.ok && carRes.data) || '';
  $('#carName').value = carName;
  renderCarBadge(carName);
  const ok = await refresh();
  document.body.classList.remove('is-loading');
  if (!ok) {
    dirty.list = false;
    $('#list').innerHTML = '<div class="empty">本地数据库读取失败<br><button type="button" class="btn primary empty-btn" data-action="retry-init">重试</button></div>';
  } else if (restored) {
    toast('已恢复上次未保存草稿');
  }
}

initApp();

const isLocal = location.protocol === 'file:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
if ('serviceWorker' in navigator && !isLocal) {
  if (navigator.serviceWorker.controller) {
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (pendingSwRefresh) return;
      if (editing || hasUnsavedInput()) {
        pendingSwRefresh = true;
        toast('有新版本可用，保存后点此刷新', {
          ms: 8000,
          actionLabel: '刷新',
          onAction: () => location.reload(),
        });
        return;
      }
      pendingSwRefresh = true;
      location.reload();
    });
  }
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
