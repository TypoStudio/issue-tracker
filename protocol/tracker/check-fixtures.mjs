#!/usr/bin/env node
// Fixture linter for the tracker's own protocol messages (protocol/tracker/README.md) — the `tracker.*`
// commands and events the app's feature adds beside the base protocol (protocol/README.md §3.6, §4.4).
//
// Every file in ./fixtures is `{ outer, inner }`, the same envelope shape as the base fixtures, with an
// `inner.type` of `tracker.<name>`. Shape only, never cryptography: `outer.ciphertext` is a stand-in.
//
// The table below (commands with their fields, and the events) is the tracker's, and moves with it:
// `app/src-tauri/src/tracker/protocol/` (Rust), `trackerProtocol.ts` (the TS types the web vendors),
// the fixtures, and this script change in the same commit.
//
// Run: node protocol/tracker/check-fixtures.mjs

import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURES = join(HERE, 'fixtures')
const PREFIX = 'tracker'

// The tracker's commands, by group (README 표), each with its own fields: `required` must be there,
// `optional` may be, and nothing else may (the app refuses an unknown field, as `deny_unknown_fields`).
const COMMAND_FIELDS = {
  // git (IST-122 L)
  'tracker.git.status': { required: ['workspaceId', 'issueCode'], optional: ['fetch'] },
  'tracker.git.diff': { required: ['workspaceId'], optional: ['path', 'staged', 'ref', 'maxBytes'] },
  'tracker.git.stages': { required: ['workspaceId', 'issueCodes'], optional: ['releaseBranches'] },
  'tracker.git.changes': { required: ['workspaceId', 'issueCode'], optional: [] },
  'tracker.git.file-diff': { required: ['workspaceId', 'issueCode', 'path', 'side'], optional: ['repo', 'branch', 'commit'] },
  'tracker.git.commit-files': { required: ['workspaceId', 'sha'], optional: ['repo'] },
  'tracker.git.log': { required: ['workspaceId'], optional: ['repo', 'limit', 'skip'] },
  'tracker.git.run-task': { required: ['workspaceId', 'command'], optional: [] },
  'tracker.git.create-branch': { required: ['workspaceId', 'name'], optional: ['base'] },
  'tracker.git.propose-file-change': { required: ['workspaceId', 'path', 'content'], optional: [] },
  // templates (IST-122 L)
  'tracker.templates.get': { required: ['templateId'], optional: ['fallbackToDefault'] },
  'tracker.templates.put': { required: ['templateId', 'scope', 'body'], optional: ['projectId'] },
  'tracker.templates.list': { required: [], optional: [] },
  // drafts (IST-122 D)
  'tracker.draft.take': { required: ['draftId'], optional: [] },
  // jobs and personal triggers (IST-122 J)
  'tracker.job.dispatch': {
    required: ['jobKind', 'workspaceId', 'runnerId'],
    optional: ['jobId', 'taskName', 'args', 'prompt', 'model', 'issueCode', 'previousSessionId'],
  },
  'tracker.job.cancel': { required: ['jobId', 'reason'], optional: [] },
  'tracker.job.list': { required: [], optional: [] },
  'tracker.job.get': { required: ['jobId'], optional: [] },
  'tracker.job.log': { required: ['jobId', 'stream'], optional: ['tailBytes'] },
  'tracker.trigger.list': { required: [], optional: [] },
  'tracker.trigger.poll-now': { required: [], optional: [] },
  // quick chat (IST-122 J) — bound to the quick conversation
  'tracker.quick.approve': { required: ['proposalId', 'decision'], optional: ['browserTabId'] },
  'tracker.quick.start-issue-work': { required: ['proposalId'], optional: ['browserTabId'] },
  // browsers outside the app windows (IST-122 R)
  'tracker.browser.register-agreement': { required: ['agreePublicJwk', 'claim'], optional: [] },
  // sharing and remote attachments (IST-122 R)
  'tracker.conversation.share': { required: ['enabled'], optional: [] },
  'tracker.attachment.put-remote': { required: ['attachmentId', 'chunkCount', 'sizeBytes', 'sha256OfCiphertext'], optional: [] },
}
const COMMAND_TYPES = Object.keys(COMMAND_FIELDS)
// The commands that belong to a conversation rather than to the control envelope "-".
const CONVERSATION_COMMANDS = [
  'tracker.quick.approve',
  'tracker.quick.start-issue-work',
  'tracker.conversation.share',
  'tracker.attachment.put-remote',
]
const EVENT_TYPES = [
  // quick chat (IST-122 J)
  'tracker.quick.proposal',
  'tracker.quick.navigate',
  'tracker.quick.tool-result',
  'tracker.quick.decided',
  // remote attachments (IST-122 R)
  'tracker.attachment.shared',
]
// The fields an event must carry, where the table names them (the base fields `type`, `conversationId`,
// `generation`, `seq`, `emittedAtMs` are checked for every event below).
const EVENT_REQUIRED = {
  'tracker.attachment.shared': ['attachmentId', 'chunkCount', 'sizeBytes', 'sha256OfCiphertext', 'salt'],
}

const AAD_FIELDS = [
  'protocolVersion', 'deploymentId', 'keyGeneration', 'senderId', 'targetId', 'conversationId', 'seq',
  'expiresAtMs', 'direction',
]
const COMMON_COMMAND_KEYS = [
  'type', 'commandId', 'clientRequestId', 'conversationId', 'generation', 'issuedAtMs', 'expectedRevision',
]
const CONTROL_CONVERSATION = '-'
const ID_BODY = /^[A-Za-z0-9_-]{22}$/
const ID_PREFIXES = {
  commandId: 'cmd_', clientRequestId: 'req_', conversationId: 'conv_', workspaceId: 'wks_', attachmentId: 'att_', turnId: 'turn_',
  draftId: 'dft_', proposalId: 'prp_', targetCommandId: 'cmd_', toolCallId: 'tcl_',
}

const errors = []
const fail = (file, msg) => errors.push(`${file}: ${msg}`)
const isPlainObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)
const isNonNegativeInt = (v) => Number.isSafeInteger(v) && v >= 0

function checkId(file, where, key, value) {
  const prefix = ID_PREFIXES[key]
  if (!prefix || value === null || value === undefined) return
  if (key === 'conversationId' && value === CONTROL_CONVERSATION) return
  if (typeof value !== 'string' || !value.startsWith(prefix) || !ID_BODY.test(value.slice(prefix.length))) {
    fail(file, `${where}.${key} must be "${prefix}" + 22 base64url chars: ${value}`)
  }
}

function checkOuter(file, outer) {
  if (!isPlainObject(outer)) return fail(file, 'outer must be an object')
  for (const key of [...AAD_FIELDS, 'ciphertext']) if (!(key in outer)) fail(file, `outer is missing "${key}"`)
  for (const key of Object.keys(outer)) {
    if (![...AAD_FIELDS, 'ciphertext', 'signature'].includes(key)) fail(file, `outer has unknown field "${key}"`)
  }
  if (outer.protocolVersion !== 2) fail(file, `outer.protocolVersion must be 2, got ${outer.protocolVersion}`)
  if (!['browser-to-device', 'device-to-browser'].includes(outer.direction)) fail(file, `outer.direction is ${outer.direction}`)
  for (const key of ['keyGeneration', 'seq', 'expiresAtMs']) {
    if (!isNonNegativeInt(outer[key])) fail(file, `outer.${key} must be a non-negative integer`)
  }
  if (typeof outer.ciphertext !== 'string' || !/^[A-Za-z0-9_-]+$/.test(outer.ciphertext)) {
    fail(file, 'outer.ciphertext must be a base64url string')
  }
  checkId(file, 'outer', 'conversationId', outer.conversationId)
}

function checkFixture(file) {
  let doc
  try {
    doc = JSON.parse(readFileSync(join(FIXTURES, file), 'utf8'))
  } catch (e) {
    return fail(file, `invalid JSON: ${e.message}`)
  }
  if (!isPlainObject(doc) || Object.keys(doc).sort().join(',') !== 'inner,outer') {
    return fail(file, 'fixture must be exactly { "outer": {...}, "inner": {...} }')
  }
  const { outer, inner } = doc
  checkOuter(file, outer)
  if (!isPlainObject(inner)) return fail(file, 'inner must be an object')
  const type = inner.type
  const isCommand = COMMAND_TYPES.includes(type)
  if (!isCommand && !EVENT_TYPES.includes(type)) return fail(file, `inner.type "${type}" is not in the tracker's table`)
  if (file !== `${type}.json`) fail(file, `file name must match inner.type (${type}.json)`)
  if (inner.conversationId !== outer.conversationId) fail(file, 'inner.conversationId must equal outer.conversationId')
  if (!isNonNegativeInt(inner.generation)) fail(file, 'inner.generation must be a non-negative integer')
  if (isCommand) {
    if (outer.direction !== 'browser-to-device') fail(file, 'commands must be browser-to-device')
    if (typeof outer.signature !== 'string' || outer.signature.length !== 86) fail(file, 'commands carry an 86-character outer.signature')
    for (const key of COMMON_COMMAND_KEYS) if (!(key in inner)) fail(file, `command is missing "${key}"`)
    const bound = CONVERSATION_COMMANDS.includes(type)
    if (bound === (inner.conversationId === CONTROL_CONVERSATION)) {
      fail(file, bound ? `${type} belongs to a conversation, not to "-"` : `${type} rides the control conversation "-"`)
    }
    if (inner.expectedRevision !== null && !isNonNegativeInt(inner.expectedRevision)) {
      fail(file, 'inner.expectedRevision must be null or a non-negative integer')
    }
    const { required, optional } = COMMAND_FIELDS[type]
    for (const key of required) if (!(key in inner)) fail(file, `${type} is missing "${key}"`)
    for (const key of Object.keys(inner)) {
      if (![...COMMON_COMMAND_KEYS, ...required, ...optional].includes(key)) fail(file, `${type} has unknown field "${key}"`)
    }
  } else {
    if (outer.direction !== 'device-to-browser') fail(file, 'events must be device-to-browser')
    if ('signature' in outer) fail(file, 'events must not carry outer.signature')
    if (inner.conversationId === CONTROL_CONVERSATION) fail(file, 'a feature event belongs to a conversation, not to "-"')
    if (!isNonNegativeInt(inner.seq)) fail(file, 'inner.seq must be a non-negative integer')
    if (!isNonNegativeInt(inner.emittedAtMs)) fail(file, 'inner.emittedAtMs must be a non-negative integer')
    for (const key of EVENT_REQUIRED[type] || []) if (!(key in inner)) fail(file, `${type} is missing "${key}"`)
  }
  for (const [key, value] of Object.entries(inner)) checkId(file, 'inner', key, value)
  return type
}

for (const type of [...COMMAND_TYPES, ...EVENT_TYPES]) {
  if (!type.startsWith(`${PREFIX}.`) || type.length <= PREFIX.length + 1) errors.push(`table: "${type}" is not ${PREFIX}.<name>`)
}
// The page's copy of the table (`trackerProtocol.ts`, which the web vendors): the same command and event
// names in the same order, and every command under exactly one capability row.
const TS = readFileSync(join(HERE, 'trackerProtocol.ts'), 'utf8')
const tsList = (name) => {
  const body = TS.match(new RegExp(`export const ${name} = \\[([^\\]]*)\\] as const`))
  if (!body) return errors.push(`trackerProtocol.ts: no ${name} list`), []
  return [...body[1].matchAll(/'([^']+)'/g)].map((m) => m[1])
}
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i])
if (!same(tsList('TRACKER_COMMAND_TYPES'), COMMAND_TYPES)) errors.push('trackerProtocol.ts: TRACKER_COMMAND_TYPES differs from this table')
if (!same(tsList('TRACKER_EVENT_TYPES'), EVENT_TYPES)) errors.push('trackerProtocol.ts: TRACKER_EVENT_TYPES differs from this table')
const rows = TS.match(/export const TRACKER_FEATURE_ROWS = \{([\s\S]*?)\} as const/)
const inRows = rows ? [...rows[1].matchAll(/'(tracker\.[^']+)'(?!:)/g)].map((m) => m[1]) : []
if (!rows) errors.push('trackerProtocol.ts: no TRACKER_FEATURE_ROWS')
for (const type of COMMAND_TYPES) {
  const count = inRows.filter((t) => t === type).length
  if (count !== 1) errors.push(`trackerProtocol.ts: "${type}" is under ${count} capability rows, not one`)
}

const files = readdirSync(FIXTURES).filter((f) => f.endsWith('.json')).sort()
const seen = new Set(files.map(checkFixture))
for (const type of [...COMMAND_TYPES, ...EVENT_TYPES]) {
  if (!seen.has(type)) errors.push(`fixtures/: no fixture for "${type}"`)
}

if (errors.length) {
  console.error(`FAIL ${errors.length} problem(s):`)
  for (const e of errors) console.error(`  - ${e}`)
  process.exit(1)
}
console.log(`OK ${files.length} tracker fixtures, ${COMMAND_TYPES.length} commands, ${EVENT_TYPES.length} events`)
