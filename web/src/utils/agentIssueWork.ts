// The opening brief for an issue work session, and the launch that follows it.
//
// IST-2. Two entry points reach this now — the 에이전트 작업 button on an issue (AgentActions) and
// the quick conversation, where `start_issue_work` arrives as an approved proposal. They differ in
// where the issue context comes from and in whether a window opens; the brief itself is the same
// text, so it is written once here rather than twice.

import { i18n } from '@/i18n'
import { agentCan } from '@/stores/agentTargetStore'
import {
  listRunners,
  listProjectMappings,
  getSessionSettings,
  mappingIsReady,
  mappingTarget,
  readTemplate,
  type ProjectMapping,
  type Runner,
} from './localAgent'
import { renderTemplate, type PromptVars } from './agentPrompt'
import { useAgentSessionStore, asksDuringRun } from '@/stores/agentSessionStore'
import { useAgentJobsStore } from '@/stores/agentJobsStore'
import { useOrgStore } from '@/stores/orgStore'
import { useIssueStore } from '@/stores/issueStore'

export interface BriefIssue {
  code: string
  title: string
  status?: string
  type?: string
  description?: string
}

export interface BuildBriefInput {
  issue: BriefIssue
  /**
   * `sourcePath` is the template's `{{project.sourcePath}}`, and it is **empty on a relay target**:
   * the agent runs on the computer that holds the checkout and design §5 does not send the path
   * here. The brief says the project rather than the directory in that case, which is what the agent
   * on that machine already knows.
   */
  project: { prefix: string; sourcePath?: string; extraPrompt?: string }
  parent?: { code: string; title: string } | null
  comments?: { author?: string; body: string }[]
  subIssues?: BriefIssue[]
  siblings?: BriefIssue[]
  /** One-off instruction, appended under its own heading so the template stays recognisable. */
  extraPrompt?: string | null
}

function issueLine(i: BriefIssue): string {
  return `- ${i.code}${i.status ? ` [${i.status}]` : ''}: ${i.title}`
}

function listOrNone(items: BriefIssue[] | undefined): string {
  return items?.length ? items.map(issueLine).join('\n') : i18n.global.t('common.none')
}

/**
 * Renders the sidecar template for one issue — the base brief, without the one-off instruction.
 * The issue dialog shows this text for editing (IST-24), so it is exposed on its own; everything
 * that sends a brief still goes through {@link buildIssueBrief} or {@link appendExtraInstruction}.
 */
export function renderIssueBrief(template: string, input: BuildBriefInput): string {
  const vars: PromptVars = {
    issue: {
      code: input.issue.code,
      title: input.issue.title,
      description: input.issue.description || '',
      type: input.issue.type || '',
      status: input.issue.status || '',
    },
    project: {
      prefix: input.project.prefix,
      sourcePath: input.project.sourcePath ?? '',
      extraPrompt: input.project.extraPrompt || '',
    },
    comments: (input.comments || []).map((c) => `- ${c.author || ''}: ${c.body}`).join('\n'),
    parent: input.parent
      ? `${input.parent.code}: ${input.parent.title}`
      : i18n.global.t('common.none'),
    subIssues: listOrNone(input.subIssues),
    siblings: listOrNone(input.siblings),
    related: '',
    mode: 'execute',
  }
  return renderTemplate(template, vars)
}

/** Appends the one-off instruction under its own heading so the template stays recognisable. */
export function appendExtraInstruction(brief: string, extra?: string | null): string {
  const e = extra?.trim()
  return e ? `${brief}\n\n## 추가 지시\n${e}\n` : brief
}

/** Renders the sidecar template for one issue, with the one-off instruction appended. */
export function buildIssueBrief(template: string, input: BuildBriefInput): string {
  return appendExtraInstruction(renderIssueBrief(template, input), input.extraPrompt)
}

/** What `start_issue_work` returns once approved. Mirrors the executor's real-run payload. */
export interface StartIssueWorkDirective {
  issueCode: string
  projectPrefix: string
  issue: BriefIssue
  parent?: { code: string; title: string } | null
  subIssues?: BriefIssue[]
  siblings?: BriefIssue[]
  comments?: { author?: string; body: string }[]
  /** Null unless the user named one — null is what makes the configured default apply. */
  instruction?: string | null
  model?: string | null
  permissionMode?: string | null
}

/** Mapping for a prefix, preferring the one saved for the organization in context. */
function pickMapping(mappings: ProjectMapping[], prefix: string, orgId: string | null | undefined) {
  const matches = mappings.filter((m) => m.prefix === prefix)
  return matches.find((m) => m.orgId && m.orgId === orgId) ?? matches[0] ?? null
}

/**
 * Start a session on the issue and hand it the brief.
 *
 * No window opens: the session shows up in the agent activity list and announces itself when it is
 * done, which is what "start it and get on with something else" needs. The issue button opens the
 * dialog itself, because there the user is already watching.
 *
 * Model, permission and the extra instruction are only ever taken from the directive when the user
 * named them. Everything left null falls through to the project mapping, then the app default,
 * then the CLI's own configuration — the settings the user chose once and expects to hold.
 *
 * @returns the session id, for a caller that wants to open it after all.
 */
export async function startIssueWork(d: StartIssueWorkDirective): Promise<string> {
  if (!agentCan('session')) throw new Error(i18n.global.t('agent.target.unsupported'))
  const sessions = useAgentSessionStore()
  const prefix = d.projectPrefix || d.issueCode.split('-')[0] || ''

  const [runners, mappings, settings, template] = await Promise.all([
    listRunners(),
    listProjectMappings(),
    getSessionSettings().catch(() => ({}) as Partial<Awaited<ReturnType<typeof getSessionSettings>>>),
    readTemplate(),
  ])

  const mapping = pickMapping(mappings, prefix, useOrgStore().activeOrgId)
  // Two separate failures, which used to be one (RLY-3-11, D-6).
  //
  // `sourcePath` was the test, and a relay target never sends one — so every issue-work request on a
  // relay failed here, and the sentence the user saw was `agent.target.unsupported` ("this target
  // cannot hold a session"), which is neither true nor actionable. A mapping that exists but has no
  // folder chosen on the target computer is `needsTargetComputer`: the fix is over there, and saying
  // so is the difference between a dead end and an instruction.
  if (!mapping) throw new Error(i18n.global.t('agentAsk.work.noSource', { prefix }))
  if (!mappingIsReady(mapping)) {
    throw new Error(i18n.global.t('agent.target.needsTargetComputer'))
  }
  // A `wks_` id on a relay, an absolute path on the desktop shell. The caller never parses it.
  const target = mappingTarget(mapping)

  // Most specific first, same order as the issue button: the project's own default, then the
  // app-wide one, then whichever runner happens to be listed first.
  const known = (id?: string | null) => (id && runners.some((r) => r.id === id) ? id : '')
  const runnerId =
    known(mapping.defaultRunnerId) || known(settings.defaultRunnerId) || runners[0]?.id || ''
  if (!runnerId) throw new Error(i18n.global.t('agentAsk.work.noRunner'))
  const runner = runners.find((r) => r.id === runnerId) as Runner | undefined

  const model = d.model || mapping.defaultModel || runner?.models?.[0] || ''
  const prompt = buildIssueBrief(template, {
    issue: d.issue,
    project: { prefix, sourcePath: mapping.sourcePath, extraPrompt: mapping.extraPrompt },
    parent: d.parent,
    comments: d.comments,
    subIssues: d.subIssues,
    siblings: d.siblings,
    extraPrompt: d.instruction,
  })

  // A runner with no session protocol cannot hold a conversation, so the brief goes out as a
  // one-shot job instead. Same brief, same absence of a window.
  if (!sessions.supportsStreaming(runnerId)) {
    const job = await useAgentJobsStore().dispatch({
      issueCode: d.issueCode,
      mode: 'execute',
      runnerId,
      model,
      prompt,
      cwd: target,
    })
    return job.id
  }

  // A session still open on this issue gets the brief as its next turn instead of a second process
  // being started beside it. Two agents editing one checkout is not two agents working — it is one
  // of them overwriting the other, and the runner and model are already settled over there, which
  // is why the issue button continues an open session too.
  const live = sessions.activeFor(d.issueCode)
  if (live) {
    await sessions.send(live.id, prompt)
    return live.id
  }

  const session = await sessions.start({
    issueCode: d.issueCode,
    issueTitle: d.issue.title,
    orgId: mapping.orgId || useOrgStore().activeOrgId || undefined,
    projectId: useIssueStore().projects.find((p) => p.prefix === prefix)?.id,
    runnerId,
    model,
    cwd: target,
    // Agents that negotiate permission per call have nothing to set at launch. Otherwise an
    // unnamed mode stays unnamed, which is what leaves the CLI's own configuration in charge.
    permissionMode: asksDuringRun(sessions.protocolOf(runnerId))
      ? undefined
      : d.permissionMode || undefined,
  })
  await sessions.send(session.id, prompt)
  return session.id
}
