import * as db from './db.js';
import { TYPES, typeOf, isIncome, iconSVG } from './types.js';
import { computeFuel, computeOverall, averageFuel } from './fuel.js';
import { summarize, computeYearDistance, monthChartSVG, updateMonthChartSelection, fuelTrendSVG } from './stats.js';
import { saveFile, toJSON, parseJSON, toCSV } from './backup.js';

const $ = sel => document.querySelector(sel);
const form = $('#form');
const F = form.elements;

let records = [];
let fuel = { segments: [], byId: new Map() };
const LAST_TYPE_KEY = 'lastType';
const LAST_PRICE_KEY = 'lastFuelPrice';
const DRAFT_KEY = 'carCostDraft';
const THEME_KEY = 'carCostTheme';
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
let editReturnView = 'list'; // 编辑退出后默认返回的视图（list / stats）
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
const moneyHTML = (v, prefix = '') => {
  const n = Math.round(v * 100) / 100;
  const abs = Math.abs(n).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const [intPart, decPart] = abs.split('.');
  const sign = n < 0 ? '-' : prefix;
  return `${sign}¥${intPart}<span class="dec">.${decPart}</span>`;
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
const dateOffset = days => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return fmtLocalDate(d);
};
const today = () => dateOffset(0);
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

// ---------- 外观主题切换（跟随系统 / 浅色 / 深色） ----------
const darkMedia = window.matchMedia('(prefers-color-scheme: dark)');
function getThemeMode() {
  try {
    const v = localStorage.getItem(THEME_KEY);
    return v === 'light' || v === 'dark' ? v : 'auto';
  } catch {
    return 'auto';
  }
}
function syncThemeMeta(mode) {
  const isDark = mode === 'dark' || (mode === 'auto' && darkMedia.matches);
  const meta = $('#themeColorMeta');
  if (meta) meta.content = isDark ? '#0b0d12' : '#f4f5f7';
}
function applyTheme(mode, persist = true) {
  const safeMode = mode === 'light' || mode === 'dark' ? mode : 'auto';
  if (safeMode === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = safeMode;
  if (persist) {
    try { localStorage.setItem(THEME_KEY, safeMode); } catch {}
  }
  syncThemeMeta(safeMode);
  document.querySelectorAll('#themeSwitch button[data-theme-val]').forEach(btn => {
    btn.setAttribute('aria-checked', String(btn.dataset.themeVal === safeMode));
  });
}
applyTheme(getThemeMode(), false);
darkMedia.addEventListener('change', () => {
  if (getThemeMode() === 'auto') syncThemeMeta('auto');
});
$('#themeSwitch').addEventListener('click', e => {
  const btn = e.target.closest('button[data-theme-val]');
  if (!btn) return;
  applyTheme(btn.dataset.themeVal);
});
$('#themeSwitch').addEventListener('keydown', e => {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  const btns = [...document.querySelectorAll('#themeSwitch button[data-theme-val]')];
  const idx = btns.indexOf(document.activeElement);
  if (idx < 0) return;
  e.preventDefault();
  const next = btns[(idx + (e.key === 'ArrowRight' ? 1 : -1) + btns.length) % btns.length];
  next.focus();
  applyTheme(next.dataset.themeVal);
});

// ---------- 页头滚动高亮与吸顶偏移同步 ----------
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
function syncTopbarScroll() {
  $('#pageHeader').classList.toggle('scrolled', window.scrollY > 8);
}
function syncHeaderHeight() {
  const h = $('#pageHeader')?.offsetHeight;
  if (h > 0) document.documentElement.style.setProperty('--header-h', `${h}px`);
}
let scrollRaf = 0;
window.addEventListener('scroll', () => {
  if (scrollRaf) return;
  scrollRaf = requestAnimationFrame(() => { scrollRaf = 0; syncTopbarScroll(); });
}, { passive: true });
window.addEventListener('resize', syncHeaderHeight, { passive: true });
syncHeaderHeight();

// 水平容器平滑居中滚动（不依赖 scrollIntoView，避免干扰外层视口）
function centerHorizontalChild(container, child) {
  if (!container || !child) return;
  const target = child.offsetLeft - (container.clientWidth - child.offsetWidth) / 2;
  container.scrollTo({
    left: Math.max(0, target),
    behavior: reducedMotion.matches ? 'auto' : 'smooth',
  });
}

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
  const navView = isEdit ? editReturnView : view;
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
    requestAnimationFrame(() => { syncHeaderHeight(); syncFilterFade(); });
  }
  if (view === 'stats' && dirty.stats) { renderStats(); dirty.stats = false; }
  if (view === 'settings') renderMetaStrip();
  window.scrollTo(0, scrollY);
  syncHeaderHeight();
  syncTopbarScroll();
}

function backToList(fromPop = false, savedId = null, targetView = null) {
  const dest = targetView || editReturnView || 'list';
  if (!fromPop && history.state && history.state.editId) {
    pendingLeave = { savedId, targetView: dest };
    history.back();
    return;
  }
  pendingLeave = null;
  const savedScroll = listScroll;
  resetForm({ keepDraft: true });
  editReturnView = 'list';
  if (dest !== 'list') {
    show(dest, savedScroll);
    return;
  }
  show('list', savedId ? 0 : savedScroll);
  if (savedId) {
    requestAnimationFrame(() => {
      const row = document.querySelector(`#list .item[data-id="${CSS.escape(savedId)}"]`);
      if (row) {
        const rect = row.getBoundingClientRect();
        const targetTop = Math.max(0, rect.top + window.scrollY - window.innerHeight / 2 + rect.height / 2);
        window.scrollTo({ top: targetTop, behavior: reducedMotion.matches ? 'auto' : 'smooth' });
        row.classList.add('just-saved');
        setTimeout(() => row.classList.remove('just-saved'), 1150);
      } else {
        window.scrollTo(0, savedScroll);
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
  `<button type="button" data-type="${t.id}" data-cat="${t.id}" aria-pressed="${currentType === t.id}">${t.income ? '<span class="tile-badge">收</span>' : ''}<span class="ico-wrap">${iconSVG(t)}</span><span class="lbl">${t.label}</span></button>`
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
  updateOdoLive();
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
  $('#amountFrame').dataset.cat = type;
  $('#amountLabel').textContent = t.income ? '收入金额' : '金额';
  $('#amountTypePill').textContent = t.income ? `${t.label} · 收入` : t.label;
  $('#amountBox').classList.toggle('is-income', !!t.income);
  markAuto();
  clearErrors();
  updateOdoHint();
  if (isFuel) prefillFuelPrice();
  syncAmountClear();
  renderNoteChips();
  updateOdoLive();
}

function syncAmountClear() {
  $('#amountClear').hidden = !F.amount.value.trim();
}

$('#amountBox').addEventListener('click', e => {
  if (!e.target.closest('button, input, label')) F.amount.focus();
});

$('#amountClear').addEventListener('click', () => {
  F.amount.value = '';
  fuelEdited = fuelEdited.filter(x => x !== 'amount');
  if (currentType === 'fuel') {
    if (fuelEdited.length === 2) derived = FUEL_KEYS.find(x => !fuelEdited.includes(x));
    else if (derived !== 'amount') recalcFuel();
    markAuto();
  }
  syncAmountClear();
  clearBoxError(F.amount);
  updateOdoLive();
  saveDraftDebounced();
  F.amount.focus();
});

// 快捷日期胶囊（今天 / 昨天）
function syncQuickDateChips() {
  const val = F.date.value;
  const t0 = dateOffset(0);
  const t1 = dateOffset(-1);
  document.querySelectorAll('.quick-date-group .quick-chip').forEach(btn => {
    const off = Number(btn.dataset.dateOffset);
    const active = (off === 0 && val === t0) || (off === -1 && val === t1);
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
}
document.querySelector('.quick-date-group').addEventListener('click', e => {
  const btn = e.target.closest('.quick-chip');
  if (!btn) return;
  F.date.value = dateOffset(Number(btn.dataset.dateOffset));
  syncQuickDateChips();
  clearBoxError(F.date);
  updateOdoLive();
  saveDraftDebounced();
});
F.date.addEventListener('change', () => {
  syncQuickDateChips();
  updateOdoLive();
});

// 智能历史常用备注标签（基于用户真实历史记录按当前类别动态提取）
function renderNoteChips() {
  const wrap = $('#noteChips');
  const counts = new Map();
  for (const r of records) {
    if (r.type !== currentType) continue;
    const n = (r.note || '').trim();
    if (!n) continue;
    const prev = counts.get(n);
    if (prev) prev.count += 1;
    else counts.set(n, { note: n, count: 1, latest: r.date });
  }
  const top = [...counts.values()]
    .sort((a, b) => b.count - a.count || b.latest.localeCompare(a.latest))
    .slice(0, 6);
  if (!top.length) {
    wrap.hidden = true;
    wrap.innerHTML = '';
    return;
  }
  const cur = F.note.value.trim();
  wrap.hidden = false;
  wrap.innerHTML = top.map(x => {
    const active = cur === x.note;
    return `<button type="button" class="note-chip${active ? ' active' : ''}" data-cat="${esc(currentType)}" data-note="${esc(x.note)}" aria-pressed="${active}">${esc(x.note)}</button>`;
  }).join('');
}
function syncNoteChipsActive() {
  const cur = F.note.value.trim();
  document.querySelectorAll('#noteChips .note-chip').forEach(btn => {
    const active = btn.dataset.note === cur;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
}
$('#noteChips').addEventListener('click', e => {
  const btn = e.target.closest('.note-chip');
  if (!btn) return;
  const val = btn.dataset.note;
  F.note.value = F.note.value.trim() === val ? '' : val;
  syncNoteChipsActive();
  clearBoxError(F.note);
  saveDraftDebounced();
});
F.note.addEventListener('input', syncNoteChipsActive);

// 实时里程差与预估本箱油耗预览
function updateOdoLive() {
  const bar = $('#odoLive');
  const odo = num(F.odometer.value);
  if (!(odo > 0) || !Number.isInteger(odo)) {
    bar.hidden = true;
    bar.innerHTML = '';
    return;
  }
  const curDate = F.date.value || today();
  const curCreated = editing ? (editing.createdAt || 0) : Date.now();
  const excludeId = editing ? editing.id : null;
  const cmp = (a, b) => a.date.localeCompare(b.date) || (a.createdAt || 0) - (b.createdAt || 0);
  const probe = { date: curDate, createdAt: curCreated };

  const orderedOdo = records
    .filter(r => r.odometer > 0 && (!excludeId || r.id !== excludeId))
    .sort(cmp);
  const prev = orderedOdo.filter(r => cmp(r, probe) < 0).pop();
  const next = orderedOdo.find(r => cmp(r, probe) > 0);

  const pills = [];
  if (prev) {
    const diff = odo - prev.odometer;
    if (diff < 0) {
      pills.push(`<span class="odo-pill warn">比 ${prev.date.slice(5)} 少 ${Math.abs(diff).toLocaleString('zh-CN')} km，请核对</span>`);
    } else {
      pills.push(`<span class="odo-pill ok">较上次 +${diff.toLocaleString('zh-CN')} km</span>`);
    }
  }
  if (next && odo > next.odometer) {
    const diff = odo - next.odometer;
    pills.push(`<span class="odo-pill warn">比后续 ${next.date.slice(5)} 多 ${diff.toLocaleString('zh-CN')} km</span>`);
  }

  // 加油模式实时预估本箱油耗（完整还原加满法累加链）
  if (currentType === 'fuel') {
    const amt = num(F.amount.value);
    const pr = num(F.price.value);
    let l = num(F.liters.value);
    if (!(l > 0) && amt > 0 && pr > 0) l = round(amt / pr);
    if (l > 0) {
      if (F.full.checked) {
        const byChrono = (a, b) =>
          a.date.localeCompare(b.date) ||
          (a.odometer || 0) - (b.odometer || 0) ||
          (a.createdAt || 0) - (b.createdAt || 0);
        const priorFuels = records
          .filter(r => r.type === 'fuel' && r.odometer > 0 && r.liters > 0 && (!excludeId || r.id !== excludeId) && cmp(r, probe) < 0)
          .sort(byChrono);
        let base = null, prevFuelOdo = null, accLiters = 0;
        for (const r of priorFuels) {
          if (base && (r.odometer < prevFuelOdo || (r.full && r.odometer <= base.odometer))) {
            base = r.full ? r : null;
            prevFuelOdo = r.full ? r.odometer : null;
            accLiters = 0;
            continue;
          }
          if (base) { accLiters += r.liters; prevFuelOdo = r.odometer; }
          if (r.full) { base = r; prevFuelOdo = r.odometer; accLiters = 0; }
        }
        if (base && odo > base.odometer && (!prevFuelOdo || odo >= prevFuelOdo)) {
          const segDist = odo - base.odometer;
          const estL100 = ((accLiters + l) / segDist) * 100;
          if (estL100 > 0 && estL100 < 99) {
            pills.push(`<span class="odo-pill fuel">预计本箱 ${estL100.toFixed(2)} L/100km</span>`);
          }
        }
      } else {
        pills.push('<span class="odo-pill">未加满 · 油量将并入下次加满</span>');
      }
    }
  }

  if (!pills.length) {
    bar.hidden = true;
    bar.innerHTML = '';
    return;
  }
  bar.hidden = false;
  bar.innerHTML = pills.join('');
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
    syncQuickDateChips();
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
  if (e.target === F.amount) syncAmountClear();
  if (e.target === F.date) { syncQuickDateChips(); updateOdoLive(); }
  if (e.target === F.odometer) updateOdoLive();
});
form.addEventListener('change', e => {
  saveDraftDebounced();
  clearBoxError(e.target);
  if (e.target === F.full) updateOdoLive();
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
    syncAmountClear();
    return;
  }
  const out = derived === 'amount' ? v.price * v.liters
    : derived === 'liters' ? v.amount / v.price
    : v.amount / v.liters;
  if (out > 0) {
    if (derived === 'price') pricePrefilled = false;
    F[derived].value = round(out);
  }
  syncAmountClear();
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
  updateOdoLive();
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
  syncQuickDateChips();
  setType(savedType());
  return false;
}

function startEdit(id, returnView = 'list') {
  const r = records.find(x => x.id === id);
  if (!r) return;
  listScroll = window.scrollY;
  editReturnView = returnView;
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
  syncQuickDateChips();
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

async function requestLeaveEdit(fromPop = false, targetView = null) {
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
    `<button type="button" class="pill${filterType === p.id ? ' active' : ''}" data-filter="${p.id}"${p.id ? ` data-cat="${p.id}"` : ''} aria-pressed="${filterType === p.id}">${p.id ? '<span class="pill-dot" aria-hidden="true"></span>' : ''}${p.label}</button>`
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
  centerHorizontalChild($('#filterBar'), b);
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

$('#listSummary').addEventListener('click', e => {
  if (e.target.closest('[data-action="reset-filter"]')) {
    clearListFilters();
    renderList();
  }
});

$('#list').addEventListener('click', e => {
  if (e.target.closest('[data-go="add"]')) return show('add');
  if (e.target.closest('[data-action="retry-init"]')) return initApp();
  if (e.target.closest('[data-action="reset-filter"]')) {
    clearListFilters();
    renderList();
    return;
  }
  const b = e.target.closest('.item');
  if (b) startEdit(b.dataset.id, 'list');
});

function renderListSummary(list, hasFilter) {
  const box = $('#listSummary');
  if (!list.length) {
    box.hidden = true;
    box.innerHTML = '';
    return;
  }
  const out = list.filter(r => !isIncome(r)).reduce((a, r) => a + r.amount, 0);
  const inc = list.filter(isIncome).reduce((a, r) => a + r.amount, 0);
  const onlyIncome = out === 0 && inc > 0;
  const isFuelFocus = filterType === 'fuel' || (hasFilter && list.every(r => r.type === 'fuel'));

  let label = hasFilter ? `筛选结果 · ${list.length} 笔` : `全部记录 · ${list.length} 笔`;
  if (filterType && !searchQuery.trim() && !filterPeriod) {
    label = `${typeOf(filterType).label} · 共 ${list.length} 笔`;
  }

  const mainVal = onlyIncome
    ? `<span class="summary-main is-in">${moneyHTML(inc, '+')}</span>`
    : `<span class="summary-main">${moneyHTML(out)}</span>`;

  const subParts = [];
  if (!onlyIncome && inc > 0) {
    subParts.push(`<span class="inc">收入 +${money(inc)}</span>`);
    subParts.push(`<span>净支出 ${money(out - inc)}</span>`);
  }
  if (isFuelFocus) {
    const totalLiters = list.reduce((a, r) => a + (r.liters > 0 ? r.liters : 0), 0);
    if (totalLiters > 0) {
      subParts.push(`<span class="fuel-stat">${round(totalLiters, 1)} L</span>`);
      subParts.push(`<span>均价 ¥${(out / totalLiters).toFixed(2)}/L</span>`);
    }
  }

  box.hidden = false;
  box.innerHTML = `
    <div class="summary-top">
      <span class="summary-label">${esc(label)}</span>
      ${hasFilter ? '<button type="button" class="summary-reset" data-action="reset-filter">重置筛选</button>' : ''}
    </div>
    <div class="summary-metrics">
      ${mainVal}
      ${subParts.length ? `<span class="summary-sub">${subParts.join('')}</span>` : ''}
    </div>`;
}

function renderList() {
  const q = searchQuery.trim().toLowerCase();
  const hasFilter = Boolean(filterType || filterPeriod || q);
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
  renderListSummary(list, hasFilter);
  if (!list.length) {
    $('#list').innerHTML = records.length
      ? '<div class="empty">没有匹配的记录<br><button type="button" class="btn empty-btn" data-action="reset-filter">清除筛选条件</button></div>'
      : '<div class="empty">还没有记录<br><button type="button" class="btn primary empty-btn" data-go="add">去记一笔</button></div>';
    return;
  }
  const todayStr = today();
  const yesterdayStr = dateOffset(-1);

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
        if (r.liters > 0) sub.push(`${r.liters}L`);
      } else if (r.odometer) {
        sub.push(`${r.odometer.toLocaleString('zh-CN')}km`);
      }
      const fullBadge = r.type === 'fuel' && r.full ? '<span class="full-badge">满</span>' : '';
      const fuelTag = seg ? `<span class="fuel-tag">${seg.l100.toFixed(2)} L/100km</span>` : '';
      html += `<button type="button" class="item" data-id="${esc(r.id)}">
        <span class="ico" data-cat="${esc(r.type)}">${iconSVG(t)}</span>
        <div class="mid">
          <div class="item-title">${esc(t.label)}${r.note ? `<span class="item-note"> · ${esc(r.note)}</span>` : ''}</div>
          <div class="item-sub"><span class="item-sub-text">${esc(sub.join(' · '))}</span>${fullBadge}${fuelTag}</div>
        </div>
        <span class="item-right">
          <span class="amt${isIncome(r) ? ' in' : ''}">${isIncome(r) ? '+' : ''}${money(r.amount)}</span>
          <svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>
        </span>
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
    centerHorizontalChild($('#filterBar'), $('#filterBar .pill.active'));
    syncFilterFade();
  });
});

$('#fuelList').addEventListener('click', e => {
  const row = e.target.closest('.fuel-seg-row');
  if (row) startEdit(row.dataset.id, 'stats');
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
        <span class="cat-lead">
          <span class="cat-ico">${iconSVG(t)}</span>
          <span class="cat-name">${t.label}<small class="cat-cnt">${cnt} 笔</small></span>
        </span>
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
    const incSpan = mData.income > 0 ? `<span class="inc-readout">收 +${money(mData.income)}</span>` : '';
    $('#chartReadout').innerHTML = `<strong>${selectedMonth + 1}月</strong> ${money(mData.expense)}${incSpan}<button type="button" class="chart-reset" id="clearMonthBtn">看全年</button>`;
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
    ? { val: `${avg.l100.toFixed(2)}<small>L/100km</small>`, sub: `<span class="kpi-chip">油费 ¥${avg.costPerKm.toFixed(2)}/km</span><span class="kpi-chip">${segs.length} 段实测</span>` }
    : est
      ? { val: `${est.l100.toFixed(2)}<small>L/100km</small>`, sub: `<span class="kpi-chip">累计估算</span><span class="kpi-chip">油费 ¥${est.costPerKm.toFixed(2)}/km</span>` }
      : { val: '—', sub: '<span class="kpi-chip">记两次加油后计算</span>' };

  const distCard = dist > 0
    ? { val: `${dist.toLocaleString('zh-CN')}<small>km</small>`, sub: s.expense > 0 ? `<span class="kpi-chip">综合 ¥${(s.expense / dist).toFixed(2)}/km</span>` : `<span class="kpi-chip">共 ${s.expenseCount} 笔</span>` }
    : { val: '—', sub: '<span class="kpi-chip">记两次里程后计算</span>' };

  $('#statsSummary').innerHTML = `
    <div class="kpi-cell kpi-main">
      <div class="kpi-lbl">${year} 年总支出</div>
      <div class="kpi-val">${moneyHTML(s.expense)}</div>
      <div class="kpi-sub">${mainSub.join('')}</div>
    </div>
    <div class="kpi-cell">
      <div class="kpi-lbl"><span class="kpi-dot fuel" aria-hidden="true"></span>百公里油耗</div>
      <div class="kpi-val">${fuelCard.val}</div>
      <div class="kpi-sub">${fuelCard.sub}</div>
    </div>
    <div class="kpi-cell">
      <div class="kpi-lbl"><span class="kpi-dot dist" aria-hidden="true"></span>本年里程</div>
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

  // 油耗趋势折线图
  const trendBox = $('#fuelTrend');
  if (segs.length >= 2 && avg) {
    const minL = Math.min(...segs.map(x => x.l100));
    const maxL = Math.max(...segs.map(x => x.l100));
    trendBox.innerHTML = `
      <div class="trend-wrap">
        <div class="trend-legend">
          <span>${segs.length} 段加满趋势（L/100km）</span>
          <span>
            <span class="trend-pill best"><i></i>最低 ${minL.toFixed(2)}</span>
            &nbsp;·&nbsp;
            <span class="trend-pill high"><i></i>最高 ${maxL.toFixed(2)}</span>
          </span>
        </div>
        ${fuelTrendSVG(segs, avg.l100)}
      </div>`;
  } else {
    trendBox.innerHTML = '';
  }

  // 可点击加满区间列表
  if (segs.length) {
    const rowsHtml = segs.slice().reverse().map(x => {
      let deltaBadge = '';
      if (segs.length >= 2 && avg) {
        const diff = x.l100 - avg.l100;
        if (Math.abs(diff) >= 0.15) {
          deltaBadge = `<span class="seg-delta ${diff < 0 ? 'good' : 'high'}">${diff > 0 ? '+' : ''}${diff.toFixed(1)}</span>`;
        }
      }
      return `<button type="button" class="fuel-seg-row" data-id="${esc(x.id)}" aria-label="${x.date} 行驶 ${x.distance} 公里，油耗 ${x.l100.toFixed(2)} 升，点击编辑">
        <span>${x.date.slice(5)}</span>
        <span class="fuel-seg-dist">${x.distance.toLocaleString('zh-CN')} km</span>
        <span class="fuel-seg-l100">${x.l100.toFixed(2)} L${deltaBadge}</span>
        <span class="fuel-seg-cost">¥${x.costPerKm.toFixed(2)}/km</span>
        <svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>
      </button>`;
    }).join('');
    $('#fuelList').innerHTML = `<div class="fuel-seg-list"><div class="fuel-seg-head"><span>日期</span><span>里程</span><span>油耗</span><span>油费</span><span></span></div>${rowsHtml}</div>`;
  } else {
    $('#fuelList').innerHTML = '<p class="hint inner-hint">连续记两次“加满”后生成区间趋势与明细</p>';
  }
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
  notice.textContent = t ? `已 ${days} 天没备份，建议尽快导出 ›` : '还没有导出过备份，点此前往 ›';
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
  renderNoteChips();
  updateOdoLive();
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
  syncHeaderHeight();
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
