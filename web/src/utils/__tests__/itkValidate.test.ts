import { sha256Hex } from '@/utils/sha256'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { ITK_CRM_LIMITS, ITK_DOCS_LIMITS, ITK_LIMITS, ITK_ORG_LIMITS, ITK_PROJECT_LIMITS, ItkValidationError, validateOrgHeader, validateDocsChunk, validateDocsHeader, validateItkPayload, validateProjectChunk, validateProjectHeader } from '@/utils/itkValidate'

// The same file the server's validator is tested against. If the two drift, one of the suites fails.
const conformance = JSON.parse(readFileSync(fileURLToPath(new URL('../../../../api/test/fixtures/itk-validation-cases.json', import.meta.url)), 'utf8'))

function expand(v: any): any {
  if (Array.isArray(v)) return v.map(expand)
  if (v && typeof v === 'object') {
    if (v.$chars) return (v.char || 'x').repeat(v.$chars)
    if (v.$nest) {
      let deep: any = 'leaf'
      for (let i = 0; i < v.$nest; i++) deep = [deep]
      return deep
    }
    if (v.$repeat) return Array.from({ length: v.$repeat }, (_, i) => JSON.parse(JSON.stringify(v.item).replaceAll('$i', String(i))))
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, expand(x)]))
  }
  return v
}

function applyTo(base: any, patches: any[]) {
  const out = JSON.parse(JSON.stringify(base))
  for (const [path, value] of patches) {
    const segs = String(path).split('.')
    const last = segs.pop()!
    let at = out
    for (const s of segs) at = at[s]
    at[last] = expand(value)
  }
  return out
}

const applyCase = (c: any) => applyTo(conformance.base, c.patch)

describe('itk validator conformance', () => {
  it('uses the server limits', () => {
    expect({ ...ITK_LIMITS }).toEqual(conformance.limits)
  })

  it.each(conformance.cases.map((c: any) => [c.name, c]))('%s', (_name, c: any) => {
    const payload = applyCase(c)
    if (!c.code) {
      expect(() => validateItkPayload(payload)).not.toThrow()
      return
    }
    let error: unknown
    try {
      validateItkPayload(payload)
    } catch (e) {
      error = e
    }
    expect(error).toBeInstanceOf(ItkValidationError)
    expect((error as ItkValidationError).code).toBe(c.code)
    expect((error as ItkValidationError).detail).toMatch(new RegExp(c.detail))
  })
})

describe('itk docs validator conformance', () => {
  it('uses the server limits', () => {
    expect(ITK_DOCS_LIMITS).toEqual(conformance.docsLimits)
  })

  it('hashes a chunk to the same value as the server', () => {
    const { body, hash } = conformance.docsBase.chunk as any
    expect(sha256Hex(new TextEncoder().encode(JSON.stringify({ docs: body.docs, versions: body.versions, comments: body.comments, files: body.files })))).toBe(hash)
  })

  it.each((conformance.docsCases as any[]).map((c) => [`${c.on}: ${c.name}`, c]))('%s', (_name, c: any) => {
    const header = applyTo(conformance.docsBase.header, c.on === 'header' ? c.patch : [])
    const body = applyTo(conformance.docsBase.chunk.body, c.on === 'chunk' ? c.patch : [])
    const run = () => {
      const ctx = validateDocsHeader(header)
      if (c.on === 'chunk') validateDocsChunk(body, conformance.docsBase.chunk.seq, ctx)
    }
    if (!c.code) { expect(run).not.toThrow(); return }
    let error: unknown
    try { run() } catch (e) { error = e }
    expect(error).toBeInstanceOf(ItkValidationError)
    expect((error as ItkValidationError).code).toBe(c.code)
    expect((error as ItkValidationError).detail).toMatch(new RegExp(c.detail))
  })
})

describe('itk project validator conformance', () => {
  it('uses the server limits', () => {
    expect({ ...ITK_PROJECT_LIMITS }).toEqual(conformance.projectLimits)
  })

  it('hashes a link batch to the same value as the server', () => {
    const { linkSample, linkSampleHash } = conformance.projectBase as any
    expect(sha256Hex(new TextEncoder().encode(JSON.stringify(linkSample)))).toBe(linkSampleHash)
  })

  it('hashes a chunk to the same value as the server', () => {
    const { body, hash } = conformance.projectBase.chunk as any
    expect(sha256Hex(new TextEncoder().encode(JSON.stringify({ issues: body.issues, files: body.files })))).toBe(hash)
  })

  it.each(conformance.projectCases.map((c: any) => [`${c.on}: ${c.name}`, c]))('%s', (_name, c: any) => {
    const header = applyTo(conformance.projectBase.header, c.on === 'header' ? c.patch : [])
    const body = applyTo(conformance.projectBase.chunk.body, c.on === 'chunk' ? c.patch : [])
    const run = () => {
      const ctx = validateProjectHeader(header)
      if (c.on === 'chunk') validateProjectChunk(body, conformance.projectBase.chunk.seq, ctx)
    }
    if (!c.code) {
      expect(run).not.toThrow()
      return
    }
    let error: unknown
    try {
      run()
    } catch (e) {
      error = e
    }
    expect(error).toBeInstanceOf(ItkValidationError)
    expect((error as ItkValidationError).code).toBe(c.code)
    expect((error as ItkValidationError).detail).toMatch(new RegExp(c.detail))
  })
})

describe('itk crm validator conformance', () => {
  it('uses the server limits', () => {
    expect({ ...ITK_CRM_LIMITS }).toEqual(conformance.crmLimits)
  })

  it.each((conformance.crmCases as any[]).map((c) => [`${c.on}: ${c.name}`, c]))('%s', (_name, c: any) => {
    const header = applyTo(conformance.crmBase.header, c.on === 'header' ? c.patch : [])
    const body = applyTo(conformance.crmBase.chunk.body, c.on === 'chunk' ? c.patch : [])
    const run = () => {
      const ctx = validateProjectHeader(header)
      if (c.on === 'chunk') validateProjectChunk(body, conformance.crmBase.chunk.seq, ctx)
    }
    if (!c.code) {
      expect(run).not.toThrow()
      return
    }
    let error: unknown
    try {
      run()
    } catch (e) {
      error = e
    }
    expect(error).toBeInstanceOf(ItkValidationError)
    expect((error as ItkValidationError).code).toBe(c.code)
    expect((error as ItkValidationError).detail).toMatch(new RegExp(c.detail))
  })
})

describe('itk org validator conformance', () => {
  it('uses the server limits', () => {
    expect({ ...ITK_ORG_LIMITS }).toEqual(conformance.orgLimits)
  })

  it.each((conformance.orgCases as any[]).map((c) => [`${c.on}: ${c.name}`, c]))('%s', (_name, c: any) => {
    const run = () => validateOrgHeader(applyTo(conformance.orgBase.header, c.patch))
    if (!c.code) {
      expect(run).not.toThrow()
      return
    }
    let error: unknown
    try {
      run()
    } catch (e) {
      error = e
    }
    expect(error).toBeInstanceOf(ItkValidationError)
    expect((error as ItkValidationError).code).toBe(c.code)
    expect((error as ItkValidationError).detail).toMatch(new RegExp(c.detail))
  })
})
