// @vitest-environment happy-dom
// IST-115-2: which instruction a lane offers, and that release never goes out in a batch.
import { beforeEach, describe, expect, it } from 'vitest'
import {
  fillTemplate,
  inBulk,
  nextStepOf,
  readNextStepTemplates,
  writeNextStepTemplates,
} from '@/utils/agentNextStep'

describe('nextStepOf', () => {
  it('maps the three lanes that have a next step', () => {
    expect(nextStepOf('check', true)).toBe('mergeDevelop')
    expect(nextStepOf('undeployed', true)).toBe('release')
    expect(nextStepOf('deployed', true)).toBe('cleanup')
  })

  it('offers nothing for the other lanes or for work with no issue', () => {
    for (const lane of ['answer', 'running', 'idle'] as const) expect(nextStepOf(lane, true)).toBe('')
    expect(nextStepOf('check', false)).toBe('')
  })
})

describe('inBulk', () => {
  it('keeps release out of a batch', () => {
    expect(inBulk('release')).toBe(false)
    expect(inBulk('mergeDevelop')).toBe(true)
    expect(inBulk('cleanup')).toBe(true)
  })
})

describe('templates', () => {
  beforeEach(() => localStorage.clear())

  it('fills every {code}', () => {
    expect(fillTemplate('{code} → develop ({code})', 'IST-9')).toBe('IST-9 → develop (IST-9)')
  })

  it('stores only edited steps and ignores what is not a step', () => {
    writeNextStepTemplates({ mergeDevelop: 'merge {code}', cleanup: '   ' })
    expect(readNextStepTemplates()).toEqual({ mergeDevelop: 'merge {code}' })
    localStorage.setItem('agent-next-step-templates', JSON.stringify({ release: 'go', bogus: 'x' }))
    expect(readNextStepTemplates()).toEqual({ release: 'go' })
    localStorage.setItem('agent-next-step-templates', 'not json')
    expect(readNextStepTemplates()).toEqual({})
  })
})
