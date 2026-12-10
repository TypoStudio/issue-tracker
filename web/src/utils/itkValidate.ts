// IST-89-1: the browser's copy of the `.itk` validator, so a file can be checked and previewed before
// anything about it is sent. For the person, not a security boundary: the server runs the original
// (api/src/services/itkFormat.js) again on everything. Same structure, codes and details as that file;
// api/test/fixtures/itk-validation-cases.json runs against both, and fails if they drift.

export const ITK_LIMITS = {
  PAYLOAD_BYTES: 5 * 1024 * 1024,
  ISSUE_BYTES: 380 * 1024,
  ISSUES: 101,
  COMMENTS_PER_ISSUE: 500,
  COMMENTS_TOTAL: 2000,
  PEOPLE: 500,
  FILES: 500,
  FILES_PER_OWNER: 10,
  TAGS: 50,
  LINKS_PER_ISSUE: 100,
  LINKS_TOTAL: 500,
  CUSTOM_FIELDS: 64,
  DEPTH: 16,
  TITLE: 500,
  DESCRIPTION: 256 * 1024,
  COMMENT: 64 * 1024,
  SHORT_TEXT: 200,
  NOTE: 1000,
  URL: 2048,
} as const

export const ITK_PROJECT_LIMITS = {
  ISSUES: 20000,
  COMMENTS_TOTAL: 200000,
  PEOPLE: 2000,
  FILES: 20000,
  LINKS_TOTAL: 50000,
  RELEASES: 2000,
  CHUNKS: 2000,
  CHUNK_ISSUES: 150,
  CHUNK_BYTES: 5 * 1024 * 1024,
  CHUNK_FILES: 500,
  LINK_BATCH: 200,
} as const

export const ITK_DOCS_LIMITS = {
  DOCS: 5000,
  VERSIONS_PER_DOC: 200,
  VERSIONS_TOTAL: 50000,
  COMMENTS_PER_DOC: 1000,
  COMMENTS_TOTAL: 100000,
  REACTIONS_PER_DOC: 2000,
  PEOPLE: 2000,
  FILES: 20000,
  CHUNKS: 2000,
  CHUNK_DOCS: 150,
  CHUNK_RECORDS: 1000,
  CHUNK_BYTES: 5 * 1024 * 1024,
  CHUNK_FILES: 500,
  RECORD_BYTES: 380 * 1024,
  SUMMARY: 300,
  COMMENT: 5000,
  TREE_DEPTH: 64,
  ORDER: 1e15,
} as const

export const ITK_CRM_LIMITS = {
  ACCOUNTS: 2000,
  CONTACTS: 10000,
  CONTACTS_PER_ACCOUNT: 500,
  PHONES: 10,
  SERVICE_TYPES: 50,
  BATCH: 200,
} as const

export type ItkValidationCode = 'ITK_INVALID' | 'ITK_TOO_LARGE' | 'ITK_VERSION_UNSUPPORTED' | 'ITK_KIND_UNSUPPORTED'

export class ItkValidationError extends Error {
  constructor(public code: ItkValidationCode, public detail: string) {
    super(`${code}: ${detail}`)
  }
}

const L = ITK_LIMITS
const FORMAT = 'itk'
const FORMAT_VERSION = 1
const IMPORTABLE_KINDS = new Set(['issue'])
const PROJECT_KINDS = new Set(['project'])
// Kinds whose content is not one issue tree with its files listed in the manifest.
const CONTAINER_KINDS = new Set(['project', 'docs', 'org'])
const RELEASE_CODE_RE = /^[A-Za-z0-9._-]{1,64}$/
const LINK_RELATIONS = new Set(['blocks', 'blocked-by', 'duplicates', 'duplicated-by', 'relates-to'])

const REF_RE = /^(?!(?:__proto__|constructor|prototype)$)[A-Za-z0-9_-]{1,64}$/
const KEY_RE = /^[\p{L}\p{N}_.-]{1,64}$/u
const FIELD_KEY_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/
const EMAIL_RE = /^[^\s@]{1,128}@[^\s@]{1,128}$/
const CONTENT_TYPE_RE = /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/i
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?)?$/
const FILE_PATH_RE = /^files\/[A-Za-z0-9_-]{1,64}\/[^/\\\0]{1,200}$/
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g

const invalid = (detail: string) => new ItkValidationError('ITK_INVALID', detail)
const tooLarge = (detail: string) => new ItkValidationError('ITK_TOO_LARGE', detail)
const byteLength = (s: string) => new TextEncoder().encode(s).length
const isObj = (v: unknown): v is Record<string, any> => v !== null && typeof v === 'object' && !Array.isArray(v)

function text(v: unknown, max: number, path: string, required = false): void {
  if (v === undefined || v === null) {
    if (required) throw invalid(`${path}: required`)
    return
  }
  if (typeof v !== 'string') throw invalid(`${path}: must be a string`)
  const s = v.replace(CONTROL_RE, '')
  if (s.length > max) throw tooLarge(`${path}: longer than ${max} characters`)
  if (required && !s.trim()) throw invalid(`${path}: required`)
}

function list(v: unknown, max: number, path: string): any[] {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v)) throw invalid(`${path}: must be an array`)
  if (v.length > max) throw tooLarge(`${path}: more than ${max} entries`)
  return v
}

function ref(v: unknown, path: string): string {
  if (typeof v !== 'string' || !REF_RE.test(v)) throw invalid(`${path}: invalid reference`)
  return v
}

const optRef = (v: unknown, path: string) => (v === undefined || v === null || v === '' ? null : ref(v, path))

function key(v: unknown, path: string): void {
  if (v === undefined || v === null || v === '') return
  if (typeof v !== 'string' || !KEY_RE.test(v)) throw invalid(`${path}: invalid key`)
}

function isStrictDate(v: unknown): boolean {
  if (typeof v !== 'string' || v.length > 40) return false
  const m = DATE_RE.exec(v)
  if (!m || !Number.isFinite(Date.parse(v))) return false
  const d = new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!))
  return d.getUTCMonth() === +m[2]! - 1 && d.getUTCDate() === +m[3]!
}

function dateOnly(v: unknown, path: string): void {
  if (v === undefined || v === null || v === '') return
  if (!isStrictDate(v)) throw invalid(`${path}: invalid date`)
}

function assertDepth(root: unknown): void {
  const stack: [unknown, number][] = [[root, 1]]
  while (stack.length) {
    const [node, depth] = stack.pop()!
    if (node === null || typeof node !== 'object') continue
    if (depth > L.DEPTH) throw tooLarge(`nesting deeper than ${L.DEPTH}`)
    for (const child of Array.isArray(node) ? node : Object.values(node)) stack.push([child, depth + 1])
  }
}

function parseFile(raw: any, i: number): void {
  const path = `manifest.files[${i}]`
  if (!isObj(raw)) throw invalid(`${path}: must be an object`)
  const id = ref(raw.id, `${path}.id`)
  text(raw.path, L.SHORT_TEXT + 80, `${path}.path`, true)
  const filePath = String(raw.path).replace(CONTROL_RE, '')
  if (!FILE_PATH_RE.test(filePath) || filePath.split('/').includes('..') || !filePath.startsWith(`files/${id}/`)) {
    throw invalid(`${path}.path: not an allowed location`)
  }
  text(raw.name, L.SHORT_TEXT, `${path}.name`, true)
  const name = String(raw.name).replace(CONTROL_RE, '')
  if (/[/\\]/.test(name) || name === '.' || name === '..') throw invalid(`${path}.name: not an allowed file name`)
  if (!Number.isSafeInteger(raw.size) || raw.size < 0) throw invalid(`${path}.size: invalid`)
  text(raw.contentType, L.SHORT_TEXT, `${path}.contentType`)
  const contentType = String(raw.contentType ?? '').replace(CONTROL_RE, '') || 'application/octet-stream'
  if (!CONTENT_TYPE_RE.test(contentType)) throw invalid(`${path}.contentType: invalid`)
  if (raw.role === 'inline') {
    text(raw.originalUrl, L.URL, `${path}.originalUrl`, true)
    if (!/^https?:\/\//i.test(String(raw.originalUrl))) throw invalid(`${path}.originalUrl: invalid`)
  }
}

function parseManifest(raw: any, kinds: Set<string> = IMPORTABLE_KINDS): void {
  if (!isObj(raw)) throw invalid('manifest: required')
  if (raw.format !== FORMAT) throw invalid('manifest.format: not an .itk file')
  if (!Number.isInteger(raw.formatVersion)) throw invalid('manifest.formatVersion: required')
  if (raw.formatVersion !== FORMAT_VERSION) throw new ItkValidationError('ITK_VERSION_UNSUPPORTED', `${raw.formatVersion}`)
  if (!kinds.has(raw.kind)) throw new ItkValidationError('ITK_KIND_UNSUPPORTED', String(raw.kind ?? ''))
  text(raw.exportId, L.SHORT_TEXT, 'manifest.exportId', true)
  optRef(raw.exportedBy, 'manifest.exportedBy')
  if (!CONTAINER_KINDS.has(raw.kind)) ref(raw.root, 'manifest.root')
  const source = isObj(raw.source) ? raw.source : {}
  text(source.orgSlug, L.SHORT_TEXT, 'manifest.source.orgSlug')
  text(source.orgName, L.SHORT_TEXT, 'manifest.source.orgName')
  if (!CONTAINER_KINDS.has(raw.kind)) list(raw.files, L.FILES, 'manifest.files').forEach(parseFile)
}

function parsePerson(raw: any, i: number): void {
  const path = `people[${i}]`
  if (!isObj(raw)) throw invalid(`${path}: must be an object`)
  text(raw.email, L.SHORT_TEXT, `${path}.email`)
  const email = String(raw.email ?? '').replace(CONTROL_RE, '').trim()
  if (email && !EMAIL_RE.test(email)) throw invalid(`${path}.email: invalid`)
  ref(raw.ref, `${path}.ref`)
  text(raw.name, L.SHORT_TEXT, `${path}.name`)
}

function parseCustomFields(raw: any, path: string): void {
  if (raw === undefined || raw === null) return
  if (!isObj(raw)) throw invalid(`${path}: must be an object`)
  const keys = Object.keys(raw)
  if (keys.length > L.CUSTOM_FIELDS) throw tooLarge(`${path}: more than ${L.CUSTOM_FIELDS} fields`)
  for (const k of keys) {
    if (!FIELD_KEY_RE.test(k)) throw invalid(`${path}: invalid field key`)
    const v = raw[k]
    if (typeof v === 'string') text(v, L.NOTE, `${path}.${k}`)
    else if (typeof v === 'number' || typeof v === 'boolean') continue
    else if (Array.isArray(v) && v.length <= L.TAGS && v.every((x) => typeof x === 'string')) v.forEach((x, j) => text(x, L.SHORT_TEXT, `${path}.${k}[${j}]`))
    else if (v !== null) throw invalid(`${path}.${k}: unsupported value`)
  }
}

function parseFileRefs(raw: unknown, path: string, fileIds: Set<string>): string[] {
  return list(raw, L.FILES_PER_OWNER, path).map((f, i) => {
    const id = ref(isObj(f) ? f.file : undefined, `${path}[${i}].file`)
    if (!fileIds.has(id)) throw invalid(`${path}[${i}].file: not in the file list`)
    return id
  })
}

const CRM_KEY_FIELDS = ['channel', 'serviceType', 'receptionType', 'cause', 'resolutionMethod']

function parseCrmFields(raw: any, path: string): void {
  if (raw === undefined || raw === null) return
  if (!isObj(raw)) throw invalid(`${path}: must be an object`)
  for (const k of CRM_KEY_FIELDS) key(raw[k], `${path}.${k}`)
  if (raw.category !== undefined && raw.category !== null) {
    if (!isObj(raw.category)) throw invalid(`${path}.category: must be an object`)
    for (const k of ['major', 'mid', 'request']) key(raw.category[k], `${path}.category.${k}`)
  }
  text(raw.resolutionNote, L.NOTE * 5, `${path}.resolutionNote`)
  text(raw.handlerName, L.SHORT_TEXT, `${path}.handlerName`)
  text(raw.contactPhone, L.SHORT_TEXT, `${path}.contactPhone`)
}

function parseSla(raw: any, path: string): void {
  if (raw === undefined || raw === null) return
  if (!isObj(raw)) throw invalid(`${path}: must be an object`)
}

function parseIssue(raw: any, i: number, ctx: { fileIds: Set<string>; commentTotal: number }) {
  const path = `issues[${i}]`
  if (!isObj(raw)) throw invalid(`${path}: must be an object`)
  if (byteLength(JSON.stringify(raw)) > L.ISSUE_BYTES) throw tooLarge(`${path}: larger than ${L.ISSUE_BYTES} bytes`)
  const comments = list(raw.comments, L.COMMENTS_PER_ISSUE, `${path}.comments`).map((c, j) => {
    const cp = `${path}.comments[${j}]`
    if (!isObj(c)) throw invalid(`${cp}: must be an object`)
    text(c.content, L.COMMENT, `${cp}.content`)
    return {
      ref: ref(c.ref, `${cp}.ref`),
      parentRef: optRef(c.parentRef, `${cp}.parentRef`),
      author: optRef(c.author, `${cp}.author`),
      mentions: list(c.mentions, L.PEOPLE, `${cp}.mentions`).map((m, n) => ref(m, `${cp}.mentions[${n}]`)),
      attachments: parseFileRefs(c.attachments, `${cp}.attachments`, ctx.fileIds),
    }
  })
  ctx.commentTotal += comments.length
  if (ctx.commentTotal > L.COMMENTS_TOTAL) throw tooLarge(`more than ${L.COMMENTS_TOTAL} comments`)

  const issueRef = ref(raw.ref, `${path}.ref`)
  const parentRef = optRef(raw.parentRef, `${path}.parentRef`)
  text(raw.sourceId, L.SHORT_TEXT, `${path}.sourceId`)
  text(raw.code, L.SHORT_TEXT, `${path}.code`)
  text(raw.title, L.TITLE, `${path}.title`, true)
  text(raw.description, L.DESCRIPTION, `${path}.description`)
  key(raw.type, `${path}.type`)
  key(raw.status, `${path}.status`)
  key(raw.priority, `${path}.priority`)
  key(raw.resolution, `${path}.resolution`)
  list(raw.tags, L.TAGS, `${path}.tags`).forEach((t, j) => text(t, L.SHORT_TEXT, `${path}.tags[${j}]`))
  dateOnly(raw.startDate, `${path}.startDate`)
  dateOnly(raw.endDate, `${path}.endDate`)
  parseCustomFields(raw.customFields, `${path}.customFields`)
  const reporter = optRef(raw.reporter, `${path}.reporter`)
  const assignees = list(raw.assignees, L.PEOPLE, `${path}.assignees`).map((a, j) => ref(a, `${path}.assignees[${j}]`))
  const watchers = list(raw.watchers, L.PEOPLE, `${path}.watchers`).map((a, j) => ref(a, `${path}.watchers[${j}]`))
  optRef(raw.releaseRef, `${path}.releaseRef`)
  const accountRef = optRef(raw.accountRef, `${path}.accountRef`)
  const contactRef = optRef(raw.contactRef, `${path}.contactRef`)
  parseCrmFields(raw.crm, `${path}.crm`)
  parseSla(raw.sla, `${path}.sla`)
  const attachments = parseFileRefs(raw.attachments, `${path}.attachments`, ctx.fileIds)
  const links = list(raw.links, L.LINKS_PER_ISSUE, `${path}.links`).map((l, j) => {
    const lp = `${path}.links[${j}]`
    if (!isObj(l)) throw invalid(`${lp}: must be an object`)
    if (!LINK_RELATIONS.has(l.relation)) throw invalid(`${lp}.relation: unknown`)
    const targetRef = optRef(l.targetRef, `${lp}.targetRef`)
    text(l.targetCode, L.SHORT_TEXT, `${lp}.targetCode`)
    text(l.targetTitle, L.TITLE, `${lp}.targetTitle`)
    text(l.url, L.URL, `${lp}.url`)
    text(l.note, L.NOTE, `${lp}.note`)
    return { targetRef }
  })
  return { ref: issueRef, parentRef, reporter, assignees, watchers, attachments, comments, links, releaseRef: optRef(raw.releaseRef, `${path}.releaseRef`), accountRef, contactRef }
}

function assertUnique(values: string[], path: string): void {
  if (new Set(values).size !== values.length) throw invalid(`${path}: duplicate reference`)
}

/** Throws ItkValidationError on the first problem, as the server would. */
export function validateItkPayload(raw: unknown): void {
  if (!isObj(raw)) throw invalid('payload: required')
  assertDepth(raw)
  if (byteLength(JSON.stringify(raw)) > L.PAYLOAD_BYTES) throw tooLarge(`payload larger than ${L.PAYLOAD_BYTES} bytes`)
  parseManifest(raw.manifest)
  const manifest = raw.manifest
  const files: any[] = manifest.files || []
  const ctx = { fileIds: new Set<string>(files.map((f) => f.id)), commentTotal: 0 }
  list(raw.people, L.PEOPLE, 'people').forEach(parsePerson)
  const rawIssues = list(raw.issues, L.ISSUES, 'issues')
  if (!rawIssues.length) throw invalid('issues: empty')
  const issues = rawIssues.map((x, i) => parseIssue(x, i, ctx))
  if (issues.reduce((n, i) => n + i.links.length, 0) > L.LINKS_TOTAL) throw tooLarge(`more than ${L.LINKS_TOTAL} links`)

  const people: any[] = raw.people || []
  assertUnique(issues.map((x) => x.ref), 'issues')
  assertUnique(people.map((x) => x.ref), 'people')
  assertUnique(files.map((x) => x.id), 'manifest.files')
  const personRefs = new Set(people.map((x) => x.ref))
  const issueRefs = new Set(issues.map((x) => x.ref))
  const person = (r: string | null, path: string) => {
    if (r && !personRefs.has(r)) throw invalid(`${path}: unknown person`)
  }
  person(optRef(manifest.exportedBy, 'manifest.exportedBy'), 'manifest.exportedBy')
  const root = issues.find((x) => x.ref === manifest.root)
  if (!root) throw invalid('manifest.root: not in the file')
  if (root.parentRef) throw invalid('manifest.root: must be a top-level issue')

  const owners = new Set<string>()
  const claim = (fileId: string, path: string) => {
    if (owners.has(fileId)) throw invalid(`${path}: file used twice`)
    owners.add(fileId)
  }
  for (const issue of issues) {
    const path = `issues[${issue.ref}]`
    if (issue.ref !== root.ref && issue.parentRef !== root.ref) throw invalid(`${path}.parentRef: must be the root issue`)
    person(issue.reporter, `${path}.reporter`)
    issue.assignees.forEach((a) => person(a, `${path}.assignees`))
    issue.watchers.forEach((a) => person(a, `${path}.watchers`))
    issue.attachments.forEach((f) => claim(f, `${path}.attachments`))
    assertUnique(issue.comments.map((c) => c.ref), `${path}.comments`)
    const commentRefs = new Map(issue.comments.map((c) => [c.ref, c]))
    for (const c of issue.comments) {
      person(c.author, `${path}.comments[${c.ref}].author`)
      c.mentions.forEach((m) => person(m, `${path}.comments[${c.ref}].mentions`))
      c.attachments.forEach((f) => claim(f, `${path}.comments[${c.ref}].attachments`))
      if (c.parentRef) {
        const parent = commentRefs.get(c.parentRef)
        if (!parent) throw invalid(`${path}.comments[${c.ref}].parentRef: unknown`)
        if (parent.parentRef) throw invalid(`${path}.comments[${c.ref}].parentRef: threads are one level deep`)
      }
    }
    for (const l of issue.links) {
      if (l.targetRef && !issueRefs.has(l.targetRef)) throw invalid(`${path}.links: unknown target`)
    }
  }
}

// ── Project files ──

export interface ItkProjectContext {
  docIndex: ItkDocsContext['docIndex']
  personRefs: Set<string>
  issueIndex: Map<string, { ref: string; parentRef: string | null; seq: number }>
  releaseRefs: Set<string>
  /** A CRM project's companies, each with its contacts' references. Null outside CRM. */
  crmRefs: Map<string, Set<string>> | null
}

// Companies and their contacts, in the server's order of checks.
function validateCrmSection(raw: any): Map<string, Set<string>> {
  const C = ITK_CRM_LIMITS
  if (!isObj(raw)) throw invalid('crm: required')
  let contactTotal = 0
  const names = new Set<string>()
  const refs = new Set<string>()
  const unique = (r: string, path: string) => { if (refs.has(r)) throw invalid(`${path}: duplicate reference`); refs.add(r); return r }
  const out = new Map<string, Set<string>>()
  list(raw.accounts, C.ACCOUNTS, 'crm.accounts').forEach((a, i) => {
    const path = `crm.accounts[${i}]`
    if (!isObj(a)) throw invalid(`${path}: must be an object`)
    text(a.name, L.SHORT_TEXT, `${path}.name`, true)
    const name = String(a.name).replace(CONTROL_RE, '').trim().toLowerCase()
    if (names.has(name)) throw invalid(`${path}.name: duplicate`)
    names.add(name)
    const contacts = list(a.contacts, C.CONTACTS_PER_ACCOUNT, `${path}.contacts`).map((c, j) => {
      const cp = `${path}.contacts[${j}]`
      if (!isObj(c)) throw invalid(`${cp}: must be an object`)
      text(c.email, L.SHORT_TEXT, `${cp}.email`)
      const email = String(c.email ?? '').replace(CONTROL_RE, '').trim()
      if (email && !EMAIL_RE.test(email)) throw invalid(`${cp}.email: invalid`)
      const contactRef = unique(ref(c.ref, `${cp}.ref`), `${cp}.ref`)
      text(c.name, L.SHORT_TEXT, `${cp}.name`, true)
      list(c.phones, C.PHONES, `${cp}.phones`).forEach((p, n) => text(p, L.SHORT_TEXT, `${cp}.phones[${n}]`))
      text(c.memo, L.NOTE, `${cp}.memo`)
      return contactRef
    })
    contactTotal += contacts.length
    if (contactTotal > C.CONTACTS) throw tooLarge(`more than ${C.CONTACTS} contacts`)
    const accountRef = unique(ref(a.ref, `${path}.ref`), `${path}.ref`)
    text(a.memo, L.NOTE, `${path}.memo`)
    list(a.serviceTypes, C.SERVICE_TYPES, `${path}.serviceTypes`).forEach((v, n) => key(v, `${path}.serviceTypes[${n}]`))
    out.set(accountRef, new Set(contacts))
  })
  return out
}

export function validateProjectHeader(raw: any): ItkProjectContext {
  if (!isObj(raw)) throw invalid('payload: required')
  assertDepth(raw)
  if (byteLength(JSON.stringify(raw)) > L.PAYLOAD_BYTES) throw tooLarge(`header larger than ${L.PAYLOAD_BYTES} bytes`)
  const P = ITK_PROJECT_LIMITS
  parseManifest(raw.manifest, PROJECT_KINDS)
  const m = raw.manifest
  if (!Number.isInteger(m.chunks) || m.chunks < 1 || m.chunks > P.CHUNKS) throw invalid('manifest.chunks: invalid')
  if (!isObj(raw.project)) throw invalid('project: required')
  text(raw.project.name, L.SHORT_TEXT, 'project.name', true)
  text(raw.project.prefix, L.SHORT_TEXT, 'project.prefix', true)
  const crmRefs = raw.project.template === 'crm' ? validateCrmSection(raw.crm) : null

  const releases = list(raw.releases, P.RELEASES, 'releases').map((r, i) => {
    const path = `releases[${i}]`
    if (!isObj(r)) throw invalid(`${path}: must be an object`)
    if (typeof r.code !== 'string' || !RELEASE_CODE_RE.test(r.code)) throw invalid(`${path}.code: invalid`)
    const releaseRef = ref(r.ref, `${path}.ref`)
    text(r.title, L.TITLE, `${path}.title`)
    return { ref: releaseRef, code: r.code as string }
  })
  assertUnique(releases.map((r) => r.ref), 'releases')
  assertUnique(releases.map((r) => r.code), 'releases.code')

  list(raw.people, P.PEOPLE, 'people').forEach(parsePerson)
  const people: any[] = raw.people || []
  assertUnique(people.map((p) => p.ref), 'people')
  const exportedBy = optRef(m.exportedBy, 'manifest.exportedBy')
  if (exportedBy && !people.some((p) => p.ref === exportedBy)) throw invalid('manifest.exportedBy: unknown person')

  const index = list(raw.index, P.ISSUES, 'index').map((e, i) => {
    const path = `index[${i}]`
    if (!isObj(e)) throw invalid(`${path}: must be an object`)
    if (!Number.isInteger(e.seq) || e.seq < 1 || e.seq > m.chunks) throw invalid(`${path}.seq: invalid`)
    const entry = { ref: ref(e.ref, `${path}.ref`), parentRef: optRef(e.parentRef, `${path}.parentRef`), seq: e.seq as number }
    text(e.code, L.SHORT_TEXT, `${path}.code`)
    if (/-\d{10,}$/.test(String(e.code ?? ''))) throw invalid(`${path}.code: number too large`)
    return entry
  })
  if (!index.length) throw invalid('index: empty')
  assertUnique(index.map((e) => e.ref), 'index')
  const byRef = new Map(index.map((e) => [e.ref, e]))
  for (const e of index) {
    if (!e.parentRef) continue
    const parent = byRef.get(e.parentRef)
    if (!parent) throw invalid(`index[${e.ref}].parentRef: unknown`)
    if (parent.parentRef) throw invalid(`index[${e.ref}].parentRef: sub-issues are one level deep`)
    if (parent.seq > e.seq) throw invalid(`index[${e.ref}].parentRef: parent comes later`)
  }
  if (!Array.isArray(raw.chunkHashes) || raw.chunkHashes.length !== m.chunks || !raw.chunkHashes.every((h: unknown) => typeof h === 'string' && /^[0-9a-f]{64}$/.test(h))) throw invalid('chunkHashes: invalid')
  const linkBatches = raw.linkBatches ?? 0
  if (!Number.isInteger(linkBatches) || linkBatches < 0) throw invalid('linkBatches: invalid')
  if (linkBatches > Math.ceil(P.LINKS_TOTAL / P.LINK_BATCH)) throw tooLarge(`more than ${P.LINKS_TOTAL} links`)
  const linkHashes = raw.linkHashes ?? []
  if (!Array.isArray(linkHashes) || linkHashes.length !== linkBatches || !linkHashes.every((h: unknown) => typeof h === 'string' && /^[0-9a-f]{64}$/.test(h))) throw invalid('linkHashes: invalid')
  const docChunks = m.docChunks ?? 0
  if (!Number.isInteger(docChunks) || docChunks < 0 || docChunks > ITK_DOCS_LIMITS.CHUNKS) throw invalid('manifest.docChunks: invalid')
  let docIndex: ItkDocsContext['docIndex'] = new Map()
  if (docChunks) {
    if (!isObj(raw.docs)) throw invalid('docs: required')
    docIndex = validateDocIndex(raw.docs.index, docChunks, 'docs.index')
    if (!docIndex.size) throw invalid('docs.index: empty')
    if (!isHashList(raw.docs.chunkHashes, docChunks)) throw invalid('docs.chunkHashes: invalid')
  }
  return { docIndex, personRefs: new Set(people.map((p) => p.ref)), issueIndex: byRef, releaseRefs: new Set(releases.map((r) => r.ref)), crmRefs }
}

export function validateProjectChunk(raw: any, seq: number, ctx: ItkProjectContext): void {
  if (!isObj(raw)) throw invalid('chunk: required')
  assertDepth(raw)
  const P = ITK_PROJECT_LIMITS
  if (byteLength(JSON.stringify(raw)) > P.CHUNK_BYTES) throw tooLarge(`chunk larger than ${P.CHUNK_BYTES} bytes`)
  const files = list(raw.files, P.CHUNK_FILES, 'files')
  files.forEach(parseFile)
  assertUnique(files.map((f: any) => f.id), 'files')
  const rawIssues = list(raw.issues, P.CHUNK_ISSUES, 'issues')
  if (!rawIssues.length) throw invalid('issues: empty')
  const parseCtx = { fileIds: new Set<string>(files.map((f: any) => f.id)), commentTotal: 0 }
  const issues = rawIssues.map((x, i) => parseIssue(x, i, parseCtx))
  assertUnique(issues.map((x) => x.ref), 'issues')
  const person = (r: string | null, path: string) => { if (r && !ctx.personRefs.has(r)) throw invalid(`${path}: unknown person`) }
  const owners = new Set<string>()
  const claim = (f: string, path: string) => { if (owners.has(f)) throw invalid(`${path}: file used twice`); owners.add(f) }
  for (const issue of issues) {
    const path = `issues[${issue.ref}]`
    const entry = ctx.issueIndex.get(issue.ref)
    if (!entry || entry.seq !== seq) throw invalid(`${path}: not in this chunk`)
    if ((entry.parentRef || null) !== issue.parentRef) throw invalid(`${path}.parentRef: does not match the index`)
    if (issue.releaseRef && !ctx.releaseRefs.has(issue.releaseRef)) throw invalid(`${path}.releaseRef: unknown`)
    if (ctx.crmRefs) {
      if (!issue.accountRef || !ctx.crmRefs.has(issue.accountRef)) throw invalid(`${path}.accountRef: unknown`)
      if (issue.contactRef && !ctx.crmRefs.get(issue.accountRef)!.has(issue.contactRef)) throw invalid(`${path}.contactRef: unknown`)
    }
    person(issue.reporter, `${path}.reporter`)
    issue.assignees.forEach((a) => person(a, `${path}.assignees`))
    issue.watchers.forEach((a) => person(a, `${path}.watchers`))
    issue.attachments.forEach((f) => claim(f, `${path}.attachments`))
    assertUnique(issue.comments.map((c) => c.ref), `${path}.comments`)
    const commentRefs = new Map(issue.comments.map((c) => [c.ref, c]))
    for (const c of issue.comments) {
      person(c.author, `${path}.comments[${c.ref}].author`)
      c.mentions.forEach((m) => person(m, `${path}.comments[${c.ref}].mentions`))
      c.attachments.forEach((f) => claim(f, `${path}.comments[${c.ref}].attachments`))
      if (c.parentRef) {
        const parent = commentRefs.get(c.parentRef)
        if (!parent) throw invalid(`${path}.comments[${c.ref}].parentRef: unknown`)
        if (parent.parentRef) throw invalid(`${path}.comments[${c.ref}].parentRef: threads are one level deep`)
      }
    }
  }
}

// ── Document sets ──

const DOCS_KINDS = new Set(['docs'])
const DOC_VISIBILITIES = new Set(['org', 'team', 'private'])
const DOC_FORMATS = new Set(['html', 'markdown'])

export interface ItkDocsContext {
  personRefs: Set<string>
  docIndex: Map<string, { ref: string; parentRef: string | null; seq: number; visibility: string }>
}

export function validateDocIndex(rawIndex: unknown, chunks: number, name = 'index'): ItkDocsContext['docIndex'] {
  const D = ITK_DOCS_LIMITS
  const depth = new Map<string, number>()
  const byRef: ItkDocsContext['docIndex'] = new Map()
  list(rawIndex, D.DOCS, name).forEach((e, i) => {
    const path = `${name}[${i}]`
    if (!isObj(e)) throw invalid(`${path}: must be an object`)
    if (!Number.isInteger(e.seq) || e.seq < 1 || e.seq > chunks) throw invalid(`${path}.seq: invalid`)
    if (!DOC_VISIBILITIES.has(e.visibility)) throw invalid(`${path}.visibility: invalid`)
    text(e.code, L.SHORT_TEXT, `${path}.code`)
    if (/-\d{10,}$/.test(String(e.code ?? ''))) throw invalid(`${path}.code: number too large`)
    const entry = { ref: ref(e.ref, `${path}.ref`), parentRef: optRef(e.parentRef, `${path}.parentRef`), seq: e.seq as number, visibility: e.visibility as string }
    if (byRef.has(entry.ref)) throw invalid(`${name}: duplicate reference`)
    if (entry.parentRef) {
      if (!byRef.has(entry.parentRef)) throw invalid(`${path}.parentRef: must come before its children`)
      const d = depth.get(entry.parentRef)! + 1
      if (d > D.TREE_DEPTH) throw tooLarge(`${path}: deeper than ${D.TREE_DEPTH} levels`)
      depth.set(entry.ref, d)
      if (byRef.get(entry.parentRef)!.seq > entry.seq) throw invalid(`${name}[${entry.ref}].parentRef: parent comes later`)
    } else depth.set(entry.ref, 1)
    byRef.set(entry.ref, entry)
  })
  return byRef
}

const isHashList = (raw: unknown, count: number) => Array.isArray(raw) && raw.length === count && raw.every((h) => typeof h === 'string' && /^[0-9a-f]{64}$/.test(h))

export function validateDocsHeader(raw: any): ItkDocsContext {
  if (!isObj(raw)) throw invalid('payload: required')
  assertDepth(raw)
  if (byteLength(JSON.stringify(raw)) > L.PAYLOAD_BYTES) throw tooLarge(`header larger than ${L.PAYLOAD_BYTES} bytes`)
  const D = ITK_DOCS_LIMITS
  parseManifest(raw.manifest, DOCS_KINDS)
  const m = raw.manifest
  if (!Number.isInteger(m.chunks) || m.chunks < 1 || m.chunks > D.CHUNKS) throw invalid('manifest.chunks: invalid')
  if (!isObj(raw.space)) throw invalid('space: required')
  text(raw.space.name, L.SHORT_TEXT, 'space.name')
  list(raw.people, D.PEOPLE, 'people').forEach(parsePerson)
  const people: any[] = raw.people || []
  assertUnique(people.map((p) => p.ref), 'people')
  const exportedBy = optRef(m.exportedBy, 'manifest.exportedBy')
  if (exportedBy && !people.some((p) => p.ref === exportedBy)) throw invalid('manifest.exportedBy: unknown person')
  const docIndex = validateDocIndex(raw.index, m.chunks)
  if (!docIndex.size) throw invalid('index: empty')
  if (!isHashList(raw.chunkHashes, m.chunks)) throw invalid('chunkHashes: invalid')
  return { personRefs: new Set(people.map((p) => p.ref)), docIndex }
}

export function validateDocsChunk(raw: any, seq: number, ctx: ItkDocsContext): void {
  if (!isObj(raw)) throw invalid('chunk: required')
  assertDepth(raw)
  const D = ITK_DOCS_LIMITS
  if (byteLength(JSON.stringify(raw)) > D.CHUNK_BYTES) throw tooLarge(`chunk larger than ${D.CHUNK_BYTES} bytes`)
  const files = list(raw.files, D.CHUNK_FILES, 'files')
  files.forEach(parseFile)
  assertUnique(files.map((f: any) => f.id), 'files')
  const fileIds = new Set<string>(files.map((f: any) => f.id))
  const owners = new Set<string>()
  const refs = (v: unknown, path: string) => parseFileRefs(v, path, fileIds).forEach((f, i) => { if (owners.has(f)) throw invalid(`${path}[${i}]: file used twice`); owners.add(f) })
  const person = (v: unknown, path: string) => { const r = optRef(v, path); if (r && !ctx.personRefs.has(r)) throw invalid(`${path}: unknown person`) }
  const sized = (v: unknown, path: string) => { if (byteLength(JSON.stringify(v)) > D.RECORD_BYTES) throw tooLarge(`${path}: larger than ${D.RECORD_BYTES} bytes`) }
  const format = (v: unknown, path: string) => { if (v !== undefined && v !== null && !DOC_FORMATS.has(v as string)) throw invalid(`${path}: invalid`) }
  const known = (v: unknown, path: string) => { const r = ref(v, path); const e = ctx.docIndex.get(r); if (!e || e.seq > seq) throw invalid(`${path}: not a document so far`); return r }
  const perDoc = (kind: string, max: number) => {
    const counts = new Map<string, number>()
    return (doc: string, path: string) => { const n = (counts.get(doc) || 0) + 1; if (n > max) throw tooLarge(`${path}: more than ${max} ${kind} on one document`); counts.set(doc, n) }
  }
  const rawDocs = list(raw.docs, D.CHUNK_DOCS, 'docs')
  const rawVersions = list(raw.versions, D.CHUNK_RECORDS, 'versions')
  const rawComments = list(raw.comments, D.CHUNK_RECORDS, 'comments')
  if (!rawDocs.length && !rawVersions.length && !rawComments.length) throw invalid('chunk: empty')
  rawDocs.forEach((d, i) => {
    const path = `docs[${i}]`
    if (!isObj(d)) throw invalid(`${path}: must be an object`)
    sized(d, path)
    const r = ref(d.ref, `${path}.ref`)
    const entry = ctx.docIndex.get(r)
    if (!entry || entry.seq !== seq) throw invalid(`${path}: not in this chunk`)
    if ((optRef(d.parentRef, `${path}.parentRef`) || null) !== entry.parentRef) throw invalid(`${path}.parentRef: does not match the index`)
    if (d.visibility !== entry.visibility) throw invalid(`${path}.visibility: does not match the index`)
    const order = d.order ?? 0
    if (!Number.isFinite(order) || Math.abs(order) > D.ORDER) throw invalid(`${path}.order: invalid`)
    text(d.title, L.TITLE, `${path}.title`, true)
    text(d.summary, D.SUMMARY, `${path}.summary`)
    text(d.bodyHtml, D.RECORD_BYTES, `${path}.bodyHtml`)
    format(d.bodyFormat, `${path}.bodyFormat`)
    list(d.tags, L.TAGS, `${path}.tags`).forEach((t, j) => text(t, L.SHORT_TEXT, `${path}.tags[${j}]`))
    person(d.createdBy, `${path}.createdBy`)
    person(d.updatedBy, `${path}.updatedBy`)
    refs(d.attachments, `${path}.attachments`)
    list(d.reactions, D.REACTIONS_PER_DOC, `${path}.reactions`).forEach((x, j) => {
      const at = `${path}.reactions[${j}]`
      if (!isObj(x) || (x.value !== 'like' && x.value !== 'dislike')) throw invalid(`${at}: invalid`)
      const p = ref(x.person, `${at}.person`)
      if (!ctx.personRefs.has(p)) throw invalid(`${at}.person: unknown person`)
    })
  })
  assertUnique(rawDocs.map((d) => d.ref), 'docs')
  const countVersion = perDoc('versions', D.VERSIONS_PER_DOC)
  rawVersions.forEach((v, i) => {
    const path = `versions[${i}]`
    if (!isObj(v)) throw invalid(`${path}: must be an object`)
    sized(v, path)
    countVersion(known(v.doc, `${path}.doc`), path)
    if (typeof v.ts !== 'string' || v.ts.length > 40 || !Number.isFinite(Date.parse(v.ts))) throw invalid(`${path}.ts: invalid`)
    text(v.title, L.TITLE, `${path}.title`)
    text(v.bodyHtml, D.RECORD_BYTES, `${path}.bodyHtml`)
    format(v.bodyFormat, `${path}.bodyFormat`)
    person(v.updatedBy, `${path}.updatedBy`)
  })
  const countComment = perDoc('comments', D.COMMENTS_PER_DOC)
  rawComments.forEach((c, i) => {
    const path = `comments[${i}]`
    if (!isObj(c)) throw invalid(`${path}: must be an object`)
    ref(c.ref, `${path}.ref`)
    countComment(known(c.doc, `${path}.doc`), path)
    person(c.author, `${path}.author`)
    text(c.body, D.COMMENT, `${path}.body`)
    refs(c.attachments, `${path}.attachments`)
  })
  assertUnique(rawComments.map((c) => c.ref), 'comments')
}

// ── Whole org (IST-89-5) ──

export const ITK_ORG_LIMITS = {
  USERS: 5000,
  TEAMS: 500,
  PARTS: 501,
  PART_BYTES: 1024 * 1024 * 1024,
  OPTIONS: 200,
  FIELD_OPTIONS: 200,
  TAXONOMIES: 20,
  TAX_NODES: 5000,
  TAX_DEPTH: 3,
} as const

const ORG_KINDS = new Set(['org'])
const PART_KEY_RE = /^[a-z0-9]{1,16}$/
const CONFIG_KEY_RE = /^[a-z][a-z0-9_]{1,32}$/
const FIELD_TYPES = new Set(['string', 'number', 'boolean', 'select', 'multiselect', 'date'])
const FIELD_APPLIES = new Set(['issue', 'project', 'team'])

export interface ItkOrgContext {
  /** The part holding the org's own documents, if the file has one. */
  orgDocsPart: string | null
}

function uniqueKeys(items: any[], path: string): void {
  assertUnique(items.map((x) => x?.key), path)
}

function validateOption(raw: any, path: string): void {
  if (!isObj(raw)) throw invalid(`${path}: must be an object`)
  if (raw.key === undefined || raw.key === null || raw.key === '') throw invalid(`${path}.key: required`)
  key(raw.key, `${path}.key`)
  text(raw.label, L.SHORT_TEXT, `${path}.label`, true)
}

function validateTaxItems(raw: unknown, depth: number, path: string, count: { n: number }): void {
  const O = ITK_ORG_LIMITS
  const items = list(raw, O.TAX_NODES, path)
  if (items.length && depth > O.TAX_DEPTH) throw invalid(`${path}: deeper than ${O.TAX_DEPTH} levels`)
  items.forEach((n, i) => {
    const at = `${path}[${i}]`
    if (!isObj(n)) throw invalid(`${at}: must be an object`)
    if (++count.n > O.TAX_NODES) throw tooLarge(`more than ${O.TAX_NODES} taxonomy items`)
    if (n.key === undefined || n.key === null || n.key === '') throw invalid(`${at}.key: required`)
    key(n.key, `${at}.key`)
    text(n.label, L.SHORT_TEXT, `${at}.label`, true)
    for (const k of ['slaFirstResponseMin', 'slaResolveMin']) {
      if (n[k] === undefined || n[k] === null || n[k] === '') continue
      if (!Number.isFinite(n[k]) || n[k] <= 0 || n[k] > 525600) throw invalid(`${at}.${k}: invalid`)
    }
    validateTaxItems(n.children, depth + 1, `${at}.children`, count)
  })
  uniqueKeys(items, path)
}

function validateOrgConfig(raw: any): void {
  if (raw === undefined || raw === null) return
  if (!isObj(raw)) throw invalid('config: must be an object')
  const O = ITK_ORG_LIMITS
  for (const name of ['statuses', 'types', 'resolutions'] as const) {
    const items = list(raw[name], O.OPTIONS, `config.${name}`)
    items.forEach((o, i) => {
      validateOption(o, `config.${name}[${i}]`)
      if (name === 'statuses') key(o.category, `config.${name}[${i}].category`)
    })
    uniqueKeys(items, `config.${name}`)
  }
  const fields = list(raw.customFields, L.CUSTOM_FIELDS, 'config.customFields')
  fields.forEach((f, i) => {
    const path = `config.customFields[${i}]`
    if (!isObj(f)) throw invalid(`${path}: must be an object`)
    if (typeof f.key !== 'string' || !CONFIG_KEY_RE.test(f.key)) throw invalid(`${path}.key: invalid key`)
    if (!FIELD_TYPES.has(f.type)) throw invalid(`${path}.type: invalid`)
    const appliesTo = f.appliesTo === undefined || f.appliesTo === null ? 'issue' : f.appliesTo
    if (!FIELD_APPLIES.has(appliesTo)) throw invalid(`${path}.appliesTo: invalid`)
    if (f.type === 'select' || f.type === 'multiselect') list(f.options, O.FIELD_OPTIONS, `${path}.options`).forEach((o, j) => text(o, L.SHORT_TEXT, `${path}.options[${j}]`, true))
    text(f.label, L.SHORT_TEXT, `${path}.label`, true)
  })
  uniqueKeys(fields, 'config.customFields')
  const count = { n: 0 }
  const taxonomies = list(raw.taxonomies, O.TAXONOMIES, 'config.taxonomies')
  taxonomies.forEach((x, i) => {
    const path = `config.taxonomies[${i}]`
    if (!isObj(x)) throw invalid(`${path}: must be an object`)
    if (typeof x.key !== 'string' || !CONFIG_KEY_RE.test(x.key)) throw invalid(`${path}.key: invalid key`)
    text(x.label, L.SHORT_TEXT, `${path}.label`, true)
    validateTaxItems(x.items, 1, `${path}.items`, count)
  })
  uniqueKeys(taxonomies, 'config.taxonomies')
}

/** The header of an org file (manifest, people, teams, settings, project list). Throws as the server would. */
export function validateOrgHeader(raw: any): ItkOrgContext {
  if (!isObj(raw)) throw invalid('payload: required')
  assertDepth(raw)
  if (byteLength(JSON.stringify(raw)) > L.PAYLOAD_BYTES) throw tooLarge(`header larger than ${L.PAYLOAD_BYTES} bytes`)
  const O = ITK_ORG_LIMITS
  parseManifest(raw.manifest, ORG_KINDS)
  const parts = list(raw.manifest.parts, O.PARTS, 'manifest.parts')
  parts.forEach((p, i) => {
    const path = `manifest.parts[${i}]`
    if (!isObj(p)) throw invalid(`${path}: must be an object`)
    if (typeof p.key !== 'string' || !PART_KEY_RE.test(p.key)) throw invalid(`${path}.key: invalid`)
    if (p.kind !== 'project' && p.kind !== 'docs') throw invalid(`${path}.kind: invalid`)
    if (!Number.isSafeInteger(p.size) || p.size < 0) throw invalid(`${path}.size: invalid`)
    if (p.size > O.PART_BYTES) throw tooLarge(`${path}: larger than ${O.PART_BYTES} bytes`)
  })
  assertUnique(parts.map((p) => p.key), 'manifest.parts')

  const teams = list(raw.teams, O.TEAMS, 'teams')
  teams.forEach((x, i) => {
    const path = `teams[${i}]`
    if (!isObj(x)) throw invalid(`${path}: must be an object`)
    ref(x.ref, `${path}.ref`)
    text(x.name, L.SHORT_TEXT, `${path}.name`, true)
  })
  assertUnique(teams.map((x) => x.ref), 'teams')
  const teamRefs = new Set(teams.map((x) => x.ref))
  const team = (v: unknown, path: string) => { const r = optRef(v, path); if (r && !teamRefs.has(r)) throw invalid(`${path}: unknown team`) }

  const emails = new Set<string>()
  const users = list(raw.users, O.USERS, 'users')
  users.forEach((u, i) => {
    const path = `users[${i}]`
    parsePerson(u, i)
    const lower = String(u.email ?? '').replace(CONTROL_RE, '').trim().toLowerCase()
    if (lower && emails.has(lower)) throw invalid(`${path}.email: duplicate`)
    if (lower) emails.add(lower)
    team(u.teamRef, `${path}.teamRef`)
  })
  assertUnique(users.map((u) => u.ref), 'users')
  const exportedBy = optRef(raw.manifest.exportedBy, 'manifest.exportedBy')
  if (exportedBy && !users.some((u) => u.ref === exportedBy)) throw invalid('manifest.exportedBy: unknown person')

  const partKind = new Map(parts.map((p) => [p.key, p.kind]))
  const used = new Set<string>()
  const use = (k: unknown, kind: string, path: string) => {
    if (k === undefined || k === null) return null
    if (partKind.get(k as string) !== kind) throw invalid(`${path}: not a ${kind} part`)
    if (used.has(k as string)) throw invalid(`${path}: part used twice`)
    used.add(k as string)
    return k
  }
  const projects = list(raw.projects, O.PARTS, 'projects')
  projects.forEach((x, i) => {
    const path = `projects[${i}]`
    if (!isObj(x)) throw invalid(`${path}: must be an object`)
    if (typeof x.key !== 'string' || !PART_KEY_RE.test(x.key)) throw invalid(`${path}.key: invalid`)
    const part = use(x.part, 'project', `${path}.part`)
    if (!part) use(x.docsPart, 'docs', `${path}.docsPart`)
    text(x.name, L.SHORT_TEXT, `${path}.name`, true)
    text(x.prefix, L.SHORT_TEXT, `${path}.prefix`, true)
    team(x.teamRef, `${path}.teamRef`)
  })
  assertUnique(projects.map((x) => x.key), 'projects')
  if (projects.some((x) => x.key === 'org')) throw invalid("projects: the key org is the org documents'")
  for (const p of parts) if (p.kind === 'project' && !used.has(p.key)) throw invalid(`manifest.parts[${p.key}]: no project entry`)
  const orgDocs = parts.filter((p) => p.kind === 'docs' && !used.has(p.key))
  if (orgDocs.length > 1) throw invalid('manifest.parts: one org document part at most')
  validateOrgConfig(raw.config)
  return { orgDocsPart: orgDocs[0]?.key || null }
}
