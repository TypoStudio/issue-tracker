// IST-89-1: packing and opening `.itk` files. The layout and field rules live in
// api/src/services/itkFormat.js; the server validates the JSON again and is the authority on it.
//
// This is the only code that ever sees the zip itself — the API receives unzipped JSON — so path
// traversal and decompression bombs have to be stopped here.

import { readZip } from '@/utils/zipRead'
import { zipStore } from '@/utils/zipStore'

export const ITK_FORMAT_VERSION = 1
export const ITK_MAX_FILE_BYTES = 1024 * 1024 * 1024
// A whole project can carry tens of thousands of files; a single issue is held to fewer below.
const MAX_ENTRIES = 22000
const MAX_ISSUE_ENTRIES = 1100
const MAX_JSON_BYTES = 6 * 1024 * 1024
// Attachments are stored uncompressed in our own files, so a real file is nowhere near this.
const MAX_RATIO = 200

export interface ItkFile {
  id: string
  path: string
  name: string
  size: number
  contentType: string
  role: 'attachment' | 'inline'
  originalUrl?: string
}

export interface ItkManifest {
  format: 'itk'
  formatVersion: number
  kind: string
  exportId?: string
  exportedAt?: string
  source?: { orgSlug?: string; orgName?: string }
  files: ItkFile[]
  [key: string]: unknown
}

export interface ItkPayload {
  manifest: ItkManifest
  issues: any[]
  people: any[]
}

export interface ItkProjectPayload {
  manifest: ItkManifest
  project: Record<string, any>
  releases: any[]
  people: any[]
  /** Issues, one array per chunk file. Index 0 is chunk 1. */
  chunks: any[][]
  /** The project's documents, when the export included them. */
  docChunks?: ItkDocsChunk[]
  /** A CRM project's companies and their contacts. */
  crm?: { accounts: any[] }
}

export interface ItkDocsChunk {
  docs: any[]
  versions: any[]
  comments: any[]
}

export interface ItkDocsPayload {
  manifest: ItkManifest
  space: { kind: string; name?: string; confidential?: boolean }
  people: any[]
  chunks: ItkDocsChunk[]
}

export interface ItkDocsArchive {
  payload: ItkDocsPayload
  files: Map<string, Uint8Array<ArrayBuffer>>
}

export interface ItkProjectArchive {
  payload: ItkProjectPayload
  files: Map<string, Uint8Array<ArrayBuffer>>
}

export interface ItkArchive {
  payload: ItkPayload
  /** Bundled file bytes by manifest file id. */
  files: Map<string, Uint8Array<ArrayBuffer>>
}

export type ItkErrorCode = 'too_large' | 'not_itk' | 'bad_path' | 'bad_layout' | 'version' | 'file_mismatch' | 'wrong_kind_project' | 'wrong_kind_issue' | 'wrong_kind_docs' | 'not_docs' | 'not_org' | 'wrong_kind_org'

export class ItkError extends Error {
  constructor(public code: ItkErrorCode, detail = '') {
    super(detail ? `${code}: ${detail}` : code)
  }
}

const MANIFEST_PATH = 'manifest.json'
const SECTION_PATHS = { issues: 'data/issues.json', people: 'data/people.json' } as const
const PROJECT_PATH = 'data/project.json'
const CRM_PATH = 'data/crm.json'
const CHUNK_PATH_RE = /^data\/issues-(\d{4})\.json$/
const chunkPath = (n: number) => `data/issues-${String(n).padStart(4, '0')}.json`
const SPACE_PATH = 'data/space.json'
const DOC_CHUNK_PATH_RE = /^data\/docs-(\d{4})\.json$/
const docChunkPath = (n: number) => `data/docs-${String(n).padStart(4, '0')}.json`

// One level of `files/<id>/<name>`, exactly as the server accepts it. The check on segments comes
// first: readZip already folded backslashes into slashes, which is how `..\..\x` is caught here.
function assertAllowedPath(path: string): void {
  if (path.includes('\0') || path.split('/').some((seg) => seg === '..' || seg === '.' || seg === '')) {
    throw new ItkError('bad_path', path)
  }
  if (path === MANIFEST_PATH || path === PROJECT_PATH || path === CRM_PATH || path === SPACE_PATH || CHUNK_PATH_RE.test(path) || DOC_CHUNK_PATH_RE.test(path) || (Object.values(SECTION_PATHS) as string[]).includes(path)) return
  if (!/^files\/[A-Za-z0-9_-]{1,64}\/[^/]{1,200}$/.test(path)) throw new ItkError('bad_layout', path)
}

function parseJson(bytes: Uint8Array<ArrayBuffer>, path: string): any {
  if (bytes.length > MAX_JSON_BYTES) throw new ItkError('too_large', path)
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw new ItkError('not_itk', path)
  }
}

interface OpenedArchive {
  manifest: ItkManifest
  byPath: Map<string, Uint8Array<ArrayBuffer>>
}

async function openArchive(blob: Blob): Promise<OpenedArchive> {
  if (blob.size > ITK_MAX_FILE_BYTES) throw new ItkError('too_large')
  let entries
  try {
    entries = await readZip(blob, { maxEntries: MAX_ENTRIES, maxTotalBytes: ITK_MAX_FILE_BYTES, maxRatio: MAX_RATIO })
  } catch (e: any) {
    throw new ItkError(/large|many|ratio|size mismatch/.test(String(e?.message)) ? 'too_large' : 'not_itk', e?.message)
  }

  const byPath = new Map<string, Uint8Array<ArrayBuffer>>()
  // A whole-org file holds its projects under parts/, and is opened from the org settings.
  if (entries.some((e) => e.path === 'data/org.json' || e.path.startsWith('parts/'))) throw new ItkError('wrong_kind_org')
  for (const entry of entries) {
    assertAllowedPath(entry.path)
    if (byPath.has(entry.path)) throw new ItkError('bad_layout', entry.path)
    byPath.set(entry.path, entry.bytes)
  }

  const manifestBytes = byPath.get(MANIFEST_PATH)
  if (!manifestBytes) throw new ItkError('not_itk', 'manifest.json is missing')
  const manifest = parseJson(manifestBytes, MANIFEST_PATH) as ItkManifest
  if (manifest?.format !== 'itk' || !Array.isArray(manifest.files)) throw new ItkError('not_itk', 'manifest')
  if (manifest.formatVersion !== ITK_FORMAT_VERSION) throw new ItkError('version', String(manifest.formatVersion))
  return { manifest, byPath }
}

function collectFiles({ manifest, byPath }: OpenedArchive): Map<string, Uint8Array<ArrayBuffer>> {
  const files = new Map<string, Uint8Array<ArrayBuffer>>()
  const declared = new Set<string>()
  for (const f of manifest.files) {
    const bytes = typeof f?.path === 'string' ? byPath.get(f.path) : undefined
    if (!bytes) throw new ItkError('file_mismatch', String(f?.path))
    if (bytes.length !== f.size) throw new ItkError('file_mismatch', f.path)
    declared.add(f.path)
    files.set(f.id, bytes)
  }
  for (const path of byPath.keys()) {
    if (path.startsWith('files/') && !declared.has(path)) throw new ItkError('file_mismatch', path)
  }
  return files
}

function readSection(byPath: Map<string, Uint8Array<ArrayBuffer>>, path: string): any[] {
  const bytes = byPath.get(path)
  if (!bytes) throw new ItkError('bad_layout', `${path} is missing`)
  const value = parseJson(bytes, path)
  if (!Array.isArray(value)) throw new ItkError('bad_layout', path)
  return value
}

export async function readItkArchive(blob: Blob): Promise<ItkArchive> {
  const opened = await openArchive(blob)
  const { manifest, byPath } = opened
  if (manifest.kind === 'project') throw new ItkError('wrong_kind_project')
  if (manifest.kind === 'docs') throw new ItkError('wrong_kind_docs')
  if (byPath.size > MAX_ISSUE_ENTRIES) throw new ItkError('too_large')
  const payload: ItkPayload = {
    manifest,
    issues: readSection(byPath, SECTION_PATHS.issues),
    people: readSection(byPath, SECTION_PATHS.people),
  }
  return { payload, files: collectFiles(opened) }
}

export async function readItkProjectArchive(blob: Blob): Promise<ItkProjectArchive> {
  const opened = await openArchive(blob)
  const { manifest, byPath } = opened
  if (manifest.kind === 'docs') throw new ItkError('wrong_kind_docs')
  if (manifest.kind !== 'project') throw new ItkError('wrong_kind_issue')
  const count = Number(manifest.chunks)
  if (!Number.isInteger(count) || count < 1) throw new ItkError('bad_layout', 'manifest.chunks')
  const projectBytes = byPath.get(PROJECT_PATH)
  if (!projectBytes) throw new ItkError('bad_layout', `${PROJECT_PATH} is missing`)
  const meta = parseJson(projectBytes, PROJECT_PATH)
  const chunks: any[][] = []
  for (let n = 1; n <= count; n++) chunks.push(readSection(byPath, chunkPath(n)))
  for (const path of byPath.keys()) {
    const m = CHUNK_PATH_RE.exec(path)
    if (m && Number(m[1]) > count) throw new ItkError('bad_layout', path)
  }
  const docChunks = readDocChunks(byPath, Number(manifest.docChunks) || 0)
  const crmBytes = byPath.get(CRM_PATH)
  const crm = crmBytes ? parseJson(crmBytes, CRM_PATH) : undefined
  const payload: ItkProjectPayload = { docChunks, manifest, project: meta?.project ?? {}, releases: Array.isArray(meta?.releases) ? meta.releases : [], people: readSection(byPath, SECTION_PATHS.people), chunks, ...(crm !== undefined ? { crm } : {}) }
  return { payload, files: collectFiles(opened) }
}

function readDocChunks(byPath: Map<string, Uint8Array<ArrayBuffer>>, count: number): ItkDocsChunk[] {
  if (!Number.isInteger(count) || count < 0) throw new ItkError('bad_layout', 'manifest.docChunks')
  const out: ItkDocsChunk[] = []
  for (let n = 1; n <= count; n++) {
    const path = docChunkPath(n)
    const bytes = byPath.get(path)
    if (!bytes) throw new ItkError('bad_layout', `${path} is missing`)
    const value = parseJson(bytes, path)
    if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new ItkError('bad_layout', path)
    out.push({ docs: value.docs ?? [], versions: value.versions ?? [], comments: value.comments ?? [] })
  }
  for (const path of byPath.keys()) {
    const m = DOC_CHUNK_PATH_RE.exec(path)
    if (m && Number(m[1]) > count) throw new ItkError('bad_layout', path)
  }
  return out
}

export async function readItkDocsArchive(blob: Blob): Promise<ItkDocsArchive> {
  const opened = await openArchive(blob)
  const { manifest, byPath } = opened
  if (manifest.kind !== 'docs') throw new ItkError('not_docs')
  const count = Number(manifest.chunks)
  if (!Number.isInteger(count) || count < 1) throw new ItkError('bad_layout', 'manifest.chunks')
  const spaceBytes = byPath.get(SPACE_PATH)
  if (!spaceBytes) throw new ItkError('bad_layout', `${SPACE_PATH} is missing`)
  const payload: ItkDocsPayload = { manifest, space: parseJson(spaceBytes, SPACE_PATH) ?? {}, people: readSection(byPath, SECTION_PATHS.people), chunks: readDocChunks(byPath, count) }
  return { payload, files: collectFiles(opened) }
}

export function buildItkDocsArchive(payload: ItkDocsPayload, bodies: Map<string, Uint8Array>): Uint8Array<ArrayBuffer> {
  const entries: { name: string; body: string | Uint8Array }[] = [
    { name: MANIFEST_PATH, body: JSON.stringify(payload.manifest) },
    { name: SPACE_PATH, body: JSON.stringify(payload.space) },
    { name: SECTION_PATHS.people, body: JSON.stringify(payload.people) },
  ]
  payload.chunks.forEach((c, i) => entries.push({ name: docChunkPath(i + 1), body: JSON.stringify(c) }))
  for (const f of payload.manifest.files) {
    const body = bodies.get(f.id)
    if (!body) throw new ItkError('file_mismatch', f.name)
    entries.push({ name: f.path, body })
  }
  return zipStore(entries)
}

export function buildItkProjectArchive(payload: ItkProjectPayload, bodies: Map<string, Uint8Array>): Uint8Array<ArrayBuffer> {
  const entries: { name: string; body: string | Uint8Array }[] = [
    { name: MANIFEST_PATH, body: JSON.stringify(payload.manifest) },
    { name: PROJECT_PATH, body: JSON.stringify({ project: payload.project, releases: payload.releases }) },
    { name: SECTION_PATHS.people, body: JSON.stringify(payload.people) },
    ...(payload.crm ? [{ name: CRM_PATH, body: JSON.stringify(payload.crm) }] : []),
  ]
  payload.chunks.forEach((issues, i) => entries.push({ name: chunkPath(i + 1), body: JSON.stringify(issues) }))
  ;(payload.docChunks || []).forEach((c, i) => entries.push({ name: docChunkPath(i + 1), body: JSON.stringify(c) }))
  for (const f of payload.manifest.files) {
    const body = bodies.get(f.id)
    if (!body) throw new ItkError('file_mismatch', f.name)
    entries.push({ name: f.path, body })
  }
  return zipStore(entries)
}

export function buildItkArchive(payload: ItkPayload, bodies: Map<string, Uint8Array>): Uint8Array<ArrayBuffer> {
  const entries: { name: string; body: string | Uint8Array }[] = [
    { name: MANIFEST_PATH, body: JSON.stringify(payload.manifest) },
    { name: SECTION_PATHS.issues, body: JSON.stringify(payload.issues) },
    { name: SECTION_PATHS.people, body: JSON.stringify(payload.people) },
  ]
  for (const f of payload.manifest.files) {
    const body = bodies.get(f.id)
    if (!body) throw new ItkError('file_mismatch', f.name)
    entries.push({ name: f.path, body })
  }
  return zipStore(entries)
}

/** `itk-<org>-<issueCode or project prefix>-<date>.itk`. Only safe filename characters survive from the org slug. */
export function itkFileName(orgSlug: string, issueCode: string, date = new Date()): string {
  const safe = (s: string) => s.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '')
  const day = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
  return `itk-${safe(orgSlug) || 'org'}-${safe(issueCode) || 'issue'}-${day}.itk`
}
