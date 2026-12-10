// IST-89-2: the browser half of moving a whole project. Export pages are ordered and grouped into
// chunk files here; import replays those as numbered steps, so a closed tab or lost connection can carry on from where
// the server says it got to. Nothing about the file leaves until the person presses Import.

import { get, post } from '@/api/client'
import { buildItkProjectArchive, ITK_MAX_FILE_BYTES, itkFileName, ItkError, type ItkDocsArchive, type ItkDocsChunk, type ItkFile, type ItkProjectArchive, type ItkProjectPayload } from '@/utils/itkArchive'
import { ITK_CRM_LIMITS, ITK_LIMITS, ITK_PROJECT_LIMITS, validateDocsChunk, validateProjectChunk, validateProjectHeader } from '@/utils/itkValidate'
import { sha256Hex } from '@/utils/sha256'
import { arrangeDocs, collectDocs, docChunkBody, docHashes, docIndexOf, forEachLimited, summarizeDocs, uploadDocFiles, type DocVisibilityChoice } from '@/utils/itkDocs'
import { downloadBlob, type ExportWarning, type ImportContext, type ImportFieldOption, type ImportMapping, type ImportMember, type ImportOption, type ImportPerson, type ImportUnknown, type PersonalDataMode } from '@/utils/itkTransfer'

export interface ProjectExportOptions { attachments: boolean; comments: boolean; documents?: boolean; contacts?: boolean }

interface ExportPage {
  exportId: string
  issues: any[]
  people: any[]
  files: ItkFile[]
  fileUrls: Record<string, string>
  warnings: ExportWarning[]
  nextCursor: string | null
  /** CRM projects: the companies this page's tickets name. */
  accounts?: any[]
  first?: { format: string; formatVersion: number; kind: string; exportedAt: string; exportedBy: string; source: any; options: any; project: any; releases: any[] }
}

const LINK_BATCH = ITK_PROJECT_LIMITS.LINK_BATCH
// Left free in a chunk for the list of its files, which travels with the issues.
const CHUNK_ROOM_BYTES = 400 * 1024

const textOf = (i: any): string => [i.description || '', ...(i.comments || []).map((c: any) => c.content || '')].join('\n')
const ownedFiles = (i: any): number => (i.attachments?.length || 0) + (i.comments || []).reduce((n: number, c: any) => n + (c.attachments?.length || 0), 0)

/**
 * Pages arrive in storage order. A file needs each parent no later than its children, and every chunk
 * within what one import step accepts, so the file's order and chunks are decided here. A parent or
 * link target the exporter could not see stays out of the file: the issue stands alone, the link
 * stays as text.
 */
export function arrangeIssues(all: any[], fileCounts: Map<string, number>): any[][] {
  const byRef = new Map(all.map((i) => [i.ref, i]))
  const parentOf = new Map(all.map((i) => {
    const parent = i.parentRef ? byRef.get(i.parentRef) : undefined
    return [i.ref, parent && !parent.parentRef ? parent.ref : null] as const
  }))
  const byAge = (a: any, b: any) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')) || String(a.ref).localeCompare(String(b.ref))
  const kids = new Map<string, any[]>()
  for (const i of all) {
    i.parentRef = parentOf.get(i.ref)
    i.links = (i.links || []).map((l: any) => (l.targetRef && !byRef.has(l.targetRef) ? { ...l, targetRef: null } : l))
    if (i.parentRef) kids.set(i.parentRef, [...(kids.get(i.parentRef) || []), i])
  }
  const ordered = all.filter((i) => !i.parentRef).sort(byAge).flatMap((r) => [r, ...(kids.get(r.ref) || []).sort(byAge)])

  const P = ITK_PROJECT_LIMITS
  const encoder = new TextEncoder()
  const chunks: any[][] = []
  let bytes = 0
  let files = 0
  let comments = 0
  for (const i of ordered) {
    const size = encoder.encode(JSON.stringify(i)).length
    const owned = fileCounts.get(i.ref) || 0
    const notes = i.comments?.length || 0
    const current = chunks[chunks.length - 1]
    if (!current || current.length >= P.CHUNK_ISSUES || bytes + size > P.CHUNK_BYTES - CHUNK_ROOM_BYTES || files + owned > P.CHUNK_FILES || comments + notes > ITK_LIMITS.COMMENTS_TOTAL) {
      chunks.push([i])
      bytes = size
      files = owned
      comments = notes
    } else {
      current.push(i)
      bytes += size
      files += owned
      comments += notes
    }
  }
  return chunks
}

export type ProjectProgress = (stage: 'pages' | 'files' | 'steps', done: number, total: number) => void

export async function exportProjectAsItk(args: { projectId: string; prefix: string; orgSlug: string; include: ProjectExportOptions; reason: string; onProgress?: ProjectProgress }): Promise<ExportWarning[]> {
  const { bytes, warnings } = await buildProjectItk(args)
  downloadBlob(new Blob([bytes], { type: 'application/zip' }), itkFileName(args.orgSlug, args.prefix))
  return warnings
}

/** The project's file, without saving it: an org file holds one of these per project. */
export async function buildProjectItk(args: { projectId: string; include: ProjectExportOptions; reason: string; onProgress?: ProjectProgress }): Promise<{ bytes: Uint8Array<ArrayBuffer>; warnings: ExportWarning[] }> {
  const flag = (v: boolean) => (v ? '1' : '0')
  const base = `/manage/transfer/projects/${encodeURIComponent(args.projectId)}/export`
  const warnings: ExportWarning[] = []
  const collected: any[] = []
  const fileCounts = new Map<string, number>()
  const people = new Map<string, any>()
  const files = new Map<string, ItkFile>()
  const urls = new Map<string, string>()
  const accounts = new Map<string, any>()
  let head: ExportPage['first'] | undefined
  let exportId = ''
  let cursor: string | null = null
  let fetched = 0
  do {
    const qs = new URLSearchParams(cursor ? { cursor } : { attachments: flag(args.include.attachments), comments: flag(args.include.comments), contacts: flag(!!args.include.contacts), reason: args.reason })
    const page: ExportPage = await get<ExportPage>(`${base}?${qs}`)
    if (page.first) { head = page.first; exportId = page.exportId }
    collected.push(...page.issues)
    const inline = page.files.filter((f) => f.role === 'inline')
    for (const i of page.issues) fileCounts.set(i.ref, ownedFiles(i) + inline.filter((f) => textOf(i).includes(f.originalUrl || '\0')).length)
    for (const p of page.people) people.set(p.ref, p)
    for (const a of page.accounts || []) accounts.set(a.ref, a)
    for (const f of page.files) { files.set(f.id, f); urls.set(f.id, page.fileUrls[f.id]!) }
    warnings.push(...page.warnings)
    fetched += page.issues.length
    args.onProgress?.('pages', fetched, 0)
    cursor = page.nextCursor
  } while (cursor)
  if (!head) throw new ItkError('not_itk')
  const chunks = arrangeIssues(collected, fileCounts)
  let docChunks: ItkDocsChunk[] = []
  // A CRM project's documents do not travel: the server refuses them both ways (ITK_CRM_UNSUPPORTED).
  if (args.include.documents && head.project?.template !== 'crm') {
    try {
      const d = await collectDocs({ spaceId: args.projectId, include: { attachments: args.include.attachments, comments: args.include.comments, versions: true, reactions: true }, reason: args.reason, onProgress: args.onProgress })
      docChunks = arrangeDocs(d.docs, d.versions, d.comments, d.fileCounts)
      for (const [ref, p] of d.people) people.set(ref, p)
      for (const [id, f] of d.files) { files.set(id, f); urls.set(id, d.urls.get(id)!) }
      warnings.push(...d.warnings)
    } catch (e: any) {
      if (e?.errorCode !== 'ITK_DOCS_EMPTY') throw e
    }
  }
  const P = ITK_PROJECT_LIMITS
  const crm = head.project?.template === 'crm' ? { accounts: [...accounts.values()] } : undefined
  if (crm && (crm.accounts.length > ITK_CRM_LIMITS.ACCOUNTS || crm.accounts.reduce((n, a) => n + a.contacts.length, 0) > ITK_CRM_LIMITS.CONTACTS)) throw new ItkError('too_large')
  const total = (of: (i: any) => number) => collected.reduce((sum, i) => sum + of(i), 0)
  if (people.size > P.PEOPLE || files.size > P.FILES || chunks.length > P.CHUNKS || total((i) => i.comments?.length || 0) > P.COMMENTS_TOTAL || total((i) => i.links?.length || 0) > P.LINKS_TOTAL) throw new ItkError('too_large')

  const list = [...files.values()]
  const bodies = new Map<string, Uint8Array>()
  const dead = new Set<string>()
  let done = 0
  let totalBytes = 0
  await forEachLimited(list, async (f) => {
    let bytes: Uint8Array | null = null
    try {
      const res = await fetch(urls.get(f.id)!)
      if (res.ok) bytes = new Uint8Array(await res.arrayBuffer())
    } catch { bytes = null }
    if (!bytes) {
      if (f.role !== 'inline') throw new Error(f.name)
      dead.add(f.id)
      warnings.push({ kind: 'inline_image_skipped', name: f.name })
    } else {
      totalBytes += bytes.length
      if (totalBytes > ITK_MAX_FILE_BYTES) throw new ItkError('too_large')
      f.size = bytes.length
      bodies.set(f.id, bytes)
    }
    done++
    args.onProgress?.('files', done, list.length)
  })

  const { project, releases, ...manifestHead } = head
  const payload: ItkProjectPayload = {
    manifest: { ...manifestHead, format: 'itk', exportId, chunks: chunks.length, docChunks: docChunks.length, sections: { project: 'data/project.json', people: 'data/people.json', issues: 'data/issues-NNNN.json', ...(docChunks.length ? { docs: 'data/docs-NNNN.json' } : {}), ...(crm ? { crm: 'data/crm.json' } : {}) }, files: list.filter((f) => !dead.has(f.id)) } as any,
    project, releases, people: [...people.values()], chunks, ...(docChunks.length ? { docChunks } : {}), ...(crm ? { crm } : {}),
  }
  return { bytes: buildItkProjectArchive(payload, bodies), warnings }
}

// ── Import: reading the file ──

function filesOfChunk(archive: ItkProjectArchive, issues: any[]): ItkFile[] {
  const refs = new Set<string>()
  let text = ''
  for (const i of issues) {
    text += i.description || ''
    for (const a of i.attachments || []) refs.add(a.file)
    for (const c of i.comments || []) {
      text += c.content || ''
      for (const a of c.attachments || []) refs.add(a.file)
    }
  }
  return archive.payload.manifest.files
    .filter((f) => (f.role === 'inline' ? text.includes(f.originalUrl || '\0') : refs.has(f.id)))
    // The size the upload is signed for has to be the bytes in hand, not what the manifest claims.
    .map((f) => ({ ...f, size: archive.files.get(f.id)?.length ?? f.size }))
}

function chunkBody(archive: ItkProjectArchive, issues: any[]) {
  return { issues: issues.map(({ links: _links, ...rest }) => rest), files: filesOfChunk(archive, issues) }
}

const hashOf = (value: unknown) => sha256Hex(new TextEncoder().encode(JSON.stringify(value)))

const hashes = new WeakMap<ItkProjectArchive, { chunks: string[]; links: string[] }>()
function contentHashes(archive: ItkProjectArchive) {
  let known = hashes.get(archive)
  if (!known) {
    const links = linksOf(archive.payload.chunks)
    known = {
      chunks: archive.payload.chunks.map((issues) => {
        const { issues: sent, files } = chunkBody(archive, issues)
        return hashOf({ issues: sent, files })
      }),
      links: Array.from({ length: Math.ceil(links.length / LINK_BATCH) }, (_, n) => hashOf({ links: links.slice(n * LINK_BATCH, (n + 1) * LINK_BATCH) })),
    }
    hashes.set(archive, known)
  }
  return known
}

function linksOf(chunks: any[][]): any[] {
  const out: any[] = []
  const seen = new Set<string>()
  for (const issues of chunks) {
    for (const i of issues) {
      for (const l of i.links || []) {
        if (l.targetRef) {
          const pair = [i.ref, l.targetRef].sort().join('|')
          if (seen.has(pair)) continue
          seen.add(pair)
        }
        out.push({ from: i.ref, ...l })
      }
    }
  }
  return out
}

function indexOf(chunks: any[][]): { ref: string; parentRef: string | null; code: string; seq: number }[] {
  return chunks.flatMap((issues, n) => issues.map((i) => ({ ref: i.ref, parentRef: i.parentRef || null, code: i.code || '', seq: n + 1 })))
}

function headerOf(archive: ItkProjectArchive) {
  const { manifest, project, releases, people, chunks } = archive.payload
  const { files: _files, ...head } = manifest
  const all = chunks.flat()
  const distinct = (key: string) => [...new Set(all.map((i) => i?.[key]).filter((v) => typeof v === 'string' && v))]
  return {
    manifest: head, project, releases, people, index: indexOf(chunks),
    values: { status: distinct('status'), type: distinct('type'), priority: distinct('priority'), resolution: distinct('resolution') },
    linkBatches: Math.ceil(linksOf(chunks).length / LINK_BATCH),
    chunkHashes: contentHashes(archive).chunks,
    linkHashes: contentHashes(archive).links,
    ...(archive.payload.docChunks?.length ? { docs: { index: docIndexOf(archive.payload.docChunks), chunkHashes: docHashes(archive, archive.payload.docChunks) } } : {}),
    ...(archive.payload.crm !== undefined ? { crm: archive.payload.crm } : {}),
  }
}

const isCrmArchive = (archive: ItkProjectArchive) => archive.payload.project?.template === 'crm'


/** Throws ItkValidationError on the first problem, the way the server would. */
export function validateProjectArchive(archive: ItkProjectArchive): void {
  const { manifest, chunks } = archive.payload
  const ctx = validateProjectHeader(headerOf(archive))
  if (manifest.files.length > ITK_PROJECT_LIMITS.FILES) throw new ItkError('too_large')
  chunks.forEach((issues, n) => validateProjectChunk({ issues, files: filesOfChunk(archive, issues) }, n + 1, ctx))
  ;(archive.payload.docChunks || []).forEach((c, n) => validateDocsChunk(docChunkBody(archive, c), n + 1, { personRefs: ctx.personRefs, docIndex: ctx.docIndex }))
  if (chunks.flat().reduce((sum, i) => sum + (i.comments?.length || 0), 0) > ITK_PROJECT_LIMITS.COMMENTS_TOTAL) throw new ItkError('too_large')
}

export interface ProjectFileSummary {
  formatVersion: unknown
  kind: unknown
  orgName: string
  exportedAt: string | null
  projectName: string
  prefix: string
  totalBytes: number
  issues: number
  subIssues: number
  comments: number
  files: number
  releases: number
  tags: number
  links: number
  documents: ReturnType<typeof summarizeDocs> | null
  crm: { accounts: number; contacts: number } | null
}

export function summarizeProjectArchive(archive: ItkProjectArchive): ProjectFileSummary {
  const { manifest, project, releases, chunks } = archive.payload
  const all = chunks.flat().filter(Boolean)
  let totalBytes = 0
  for (const b of archive.files.values()) totalBytes += b.length
  return {
    formatVersion: manifest.formatVersion, kind: manifest.kind,
    orgName: manifest.source?.orgName || manifest.source?.orgSlug || '', exportedAt: manifest.exportedAt || null,
    projectName: String(project?.name ?? ''), prefix: String(project?.prefix ?? ''), totalBytes,
    issues: all.length, subIssues: all.filter((i) => i.parentRef).length,
    comments: all.reduce((n, i) => n + (Array.isArray(i.comments) ? i.comments.length : 0), 0),
    files: Array.isArray(manifest.files) ? manifest.files.length : 0,
    releases: Array.isArray(releases) ? releases.length : 0,
    tags: new Set(all.flatMap((i) => (Array.isArray(i.tags) ? i.tags : []))).size,
    links: all.reduce((n, i) => n + (Array.isArray(i.links) ? i.links.length : 0), 0),
    documents: archive.payload.docChunks?.length ? summarizeDocs(archive.payload.docChunks) : null,
    crm: isCrmArchive(archive) ? {
      accounts: Array.isArray(archive.payload.crm?.accounts) ? archive.payload.crm!.accounts.length : 0,
      contacts: (archive.payload.crm?.accounts || []).reduce((n: number, a: any) => n + (Array.isArray(a?.contacts) ? a.contacts.length : 0), 0),
    } : null,
  }
}

// ── Import: what the server says about the target ──

export type ProjectTarget = { mode: 'new'; name: string; prefix: string; teamId?: string; orgWide?: boolean } | { mode: 'existing'; projectId: string }

export interface ProjectImportContext {
  target: { mode: 'new' | 'existing'; projectId: string | null; name: string; prefix: string; prefixValid?: boolean; nameValid?: boolean; prefixTaken?: boolean; nameTaken?: boolean; empty: boolean; maxFileBytes: number; isPublic?: boolean; confidential?: boolean }
  options: ImportContext['options']
  duplicates: ImportContext['duplicates']
  resume: { nextSeq: number; totalSeq: number; projectId: string } | null
  /** CRM files only: this org's companies, to match the file's against. */
  accounts?: { id: string; name: string }[]
}

/** Sends the chosen target, the export id and whether the file is a CRM one. Nothing about what is in the file. */
export function fetchProjectContext(target: ProjectTarget, exportId: string | undefined, sourceMaxMb: number, sourceTemplate: 'crm' | 'default' = 'default'): Promise<ProjectImportContext> {
  return post<ProjectImportContext>('/manage/transfer/projects/context', { target, exportId, sourceMaxMb, sourceTemplate })
}

export interface ImportAccount { ref: string; name: string; contacts: number; matchedAccountId: string }

export interface ProjectPreview {
  people: ImportPerson[]
  unknown: { status: ImportUnknown[]; type: ImportUnknown[]; priority: ImportUnknown[]; resolution: ImportUnknown[]; customField: ImportUnknown[] }
  options: ImportContext['options'] & { members: ImportMember[] }
  oversizedFiles: { name: string; size: number }[]
  /** CRM files: each company, and the existing one of the same name it would join. */
  accounts: ImportAccount[]
  existingAccounts: { id: string; name: string }[]
}

function countUnknown(values: unknown[], known: ImportOption[]): ImportUnknown[] {
  const set = new Set(known.map((o) => o.key))
  const counts = new Map<string, number>()
  for (const v of values) if (typeof v === 'string' && v && !set.has(v)) counts.set(v, (counts.get(v) || 0) + 1)
  return [...counts].map(([key, count]) => ({ key, count }))
}

export function buildProjectPreview(archive: ItkProjectArchive, context: ProjectImportContext, members: ImportMember[], meId: string): ProjectPreview {
  const { manifest, people, chunks } = archive.payload
  const all = chunks.flat()
  const roles = new Map<string, Set<string>>(people.map((p) => [p.ref, new Set()]))
  const mark = (ref: string | null | undefined, role: string) => { if (ref) roles.get(ref)?.add(role) }
  for (const i of all) {
    mark(i.reporter, 'reporter')
    for (const a of i.assignees || []) mark(a, 'assignee')
    for (const a of i.watchers || []) mark(a, 'watcher')
    for (const c of i.comments || []) { mark(c.author, 'commenter'); for (const m of c.mentions || []) mark(m, 'mention') }
  }
  const matched = (p: any): { userId: string; by: ImportPerson['matchedBy'] } => {
    if (p.ref === manifest.exportedBy && meId) return { userId: meId, by: 'exporter' }
    const email = String(p.email || '').toLowerCase()
    const hit = email ? members.find((m) => m.email.toLowerCase() === email) : undefined
    return hit ? { userId: hit.userId, by: 'email' } : { userId: '', by: null }
  }
  const fieldKeys = new Set(context.options.customField.map((f: ImportFieldOption) => f.key))
  const unknownFields = new Map<string, number>()
  for (const i of all) for (const k of Object.keys(i.customFields || {})) if (!fieldKeys.has(k)) unknownFields.set(k, (unknownFields.get(k) || 0) + 1)
  return {
    people: people.filter((p) => roles.get(p.ref)?.size).map((p) => {
      const m = matched(p)
      return { ref: p.ref, name: p.name || '', email: p.email || '', matchedUserId: m.userId, matchedBy: m.by, roles: [...roles.get(p.ref)!] }
    }),
    unknown: {
      status: countUnknown(all.map((i) => i.status), context.options.status),
      type: countUnknown(all.map((i) => i.type), context.options.type),
      priority: countUnknown(all.map((i) => i.priority), context.options.priority),
      resolution: countUnknown(all.map((i) => i.resolution), context.options.resolution),
      customField: [...unknownFields].map(([key, count]) => ({ key, count })),
    },
    options: { ...context.options, members },
    oversizedFiles: manifest.files.filter((f) => f.size > context.target.maxFileBytes).map((f) => ({ name: f.name, size: f.size })),
    accounts: (archive.payload.crm?.accounts || []).map((a: any) => {
      const name = String(a.name || '').trim()
      const hit = (context.accounts || []).find((x) => x.name.trim().toLowerCase() === name.toLowerCase())
      return { ref: a.ref, name, contacts: Array.isArray(a.contacts) ? a.contacts.length : 0, matchedAccountId: hit?.id || '' }
    }),
    existingAccounts: context.accounts || [],
  }
}

// ── Import: running it ──

export interface JobHandle {
  token: string
  projectId: string
  nextSeq: number
  totalSeq: number
  phases: { crmSteps?: number; releaseSteps: number; chunks: number; links: number; docChunks?: number }
}

export function beginProjectImport(args: { archive: ItkProjectArchive; target: ProjectTarget; mapping: ImportMapping; confirmDuplicate: boolean; personalData: PersonalDataMode; confirmWiden?: boolean; docVisibility?: DocVisibilityChoice; orgImport?: string }): Promise<JobHandle> {
  return post<JobHandle>('/manage/transfer/projects/begin', {
    target: args.target, payload: headerOf(args.archive), mapping: args.mapping, confirmDuplicate: args.confirmDuplicate, personalData: args.personalData, confirmWiden: args.confirmWiden === true, docVisibility: args.docVisibility,
    ...(args.orgImport ? { orgImport: args.orgImport } : {}),
  })
}

export function resumeProjectImport(exportId: string): Promise<JobHandle> {
  return post<JobHandle>('/manage/transfer/projects/resume', { exportId })
}

async function uploadChunkFiles(token: string, chunk: number, files: ItkFile[], archive: ItkProjectArchive): Promise<void> {
  if (!files.length) return
  const { uploads } = await post<{ uploads: { fileId: string; url: string; contentType: string }[] }>('/manage/transfer/projects/prepare', {
    token, chunk, files: files.map(({ id, name, size, contentType, role }) => ({ id, name, size, contentType, role })),
  })
  await forEachLimited(uploads, async (u) => {
    const res = await fetch(u.url, { method: 'PUT', headers: { 'Content-Type': u.contentType }, body: new Blob([archive.files.get(u.fileId)!], { type: u.contentType }) })
    if (!res.ok) throw new Error(u.fileId)
  })
}

/**
 * Runs steps until the job is finished. Safe to call again with a fresh handle after any failure: it
 * starts at the server's `nextSeq`, and every step can be repeated.
 */
export async function runProjectImport(archive: ItkProjectArchive, job: JobHandle, onProgress?: ProjectProgress): Promise<{ projectId: string }> {
  const crmSteps = job.phases.crmSteps || 0
  const { releaseSteps, chunks } = job.phases
  const links = linksOf(archive.payload.chunks)
  const send = async (seq: number, body: Record<string, unknown>) => {
    // done:false means the server stopped itself in time and wants the same step again.
    for (;;) {
      const res = await post<{ done: boolean }>('/manage/transfer/projects/chunk', { token: job.token, seq, ...body })
      if (res.done) return
    }
  }
  for (let at = job.nextSeq; at <= job.totalSeq; at++) {
    onProgress?.('steps', at - 1, job.totalSeq)
    // Companies and contacts come first; the server holds them from the header.
    const seq = at - crmSteps
    if (seq <= releaseSteps) {
      await send(at, {})
    } else if (seq <= releaseSteps + chunks) {
      const n = seq - releaseSteps
      const body = chunkBody(archive, archive.payload.chunks[n - 1]!)
      await uploadChunkFiles(job.token, n, body.files, archive)
      await send(at, body)
    } else if (seq <= releaseSteps + chunks + job.phases.links) {
      const b = seq - releaseSteps - chunks
      await send(at, { links: links.slice((b - 1) * LINK_BATCH, b * LINK_BATCH) })
    } else {
      const n = seq - releaseSteps - chunks - job.phases.links
      const chunk = archive.payload.docChunks![n - 1]!
      const body = docChunkBody(archive, chunk)
      await uploadDocFiles(job.token, n, chunk, body.files, archive)
      await send(at, body)
    }
  }
  onProgress?.('steps', job.totalSeq, job.totalSeq)
  await post('/manage/transfer/projects/finish', { token: job.token })
  return { projectId: job.projectId }
}

/** A document file runs the same steps as a project that has only documents. */
export function runDocsImport(archive: ItkDocsArchive, job: JobHandle, onProgress?: ProjectProgress) {
  const { manifest, people, chunks } = archive.payload
  const asProject: ItkProjectArchive = { files: archive.files, payload: { manifest, people, project: {}, releases: [], chunks: [], docChunks: chunks } }
  return runProjectImport(asProject, job, onProgress)
}

/** Undoes a job, as many calls as that takes. */
export async function abortProjectImport(token: string): Promise<{ keptProject: boolean }> {
  for (;;) {
    const res = await post<{ done: boolean; keptProject?: boolean }>('/manage/transfer/projects/abort', { token })
    if (res.done) return { keptProject: res.keptProject === true }
  }
}
