// Priority presentation, with no dependencies.
//
// Split out of utils/issue.ts so the site-widget panel can render priorities exactly as the tracker
// does. That module reaches for the i18n instance and the icon plugin, which would pull the app's
// locale bundle into a panel that has thirty strings of its own — but these two tables are pure
// data, and the point of the widget is that a control looks the same in both places.

import type { IssuePriority } from '@/types/issue'

export const PRIORITY_ORDER: IssuePriority[] = ['urgent', 'critical', 'high', 'medium', 'low']

export const priorityToneMap: Record<IssuePriority, string> = {
  urgent: 'danger',
  critical: 'warning',
  high: 'purple',
  medium: 'primary',
  low: 'success',
}

// Chevron stacks: three up for urgent, down to a single dash at medium. Rendered with v-html into
// a .prio-icon box.
export const defaultPriorityIcon = (p: string): string => {
  const up1 = '<svg fill="none" stroke="currentColor" stroke-width="2.5" viewBox="0 0 24 24" width="10" height="10"><polyline points="6,15 12,9 18,15"/></svg>'
  const up2 = '<svg fill="none" stroke="currentColor" stroke-width="2.5" viewBox="0 0 24 24" width="10" height="10"><polyline points="6,17 12,11 18,17"/><polyline points="6,12 12,6 18,12"/></svg>'
  const up3 = '<svg fill="none" stroke="currentColor" stroke-width="2.5" viewBox="0 0 24 24" width="10" height="10"><polyline points="6,19 12,13 18,19"/><polyline points="6,14 12,8 18,14"/><polyline points="6,9 12,3 18,9"/></svg>'
  const dn1 = '<svg fill="none" stroke="currentColor" stroke-width="2.5" viewBox="0 0 24 24" width="10" height="10"><polyline points="6,9 12,15 18,9"/></svg>'
  if (p === 'urgent') return up3
  if (p === 'critical') return up2
  if (p === 'high') return up1
  if (p === 'low') return dn1
  return '<span class="prio-dash">−</span>'
}
