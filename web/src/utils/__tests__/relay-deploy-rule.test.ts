// @vitest-environment happy-dom
//
// The deploy rule (IST-115-4): per project, which branches count as released — or the issue status —
// with a default for the rest, and what happens when the connected app is too old for branches.

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeAgentTransport } from '@/agent/transport/fakeTransport'
import type { IssueStage } from '@/agent/transport'

const fake = new FakeAgentTransport()
vi.mock('@/agent/transport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/agent/transport')>()
  return { ...actual, getAgentTransport: () => fake }
})

import { deployRuleFor, deployRuleState, deploySettings, parseBranches, saveDeploySettings, scanReleaseBranches } from '@/utils/deployRule'
import { scanIssueStages } from '@/utils/localAgent'
import { useIssueStore } from '@/stores/issueStore'

const stage = (code: string): IssueStage => ({ code, stage: 'released', repos: [] })
const GIT_DEFAULT = { by: 'git' as const, releaseBranches: [] }

beforeEach(() => {
  setActivePinia(createPinia())
  useIssueStore().projects = [
    { id: 'p_fon', prefix: 'FON', name: '폰트' },
    { id: 'p_web', prefix: 'WEB', name: '웹' },
  ] as never
  localStorage.clear()
  saveDeploySettings({ default: GIT_DEFAULT, projects: {} })
  deployRuleState.branchesUnsupported = false
  vi.restoreAllMocks()
})

describe('parseBranches', () => {
  it('splits on commas and newlines, trims and drops repeats', () => {
    expect(parseBranches(' main, release/*\nproduction,,main ')).toEqual(['main', 'release/*', 'production'])
    expect(parseBranches('  ')).toEqual([])
  })
})

describe('rules per project', () => {
  it('uses the project’s own rule, and the default for a project without one', () => {
    saveDeploySettings({
      default: { by: 'git', releaseBranches: ['main'] },
      projects: { p_fon: { by: 'status', releaseBranches: [] } },
    })
    expect(deployRuleFor('FON-1').by).toBe('status')
    expect(deployRuleFor('WEB-2')).toEqual({ by: 'git', releaseBranches: ['main'] })
    // A prefix this organization has no project for follows the default too.
    expect(deployRuleFor('ZZZ-9').by).toBe('git')
    expect(scanReleaseBranches('FON-1')).toBeUndefined()
    expect(scanReleaseBranches('WEB-2')).toEqual(['main'])
  })

  it('persists, and reads the single rule an earlier version saved as the default', () => {
    saveDeploySettings({ default: GIT_DEFAULT, projects: { p_web: { by: 'git', releaseBranches: ['prod', ' prod '] } } })
    expect(JSON.parse(localStorage.getItem('agent-deploy-rule')!)).toEqual({
      default: GIT_DEFAULT,
      projects: { p_web: { by: 'git', releaseBranches: ['prod'] } },
    })
    // The first version's shape: one rule, no projects.
    localStorage.setItem('agent-deploy-rule', JSON.stringify({ by: 'status', releaseBranches: [] }))
    vi.resetModules()
    return import('@/utils/deployRule').then((m) => {
      expect(m.deploySettings.default.by).toBe('status')
      expect(m.deploySettings.projects).toEqual({})
    })
  })
})

describe('scanIssueStages', () => {
  it('scans each group of projects with its own branches', async () => {
    saveDeploySettings({
      default: GIT_DEFAULT,
      projects: { p_fon: { by: 'git', releaseBranches: ['production'] }, p_web: { by: 'git', releaseBranches: ['main'] } },
    })
    const scan = vi
      .spyOn(fake, 'scanIssueStages')
      .mockImplementation(async (codes: string[]) => codes.map(stage))

    const stages = await scanIssueStages(['FON-1', 'WEB-2', 'FON-3', 'ZZZ-9'])

    expect(stages.map((s) => s.code).sort()).toEqual(['FON-1', 'FON-3', 'WEB-2', 'ZZZ-9'])
    expect(scan).toHaveBeenCalledTimes(3)
    expect(scan).toHaveBeenCalledWith(['FON-1', 'FON-3'], ['production'])
    expect(scan).toHaveBeenCalledWith(['WEB-2'], ['main'])
    expect(scan).toHaveBeenCalledWith(['ZZZ-9'])
  })

  it('falls back to the app default when the app refuses the field, and says so', async () => {
    saveDeploySettings({ default: { by: 'git', releaseBranches: ['production'] }, projects: {} })
    const scan = vi
      .spyOn(fake, 'scanIssueStages')
      .mockImplementation(async (codes: string[], branches?: string[]) => {
        if (branches) throw new Error('unknown field `releaseBranches`')
        return codes.map(stage)
      })

    expect(await scanIssueStages(['FON-1'])).toEqual([stage('FON-1')])
    expect(scan).toHaveBeenCalledTimes(2)
    expect(scan.mock.calls[1]).toEqual([['FON-1']])
    expect(deployRuleState.branchesUnsupported).toBe(true)
  })

  it('sends nothing extra when no branches are set', async () => {
    const scan = vi.spyOn(fake, 'scanIssueStages').mockResolvedValue([])
    await scanIssueStages(['FON-1'])
    expect(scan).toHaveBeenCalledWith(['FON-1'])
    expect(deploySettings.default).toEqual(GIT_DEFAULT)
  })
})
