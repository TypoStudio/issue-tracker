// IST-89-1: the browser half of `.itk` export and import. Fetching files and building the zip happen
// here so the bytes never cross the API.

import { get, post } from '@/api/client'
import { buildItkArchive, ITK_MAX_FILE_BYTES, itkFileName, ItkError, type ItkArchive, type ItkPayload } from '@/utils/itkArchive'

export interface IssueExportOptions {
  attachments: boolean
  subIssues: boolean
  comments: boolean
}

export interface ExportWarning {
  kind: 'attachment_skipped' | 'inline_image_skipped' | 'trimmed'
  name: string
}

export interface IssueExportData extends ItkPayload {
  fileUrls: Record<string, string>
  warnings?: ExportWarning[]
}

export interface ImportOption { key: string; label: string }
export interface ImportFieldOption extends ImportOption { type: string; required: boolean; options: string[] }
export interface ImportMember { userId: string; name: string; email: string }
export interface ImportPerson {
  ref: string
  name: string
  email: string
  matchedUserId: string
  matchedBy: 'exporter' | 'email' | null
  roles: string[]
}
export interface ImportUnknown { key: string; count: number }
export interface ImportDuplicate { visible: boolean; code?: string; projectName?: string; importedAt?: string | null }

/** What the server knows and the file does not. Fetched with the project and export id only. */
export interface ImportContext {
  project: { id: string; name: string; maxFileBytes: number }
  options: { status: ImportOption[]; type: ImportOption[]; priority: ImportOption[]; resolution: ImportOption[]; customField: ImportFieldOption[] }
  duplicates: ImportDuplicate[]
}

export interface ImportFileSummary {
  formatVersion: unknown
  kind: unknown
  orgName: string
  exportedAt: string | null
  totalBytes: number
  issues: { ref: string; code: string; title: string; isSub: boolean; comments: number; attachments: number }[]
  files: { id: string; name: string; size: number; role: string }[]
  comments: number
}

export interface ImportPreview {
  source: { orgName: string; orgSlug: string; exportedAt: string | null; rootCode: string; rootTitle: string }
  summary: { issues: number; subIssues: number; comments: number; links: number; files: number }
  people: ImportPerson[]
  unknown: { status: ImportUnknown[]; type: ImportUnknown[]; priority: ImportUnknown[]; resolution: ImportUnknown[]; customField: ImportUnknown[] }
  options: ImportContext['options'] & { members: ImportMember[] }
  skippedFiles: { fileId: string; name: string; size: number; maxBytes: number }[]
  invalidCustomFields: { key: string; count: number }[]
  duplicates: ImportDuplicate[]
}
export type PersonalDataMode = 'name_only' | 'name_email' | 'anonymize'
export interface ImportMapping {
  users: Record<string, string>
  status: Record<string, string>
  type: Record<string, string>
  priority: Record<string, string>
  resolution: Record<string, string>
  customField: Record<string, string>
  defaultResolution: string
  /** CRM files: which company each one in the file becomes — an existing account id, or '' for a new one. */
  accounts?: Record<string, string>
}
export interface ImportResult {
  root: { id: string; code: string; title: string; projectId: string }
  created: { id: string; code: string }[]
  counts: { issues: number; comments: number; files: number; links: number }
  skippedFiles: { fileId: string; name: string; reason?: string }[]
}

const CONCURRENCY = 4

async function forEachLimited<T>(items: T[], fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]!)
  }))
}

/** The server refuses without a reason and writes the audit record before it answers. */
export function fetchIssueExport(
  projectId: string,
  issueId: string,
  include: IssueExportOptions,
  audit: { reason: string; format: 'itk' | 'pdf' },
): Promise<IssueExportData> {
  const flag = (v: boolean) => (v ? '1' : '0')
  const qs = new URLSearchParams({
    attachments: flag(include.attachments), subIssues: flag(include.subIssues), comments: flag(include.comments),
    reason: audit.reason, format: audit.format,
  })
  return get<IssueExportData>(`/manage/issues/${encodeURIComponent(projectId)}/${encodeURIComponent(issueId)}/export?${qs}`)
}

export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

/**
 * Fetches, zips and downloads one issue. Returns what had to be left out, for the caller to tell the
 * person: an inline image that no longer exists is skipped rather than failing the whole export, but
 * a real attachment that cannot be fetched does abort it.
 */
export async function exportIssueAsItk(args: {
  projectId: string
  issueId: string
  issueCode: string
  orgSlug: string
  include: IssueExportOptions
  reason: string
  onProgress?: (done: number, total: number) => void
}): Promise<ExportWarning[]> {
  const data = await fetchIssueExport(args.projectId, args.issueId, args.include, { reason: args.reason, format: 'itk' })
  const { fileUrls, warnings: serverWarnings, ...payload } = data
  const warnings: ExportWarning[] = [...(serverWarnings || [])]

  const files = payload.manifest.files
  const bodies = new Map<string, Uint8Array>()
  const dead = new Set<string>()
  let done = 0
  let total = 0
  args.onProgress?.(0, files.length)
  await forEachLimited(files, async (f) => {
    let bytes: Uint8Array | null = null
    try {
      const res = await fetch(fileUrls[f.id]!)
      if (res.ok) bytes = new Uint8Array(await res.arrayBuffer())
    } catch {
      bytes = null
    }
    if (!bytes) {
      if (f.role !== 'inline') throw new Error(f.name)
      dead.add(f.id)
      warnings.push({ kind: 'inline_image_skipped', name: f.name })
    } else {
      total += bytes.length
      if (total > ITK_MAX_FILE_BYTES) throw new ItkError('too_large')
      f.size = bytes.length
      bodies.set(f.id, bytes)
    }
    done++
    args.onProgress?.(done, files.length)
  })
  payload.manifest.files = files.filter((f) => !dead.has(f.id))

  const zip = buildItkArchive(payload, bodies)
  downloadBlob(new Blob([zip], { type: 'application/zip' }), itkFileName(args.orgSlug, args.issueCode))
  return warnings
}

/** Everything shown about a file before anything is sent. Tolerates an invalid file, which is shown too. */
export function summarizeArchive(archive: ItkArchive): ImportFileSummary {
  const { manifest } = archive.payload
  const issues = Array.isArray(archive.payload.issues) ? archive.payload.issues : []
  const files = Array.isArray(manifest.files) ? manifest.files : []
  let totalBytes = 0
  for (const bytes of archive.files.values()) totalBytes += bytes.length
  return {
    formatVersion: manifest.formatVersion,
    kind: manifest.kind,
    orgName: manifest.source?.orgName || manifest.source?.orgSlug || '',
    exportedAt: manifest.exportedAt || null,
    totalBytes,
    comments: issues.reduce((n, i) => n + (Array.isArray(i?.comments) ? i.comments.length : 0), 0),
    issues: issues.map((i) => ({
      ref: String(i?.ref ?? ''),
      code: String(i?.code ?? ''),
      title: String(i?.title ?? ''),
      isSub: !!i?.parentRef,
      comments: Array.isArray(i?.comments) ? i.comments.length : 0,
      attachments: Array.isArray(i?.attachments) ? i.attachments.length : 0,
    })),
    files: files.map((f) => ({ id: f.id, name: f.name, size: f.size, role: f.role })),
  }
}

/** The server's custom-field type rules, for a warning here. The server applies them at commit. */
function invalidFieldKeys(defs: ImportFieldOption[], values: Record<string, unknown>): string[] {
  const out: string[] = []
  for (const def of defs) {
    const v = values[def.key]
    if (v === undefined || v === null || v === '') continue
    const bad =
      (def.type === 'number' && typeof v !== 'number' && !/^-?\d+(\.\d+)?$/.test(String(v))) ||
      (def.type === 'boolean' && typeof v !== 'boolean') ||
      (def.type === 'select' && !def.options.includes(v as string)) ||
      (def.type === 'multiselect' && (!Array.isArray(v) || v.some((x) => !def.options.includes(x)))) ||
      (def.type === 'date' && Number.isNaN(Date.parse(String(v))))
    if (bad) out.push(def.key)
  }
  return out
}

function countUnknown(values: unknown[], known: ImportOption[]): ImportUnknown[] {
  const set = new Set(known.map((o) => o.key))
  const counts = new Map<string, number>()
  for (const v of values) if (typeof v === 'string' && v && !set.has(v)) counts.set(v, (counts.get(v) || 0) + 1)
  return [...counts].map(([key, count]) => ({ key, count }))
}

/** Assembles the preview from a validated file, what the server said about the target, and the org members already on the client. */
export function buildLocalPreview(archive: ItkArchive, context: ImportContext, members: ImportMember[], meId: string): ImportPreview {
  const { manifest, issues, people } = archive.payload
  const roles = new Map<string, Set<string>>(people.map((p) => [p.ref, new Set()]))
  const mark = (ref: string | null | undefined, role: string) => { if (ref) roles.get(ref)?.add(role) }
  for (const i of issues) {
    mark(i.reporter, 'reporter')
    for (const a of i.assignees || []) mark(a, 'assignee')
    for (const a of i.watchers || []) mark(a, 'watcher')
    for (const c of i.comments || []) {
      mark(c.author, 'commenter')
      for (const m of c.mentions || []) mark(m, 'mention')
    }
  }
  const matched = (p: any): { userId: string; by: ImportPerson['matchedBy'] } => {
    if (p.ref === manifest.exportedBy && meId) return { userId: meId, by: 'exporter' }
    const email = String(p.email || '').toLowerCase()
    const hit = email ? members.find((m) => m.email.toLowerCase() === email) : undefined
    return hit ? { userId: hit.userId, by: 'email' } : { userId: '', by: null }
  }

  const fieldKeys = new Set(context.options.customField.map((f) => f.key))
  const unknownFields = new Map<string, number>()
  const badFields = new Map<string, number>()
  for (const i of issues) {
    const values = i.customFields || {}
    for (const k of Object.keys(values)) if (!fieldKeys.has(k)) unknownFields.set(k, (unknownFields.get(k) || 0) + 1)
    for (const k of invalidFieldKeys(context.options.customField, values)) badFields.set(k, (badFields.get(k) || 0) + 1)
  }

  const root = issues.find((i) => i.ref === manifest.root)!
  const maxBytes = context.project.maxFileBytes
  const skippedFiles = manifest.files.filter((f) => f.size > maxBytes).map((f) => ({ fileId: f.id, name: f.name, size: f.size, maxBytes }))
  return {
    source: {
      orgName: manifest.source?.orgName || '', orgSlug: manifest.source?.orgSlug || '', exportedAt: manifest.exportedAt || null,
      rootCode: root.code || '', rootTitle: root.title || '',
    },
    summary: {
      issues: issues.length,
      subIssues: issues.length - 1,
      comments: issues.reduce((n, i) => n + (i.comments || []).length, 0),
      links: issues.reduce((n, i) => n + (i.links || []).length, 0),
      files: manifest.files.length - skippedFiles.length,
    },
    people: people.filter((p) => roles.get(p.ref)?.size).map((p) => {
      const m = matched(p)
      return { ref: p.ref, name: p.name || '', email: p.email || '', matchedUserId: m.userId, matchedBy: m.by, roles: [...roles.get(p.ref)!] }
    }),
    unknown: {
      status: countUnknown(issues.map((i) => i.status), context.options.status),
      type: countUnknown(issues.map((i) => i.type), context.options.type),
      priority: countUnknown(issues.map((i) => i.priority), context.options.priority),
      resolution: countUnknown(issues.map((i) => i.resolution), context.options.resolution),
      customField: [...unknownFields].map(([key, count]) => ({ key, count })),
    },
    options: { ...context.options, members },
    skippedFiles,
    invalidCustomFields: [...badFields].map(([key, count]) => ({ key, count })),
    duplicates: context.duplicates,
  }
}

/** Sends only the target project and the file's export id: nothing about the issues in it. */
export function fetchImportContext(projectId: string, exportId: string | undefined): Promise<ImportContext> {
  return post<ImportContext>('/manage/transfer/issues/context', { projectId, exportId })
}

/**
 * Runs an import the person has confirmed. This is the first time the file's content leaves the
 * browser: the JSON documents for the server to validate, then the files, then the commit.
 */
export async function commitImport(args: {
  projectId: string
  archive: ItkArchive
  mapping: ImportMapping
  confirmDuplicate: boolean
  personalData: PersonalDataMode
  onProgress?: (done: number, total: number) => void
}): Promise<ImportResult> {
  const { token, skippedFiles } = await post<{ token: string; skippedFiles: { fileId: string }[] }>(
    '/manage/transfer/issues/preview',
    { projectId: args.projectId, payload: args.archive.payload },
  )
  const skipped = new Set(skippedFiles.map((f) => f.fileId))
  const files = args.archive.payload.manifest.files.filter((f) => !skipped.has(f.id))
  if (files.length) {
    const { uploads } = await post<{ uploads: { fileId: string; url: string; contentType: string }[] }>(
      '/manage/transfer/issues/prepare',
      { projectId: args.projectId, token, files: files.map(({ id, name, size, contentType, role }) => ({ id, name, size, contentType, role })) },
    )
    const byId = new Map(files.map((f) => [f.id, f]))
    let done = 0
    args.onProgress?.(0, uploads.length)
    await forEachLimited(uploads, async (u) => {
      const f = byId.get(u.fileId)!
      const res = await fetch(u.url, {
        method: 'PUT',
        // Signed into the URL: anything else and the store refuses the upload.
        headers: { 'Content-Type': u.contentType },
        body: new Blob([args.archive.files.get(f.id)!], { type: u.contentType }),
      })
      if (!res.ok) throw new Error(f.name)
      done++
      args.onProgress?.(done, uploads.length)
    })
  }
  return post<ImportResult>('/manage/transfer/issues/commit', {
    projectId: args.projectId,
    token,
    payload: args.archive.payload,
    mapping: args.mapping,
    confirmDuplicate: args.confirmDuplicate,
    personalData: args.personalData,
  })
}
