// @vitest-environment happy-dom
//
// The issue work dialog renders the base brief on open and appends the one-off instruction on 실행
// (IST-24). The quick conversation still calls buildIssueBrief in one go — the two must agree.

import { describe, expect, it } from 'vitest'

import { appendExtraInstruction, buildIssueBrief, renderIssueBrief } from '@/utils/agentIssueWork'

const template = '# {{issue.code}} {{issue.title}}\n{{project.extraPrompt}}\n{{subIssues}}'
const input = {
  issue: { code: 'IST-24', title: 'Two-column dialog', status: 'backlog' },
  project: { prefix: 'IST', extraPrompt: 'Use tokens only.' },
  subIssues: [{ code: 'IST-25', title: 'Child', status: 'planned' }],
}

describe('issue brief', () => {
  it('render + append equals the one-step brief', () => {
    const extra = '  diff summary too  '
    expect(appendExtraInstruction(renderIssueBrief(template, input), extra)).toBe(
      buildIssueBrief(template, { ...input, extraPrompt: extra }),
    )
  })

  it('fills the template variables in the base brief', () => {
    const base = renderIssueBrief(template, input)
    expect(base).toContain('IST-24 Two-column dialog')
    expect(base).toContain('Use tokens only.')
    expect(base).toContain('- IST-25 [planned]: Child')
    expect(base).not.toContain('## 추가 지시')
  })

  it('an edited base brief is sent as is, with the instruction under its heading', () => {
    expect(appendExtraInstruction('edited brief', 'more')).toBe('edited brief\n\n## 추가 지시\nmore\n')
    expect(appendExtraInstruction('edited brief', '   ')).toBe('edited brief')
    expect(appendExtraInstruction('edited brief', null)).toBe('edited brief')
  })
})
