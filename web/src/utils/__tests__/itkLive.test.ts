// IST-89: `.itk` round trips against running servers, through the browser's own export and import
// code (zip, validation, chunking, presigned uploads). Skipped unless ITK_LIVE_TARGET is set; the
// usual way to run it is server/scripts/itk-roundtrip.mjs, which starts Standalone servers for it.
//
//   ITK_LIVE_TARGET=<origin>  ITK_LIVE_TARGET_TOKEN=<jwt>   where files are imported
//   ITK_LIVE_SOURCE=<origin>  ITK_LIVE_SOURCE_TOKEN=<jwt>   where they are exported (default: the target)
//   ITK_LIVE_SOURCE_ORG=<orgId>                            source org (default: the first of /orgs/me)
//   ITK_LIVE_SEED=1                                        create the source data first (a Standalone source)
//   ITK_LIVE_ISSUE=<code> ITK_LIVE_PROJECT=<prefix> ITK_LIVE_CRM=<prefix> ITK_LIVE_DOCS=<org|prefix>
//                                                          what to export when not seeding
//   ITK_LIVE_STAGES=issue,project,docs,crm,org             which stages to run (default: all)
//   ITK_LIVE_SAVE_DIR=<dir>                                keep each exported file there
//
// Nothing is written to the source except what exporting itself records (the privacy audit row).
import { beforeAll, describe, expect, it, vi } from 'vitest'

interface Side { base: string; token: string; orgId: string; meId: string }
const live = vi.hoisted(() => ({ side: null as Side | null }))

// The real modules talk to whichever server `live.side` names.
vi.mock('@/api/client', () => {
  async function api(path: string, init: RequestInit = {}) {
    const s = live.side!
    const res = await fetch(`${s.base}/api${path}`, {
      ...init,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${s.token}`, ...(s.orgId ? { 'X-Org-Id': s.orgId } : {}), ...(init.headers as Record<string, string> || {}) },
    })
    const json: any = await res.json().catch(() => null)
    if (!res.ok || !json?.success) {
      throw Object.assign(new Error(`${init.method || 'GET'} ${path} → ${res.status} ${json?.error?.code || ''} ${json?.message || ''}`), { statusCode: res.status, errorCode: json?.error?.code, data: json?.data })
    }
    return json.data
  }
  return { api, get: (p: string) => api(p), post: (p: string, b: unknown) => api(p, { method: 'POST', body: JSON.stringify(b) }) }
})

import { readItkArchive, readItkDocsArchive, readItkProjectArchive } from '@/utils/itkArchive'
import { validateItkPayload } from '@/utils/itkValidate'
import { buildLocalPreview, commitImport, exportIssueAsItk, fetchImportContext, type ImportMapping, type ImportMember } from '@/utils/itkTransfer'
import { beginProjectImport, buildProjectPreview, exportProjectAsItk, fetchProjectContext, runDocsImport, runProjectImport, validateProjectArchive } from '@/utils/itkProject'
import { beginDocsImport, docPeople, exportDocsAsItk, fetchDocsContext, validateDocsArchive } from '@/utils/itkDocs'
import { beginOrgImport, buildOrgPreview, exportOrgAsItk, fetchOrgContext, readItkOrgArchive, runOrgImport } from '@/utils/itkOrg'

const env = process.env
const TARGET = env.ITK_LIVE_TARGET
const STAGES = new Set((env.ITK_LIVE_STAGES || 'issue,project,docs,crm,org').split(','))
const REASON = 'IST-89 live round trip'
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0))

// downloadBlob() saves through an <a download>; here the blob is kept instead.
const saved: { blob: Blob; name: string }[] = []
;(globalThis as any).document = { createElement: () => ({ click() {}, remove() {} }), body: { appendChild() {} } }
URL.createObjectURL = (blob: Blob) => { saved.push({ blob: blob as Blob, name: '' }); return `blob:${saved.length}` }
URL.revokeObjectURL = () => {}

async function lastSaved(name: string): Promise<Blob> {
  const blob = saved.at(-1)!.blob
  if (env.ITK_LIVE_SAVE_DIR) {
    const { writeFile } = await import('node:fs/promises')
    await writeFile(`${env.ITK_LIVE_SAVE_DIR}/${name}.itk`, new Uint8Array(await blob.arrayBuffer()))
  }
  return blob
}

const on = async <T>(side: Side, fn: () => Promise<T>): Promise<T> => {
  const outer = live.side
  live.side = side
  try { return await fn() } finally { live.side = outer }
}
const call = <T = any>(side: Side, path: string, method = 'GET', body?: unknown): Promise<T> =>
  on(side, async () => {
    const { api } = (await import('@/api/client')) as any
    return api(path, body === undefined ? { method } : { method, body: JSON.stringify(body) })
  })

async function connect(base: string, token: string, orgId?: string): Promise<Side> {
  const side: Side = { base, token, orgId: orgId || '', meId: '' }
  const me = await call<any>(side, '/auth/me')
  side.meId = (me.user || me).userId
  if (!side.orgId) {
    const orgs = await call<any>(side, '/orgs/me')
    side.orgId = (Array.isArray(orgs) ? orgs : orgs.orgs)[0].orgId
  }
  return side
}

async function members(side: Side): Promise<ImportMember[]> {
  const list = await call<any>(side, `/orgs/${side.orgId}/members`).catch(() => [])
  const rows: any[] = Array.isArray(list) ? list : list?.members || list?.items || []
  return rows.filter((m) => !m.withdrawn).map((m) => ({ userId: m.userId || m.UserID, name: m.name || '', email: m.email || '' }))
}

const stamp = Date.now().toString(36).slice(-4).toUpperCase()
const newProject = (side: Side, name: string, prefix: string, template = 'default') =>
  call<any>(side, '/manage/projects', 'POST', { name: `${name} ${stamp}`, prefix: `${prefix}${stamp}`, template, color: '#336dfc' })

async function putFile(url: string, bytes: Uint8Array, type: string) {
  const r = await fetch(url, { method: 'PUT', body: new Blob([bytes as Uint8Array<ArrayBuffer>], { type }), headers: { 'Content-Type': type } })
  if (!r.ok) throw new Error(`PUT ${url.split('?')[0]} → ${r.status}`)
}

// A project with what the format carries: a parent and a sub-issue, an attachment, an editor image
// in the description, a comment; a CRM project with a company and a contact; org and project documents.
async function seed(side: Side) {
  const project = await newProject(side, 'ITK 원본', 'SRC')
  const image = await call<any>(side, '/manage/editor/image-upload', 'POST', { fileName: 'pixel.png', contentType: 'image/png' })
  await putFile(image.uploadUrl, PNG, 'image/png')
  const parent = await call<any>(side, '/manage/issues', 'POST', {
    projectId: project.id, title: '단독버전 원본 이슈', description: `<p>본문 <img src="${image.viewUrl}"></p>`, type: 'task', priority: 'high', status: 'in_progress',
  })
  await call(side, '/manage/issues', 'POST', { projectId: project.id, parentId: parent.id, title: '하위 이슈', type: 'task', priority: 'low', status: 'backlog' })
  const text = new TextEncoder().encode('attachment 첨부 ' + stamp)
  const [up] = await call<any[]>(side, `/manage/issues/${project.id}/${parent.id}/attachments/upload-urls`, 'POST', { files: [{ fileName: 'note.txt', fileSize: text.length, contentType: 'text/plain' }] })
  await putFile(up!.uploadUrl, text, 'text/plain')
  await call(side, `/manage/issues/${project.id}/${parent.id}/comments`, 'POST', { content: '댓글 하나' })

  const crm = await newProject(side, 'ITK 고객', 'CRM', 'crm')
  const account = await call<any>(side, '/manage/accounts', 'POST', { name: `고객사 ${stamp}` })
  const contact = await call<any>(side, `/manage/accounts/${account.id}/contacts`, 'POST', { name: '홍길동', phone: '010-1234-5678', email: 'hong@example.com' })
  await call(side, '/manage/issues', 'POST', { projectId: crm.id, title: '문의 티켓', type: 'task', priority: 'medium', status: 'backlog', accountId: account.id, contactId: contact.id })

  const doc = await call<any>(side, '/documents/docs', 'POST', { spaceId: 'org', title: `조직 문서 ${stamp}`, bodyHtml: '<p>조직 문서</p>', visibility: 'org' })
  const [dup] = await call<any[]>(side, `/documents/docs/org/${doc.id}/attachments/upload-urls`, 'POST', { files: [{ fileName: 'doc.txt', fileSize: text.length, contentType: 'text/plain' }] })
  if (dup?.uploadUrl) await putFile(dup.uploadUrl, text, 'text/plain')
  await call(side, '/documents/docs', 'POST', { spaceId: project.id, title: '프로젝트 문서', bodyHtml: '<p>프로젝트 문서</p>' })
  return { issueCode: parent.code as string, project: project.prefix as string, crm: crm.prefix as string, docs: 'org' }
}

function seedMapping(p: { people: { ref: string; matchedUserId: string }[]; unknown: any; options: any }): ImportMapping {
  const m: ImportMapping = { users: {}, status: {}, type: {}, priority: {}, resolution: {}, customField: {}, defaultResolution: p.options.resolution[0]?.key || '' }
  for (const person of p.people) m.users[person.ref] = person.matchedUserId || ''
  const pick = (kind: 'status' | 'type' | 'priority' | 'resolution', fallback: string) => {
    const opts = p.options[kind]
    const def = opts.find((o: any) => o.key === fallback)?.key || opts[0]?.key || ''
    for (const u of p.unknown[kind]) m[kind][u.key] = def
  }
  pick('status', 'backlog'); pick('type', 'task'); pick('priority', 'medium'); pick('resolution', 'fixed')
  for (const u of p.unknown.customField) m.customField[u.key] = ''
  return m
}

// Sub-issues included: the paged list counts top-level issues only.
async function issueCount(side: Side, projectId: string): Promise<number> {
  const all = await call<any>(side, `/manage/issues/project/${projectId}?all=true`)
  return (Array.isArray(all) ? all : all.items).length
}

describe.skipIf(!TARGET)('.itk live round trip', () => {
  let src: Side
  let dst: Side
  let what: { issueCode?: string; project?: string; crm?: string; docs?: string }
  const projectByPrefix = (side: Side, prefix: string) => call<any>(side, `/projects/${encodeURIComponent(prefix)}`)

  beforeAll(async () => {
    dst = await connect(TARGET!, env.ITK_LIVE_TARGET_TOKEN!)
    src = env.ITK_LIVE_SOURCE ? await connect(env.ITK_LIVE_SOURCE, env.ITK_LIVE_SOURCE_TOKEN!, env.ITK_LIVE_SOURCE_ORG) : dst
    what = env.ITK_LIVE_SEED === '1' ? await seed(src) : { issueCode: env.ITK_LIVE_ISSUE, project: env.ITK_LIVE_PROJECT, crm: env.ITK_LIVE_CRM, docs: env.ITK_LIVE_DOCS }
    console.log(`source ${src.base} org ${src.orgId} as ${src.meId} → target ${dst.base} org ${dst.orgId} as ${dst.meId}`, what)
  }, 60_000)

  it.runIf(STAGES.has('issue'))('issue: export → import, files byte-identical', async () => {
    expect(what.issueCode, 'ITK_LIVE_ISSUE').toBeTruthy()
    const issue = await call<any>(src, `/issues/${what.issueCode}`)
    const warnings = await on(src, () => exportIssueAsItk({ projectId: issue.projectId, issueId: issue.id, issueCode: issue.code, orgSlug: 'live', include: { attachments: true, subIssues: true, comments: true }, reason: REASON }))
    const archive = await readItkArchive(await lastSaved(`issue-${issue.code}`))
    validateItkPayload(archive.payload)
    const into = await newProject(dst, 'ITK 이슈 가져오기', 'II')
    const result = await on(dst, async () => {
      const ctx = await fetchImportContext(into.id, archive.payload.manifest.exportId)
      const preview = buildLocalPreview(archive, ctx, await members(dst), dst.meId)
      return commitImport({ projectId: into.id, archive, mapping: seedMapping(preview), confirmDuplicate: true, personalData: 'name_only' })
    })
    console.log('issue', issue.code, '→', result.root.code, result.counts, 'warnings', warnings, 'skipped', result.skippedFiles)
    expect(result.counts.issues).toBe(archive.payload.issues.length)
    expect(result.counts.files).toBe(archive.payload.manifest.files.length)
    // Attachments come back as the same bytes on the other side.
    const root = await call<any>(dst, `/manage/issues/${into.id}/${result.root.id}`)
    const sourceFiles = archive.payload.manifest.files.filter((f) => f.role === 'attachment')
    for (const att of root.attachments || []) {
      const { url } = await call<any>(dst, `/manage/issues/${into.id}/${result.root.id}/attachments/${att.id}/url`)
      const got = new Uint8Array(await (await fetch(url)).arrayBuffer())
      const want = sourceFiles.find((f) => f.name === att.fileName)
      expect(want, att.fileName).toBeTruthy()
      expect(Buffer.compare(Buffer.from(got), Buffer.from(archive.files.get(want!.id)!))).toBe(0)
    }
    // Inline images now point at the target's own store, and resolve there.
    for (const m of String(root.description || '').matchAll(/src="([^"]+\/upload\/editor-images\/[^"]+)"/g)) {
      expect(m[1]!.startsWith(dst.base), m[1]).toBe(true)
      expect((await fetch(m[1]!)).status).toBe(200)
    }
  }, 120_000)

  async function projectRoundTrip(prefix: string, name: string, contacts: boolean) {
    const project = await projectByPrefix(src, prefix)
    const warnings = await on(src, () => exportProjectAsItk({ projectId: project.id, prefix, orgSlug: 'live', include: { attachments: true, comments: true, documents: true, contacts }, reason: REASON }))
    const archive = await readItkProjectArchive(await lastSaved(`${name}-${prefix}`))
    validateProjectArchive(archive)
    const crm = archive.payload.project?.template === 'crm'
    const target = { mode: 'new' as const, name: `${name} ${stamp}`, prefix: `${crm ? 'CI' : 'PI'}${stamp}`, orgWide: true }
    const imported = await on(dst, async () => {
      const ctx = await fetchProjectContext(target, archive.payload.manifest.exportId, Number(archive.payload.project.maxFileSizeMb) || 0, crm ? 'crm' : 'default')
      const preview = buildProjectPreview(archive, ctx, await members(dst), dst.meId)
      const mapping = { ...seedMapping(preview), ...(crm ? { accounts: Object.fromEntries(preview.accounts.map((a) => [a.ref, a.matchedAccountId])) } : {}) }
      const job = await beginProjectImport({ archive, target, mapping, confirmDuplicate: true, personalData: 'name_only', confirmWiden: true, docVisibility: { org: { mode: 'org' }, team: { mode: 'private' } } })
      return runProjectImport(archive, job)
    })
    const expected = archive.payload.chunks.flat().length
    const got = await issueCount(dst, imported.projectId)
    console.log(name, prefix, '→', target.prefix, `${got}/${expected} issues`, `${archive.payload.manifest.files.length} files`, `${archive.payload.docChunks?.length || 0} doc chunks`, crm ? `${archive.payload.crm?.accounts?.length} accounts` : '', 'warnings', warnings.length)
    expect(got).toBe(expected)
    return { archive, projectId: imported.projectId }
  }

  it.runIf(STAGES.has('project'))('project: export → import as a new project', async () => {
    expect(what.project, 'ITK_LIVE_PROJECT').toBeTruthy()
    await projectRoundTrip(what.project!, 'ITK 프로젝트', false)
  }, 300_000)

  it.runIf(STAGES.has('crm'))('CRM project with contacts: companies and contacts come along', async () => {
    expect(what.crm, 'ITK_LIVE_CRM').toBeTruthy()
    const { archive } = await projectRoundTrip(what.crm!, 'ITK CRM', true)
    expect(archive.payload.crm?.accounts?.length).toBeGreaterThan(0)
    const accounts = await call<any>(dst, '/manage/accounts')
    const names = new Set((Array.isArray(accounts) ? accounts : accounts.items || []).map((a: any) => a.name))
    for (const a of archive.payload.crm!.accounts) expect(names.has(a.name), a.name).toBe(true)
  }, 300_000)

  it.runIf(STAGES.has('docs'))('documents: export → import into the target org', async () => {
    expect(what.docs, 'ITK_LIVE_DOCS').toBeTruthy()
    const spaceId = what.docs === 'org' ? 'org' : (await projectByPrefix(src, what.docs!)).id
    await on(src, () => exportDocsAsItk({ spaceId, orgSlug: 'live', include: { attachments: true, comments: true, versions: true, reactions: true }, reason: REASON }))
    const archive = await readItkDocsArchive(await lastSaved(`docs-${what.docs}`))
    validateDocsArchive(archive)
    const into = await newProject(dst, 'ITK 문서 가져오기', 'DI')
    await on(dst, async () => {
      const ctx = await fetchDocsContext(into.id, archive)
      const people = docPeople(archive.payload.people, archive.payload.chunks, archive.payload.manifest.exportedBy, await members(dst), dst.meId)
      const job = await beginDocsImport({ archive, spaceId: into.id, mapping: { users: Object.fromEntries(people.map((p) => [p.ref, p.matchedUserId])) }, confirmDuplicate: true, personalData: 'name_only', visibility: { org: { mode: 'org' }, team: { mode: 'private' } }, confirmWiden: ctx.target.widens })
      await runDocsImport(archive, job)
    })
    const expected = archive.payload.chunks.reduce((n, c) => n + c.docs.length, 0)
    const docs = await call<any>(dst, `/documents/docs?spaceId=${into.id}`)
    const got = (Array.isArray(docs) ? docs : docs.items || docs.docs || []).length
    console.log('docs', what.docs, '→', into.prefix, `${got}/${expected} docs`, `${archive.payload.manifest.files.length} files`)
    expect(got).toBe(expected)
  }, 300_000)

  it.runIf(STAGES.has('org'))('whole org: export → import', async () => {
    await on(src, () => exportOrgAsItk({ orgSlug: 'live', include: { attachments: true, comments: true, contacts: true }, reason: REASON }))
    const archive = await readItkOrgArchive(await lastSaved('org'))
    const before = (await call<any[]>(dst, '/manage/projects')).length
    const prefixes = await on(dst, async () => {
      const ctx = await fetchOrgContext(archive.header.manifest.exportId)
      const preview = buildOrgPreview(archive, ctx, dst.meId)
      const handle = await beginOrgImport({ archive, mapping: { users: Object.fromEntries(preview.users.map((u) => [u.ref, u.choice])), teams: Object.fromEntries(preview.teams.map((x) => [x.ref, x.choice])) }, confirmDuplicate: true })
      await runOrgImport({ archive, handle, places: Object.fromEntries(preview.projects.map((p) => [p.key, { name: p.name, prefix: p.prefix }])), meId: dst.meId, confirmDuplicate: true })
      return preview.projects.map((p) => p.prefix)
    })
    const after = await call<any[]>(dst, '/manage/projects')
    console.log('org', archive.header.manifest.source?.orgSlug, '→', prefixes, `${archive.header.users.length} people`, `${archive.header.teams.length} teams`, `${archive.parts.size} parts`)
    expect(after.length - before).toBe(archive.header.projects.length)
    for (const p of archive.header.projects) {
      if (!p.part) continue
      const part = await readItkProjectArchive(archive.parts.get(p.part)!)
      const placed = after.find((x) => x.prefix === prefixes[archive.header.projects.indexOf(p)])
      expect(await issueCount(dst, placed.id)).toBe(part.payload.chunks.flat().length)
    }
  }, 600_000)
})
