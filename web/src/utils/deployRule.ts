// What counts as deployed (IST-115-4). Teams and projects ship differently — `main`, `release/*`,
// `production`, or not by branch at all — so each project can say which: the history of the branches
// it names, or the issue's own status. A project with no rule of its own follows the default.
// Kept in this browser, next to the other agent-screen preferences.

import { reactive } from 'vue'
import { useIssueStore } from '@/stores/issueStore'

export type DeployBy = 'git' | 'status'

export interface DeployRule {
  by: DeployBy
  /** Branch names or `prefix/*` patterns. Empty means the app's own rule (release/*, else main). */
  releaseBranches: string[]
}

export interface DeploySettings {
  default: DeployRule
  /** By project id. A project absent here follows `default`. */
  projects: Record<string, DeployRule>
}

const KEY = 'agent-deploy-rule'

/** Comma- or newline-separated input → trimmed, de-duplicated names. */
export function parseBranches(text: string): string[] {
  return [...new Set(text.split(/[,\n]/).map((s) => s.trim()).filter(Boolean))]
}

function toRule(raw: unknown): DeployRule {
  const r = (raw && typeof raw === 'object' ? raw : {}) as { by?: unknown; releaseBranches?: unknown }
  return {
    by: r.by === 'status' ? 'status' : 'git',
    releaseBranches: Array.isArray(r.releaseBranches)
      ? parseBranches(r.releaseBranches.filter((b): b is string => typeof b === 'string').join(','))
      : [],
  }
}

function load(): DeploySettings {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}')
    // The first version stored a single rule; it becomes the default.
    if (raw && !('default' in raw) && ('by' in raw || 'releaseBranches' in raw)) {
      return { default: toRule(raw), projects: {} }
    }
    const projects: Record<string, DeployRule> = {}
    for (const [id, rule] of Object.entries(raw?.projects ?? {})) projects[id] = toRule(rule)
    return { default: toRule(raw?.default), projects }
  } catch {
    return { default: { by: 'git', releaseBranches: [] }, projects: {} }
  }
}

/** Reactive, so the lanes recount the moment a rule changes. */
export const deploySettings = reactive<DeploySettings>(
  typeof localStorage === 'undefined' ? { default: { by: 'git', releaseBranches: [] }, projects: {} } : load(),
)

export function saveDeploySettings(next: DeploySettings): void {
  deploySettings.default = toRule(next.default)
  deploySettings.projects = Object.fromEntries(
    Object.entries(next.projects).map(([id, rule]) => [id, toRule(rule)]),
  )
  localStorage.setItem(KEY, JSON.stringify({ default: deploySettings.default, projects: deploySettings.projects }))
}

/** The project an issue code belongs to in the active organization, by its prefix. */
function projectIdOf(code: string): string {
  const prefix = code.split('-')[0] || ''
  return prefix ? useIssueStore().projects.find((p) => p.prefix === prefix)?.id || '' : ''
}

/** The rule that judges this issue: its project's own, else the default. */
export function deployRuleFor(code: string): DeployRule {
  const id = projectIdOf(code)
  return (id && deploySettings.projects[id]) || deploySettings.default
}

/**
 * Set when the app refused `releaseBranches` — one older than the field rejects unknown fields.
 * The scan then falls back to the app's own rule, and the settings screen says why.
 */
export const deployRuleState = reactive({ branchesUnsupported: false })

/** The branches a git-stage scan of this code should carry, or none. */
export function scanReleaseBranches(code: string): string[] | undefined {
  const rule = deployRuleFor(code)
  return rule.by === 'git' && rule.releaseBranches.length ? rule.releaseBranches : undefined
}
