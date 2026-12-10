// IST-89-5: the browser half of moving a whole org. An org file is a container: the org's people,
// teams and settings in `data/org.json`, and one complete project or document file per part under
// `parts/`, stored as they are. Export builds each part exactly as its own export would; import opens
// one part at a time (only the directory of the outer file is read up front) and runs it through
// that kind's own import, so a part resumes, checks and undoes the way a single file does.

import { get, post } from '@/api/client'
import { ItkError, itkFileName, readItkDocsArchive, readItkProjectArchive, type ItkDocsArchive, type ItkProjectArchive } from '@/utils/itkArchive'
import { buildDocsItk, beginDocsImport, fetchDocsContext, validateDocsArchive, type DocVisibilityChoice } from '@/utils/itkDocs'
import { beginProjectImport, buildProjectItk, fetchProjectContext, resumeProjectImport, runDocsImport, runProjectImport, validateProjectArchive, type JobHandle } from '@/utils/itkProject'
import { downloadBlob, type ExportWarning, type ImportMapping } from '@/utils/itkTransfer'
import { ITK_ORG_LIMITS, validateOrgHeader } from '@/utils/itkValidate'
import { listStoredZip } from '@/utils/zipRead'
import { crc32, zipStoreBlob, type ZipBlobEntry } from '@/utils/zipStore'

/** What a person is set to so that the import brings them in as an archived member. */
export const CREATE_ARCHIVED = '__create__'

const MANIFEST_PATH = 'manifest.json'
const ORG_PATH = 'data/org.json'
const PART_PATH_RE = /^parts\/([a-z0-9]{1,16})\.itk$/
const partPath = (key: string) => `parts/${key}.itk`
const MAX_JSON_BYTES = 6 * 1024 * 1024

export interface OrgExportOptions { attachments: boolean; comments: boolean; contacts: boolean }

interface OrgExportHead {
  exportId: string
  warnings: ExportWarning[]
  head: { manifest: Record<string, any>; users: any[]; teams: any[]; config: Record<string, any> }
  projects: { id: string; name: string; prefix: string; template: string; color: string; confidential: boolean; teamRef: string | null }[]
}

export type OrgProgress = (stage: 'project' | 'docs' | 'pack', done: number, total: number, name?: string) => void

const enc = new TextEncoder()
const jsonEntry = (name: string, value: unknown): ZipBlobEntry => {
  const bytes = enc.encode(JSON.stringify(value))
  return { name, blob: new Blob([bytes]), crc: crc32(bytes) }
}

/**
 * Builds and saves the org file. Every project goes through the project export with the same reason,
 * so each is on record as its own download too. A project with no issues has no project file; its
 * documents, if any, travel as a document part and the project is created from the header.
 */
export async function exportOrgAsItk(args: { orgSlug: string; include: OrgExportOptions; reason: string; onProgress?: OrgProgress }): Promise<ExportWarning[]> {
  const res = await get<OrgExportHead>(`/manage/transfer/org/export?${new URLSearchParams({ reason: args.reason })}`)
  const warnings: ExportWarning[] = [...res.warnings]
  const entries: ZipBlobEntry[] = []
  const parts: { key: string; kind: 'project' | 'docs'; size: number }[] = []
  const docsInclude = { attachments: args.include.attachments, comments: args.include.comments, versions: true, reactions: true }
  const addPart = (key: string, kind: 'project' | 'docs', bytes: Uint8Array<ArrayBuffer>) => {
    if (bytes.length > ITK_ORG_LIMITS.PART_BYTES) throw new ItkError('too_large')
    // A Blob per part, so the parts need not all sit in memory as arrays until the end.
    entries.push({ name: partPath(key), blob: new Blob([bytes]), crc: crc32(bytes) })
    parts.push({ key, kind, size: bytes.length })
  }
  const docsOf = async (spaceId: string): Promise<Uint8Array<ArrayBuffer> | null> => {
    try {
      const d = await buildDocsItk({ spaceId, include: docsInclude, reason: args.reason })
      warnings.push(...d.warnings)
      return d.bytes
    } catch (e: any) {
      if (e?.errorCode === 'ITK_DOCS_EMPTY') return null
      throw e
    }
  }

  const projects: Record<string, unknown>[] = []
  const total = res.projects.length
  for (const [i, p] of res.projects.entries()) {
    args.onProgress?.('project', i, total, p.name)
    const key = `p${i + 1}`
    const entry = { key, name: p.name, prefix: p.prefix, template: p.template, color: p.color, confidential: p.confidential, teamRef: p.teamRef, part: null as string | null, docsPart: null as string | null }
    try {
      const { bytes, warnings: w } = await buildProjectItk({ projectId: p.id, include: { attachments: args.include.attachments, comments: args.include.comments, documents: true, contacts: args.include.contacts }, reason: args.reason })
      warnings.push(...w.map((x) => ({ ...x, name: `${p.prefix}: ${x.name}` })))
      addPart(key, 'project', bytes)
      entry.part = key
    } catch (e: any) {
      if (e?.errorCode !== 'ITK_PROJECT_EMPTY') throw e
      // A CRM project's documents do not travel (ITK_CRM_UNSUPPORTED); the header still creates it.
      const bytes = p.template === 'crm' ? null : await docsOf(p.id)
      if (bytes) { addPart(`d${i + 1}`, 'docs', bytes); entry.docsPart = `d${i + 1}` }
    }
    projects.push(entry)
  }
  args.onProgress?.('docs', total, total)
  const orgDocs = await docsOf('org')
  if (orgDocs) addPart('org', 'docs', orgDocs)

  args.onProgress?.('pack', total, total)
  const manifest = { ...res.head.manifest, files: [], sections: { org: ORG_PATH }, parts }
  const { manifest: _m, ...org } = res.head
  let blob: Blob
  try {
    blob = zipStoreBlob([jsonEntry(MANIFEST_PATH, manifest), jsonEntry(ORG_PATH, { ...org, projects }), ...entries])
  } catch {
    // Past 4 GB a zip needs ZIP64, which neither side reads. Projects can still go one by one.
    throw new ItkError('too_large')
  }
  downloadBlob(blob, itkFileName(args.orgSlug, 'dump'))
  return warnings
}

// ── Import: the file ──

export interface ItkOrgHeader {
  manifest: Record<string, any> & { exportId: string; exportedBy?: string; parts: { key: string; kind: 'project' | 'docs'; size: number }[]; source?: { orgName?: string; orgSlug?: string }; exportedAt?: string }
  users: { ref: string; name: string; email: string; userRole?: string; withdrawn?: boolean; teamRef?: string | null }[]
  teams: { ref: string; name: string; color?: string }[]
  config: { statuses?: any[]; types?: any[]; resolutions?: any[]; customFields?: any[]; taxonomies?: any[] }
  projects: { key: string; name: string; prefix: string; template?: string; teamRef?: string | null; part?: string | null; docsPart?: string | null }[]
}

export interface ItkOrgArchive {
  header: ItkOrgHeader
  /** Each part, still inside the file. */
  parts: Map<string, Blob>
  size: number
  orgDocsPart: string | null
}

async function readJsonBlob(blob: Blob, path: string): Promise<any> {
  if (blob.size > MAX_JSON_BYTES) throw new ItkError('too_large', path)
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await blob.arrayBuffer()))
  } catch {
    throw new ItkError('not_itk', path)
  }
}

/** Opens an org file. Throws ItkError for a file that is not one, ItkValidationError for one that breaks the format. */
export async function readItkOrgArchive(file: Blob): Promise<ItkOrgArchive> {
  let entries
  try {
    entries = await listStoredZip(file, { maxEntries: ITK_ORG_LIMITS.PARTS + 2, maxEntryBytes: ITK_ORG_LIMITS.PART_BYTES })
  } catch (e: any) {
    throw new ItkError(/large|many/.test(String(e?.message)) ? 'too_large' : 'not_itk', e?.message)
  }
  const manifestBlob = entries.find((e) => e.path === MANIFEST_PATH)?.blob
  if (!manifestBlob) throw new ItkError('not_itk', 'manifest.json is missing')
  const manifest = await readJsonBlob(manifestBlob, MANIFEST_PATH)
  if (manifest?.format !== 'itk') throw new ItkError('not_itk', 'manifest')
  if (manifest.formatVersion !== 1) throw new ItkError('version', String(manifest.formatVersion))
  // Before the layout: a project or document file is reported as what it is.
  if (manifest.kind !== 'org') throw new ItkError('not_org')
  const byPath = new Map<string, Blob>()
  for (const e of entries) {
    if (e.path !== MANIFEST_PATH && e.path !== ORG_PATH && !PART_PATH_RE.test(e.path)) throw new ItkError('bad_layout', e.path)
    if (byPath.has(e.path)) throw new ItkError('bad_layout', e.path)
    byPath.set(e.path, e.blob)
  }
  const orgBlob = byPath.get(ORG_PATH)
  if (!orgBlob) throw new ItkError('bad_layout', `${ORG_PATH} is missing`)
  const org = await readJsonBlob(orgBlob, ORG_PATH)
  if (org === null || typeof org !== 'object' || Array.isArray(org)) throw new ItkError('bad_layout', ORG_PATH)
  const header = { manifest, users: org.users, teams: org.teams, config: org.config, projects: org.projects } as ItkOrgHeader
  const { orgDocsPart } = validateOrgHeader(header)

  const parts = new Map<string, Blob>()
  for (const p of header.manifest.parts) {
    const blob = byPath.get(partPath(p.key))
    if (!blob || blob.size !== p.size) throw new ItkError('file_mismatch', partPath(p.key))
    parts.set(p.key, blob)
  }
  for (const path of byPath.keys()) {
    const m = PART_PATH_RE.exec(path)
    if (m && !parts.has(m[1]!)) throw new ItkError('file_mismatch', path)
  }
  return { header, parts, size: file.size, orgDocsPart }
}

export interface OrgFileSummary {
  orgName: string
  exportedAt: string | null
  size: number
  users: number
  archivedUsers: number
  teams: number
  projects: number
  emptyProjects: number
  orgDocs: boolean
  options: number
}

export function summarizeOrgArchive(a: ItkOrgArchive): OrgFileSummary {
  const { manifest, users, teams, projects, config } = a.header
  return {
    orgName: manifest.source?.orgName || manifest.source?.orgSlug || '', exportedAt: manifest.exportedAt || null, size: a.size,
    users: users.length, archivedUsers: users.filter((u) => u.withdrawn).length, teams: teams.length,
    projects: projects.length, emptyProjects: projects.filter((p) => !p.part).length, orgDocs: !!a.orgDocsPart,
    options: ['statuses', 'types', 'resolutions', 'customFields', 'taxonomies'].reduce((n, k) => n + ((config as any)?.[k]?.length || 0), 0),
  }
}

// ── Import: what the target has ──

export interface OrgMember { userId: string; name: string; email: string; withdrawn: boolean }

export interface OrgHandle {
  token: string
  userMap: Record<string, string>
  teamMap: Record<string, string>
  parts: Record<string, { kind: 'project' | 'empty' | 'docs'; status: 'pending' | 'done' | 'skipped'; projectId?: string }>
}

export interface OrgImportContext {
  members: OrgMember[]
  teams: { id: string; name: string }[]
  projects: { name: string; prefix: string }[]
  config: { statuses: string[]; types: string[]; resolutions: string[]; customFields: string[]; taxonomies: string[] }
  duplicates: { importedAt: string | null }[]
  resume: OrgHandle | null
}

/** Sends the export id only. */
export function fetchOrgContext(exportId: string): Promise<OrgImportContext> {
  return post<OrgImportContext>('/manage/transfer/org/context', { exportId })
}

export interface OrgPreviewUser { ref: string; name: string; email: string; withdrawn: boolean; matchedBy: 'exporter' | 'email' | null; choice: string }
export interface OrgPreviewTeam { ref: string; name: string; choice: string }
export interface OrgPreviewProject { key: string; name: string; prefix: string; template: string }
export interface OrgPreview {
  users: OrgPreviewUser[]
  teams: OrgPreviewTeam[]
  projects: OrgPreviewProject[]
  /** Option keys the file has and the target lacks, which the import adds. */
  addedOptions: number
}

const PREFIX_RE = /^[A-Za-z][A-Za-z0-9]{0,19}$/

/** A name and prefix nobody in the target uses, keeping the source's where free. */
function placeProjects(projects: ItkOrgHeader['projects'], taken: OrgImportContext['projects']): OrgPreviewProject[] {
  const prefixes = new Set(taken.map((p) => p.prefix.toUpperCase()))
  const names = new Set(taken.map((p) => p.name))
  return projects.map((p) => {
    const base = (PREFIX_RE.test(p.prefix) ? p.prefix : 'P').toUpperCase().slice(0, 18)
    let prefix = base
    for (let n = 2; prefixes.has(prefix); n++) prefix = `${base}${n}`
    prefixes.add(prefix)
    let name = p.name.slice(0, 96)
    for (let n = 2; names.has(name); n++) name = `${p.name.slice(0, 92)} (${n})`
    names.add(name)
    return { key: p.key, name, prefix, template: p.template === 'crm' ? 'crm' : 'default' }
  })
}

/**
 * The defaults the preview starts from: the exporter is the person importing, anyone else whose
 * address a member of the target has is that member (archived or not), and the rest are created as
 * archived members. Teams join one of the same name.
 */
export function buildOrgPreview(archive: ItkOrgArchive, ctx: OrgImportContext, meId: string): OrgPreview {
  const { manifest, users, teams, projects, config } = archive.header
  const byEmail = new Map(ctx.members.filter((m) => m.email).map((m) => [m.email.toLowerCase(), m]))
  const teamByName = new Map(ctx.teams.map((x) => [x.name.trim().toLowerCase(), x.id]))
  const known = ctx.config as Record<string, string[]>
  const addedOptions = (['statuses', 'types', 'resolutions', 'customFields', 'taxonomies'] as const)
    .reduce((n, k) => n + ((config as any)?.[k] || []).filter((o: any) => !(known[k] || []).includes(o.key)).length, 0)
  return {
    users: users.map((u) => {
      const base = { ref: u.ref, name: u.name, email: u.email, withdrawn: u.withdrawn === true }
      if (u.ref === manifest.exportedBy && meId) return { ...base, matchedBy: 'exporter', choice: meId }
      const hit = u.email ? byEmail.get(u.email.toLowerCase()) : undefined
      if (hit) return { ...base, matchedBy: 'email', choice: hit.userId }
      return { ...base, matchedBy: null, choice: u.email ? CREATE_ARCHIVED : '' }
    }),
    teams: teams.map((x) => ({ ref: x.ref, name: x.name, choice: teamByName.get(x.name.trim().toLowerCase()) || '' })),
    projects: placeProjects(projects, ctx.projects),
    addedOptions,
  }
}

// ── Import: running it ──

/** Creates what the org lacks. Repeats itself until the server has done it all. */
export async function beginOrgImport(args: { archive: ItkOrgArchive; mapping: { users: Record<string, string>; teams: Record<string, string> }; confirmDuplicate: boolean }): Promise<OrgHandle> {
  const { manifest, users, teams, config, projects } = args.archive.header
  for (;;) {
    const res = await post<{ done: boolean } & Partial<OrgHandle>>('/manage/transfer/org/begin', { payload: { manifest, users, teams, config, projects }, mapping: args.mapping, confirmDuplicate: args.confirmDuplicate })
    if (res.done) return res as OrgHandle
  }
}

/** A part's people are the org file's people under the same references; anyone else goes by address. */
function partMapping(people: any[], archive: ItkOrgArchive, handle: OrgHandle, meId: string): Pick<ImportMapping, 'users'> {
  const byEmail = new Map(archive.header.users.filter((u) => u.email).map((u) => [u.email.toLowerCase(), u.ref]))
  const users: Record<string, string> = {}
  for (const p of people) {
    const ref = handle.userMap[p.ref] !== undefined ? p.ref : byEmail.get(String(p.email || '').toLowerCase())
    const id = ref ? handle.userMap[ref] : ''
    users[p.ref] = id || (p.ref === archive.header.manifest.exportedBy ? meId : '')
  }
  return { users }
}

/** The file's values are the org's own keys, which begin added; anything else falls back to a default. */
function valueMapping(part: ItkProjectArchive, ctx: Awaited<ReturnType<typeof fetchProjectContext>>): Omit<ImportMapping, 'users'> {
  const all = part.payload.chunks.flat()
  const pick = (kind: 'status' | 'type' | 'priority' | 'resolution', fallback: string) => {
    const opts = ctx.options[kind]
    const def = opts.find((o) => o.key === fallback)?.key || opts[0]?.key || ''
    const out: Record<string, string> = {}
    for (const i of all) { const v = i?.[kind]; if (typeof v === 'string' && v && !opts.some((o) => o.key === v)) out[v] = def }
    return out
  }
  return { status: pick('status', 'backlog'), type: pick('type', 'task'), priority: pick('priority', 'medium'), resolution: pick('resolution', 'fixed'), customField: {}, defaultResolution: ctx.options.resolution[0]?.key || '' }
}

function docVisibilityFor(teamId: string): DocVisibilityChoice {
  return { org: { mode: 'org' }, team: teamId ? { mode: 'team', teamIds: [teamId] } : { mode: 'private' } }
}

async function markPart(handle: OrgHandle, key: string, exportId?: string): Promise<boolean> {
  const res = await post<{ marked: boolean; parts: OrgHandle['parts'] }>('/manage/transfer/org/part', { token: handle.token, key, exportId })
  handle.parts = res.parts
  return res.marked
}

/** Skips a part that cannot be brought in, so the rest of the org can be. */
export async function skipOrgPart(handle: OrgHandle, key: string): Promise<void> {
  const res = await post<{ parts: OrgHandle['parts'] }>('/manage/transfer/org/part', { token: handle.token, key, skipped: true })
  handle.parts = res.parts
}

async function runDocsPart(archive: ItkOrgArchive, partKey: string, spaceId: string, key: string, handle: OrgHandle, meId: string, confirmDuplicate: boolean, teamId: string, onStep?: (done: number, total: number) => void): Promise<void> {
  const docs: ItkDocsArchive = await readItkDocsArchive(archive.parts.get(partKey)!)
  validateDocsArchive(docs)
  const exportId = String(docs.payload.manifest.exportId)
  if (await markPart(handle, key, exportId)) return
  const ctx = await fetchDocsContext(spaceId, docs)
  const job: JobHandle = ctx.resume
    ? await resumeProjectImport(exportId)
    : await beginDocsImport({ archive: docs, spaceId, mapping: partMapping(docs.payload.people, archive, handle, meId), confirmDuplicate, personalData: 'name_only', visibility: docVisibilityFor(teamId), confirmWiden: true, orgImport: handle.token })
  await runDocsImport(docs, job, (stage, done, total) => { if (stage === 'steps') onStep?.(done, total) })
  await markPart(handle, key, exportId)
}

export type OrgRunProgress = (part: { key: string; name: string; index: number; total: number }, done: number, total: number) => void

/**
 * Runs every part still pending, in the file's order, and then the finish. Safe to call again after
 * any failure with the handle from the context's `resume`: a part already in is recognised on the
 * server, one halfway through continues from its own step.
 */
export async function runOrgImport(args: { archive: ItkOrgArchive; handle: OrgHandle; places: Record<string, { name: string; prefix: string }>; meId: string; confirmDuplicate: boolean; onProgress?: OrgRunProgress; onPart?: (key: string) => void }): Promise<void> {
  const { archive, handle, meId } = args
  const projects = archive.header.projects
  const total = projects.length + (archive.orgDocsPart ? 1 : 0)
  let index = 0
  for (const p of projects) {
    index++
    if (handle.parts[p.key]?.status !== 'pending') continue
    args.onPart?.(p.key)
    const place = args.places[p.key] || { name: p.name, prefix: p.prefix }
    const report = (done: number, all: number) => args.onProgress?.({ key: p.key, name: place.name, index, total }, done, all)
    const teamId = p.teamRef ? handle.teamMap[p.teamRef] || '' : ''
    if (p.part) {
      const part = await readItkProjectArchive(archive.parts.get(p.part)!)
      validateProjectArchive(part)
      const exportId = String(part.payload.manifest.exportId)
      if (await markPart(handle, p.key, exportId)) continue
      const target = { mode: 'new' as const, name: place.name, prefix: place.prefix, ...(teamId ? { teamId } : { orgWide: true }) }
      const ctx = await fetchProjectContext(target, exportId, Number(part.payload.project.maxFileSizeMb) || 0, part.payload.project.template === 'crm' ? 'crm' : 'default')
      const job = ctx.resume
        ? await resumeProjectImport(exportId)
        : await beginProjectImport({
          archive: part, target, mapping: { ...partMapping(part.payload.people, archive, handle, meId), ...valueMapping(part, ctx) }, confirmDuplicate: args.confirmDuplicate,
          personalData: 'name_only', docVisibility: docVisibilityFor(teamId), orgImport: handle.token,
        })
      await runProjectImport(part, job, (stage, done, all) => { if (stage === 'steps') report(done, all) })
      await markPart(handle, p.key, exportId)
    } else {
      const { projectId } = await post<{ projectId: string }>('/manage/transfer/org/project', { token: handle.token, key: p.key, name: place.name, prefix: place.prefix })
      if (p.docsPart) await runDocsPart(archive, p.docsPart, projectId, p.key, handle, meId, args.confirmDuplicate, teamId, report)
      else await markPart(handle, p.key)
    }
  }
  if (archive.orgDocsPart && handle.parts.org?.status === 'pending') {
    args.onPart?.('org')
    await runDocsPart(archive, archive.orgDocsPart, 'org', 'org', handle, meId, args.confirmDuplicate, '', (done, all) => args.onProgress?.({ key: 'org', name: '', index: total, total }, done, all))
  }
  await post('/manage/transfer/org/finish', { token: handle.token })
}

/** Stops the import and removes what its begin created while nothing uses it. Parts already in stay. */
export function abortOrgImport(handle: OrgHandle): Promise<{ kept: { teams: number; people: number } }> {
  return post('/manage/transfer/org/abort', { token: handle.token })
}
