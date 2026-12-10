import { i18n } from '@/i18n'
import { statusLabelMap, resolutionLabelMap } from '@/utils/issue'

// Render-time localization of the activity log. The server stores structured `params` alongside a legacy Korean `description`.
// When params are present it renders in the user's locale; when they're absent (legacy) or in an unsupported shape it falls back to description.
interface ActivityLike {
  type?: string
  description?: string
  user?: string
  params?: Record<string, any> | null
}

const tr = (key: string, params?: Record<string, unknown>): string =>
  String(i18n.global.t(key, params || {}))

// Strip the trailing actor suffix " (name)" — the name is shown separately as an avatar and text (matching the old cleanDesc behavior).
const stripActor = (desc: string, user?: string): string => {
  if (!user) return desc
  return desc.replace(` (${user})`, '').replace(`(${user})`, '')
}

const relationLabel = (rel: string): string =>
  i18n.global.te(`activity.relation.${rel}`) ? tr(`activity.relation.${rel}`) : rel

const gitKindLabel = (kind?: string): string =>
  kind && i18n.global.te(`activity.gitKind.${kind}`) ? tr(`activity.gitKind.${kind}`) : (kind || '')

const sub = (group: string, key: unknown): string =>
  i18n.global.te(`activity.${group}.${key}`) ? tr(`activity.${group}.${key}`) : String(key ?? '')

// Same thresholds as the server's description, so a row reads the same in either language.
const durationLabel = (msTotal: unknown): string => {
  const sec = Math.max(0, Math.round((Number(msTotal) || 0) / 1000))
  if (sec < 60) return tr('activity.duration.s', { s: sec })
  if (sec < 3600) return tr('activity.duration.ms', { m: Math.floor(sec / 60), s: sec % 60 })
  return tr('activity.duration.hm', { h: Math.floor(sec / 3600), m: Math.floor((sec % 3600) / 60) })
}

// The trigger screen's event names, so a history line says "이슈 변경" rather than `issue.updated`.
const eventLabel = (ev: unknown): string => {
  const key = `views.triggers.eventNames.${ev}`
  return ev && i18n.global.te(key) ? tr(key) : String(ev || '-')
}

export function renderActivity(act: ActivityLike): string {
  const p = act.params
  const type = act.type || ''
  switch (type) {
    case 'created':
      if (p) return tr(p.isSub ? 'activity.created_sub' : 'activity.created')
      break
    case 'status_changed':
      if (p && p.from !== undefined && p.to !== undefined) {
        return tr('activity.status_changed', {
          from: statusLabelMap[p.from] ?? p.from,
          to: statusLabelMap[p.to] ?? p.to,
        })
      }
      break
    case 'resolution_changed':
      if (p && p.from !== undefined && p.to !== undefined) {
        const label = (k: string | null) => (k ? resolutionLabelMap[k] ?? k : tr('activity.none'))
        return tr('activity.resolution_changed', { from: label(p.from), to: label(p.to) })
      }
      break
    case 'assigned':
      return tr('activity.assigned')
    case 'release_linked':
      if (p && typeof p.linked === 'boolean') {
        return tr(p.linked ? 'activity.release_linked' : 'activity.release_unlinked')
      }
      break
    case 'parent_changed':
      if (p && (p.fromCode !== undefined || p.toCode !== undefined)) {
        return tr('activity.parent_changed', { fromCode: p.fromCode ?? '', toCode: p.toCode ?? '' })
      }
      break
    case 'updated':
      // "updated" covers both a reporter change and ordinary field changes (title, priority, …). Only the reporter case is translated; the rest fall back to description.
      if (p?.reporter) return tr('activity.reporter_changed')
      break
    case 'watcher_added':
      if (p && p.count !== undefined) return tr('activity.watcher_added', { count: p.count })
      break
    case 'watcher_removed':
      if (p && p.count !== undefined) return tr('activity.watcher_removed', { count: p.count })
      break
    case 'commented':
      // Only the issue detail activity log's comment events are translated (params.commented). UserProfileView's comment preview has no params and falls back to the raw content.
      if (p?.commented) return tr('activity.commented')
      break
    case 'sub_issue_added':
      if (p && (p.code || p.title)) return tr('activity.sub_issue_added', { code: p.code ?? '', title: p.title ?? '' })
      break
    case 'sub_issue_removed':
      if (p && (p.code || p.title)) return tr('activity.sub_issue_removed', { code: p.code ?? '', title: p.title ?? '' })
      break
    case 'issue_linked':
      if (p?.relation) return tr('activity.issue_linked', { relation: relationLabel(p.relation), target: p.targetCode ? ` [${p.targetCode}]` : '' })
      break
    case 'issue_unlinked':
      if (p?.relation) return tr('activity.issue_unlinked', { relation: relationLabel(p.relation), target: p.targetCode ? ` [${p.targetCode}]` : '' })
      break
    case 'git_linked':
      if (p?.provider) {
        return tr('activity.git_linked', {
          provider: p.provider,
          kind: gitKindLabel(p.kind),
          ref: p.ref ?? '',
        })
      }
      break
    // IST-50. The session/job id is not in the text — ActivityAgentRefs renders it as a link.
    case 'agent_session_started':
      if (p?.sessionId) {
        return tr('activity.agent_session_started', {
          detail: [p.runner, p.model, p.permissionMode].filter(Boolean).join(' · ') || '-',
        })
      }
      break
    case 'agent_session_restarted':
      if (p?.sessionId) return tr('activity.agent_session_restarted')
      break
    case 'agent_job_started':
      if (p?.jobId) return tr('activity.agent_job_started', { trigger: p.triggerName || '-' })
      break
    case 'agent_job_session':
      if (p?.jobId) return tr(p.resumed ? 'activity.agent_job_session_resumed' : 'activity.agent_job_session_new', { trigger: p.triggerName || '-' })
      break
    case 'agent_job_waiting':
      if (p?.jobId) return tr('activity.agent_job_waiting', { trigger: p.triggerName || '-' })
      break
    case 'agent_session_ended':
      if (p?.sessionId) {
        return tr('activity.agent_session_ended', { reason: sub('agentEnd', p.reason), duration: durationLabel(p.durationMs) })
      }
      break
    case 'agent_job_created':
      if (p?.jobId) return tr('activity.agent_job_created', { trigger: p.triggerName || '-', event: eventLabel(p.eventType) })
      break
    case 'agent_job_closed':
      if (p?.jobId) return tr('activity.agent_job_closed', { result: sub('agentJobResult', p.result), trigger: p.triggerName || '-' })
      break
  }
  return stripActor(act.description || '', act.user)
}
