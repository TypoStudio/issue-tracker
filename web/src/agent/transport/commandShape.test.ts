// Every base command this web builds fits the app's schema (IST-122 W1).
//
// The app decodes each inner command with `deny_unknown_fields` (`base/runtime/protocol.rs`), so a
// field it does not know is not ignored — the frame is refused with `403 frame-inner-schema`, which
// this transport reads as the connection failing. v1 → v2 renamed and dropped fields
// (`conversation.start`'s `kind`/`orgId`/`issueCode`, `conversation.prompt`'s `browserTabId`,
// `workspace.register-root`'s `projectPrefix`/`orgId`), and nothing at compile time catches a stale
// one because `send` takes a field bag. So this drives every transport method that sends a base
// command over the double and holds each command's keys — and the keys of its nested objects —
// against the Rust-generated fixtures under `protocol/fixtures/`.
//
// Keys are half of it: the app also decodes every id into a type that checks itself
// (`base/runtime/ids.rs`) and bounds `title`/`context` (`base/runtime/protocol.rs`), and a value
// outside those rules is the same `403`. So the values are held to the same grammar here.

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { beforeEach, describe, expect, it } from 'vitest'

import { RelayClient } from '@/agent/relay/client'
import { DeviceDouble } from '@/agent/relay/deviceDouble'
import { clearPathScopes } from '@/agent/relay/transportShared'
import { LocalRelayTransport } from './LocalRelayTransport'

const FIXTURES = fileURLToPath(new URL('../../../../protocol/fixtures', import.meta.url))

type Inner = Record<string, unknown>

/** Every fixture whose `inner` is a command, by type — the top folder and `variants/`. */
function commandFixtures(): Map<string, Inner[]> {
  const byType = new Map<string, Inner[]>()
  for (const dir of [FIXTURES, join(FIXTURES, 'variants')]) {
    for (const name of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
      const parsed = JSON.parse(readFileSync(join(dir, name), 'utf8')) as { inner?: Inner }
      const type = parsed.inner?.['type']
      if (typeof type !== 'string' || parsed.inner?.['commandId'] === undefined) continue
      // Events carry a `commandId` too; a command is what has `clientRequestId` and `issuedAtMs`.
      if (parsed.inner['issuedAtMs'] === undefined) continue
      byType.set(type, [...(byType.get(type) ?? []), parsed.inner])
    }
  }
  return byType
}

/**
 * Optional fields the contract documents (`relay/protocol.ts`, the vendored v2 types) that no fixture
 * happens to carry. Listed rather than inferred, so a field only the web believes in still fails.
 */
const DOCUMENTED_OPTIONAL: Record<string, string[]> = {
  'workspace.set-defaults': ['defaultEffort'],
  'permission.respond': ['answers'],
  'settings.pick-default-cwd': ['clear'],
  // `RelayRunnerSpec`: what a page may say about a runner beyond the two fixtures' fields.
  'runners.add.runner': ['binary', 'apiKey', 'defaultEffort', 'defaultMode', 'models', 'baseUrl'],
  'runners.update.runner': ['binary', 'apiKey', 'defaultEffort', 'defaultMode', 'execCommand', 'env'],
}

function keysOf(objects: Inner[]): Set<string> {
  return new Set(objects.flatMap((o) => Object.keys(o)))
}

/** The keys of `inner` (and of each nested object) that no fixture of its type has. */
function unknownKeys(inner: Inner, fixtures: Inner[]): string[] {
  const type = inner['type'] as string
  const allowed = keysOf(fixtures)
  for (const extra of DOCUMENTED_OPTIONAL[type] ?? []) allowed.add(extra)
  const unknown = Object.keys(inner).filter((key) => !allowed.has(key))
  for (const [key, value] of Object.entries(inner)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue
    const nested = fixtures.map((f) => f[key]).filter((v): v is Inner => !!v && typeof v === 'object')
    if (!nested.length) continue
    // A map with keys of the user's choosing (`env`, `meta`) is a value, not a schema.
    if (key === 'meta' || key === 'env') continue
    const nestedAllowed = keysOf(nested)
    for (const extra of DOCUMENTED_OPTIONAL[`${type}.${key}`] ?? []) nestedAllowed.add(extra)
    for (const sub of Object.keys(value as Inner)) {
      if (!nestedAllowed.has(sub)) unknown.push(`${key}.${sub}`)
    }
  }
  return unknown
}

/** `prefix` + 1–64 of `[A-Za-z0-9_-]` (`ids.rs` `prefixed`). */
const prefixed = (prefix: string) => (value: unknown) =>
  typeof value === 'string' &&
  value.startsWith(prefix) &&
  /^[A-Za-z0-9_-]{1,64}$/.test(value.slice(prefix.length))
/** `runnerId`/`turnId`: no prefix, 1–128 of `[A-Za-z0-9_-]`. */
const bare = (value: unknown) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value)
const plain = (value: string) => !/\p{Cc}/u.test(value)
/** `bounded_title`: at most 512 characters (code points, as Rust's `chars()`), no control character. */
const title = (value: unknown) => typeof value === 'string' && plain(value) && Array.from(value).length <= 512

/** Each id field's grammar, by its wire name (`ids.rs`). */
const ID_RULES: Record<string, (value: unknown) => boolean> = {
  commandId: prefixed('cmd_'),
  clientRequestId: prefixed('req_'),
  conversationId: (value) => value === '-' || prefixed('conv_')(value),
  permissionId: prefixed('perm_'),
  attachmentId: prefixed('att_'),
  workspaceId: prefixed('wks_'),
  runnerId: bare,
  turnId: bare,
  // `WorkspaceKey`.
  key: (value) => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(value),
}

/** The values of `inner` the app's decoder would refuse — `[]` when it would take all of them. */
function badValues(inner: Inner): string[] {
  const type = inner['type'] as string
  const bad: string[] = []
  for (const [field, rule] of Object.entries(ID_RULES)) {
    if (field in inner && !rule(inner[field])) bad.push(`${field}=${JSON.stringify(inner[field])}`)
  }
  const attachmentIds = inner['attachmentIds']
  if (attachmentIds !== undefined) {
    if (!Array.isArray(attachmentIds) || !attachmentIds.every(prefixed('att_'))) bad.push('attachmentIds')
  }
  // `ModelName`, which `runners.ask` parses its `model` into.
  if (type === 'runners.ask' && 'model' in inner) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$/.test(String(inner['model']))) bad.push('model')
  }
  if ('title' in inner && !title(inner['title'])) bad.push(`title=${JSON.stringify(inner['title'])}`)
  const context = inner['context'] as Inner | undefined
  if (context !== undefined) {
    const kind = context['kind']
    const id = context['id']
    if (typeof kind !== 'string' || !/^[A-Za-z0-9_.:-]{1,64}$/.test(kind)) bad.push('context.kind')
    if (typeof id !== 'string' || !plain(id) || !(Array.from(id).length >= 1 && Array.from(id).length <= 256)) {
      bad.push('context.id')
    }
    if ('title' in context && !title(context['title'])) bad.push('context.title')
    if ('meta' in context) {
      const meta = context['meta']
      const size = new TextEncoder().encode(JSON.stringify(meta)).length
      if (!meta || typeof meta !== 'object' || Array.isArray(meta) || size > 8 * 1024) bad.push('context.meta')
    }
  }
  return bad
}

const WORKSPACE_ID = 'wks_Dv9-WBNZPiULBKiZyhDXkQ'

/** What the app answers each command with, enough for the transport to carry on. */
function resultFor(inner: Inner): unknown {
  switch (inner['type']) {
    case 'workspace.list':
      return { workspaces: [{ workspaceId: WORKSPACE_ID, key: 'org_1/DEV', hasRoot: true }] }
    case 'workspace.register-root':
    case 'workspace.set-defaults':
      return { workspaceId: WORKSPACE_ID, key: 'org_1/DEV', hasRoot: true, root: '/Users/me/dev' }
    case 'runners.add':
    case 'runners.update':
      return { runnerId: 'rnr_1', kind: 'cli', type: 'claude', name: 'Claude' }
    case 'settings.get':
    case 'settings.put':
    case 'settings.pick-default-cwd':
      return { session: { idleTimeoutMin: 30, connectMcp: true } }
    case 'attachment.pick':
    case 'attachment.list':
      return { attachments: [] }
    default:
      return {}
  }
}

describe('the base commands this web sends', () => {
  beforeEach(() => {
    clearPathScopes()
  })

  it('carry no key the app’s schema does not have', async () => {
    const fixtures = commandFixtures()
    const snapshot = JSON.parse(readFileSync(join(FIXTURES, 'conversation.snapshot.json'), 'utf8'))
      .inner as Inner

    const device = await DeviceDouble.create()
    const sent: Inner[] = []
    device.stub('POST /v1/conversations/', async (request) => {
      const inner = (await device.openCommand(request.body as never)) as unknown as Inner
      sent.push(inner)
      return {
        body: await device.sealEvent(inner['conversationId'] as string, {
          type: 'command.completed',
          conversationId: inner['conversationId'],
          generation: inner['generation'],
          seq: 0,
          emittedAtMs: 1789000130400,
          commandId: inner['commandId'],
          clientRequestId: inner['clientRequestId'],
          outcome: 'ok',
          revision: 7,
          result: resultFor(inner),
        }),
      }
    })
    device.stub('GET /v1/conversations/', async (request) => {
      const conversationId = request.path.split('/')[3]!
      if (request.path.endsWith('/events')) {
        return { body: await device.sealEventPage(conversationId, [], -1, 1) }
      }
      return {
        body: await device.sealSnapshot(conversationId, { ...snapshot, conversationId }, 118),
      }
    })
    const transport = new LocalRelayTransport(new RelayClient(device.pairing, device.clientDeps()))

    // Runners and settings.
    await transport.metrics()
    await transport.probeRunners()
    await transport.listRunners()
    await transport.listSessionRunners()
    const cli = {
      kind: 'cli',
      id: 'rnr_1',
      type: 'claude',
      name: 'Claude',
      binary: 'claude',
      argsTemplate: [],
      stdinMode: 'stdin',
      models: ['opus'],
      cwdRequired: true,
      env: { FOO: 'bar' },
      defaultEffort: 'high',
      defaultMode: 'plan',
    }
    await transport.addRunner(cli as never)
    await transport.updateRunner('rnr_1', cli as never)
    await transport.updateRunner('rnr_1', {
      kind: 'http',
      id: 'rnr_2',
      type: 'ollama',
      name: 'Ollama',
      baseUrl: 'http://localhost:11434/v1',
      models: ['qwen3'],
      apiKey: 'sk-test',
    } as never)
    await transport.removeRunner('rnr_1')
    await transport.testRunner('rnr_1')
    await transport.listRunnerModels('rnr_1')
    await transport.askRunner({ runnerId: 'rnr_1', model: 'opus', prompt: '?', effort: 'low' })
    await transport.getSessionSettings()
    await transport.setSessionSettings({ idleTimeoutMin: 30, connectMcp: true, defaultRunnerId: 'rnr_1' })
    await transport.pickDefaultCwd()
    await transport.pickDefaultCwd({ clear: true })

    // Project folders and the quick chat's folder.
    await transport.listProjectMappings()
    await transport.registerProjectRoot({ prefix: 'DEV', orgId: 'org_1' })
    await transport.setProjectMapping({ prefix: 'DEV', orgId: 'org_1', defaultEffort: 'high' })
    await transport.pickWorkFolder('org_1')
    await transport.listCliSessions('DEV-1', 5)
    await transport.removeProjectMapping('DEV', 'org_1')

    // A conversation, from start to removal.
    const session = await transport.startSession({
      issueCode: 'DEV-1284',
      issueTitle: '로그인 만료 처리',
      runnerId: 'rnr_1',
      model: 'opus',
      cwd: WORKSPACE_ID,
      permissionMode: 'plan',
    })
    await transport.startSession({ issueCode: '', runnerId: 'rnr_1', title: '질문' })
    // What the palette and the issue screens really hand over: a multi-line question, a title cut
    // mid-emoji by a UTF-16 slice elsewhere, an issue with its organisation and project.
    await transport.startSession({
      issueCode: 'AGENT',
      runnerId: 'rnr_1',
      title: '첫 줄\n둘째 줄\t\u0000끝',
    })
    await transport.startSession({
      issueCode: 'DEV-1',
      issueTitle: 'x'.repeat(511) + '😀😀',
      runnerId: 'rnr_1',
      orgId: 'org_1',
      projectId: 'prj_1',
    })
    await transport.sendPrompt(session.id, 'go', ['att_x'])
    await transport.setSessionModel(session.id, 'sonnet')
    await transport.setSessionMode(session.id, 'default')
    await transport.setSessionEffort(session.id, 'high')
    const [pending] = await transport.listPendingPermissions(session.id)
    await transport.respondPermission({
      sessionId: session.id,
      requestId: pending!.requestId,
      optionId: 'allow-once',
    } as never)
    await transport.interruptSession(session.id)
    await transport.resumeSession(session.id)
    await transport.stopSession(session.id)

    // Attachments, with and without a conversation.
    await transport.pickFiles(undefined, session.id)
    await transport.stageDroppedFile('a.txt', btoa('hello'), { conversationId: session.id })
    await transport.readAttachmentPreview('att_x')
    await transport.listAttachments(session.id)
    await transport.removeAttachment('att_x')
    await transport.removeSession(session.id)
    await transport.dispose()

    const types = new Set(sent.map((inner) => inner['type'] as string))
    // The drive above reaches every base command but the bare reads with no fields.
    for (const expected of [
      'conversation.start',
      'conversation.prompt',
      'workspace.register-root',
      'workspace.set-defaults',
      'permission.respond',
      'runners.update',
      'settings.put',
      'attachment.put',
    ]) {
      expect(types).toContain(expected)
    }
    for (const inner of sent) {
      const type = inner['type'] as string
      const matching = fixtures.get(type)
      expect(matching, `no fixture for ${type}`).toBeDefined()
      expect(unknownKeys(inner, matching!), type).toEqual([])
      expect(badValues(inner), type).toEqual([])
    }
    // The interrupt named a real turn, read off the running snapshot rather than left empty.
    expect(sent.find((inner) => inner['type'] === 'conversation.interrupt')?.['turnId']).toBe(
      'turn_qfZyml9VRL9QpLdoQ0P5cQ',
    )
    // And none of v1's fields survived under a v2 name.
    const start = sent.find((inner) => inner['type'] === 'conversation.start')!
    expect(start['context']).toEqual({ kind: 'issue', id: 'DEV-1284', title: '로그인 만료 처리' })
    const bare = sent.filter((inner) => inner['type'] === 'conversation.start')[1]!
    expect(bare).not.toHaveProperty('context')
    expect(bare).not.toHaveProperty('workspaceId')
  })
})
