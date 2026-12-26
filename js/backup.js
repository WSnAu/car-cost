import { TYPES, typeOf, isIncome } from './types.js';

const isMobile = () => /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) ||
  (navigator.maxTouchPoints > 1 && /Mac/.test(navigator.userAgent));

// 手机上调用系统分享面板（可“存储到文件”），电脑上直接下载
export async function saveFile(name, text, mime) {
  const file = new File([text], name, { type: mime });
  if (isMobile() && navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return true; }
    catch (e) { if (e.name === 'AbortError') return false; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  return true;
}

export function toJSON(records, settings) {
  return JSON.stringify({ app: 'car-cost', version: 1, exportedAt: new Date().toISOString(), settings, records }, null, 1);
}

function isValidDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const VALID_TYPE_IDS = new Set(TYPES.map(t => t.id));
const posNumOrNull = v => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);

export function parseJSON(text) {
  const data = JSON.parse(text);
  const raw = Array.isArray(data) ? data : data?.records;
  if (!Array.isArray(raw)) throw new Error('文件中没有记录数据');
  const records = raw.map(r => {
    if (!r || typeof r.id !== 'string' || !r.id.trim() || !isValidDate(r.date) ||
        typeof r.type !== 'string' || typeof r.amount !== 'number' || !Number.isFinite(r.amount) || r.amount <= 0) {
      throw new Error('备份文件格式不正确');
    }
    const type = VALID_TYPE_IDS.has(r.type) ? r.type : 'other';
    const createdAt = typeof r.createdAt === 'number' && Number.isFinite(r.createdAt) ? r.createdAt : Date.now();
    const out = {
      id: r.id.trim(),
      date: r.date,
      type,
      amount: r.amount,
      odometer: posNumOrNull(r.odometer),
      note: typeof r.note === 'string' ? r.note.slice(0, 120) : '',
      createdAt,
    };
    if (type === 'fuel') {
      out.price = posNumOrNull(r.price);
      out.liters = posNumOrNull(r.liters);
      out.full = r.full !== false;
    }
    return out;
  });
  const settings = data && !Array.isArray(data) && data.settings && typeof data.settings === 'object' ? data.settings : {};
  const exportedAt = data && !Array.isArray(data) && typeof data.exportedAt === 'string' ? data.exportedAt : null;
  return { records, settings, exportedAt };
}

export function toCSV(records, fuelById) {
  const head = ['日期', '类型', '收支', '金额', '单价', '升数', '里程表', '是否加满', '段油耗(L/100km)', '备注'];
  const rows = [...records]
    .sort((a, b) =>
      a.date.localeCompare(b.date) ||
      (a.odometer || 0) - (b.odometer || 0) ||
      (a.createdAt || 0) - (b.createdAt || 0))
    .map(r => {
    const seg = fuelById.get(r.id);
    return [
      r.date, typeOf(r.type).label, isIncome(r) ? '收入' : '支出', r.amount.toFixed(2),
      r.price ?? '', r.liters ?? '', r.odometer ?? '',
      r.type === 'fuel' ? (r.full ? '是' : '否') : '',
      seg ? seg.l100.toFixed(2) : '', r.note || '',
    ];
  });
  const esc = (v, idx) => {
    let s = String(v);
    if (idx === 9 && /^[\t\r ]*[=+\-@]/.test(s)) s = "'" + s;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return '\uFEFF' + [head, ...rows].map(r => r.map((v, i) => esc(v, i)).join(',')).join('\r\n');
}
