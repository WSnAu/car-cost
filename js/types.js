// 费用类型定义：统一线性 SVG 图标 + 语义色
export const TYPES = [
  {
    id: 'fuel', label: '加油', color: '#ea580c',
    svg: '<path d="M5 20V6a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v14M4 20h12M7.5 8h5v4h-5zM15 9h1.5a1.5 1.5 0 0 1 1.5 1.5V16a1.5 1.5 0 0 0 3 0v-6l-2-2"/>',
  },
  {
    id: 'toll', label: '高速费', color: '#2563eb',
    svg: '<path d="M6 20 9.5 4M18 20 14.5 4M12 6.5v2M12 11.5v2M12 16.5v2"/>',
  },
  {
    id: 'maintenance', label: '保养维修', color: '#475569',
    svg: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4l-5 5a1.5 1.5 0 1 0 2.1 2.1l5-5a4 4 0 0 0 5.4-5.4l-2.3 2.3-2.1-2.1 2.3-2.3z"/>',
  },
  {
    id: 'insurance', label: '保险', color: '#059669',
    svg: '<path d="M12 3 5 6v5.5c0 4.6 3 8.1 7 9.5 4-1.4 7-4.9 7-9.5V6l-7-3z"/><path d="m9.2 12.2 1.9 1.9 3.9-4"/>',
  },
  {
    id: 'parking', label: '停车', color: '#7c3aed',
    svg: '<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M10 16V8h3a2.5 2.5 0 0 1 0 5h-3"/>',
  },
  {
    id: 'wash', label: '洗车', color: '#0891b2',
    svg: '<path d="M12 3.5c-3.2 4.3-5.5 7.3-5.5 10a5.5 5.5 0 1 0 11 0c0-2.7-2.3-5.7-5.5-10z"/><path d="M10 14.5a2 2 0 0 0 2 2"/>',
  },
  {
    id: 'other', label: '其他支出', color: '#64748b',
    svg: '<path d="M7 4h10a1.5 1.5 0 0 1 1.5 1.5v14l-2.2-1.5-2.1 1.5-2.2-1.5-2.2 1.5-2.1-1.5-2.2 1.5v-14A1.5 1.5 0 0 1 7 4z"/><path d="M9.5 9h5M9.5 12.5h3.5"/>',
  },
  {
    id: 'ride', label: '顺风车', color: '#16a34a', income: true,
    svg: '<path d="M5 14.5 6.8 9.2A2 2 0 0 1 8.7 8h6.6a2 2 0 0 1 1.9 1.2L19 14.5"/><rect x="4" y="14" width="16" height="4.5" rx="1.5"/><circle cx="7.5" cy="18.5" r="1.2"/><circle cx="16.5" cy="18.5" r="1.2"/>',
  },
];

export const typeOf = id => TYPES.find(t => t.id === id) || TYPES.find(t => t.id === 'other');
export const isIncome = r => typeOf(r.type).income === true;
export const iconSVG = (t, cls = 'type-ico') =>
  `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${t.svg}</svg>`;
