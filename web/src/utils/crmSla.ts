// Client-side twin of api/src/services/crmSla.js `evaluate` (IST-10).
//
// The ticket detail needs a remaining/overdue badge that updates as the panel is open, which no
// stored field can give it, so the arithmetic lives on both sides. It is the same arithmetic on
// purpose: read from issue.sla — the facts the server recorded on each status change — never from
// the client's own idea of what happened. One evaluator per side; if this drifts from the Node
// module the badge and the dashboard will disagree.
import type { Issue, TaxonomyNode } from '@/types/issue'

const MS_PER_MINUTE = 60000

export interface CrmSlaTargetState {
  targetMin: number
  elapsedMin: number | null
  remainingMin: number | null
  overdueMin: number | null
  met: boolean
  breached: boolean
}

export interface CrmSlaView {
  receivedAt: string
  resolved: boolean
  onHold: boolean
  holdMinutes: number
  handlingMinutes: number | null
  firstResponseMinutes: number | null
  firstResponse: CrmSlaTargetState | null
  resolve: CrmSlaTargetState | null
}

// Signed on purpose, as on the server: a backwards window or an answer recorded after the ticket
// closed must read as "cannot be judged", not as zero.
function minutesBetween(from?: string | null, to?: string | null): number | null {
  if (!from || !to) return null
  const a = new Date(from).getTime()
  const b = new Date(to).getTime()
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null
  return Math.round((b - a) / MS_PER_MINUTE)
}

/** Null means no verdict — no target configured, or the fact needed to judge it is missing. */
function against(targetMin: number | undefined, elapsedMin: number | null, settled: boolean): CrmSlaTargetState | null {
  const target = Number(targetMin)
  if (!Number.isFinite(target) || target <= 0) return null
  if (elapsedMin == null) return null
  return {
    targetMin: target,
    elapsedMin,
    remainingMin: Math.max(0, target - elapsedMin),
    overdueMin: Math.max(0, elapsedMin - target),
    met: settled && elapsedMin <= target,
    breached: elapsedMin > target,
  }
}

/** `targets` is the ticket's reception-type taxonomy item; `now` is the reference instant. */
export function evaluateCrmSla(issue: Issue, targets?: TaxonomyNode | null, now: Date = new Date()): CrmSlaView {
  const sla = issue.sla || {}
  const receivedAt = issue.crm?.receivedAt || issue.createdAt || ''
  const resolvedAt = issue.resolvedAt || ''
  const until = resolvedAt || now.toISOString()

  const openHold = Math.max(0, sla.holdSince ? (minutesBetween(sla.holdSince, until) || 0) : 0)
  const rawHold = Math.max(0, sla.holdMinutes || 0) + openHold

  // A window that runs backwards (resolvedAt corrected to before intake) has no figure, and the
  // hold deducted can never exceed the window itself — both mirror the server evaluator.
  const windowMinutes = minutesBetween(receivedAt, until)
  const measurable = windowMinutes != null && windowMinutes >= 0
  // When the clamp bites the record contradicts itself, and a clamped zero would read as a met
  // target — so it gets no figure, exactly as on the server.
  const contradicted = measurable && rawHold > (windowMinutes as number)
  const holdMinutes = measurable ? Math.min(rawHold, windowMinutes as number) : rawHold
  const handlingMinutes = measurable && !contradicted ? (windowMinutes as number) - holdMinutes : null

  // A first response outside [received, resolved] is an artefact of an import or a back-dated
  // resolvedAt, and reads as "no record".
  const answeredMinutes = sla.firstRespondedAt ? minutesBetween(receivedAt, sla.firstRespondedAt) : null
  const answeredAfterResolve = !!sla.firstRespondedAt && !!resolvedAt
    && (minutesBetween(sla.firstRespondedAt, resolvedAt) || 0) < 0
  const firstResponseMinutes = answeredMinutes == null || answeredMinutes < 0 || answeredAfterResolve ? null : answeredMinutes

  return {
    receivedAt,
    resolved: !!resolvedAt,
    onHold: !!sla.holdSince,
    holdMinutes,
    handlingMinutes,
    firstResponseMinutes,
    firstResponse: against(targets?.slaFirstResponseMin, firstResponseMinutes, !!sla.firstRespondedAt),
    resolve: against(targets?.slaResolveMin, handlingMinutes, !!resolvedAt),
  }
}

/** Minutes as `1h 30m` / `45m`. Shared so the badge and the dashboard read alike. */
export function formatMinutes(min: number): string {
  const total = Math.max(0, Math.round(min || 0))
  const h = Math.floor(total / 60)
  const m = total % 60
  return h > 0 ? `${h}h ${m}m` : `${m}m`
}
