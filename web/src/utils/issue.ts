import type { Issue, IssuePriority, IssueStatus, IssueType } from '@/types/issue'
import { i18n } from '@/i18n'
import { formatDate } from '@/i18n/format'
import { getIconPlugin } from '@/plugins/iconPlugin'
// Tone table and fallback icons live in a dependency-free module so the site-widget panel can share
// them; re-exported here so every existing import of this module keeps working.
import { defaultPriorityIcon, priorityToneMap } from '@/utils/priority'
export { defaultPriorityIcon, priorityToneMap }

const t = (key: string, fallback: string, params?: Record<string, unknown>) => (
  i18n.global.te(key) ? String(i18n.global.t(key, params || {})) : fallback
)

const _statusLabelData: Record<string, string> = {}
const BUILTIN_STATUS_KEYS = new Set(['backlog', 'planned', 'in_progress', 'review', 'done', 'blocked', 'triage'])
// Empty / missing status falls back to 'Backlog' (the actual default state).
// Unknown non-empty keys still show the raw key so misconfiguration stays visible.
export const statusLabelMap: Record<string, string> = new Proxy(_statusLabelData, {
  get(target, key) {
    if (typeof key !== 'string') return (target as any)[key]
    if (!key) return t('status.backlog', 'Backlog')
    const v = target[key]
    if (v !== undefined) return v
    if (BUILTIN_STATUS_KEYS.has(key)) return t(`status.${key}`, key)
    return key
  },
  set(target, key, value) {
    if (typeof key === 'string') target[key] = value
    return true
  },
})

export const priorityIcon = (p: string): string =>
  getIconPlugin().priorityIcon?.(p) ?? defaultPriorityIcon(p)

const _priorityLabelData: Record<string, string> = {}
export const priorityLabelMap = new Proxy(_priorityLabelData, {
  get(target, key) {
    if (typeof key !== 'string') return (target as any)[key]
    return target[key] ?? t(`priority.${key}`, key)
  },
  set(target, key, value) {
    if (typeof key === 'string') target[key] = value
    return true
  },
}) as Record<IssuePriority, string>

const _typeLabelData: Record<string, string> = {}
export const typeLabelMap = new Proxy(_typeLabelData, {
  get(target, key) {
    if (typeof key !== 'string') return (target as any)[key]
    return target[key] ?? t(`type.${key}`, key)
  },
  set(target, key, value) {
    if (typeof key === 'string') target[key] = value
    return true
  },
}) as Record<string, string>

// Status category — key-based override (configurable via status.category field). Label-based lookup is the default.
export const statusCategoryMap: Record<string, string> = {}
export const statusCategories = ['todo', 'doing', 'done'] as const

// Label → category. Primary mapping by label for environments with many custom statuses.
const LABEL_CATEGORY_MAP: Record<string, string> = {
  // todo
  '백로그': 'todo', '정책확정': 'todo', '정책재확인': 'todo', '계획됨': 'todo',
  // doing
  '작업설계': 'doing', '진행 중': 'doing', '진행중': 'doing',
  '개발배포준비': 'doing', 'QA요청': 'doing', 'QA완료': 'doing', 'QA실패': 'doing',
  '리뷰 중': 'doing', '블로커': 'doing',
  // done
  '배포준비': 'done', '배포완료': 'done', '완료': 'done', '연기': 'done', '폐기': 'done',
}

export const getStatusCategory = (status: string): string => {
  if (!status) return 'other'
  const explicit = statusCategoryMap[status]
  if (explicit) return explicit
  const label = (_statusLabelData[status] ?? status) // label lookup (bypass Proxy)
  return LABEL_CATEGORY_MAP[label] || 'other'
}

// Per-category status icons (Lucide). Inserted via v-html into the pill-dot slot.
// todo = circle, doing = loader (8 rays), done = check-check, other = small dot
const STATUS_CAT_ICON: Record<string, string> = {
  'todo': '<g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/></g>',
  'doing': '<g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="12" y1="2" x2="12" y2="6"/><line x1="12" y1="18" x2="12" y2="22"/><line x1="4.93" y1="4.93" x2="7.76" y2="7.76"/><line x1="16.24" y1="16.24" x2="19.07" y2="19.07"/><line x1="2" y1="12" x2="6" y2="12"/><line x1="18" y1="12" x2="22" y2="12"/><line x1="4.93" y1="19.07" x2="7.76" y2="16.24"/><line x1="16.24" y1="7.76" x2="19.07" y2="4.93"/></g>',
  'done': '<g fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 7 17l-5-5"/><path d="m22 10-7.5 7.5L13 16"/></g>',
}
export const defaultStatusCatIcon = (status: string): string => {
  const cat = getStatusCategory(status)
  // If a plugin has overridden this category, use that first (statusCategory pack case)
  const overridden = getIconPlugin().categoryIcon?.(cat)
  if (overridden !== undefined) return overridden
  return STATUS_CAT_ICON[cat] || '<circle cx="12" cy="12" r="9" />'
}
export const statusCatIcon = (status: string): string =>
  getIconPlugin().statusCatIcon?.(status) ?? defaultStatusCatIcon(status)

// Direct lookup by category name (e.g. 'todo' → empty circle)
export const defaultCategoryIcon = (cat: string): string =>
  STATUS_CAT_ICON[cat] || '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/>'
export const categoryIcon = (cat: string): string =>
  getIconPlugin().categoryIcon?.(cat) ?? defaultCategoryIcon(cat)

// Sum of 'todo' + 'doing' category counts from a per-project status count map (for tab badges)
export const countOpenStatusMap = (m: Record<string, number> | undefined | null): number => {
  if (!m) return 0
  let s = 0
  for (const [k, n] of Object.entries(m)) {
    const c = getStatusCategory(k)
    if (c === 'todo' || c === 'doing') s += (n as number) || 0
  }
  return s
}

export const statusToneMap: Record<string, string> = {
  backlog: 'neutral',
  planned: 'info',
  in_progress: 'primary',
  review: 'warning',
  done: 'success',
  blocked: 'danger',
}

const toneColors: [string, number, number, number][] = [
  ['neutral', 132, 144, 165],
  ['info', 45, 140, 240],
  ['primary', 51, 109, 252],
  ['warning', 245, 166, 35],
  ['success', 34, 163, 82],
  ['danger', 229, 53, 53],
]
const hexToRgb = (hex: string) => {
  const h = hex.replace('#', '')
  return [parseInt(h.substring(0, 2), 16), parseInt(h.substring(2, 4), 16), parseInt(h.substring(4, 6), 16)] as [number, number, number]
}
export const hexToTone = (hex: string): string => {
  const [r, g, b] = hexToRgb(hex)
  let best = 'neutral'; let minDist = Infinity
  for (const [tone, tr, tg, tb] of toneColors) {
    const d = (r - tr) ** 2 + (g - tg) ** 2 + (b - tb) ** 2
    if (d < minDist) { minDist = d; best = tone }
  }
  return best
}

export const syncStatusTone = (key: string) => {
  if (!statusToneMap[key] && statusHexMap[key]) {
    statusToneMap[key] = hexToTone(statusHexMap[key])
  }
}

export const statusHexMap: Record<string, string> = {
  backlog: '#8490a5',
  planned: '#2d8cf0',
  in_progress: '#336dfc',
  review: '#f5a623',
  done: '#22a352',
  blocked: '#e53535',
}


// Resolution (해결상태) labels and colors — a separate axis from status: status is the workflow
// stage, the resolution is how the issue ended. Both are injected from the org's Config options.
const _resolutionLabelData: Record<string, string> = {}
export const resolutionLabelMap: Record<string, string> = new Proxy(_resolutionLabelData, {
  get(target, key) {
    if (typeof key !== 'string') return (target as any)[key]
    if (!key) return ''
    return target[key] ?? t(`resolution.${key}`, key)
  },
  set(target, key, value) {
    if (typeof key === 'string') target[key] = value
    return true
  },
})

export const resolutionHexMap: Record<string, string> = {}

// Issue type colors (dynamically injected from Type Options)
export const typeHexMap: Record<string, string> = {
  bug: '#e53535',
  feature: '#22a352',
  task: '#336dfc',
  improvement: '#f5a623',
  research: '#8e44ad',
  subtask: '#5b6c7d',
  question: '#00b8d9',
}

// English key → Lucide icon inner SVG. Only known keys are mapped; all others use a default dot.
const TYPE_KEY_ICON: Record<string, string> = {
  bug: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="6" width="8" height="14" rx="4"/><path d="M19 7 22 4"/><path d="M2 4l3 3"/><path d="M14.12 3.88 16 2"/><path d="M8 14H2"/><path d="M22 14h-6"/><path d="M5 17l-3 3"/><path d="m22 20-3-3"/><path d="m9.88 3.88-1.88-1.88"/></g>',
  feature: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .962 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.962 0z"/></g>',
  task: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="6" height="6" rx="1"/><path d="m3 17 2 2 4-4"/><path d="M13 6h8"/><path d="M13 12h8"/><path d="M13 18h8"/></g>',
  improvement: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 7 13.5 15.5 8.5 10.5 2 17"/><polyline points="16 7 22 7 22 13"/></g>',
  research: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></g>',
  subtask: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><line x1="6" y1="3" x2="6" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/></g>',
  question: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 4.5 1.5L12 13"/><line x1="12" y1="17" x2="12" y2="17.01"/></g>',
  // Development and PM types (expected keys)
  epic: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2 2 7l10 5 10-5-10-5z"/><path d="m2 17 10 5 10-5"/><path d="m2 12 10 5 10-5"/></g>',
  story: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></g>',
  spike: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/></g>',
  chore: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></g>',
  hotfix: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/></g>',
  refactor: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 18h1.4c1.3 0 2.5-.6 3.3-1.7l6.1-8.6c.8-1.1 2-1.7 3.3-1.7H22"/><path d="m18 2 4 4-4 4"/><path d="M2 6h1.9c1.5 0 2.9.9 3.6 2.2"/><path d="M22 18h-5.9c-1.3 0-2.6-.7-3.3-1.8l-.5-.8"/><path d="m18 14 4 4-4 4"/></g>',
  docs: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M16 13H8"/><path d="M16 17H8"/><path d="M10 9H8"/></g>',
  test: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2v6a2 2 0 0 0 .245.96l5.51 10.08A2 2 0 0 1 18 22H6a2 2 0 0 1-1.755-2.96l5.51-10.08A2 2 0 0 0 10 8V2"/><path d="M6.453 15h11.094"/><path d="M8.5 2h7"/></g>',
  design: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m12 19 7-7 3 3-7 7-3-3z"/><path d="m18 13-1.5-7.5L2 2l3.5 14.5L13 18l5-5z"/><path d="m2 2 7.586 7.586"/><circle cx="11" cy="11" r="2"/></g>',
  maintenance: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 7h-9"/><path d="M14 17H5"/><circle cx="17" cy="17" r="3"/><circle cx="7" cy="7" r="3"/></g>',
  incident: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></g>',
  security: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/></g>',
  performance: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/></g>',
  release: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z"/><path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z"/><path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0"/><path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5"/></g>',
  // Customer support (CRM) types (expected keys)
  inquiry: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/></g>',
  complaint: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M12 7v2"/><path d="M12 13h.01"/></g>',
  request: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></g>',
  feedback: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m3 11 18-5v12L3 14v-3z"/><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"/></g>',
  support: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="m4.93 4.93 4.24 4.24"/><path d="m14.83 9.17 4.24-4.24"/><path d="m14.83 14.83 4.24 4.24"/><path d="m9.17 14.83-4.24 4.24"/><circle cx="12" cy="12" r="4"/></g>',
  billing: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="14" x="2" y="5" rx="2"/><line x1="2" x2="22" y1="10" y2="10"/></g>',
  refund: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="12" x="2" y="6" rx="2"/><circle cx="12" cy="12" r="2"/><path d="M6 12h.01M18 12h.01"/></g>',
  account: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></g>',
  technical: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect width="16" height="16" x="4" y="4" rx="2"/><rect width="6" height="6" x="9" y="9" rx="1"/><path d="M15 2v2"/><path d="M15 20v2"/><path d="M2 15h2"/><path d="M2 9h2"/><path d="M20 15h2"/><path d="M20 9h2"/><path d="M9 2v2"/><path d="M9 20v2"/></g>',
  general: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></g>',
  feature_request: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6"/><path d="M10 22h4"/></g>',
  onboarding: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><line x1="19" x2="19" y1="8" y2="14"/><line x1="22" x2="16" y1="11" y2="11"/></g>',
  cancellation: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/></g>',
  praise: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 10v12"/><path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"/></g>',
  report: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" x2="4" y1="22" y2="15"/></g>',
  suggestion: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><line x1="9" x2="15" y1="10" y2="10"/><line x1="12" x2="12" y1="7" y2="13"/></g>',
}
// Common synonym keys, folded into the canonical keys above
const TYPE_KEY_ALIAS: Record<string, string> = {
  defect: 'bug',
  enhancement: 'improvement',
  documentation: 'docs',
  testing: 'test',
  compliment: 'praise',
  cancel: 'cancellation',
  proposal: 'suggestion',
}
export const defaultTypeIcon = (key: string): string =>
  TYPE_KEY_ICON[key] || TYPE_KEY_ICON[TYPE_KEY_ALIAS[key] ?? ''] || '<circle cx="12" cy="12" r="3" fill="currentColor"/>'
export const typeIcon = (key: string): string =>
  getIconPlugin().typeIcon?.(key) ?? defaultTypeIcon(key)

export const typeToneMap: Record<IssueType, string> = {
  bug: 'danger',
  feature: 'primary',
  task: 'info',
  improvement: 'success',
  research: 'warning',
  subtask: 'neutral',
  question: 'info',
}

export const formatShortDate = (value: string) => {
  if (!value) return '-'
  const d = new Date(value)
  if (isNaN(d.getTime())) return '-'
  return formatDate(d, { month: 'short', day: 'numeric' })
}

export const formatLongDate = (value: string) => {
  if (!value) return '-'
  const d = new Date(value)
  if (isNaN(d.getTime())) return '-'
  return formatDate(d, { year: 'numeric', month: 'long', day: 'numeric' })
}

export const formatDateTime = (value: string) => {
  if (!value) return '-'
  const d = new Date(value)
  if (isNaN(d.getTime())) return '-'
  return formatDate(d, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export const getDurationDays = (issue: Issue) => {
  if (!issue.startDate || !issue.endDate) return 0
  const start = new Date(issue.startDate).getTime()
  const end = new Date(issue.endDate).getTime()
  if (isNaN(start) || isNaN(end)) return 0
  return Math.max(1, Math.round((end - start) / 86400000) + 1)
}

// Number of business days inclusive of start/end, excluding Saturdays and Sundays
export const getWorkDays = (start: string, end: string): number => {
  if (!start || !end) return 0
  const s = new Date(start)
  const e = new Date(end)
  if (isNaN(s.getTime()) || isNaN(e.getTime()) || s > e) return 0
  let count = 0
  const cur = new Date(s.getFullYear(), s.getMonth(), s.getDate())
  const last = new Date(e.getFullYear(), e.getMonth(), e.getDate())
  while (cur <= last) {
    const dow = cur.getDay()
    if (dow !== 0 && dow !== 6) count++
    cur.setDate(cur.getDate() + 1)
  }
  return count
}

// Format business days as text like "1w 2d" (5 business days = 1 week)
export const formatWorkDays = (days: number): string => {
  if (!days || days <= 0) return ''
  const weeks = Math.floor(days / 5)
  const rest = days % 5
  if (weeks > 0 && rest > 0) return t('time.workWeeksDays', `${weeks}w ${rest}d`, { weeks, days: rest })
  if (weeks > 0) return t('time.workWeeks', `${weeks}w`, { weeks })
  return t('time.workDays', `${rest}d`, { days: rest })
}

export const getRemainingDays = (value: string) => {
  if (!value) return 0
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const due = new Date(value)
  if (isNaN(due.getTime())) return 0
  due.setHours(0, 0, 0, 0)
  return Math.round((due.getTime() - today.getTime()) / 86400000)
}

export const getDueText = (value: string) => {
  if (!value) return '-'
  if (isNaN(new Date(value).getTime())) return '-'
  const diff = getRemainingDays(value)
  if (diff === 0) return t('due.today', 'Due today')
  if (diff < 0) return t('due.overdue', `${Math.abs(diff)} days overdue`, { n: Math.abs(diff) })
  return t('due.remaining', `${diff} days left`, { n: diff })
}

// Id lists (watcherIds/assigneeIds/tags) that legacy rows stored as a JSON-encoded string.
// The API coerces these on write, but stored rows are only repaired on their next save.
export const toIdList = (value: unknown): string[] => {
  if (Array.isArray(value)) return value.filter(Boolean).map(String)
  if (typeof value !== 'string') return []
  const s = value.trim()
  if (!s) return []
  if (s.startsWith('[')) {
    try {
      const parsed = JSON.parse(s)
      if (Array.isArray(parsed)) return parsed.filter(Boolean).map((v) => String(v).trim())
    } catch { /* not JSON — fall through to comma split */ }
  }
  return s.split(',').map((v) => v.trim()).filter(Boolean)
}

// A CRM contact's phone list. Legacy data with only phone and no phones is promoted to a single-element list for uniformity.
export const contactPhones = (c: { phone?: string; phones?: string[] } | null | undefined): string[] => {
  if (!c) return []
  if (Array.isArray(c.phones) && c.phones.length) return c.phones.filter(Boolean)
  return c.phone ? [c.phone] : []
}

// Comment count for row badges (IST-108). List responses are slim — no comment bodies — so the
// server-provided commentCount wins, falling back to the loaded array's length.
export const issueCommentCount = (issue: Pick<Issue, 'commentCount' | 'comments'>): number =>
  typeof issue.commentCount === 'number' ? issue.commentCount : (issue.comments || []).length
