// What the two relay transports share (RLY-4-5).
//
// `LocalRelayTransport` was written first and against one concrete class, `RelayClient`. When the
// server-relayed transport arrived it needed the same command builders, the same refusal handling
// and the same event→UI mapping — roughly 1800 lines of it — so the question was what to duplicate.
// The answer turned out to be **nothing**: the transport reaches its client through a handful of
// members — nine at RLY-4-5, ten since RLY-5-1 added `commandStatus` — and every one of them has a
// relayed equivalent. That set is [`RelayChannel`] below, and naming it is what let
// `RemoteRelayTransport` be a subclass with four overrides instead of a second copy of the engine.
//
// So this file holds the pieces that would otherwise have been copied, and only those:
//
//   - [`RelayChannel`] — the client surface a transport depends on;
//   - [`bindingOf`] — README §2.2's four signed values that the envelope does not carry;
//   - [`buildInnerCommand`] — README §3.0's common fields;
//   - the two error types, which callers `instanceof` against and which therefore must be **one**
//     class each no matter which transport threw (`utils/agentErrorMessage.ts` is the reason);
//   - the feature tables both capability answers are checked against;
//   - RLY-5-1's two halves of a path switch — [`pathScope`], the per-conversation state that outlives
//     one transport instance, and [`sendWithAckRecovery`], the one rule for a receipt that never
//     came. Both are here for the same reason as everything above: they must be *one* rule, and
//     neither transport is their owner.
//
// They live under `agent/relay/` rather than beside the transports because `agent/relay/draft.ts`
// already imports one of them and the protocol types they are built from are here.

import type {
  CapabilitiesBody,
  ConversationRead,
  ConversationSummary,
  EventPage,
  HistoryPage,
} from './client'
import { RelayError, RelayNoAnswerError } from './client'
import type { EventCursor } from './poll'
import type { CommandBindingFrame, HistoryCursor, InnerCommand, InnerEvent } from './protocol'
import type { TrackerV1CommandType } from './tracker/protocol'
import { TRACKER_FEATURE_ROWS, type TrackerCommandType } from './trackerProtocol'
import type { AgentFeature, AgentFeatureSupport } from '@/agent/transport/AgentTransport'

/**
 * Everything a relay transport asks of its client, and nothing more.
 *
 * Both `RelayClient` (loopback, RLY-2-9) and `RemoteRelayClient` (server relay, RLY-4-5) satisfy it
 * structurally — neither declares `implements`, because the interface is a description of what the
 * transport already used rather than a contract either client was designed against.
 *
 * The three read members are where the two differ most. Over the loopback they are sealed `GET`
 * routes (README §8); over the relay there is no read route at all, so the remote client answers
 * `capabilities` from a `capabilities.get` command and rebuilds the other two from the event log.
 * That difference is entirely inside the client, which is the point.
 */
export interface RelayChannel {
  /** The deployment every id below is unique under (README §1, D8). */
  readonly deploymentId: string
  /** The relay app this channel talks to. */
  readonly deviceId: string
  /** True once the target has refused a re-opened session; the store shows `다시 인증 필요`. */
  readonly needsReauth: boolean
  /** `<prefix>` + 22 base64url characters — the id format of README §1. */
  newId(prefix: string): string
  sendCommand(inner: InnerCommand, binding: CommandBindingFrame): Promise<InnerEvent>
  sendAttachment(inner: InnerCommand, binding: CommandBindingFrame): Promise<InnerEvent>
  respondPermission(
    inner: InnerCommand & { permissionId: string },
    binding: CommandBindingFrame,
  ): Promise<InnerEvent>
  /**
   * What happened to one `commandId`, or `null` when the target has no record of it (RLY-5-1).
   *
   * The tenth member, and the one that exists purely so the two roads answer the same question. Over
   * the relay it is `GET …/commands/:commandId?deviceId=` (RLY-4-2); over the loopback it is
   * `GET /v1/commands/:commandId`, added for this. Both read the app's `(deployment, commandId)` row
   * and neither reserves anything — asking must never create the row a real delivery would then be
   * refused by.
   *
   * `null` means "never arrived", which is the only answer that may be resent into. A command that is
   * still running answers `null` as well, deliberately: there is no outcome yet, and a resend of a
   * running command is answered `command.accepted { duplicate: true }` rather than run again.
   */
  commandStatus(conversationId: string, commandId: string): Promise<InnerEvent | null>
  capabilities(): Promise<CapabilitiesBody>
  listConversations(): Promise<ConversationSummary[]>
  readConversation(conversationId: string): Promise<ConversationRead>
  getEvents(conversationId: string, afterSeq: number): Promise<EventPage>
  /**
   * Older turns, one page before `before` (IST-26). Loopback only: over the relay the server holds
   * the shared stream, not the app's whole transcript, so the dialog stops at what the snapshot had.
   */
  readHistory?(conversationId: string, before: HistoryCursor): Promise<HistoryPage>
}

// ---------------------------------------------------------------------------
// What survives a path switch (RLY-5-1)
// ---------------------------------------------------------------------------

/**
 * Per-conversation state that outlives the transport instance holding it.
 *
 * Design §2: "전송 경로가 바뀌어도 프로세스와 대화는 그대로 유지한다." Switching between
 * `이 컴퓨터 · 직접 연결` and `서버 경유` builds a second transport — different client, different keys,
 * different poll loop — and everything the first one had learned used to be a field on the instance
 * that was just disposed. So the conversation list came back empty, the revision and generation of
 * §3.3 reset to zero, an open permission box lost the hash it has to echo, and the new poller
 * restarted from `seq: -1` and replayed the whole transcript.
 *
 * The fix is not to keep the old transport alive — its client holds keys for a road that is no longer
 * being used — but to move the four things that are about the **conversation** rather than about the
 * connection out of the instance and key them by where they belong.
 *
 * ## Why `(deploymentId, deviceId)` is the key
 *
 * A conversation lives on one computer, and its id is only meaningful there. `relay-local` and
 * `relay-remote` for the *same* `deviceId` are two roads to one machine and share everything;
 * `relay-remote` for another device is another machine, whose `conv_…` ids are somebody else's. That
 * is design §2's "다른 기기로 자동 전환하지 않는다" expressed as a map key: carrying state to a
 * different device is not prevented by a rule here, it is impossible to express.
 *
 * D8's deployment scoping is the other half of the key, for the reason it always is: two servers hand
 * out ids independently.
 *
 * Module-level rather than a store, because both transports and the target store need it and none of
 * them is the owner. Generic because the shapes belong to `LocalRelayTransport`, which is the only
 * writer — this file holds the lifetime, not the meaning.
 */
export interface PathScope<Conversation, Permission, Subscription> {
  /** `<deployment>\0<device>`. Exposed so a caller can tell two scopes apart. */
  readonly key: string
  /** `conversationId` → the revision, generation and turn of README §3.3. */
  readonly conversations: Map<string, Conversation>
  /** `requestId` → an unanswered permission prompt, with the values its answer must echo. */
  readonly permissions: Map<string, Permission>
  /** `conversationId` → where the poll loop had read to. The one number a switch must not lose. */
  readonly cursors: Map<string, EventCursor>
  /** `channel` → the store handlers listening. The new transport inherits them. */
  readonly subscriptions: Map<string, Set<Subscription>>
}

const PATH_SCOPES = new Map<string, PathScope<unknown, unknown, unknown>>()

/**
 * The scope for one `(deployment, device)`, created on first use and never evicted.
 *
 * Not evicted because there is nothing to evict it on: a browser pairs with one or two machines, the
 * maps hold a conversation's numbers rather than its transcript, and the alternative — dropping the
 * scope when the last transport for it goes away — is exactly the bug this exists to fix.
 */
export function pathScope<Conversation, Permission, Subscription>(
  deploymentId: string,
  deviceId: string,
): PathScope<Conversation, Permission, Subscription> {
  const key = `${deploymentId}\u0000${deviceId}`
  let scope = PATH_SCOPES.get(key)
  if (!scope) {
    scope = {
      key,
      conversations: new Map(),
      permissions: new Map(),
      cursors: new Map(),
      subscriptions: new Map(),
    }
    PATH_SCOPES.set(key, scope)
  }
  return scope as PathScope<Conversation, Permission, Subscription>
}

/** Forgets every scope. For tests, which would otherwise inherit the previous one's conversations. */
export function clearPathScopes(): void {
  PATH_SCOPES.clear()
}

/**
 * The further along of two cursors, or `b` when there is no `a`.
 *
 * Used where a switch and a snapshot read disagree: the stored cursor is where the *previous* path
 * had read to, and a snapshot taken afterwards is at least as far. Taking the lesser would replay
 * events the transcript already holds, which reads as the agent answering twice.
 *
 * A higher `generation` always wins regardless of `seq` — README §4.3: the counter restarts at 0 when
 * the conversation's process is relaunched, so comparing `seq` across generations compares nothing.
 */
export function laterCursor(a: EventCursor | undefined, b: EventCursor): EventCursor {
  if (!a) return b
  if (a.generation !== b.generation) return a.generation > b.generation ? a : b
  return a.seq >= b.seq ? a : b
}

// ---------------------------------------------------------------------------
// A lost receipt (RLY-5-1)
// ---------------------------------------------------------------------------

/**
 * One command send, with the rule design §2 states for a receipt that never arrived:
 * **"수신 확인이 사라졌으면 명령 상태를 먼저 조회하고, 재전송하더라도 같은 명령 ID를 사용한다."**
 *
 * The two halves are separate facts and only one of them is about correctness:
 *
 *  - *Resending under the same `commandId`* is what keeps execution exactly-once, and the app is what
 *    enforces it — §3.4 de-duplicates on `(deploymentId, commandId)`, so a resend is answered from
 *    the record. Minting a fresh id for a retry is the one thing that breaks that, which is why no
 *    caller here is given the option: this takes a `send` that reseals the command it was already
 *    given rather than one that builds a new one.
 *  - *Asking first* is what keeps the answer honest. A resend cannot distinguish the three states the
 *    app is actually in, and two of them must not be retried into: a command still running answers
 *    `command.accepted { duplicate: true }`, which is not an outcome, and a command accepted by a run
 *    of the app that has since died answers `unverified_after_restart` — design §8's 중단·확인 불가,
 *    which is a decision for a human. Asking turns both into something the screen can say.
 *
 * Exactly one resend. A second failure is the connection, not the receipt, and a loop here would hide
 * a target that is simply gone behind a spinner.
 *
 * `status` returning `null` means "no record of it" — the command never arrived — and that is the only
 * case that resends. A `status` call that itself fails is treated the same way as `null`: the resend
 * is safe by construction, so a failed question is not a reason to strand the command.
 */
export async function sendWithAckRecovery(
  channel: Pick<RelayChannel, 'commandStatus'>,
  inner: InnerCommand,
  /** Seals and posts the command. Called at most twice, with the same `commandId` both times. */
  post: () => Promise<InnerEvent>,
): Promise<InnerEvent> {
  try {
    return await post()
  } catch (error) {
    if (!isAckLoss(error)) throw error
    const recorded = await channel
      .commandStatus(inner.conversationId, inner.commandId)
      .catch(() => null)
    if (recorded) return recorded
    // The same `commandId`, a fresh `seq` and a fresh envelope — §3.4 and §7.3. `post` reseals the
    // command it was already given; there is no path here that builds a new one.
    return post()
  }
}

/**
 * Whether a failure leaves it unknown whether the command arrived.
 *
 * `DISCONNECTED` and nothing else: every other code is an answer. `REFUSED` and `PROTOCOL` are the
 * app having replied, and `NEEDS_REAUTH` / `BLOCKED_ORIGIN` are states no resend can improve.
 *
 * `RelayNoAnswerError` is the one `DISCONNECTED` that is *not* a lost receipt — the relayed enqueue
 * returned 200 and only the outcome is missing, so the envelope is on the server and resending would
 * buy a second timeout and nothing else.
 */
function isAckLoss(error: unknown): boolean {
  return (
    error instanceof RelayError &&
    error.code === 'DISCONNECTED' &&
    !(error instanceof RelayNoAnswerError)
  )
}

/**
 * The row of the app's feature table each `AgentFeature` is read from (IST-122 W1) — the one place
 * the web's own keys meet protocol v2's.
 *
 * The base rows are v2's (`protocol/fixtures/capabilities/capabilities.json`); v1's `projects` is v2's
 * `workspaces`. The issue tracker's own features are `tracker.*` rows the app adds as each stage of
 * plan IST-122 §5.3 lands. An app without the row answers nothing for it, which reads `unsupported`,
 * so the screens hide the feature and the transport never sends its commands.
 */
export const FEATURE_ROWS: Readonly<Record<AgentFeature, string>> = {
  session: 'session',
  sessionDelete: 'sessionDelete',
  runners: 'runners',
  runnerSecrets: 'runnerSecrets',
  runnerDiscovery: 'runnerDiscovery',
  runnerAsk: 'runnerAsk',
  projects: 'workspaces',
  settings: 'settings',
  folderPick: 'folderPick',
  git: 'tracker.git',
  gitGraph: 'tracker.gitGraph',
  jobs: 'tracker.jobs',
  attachments: 'attachments',
  filePick: 'filePick',
  templates: 'tracker.templates',
  quickChat: 'tracker.quickChat',
  triggers: 'tracker.triggers',
  widget: 'tracker.widget',
}

/**
 * The app feature's label (`AppFeature.label`, `app/src-tauri/src/tracker/mod.rs`): the prefix of its
 * commands, events and rows. The relay client asks the events route for that feature's events with
 * it (`RelayClientOptions.featurePrefix`, base README §4.4).
 */
export const TRACKER_FEATURE_PREFIX = 'tracker'

/**
 * The `tracker.*` rows with no `AgentFeature` of their own: the transport checks them by name before
 * sending the v1 commands they gate (`relay/tracker/protocol.ts`).
 */
export const TRACKER_ROWS = {
  drafts: 'tracker.drafts',
  share: 'tracker.share',
  remoteAttachments: 'tracker.remoteAttachments',
  pairing: 'tracker.pairing',
  relay: 'tracker.relay',
} as const

/**
 * Whether the transport may send each `tracker.*` group's commands at all (IST-122 W1) — one switch
 * per group.
 *
 * The row alone is not enough: an app that has a `tracker.*` row speaks the new `tracker.*` command
 * names, while this transport still builds v1's for a group not yet moved (`job.dispatch`…), and a
 * name the app does not know is `403 frame-inner-schema` — read here as the connection failing. So a
 * group stays off, whatever the app's table says, until the stage that wires it (plan §6: T3·L·J·D·R)
 * renames its commands to `tracker.*` (`TRACKER_FEATURE_ROWS`), and turns its switch on in the same
 * change. A group that is on is still sent only what the app's `commands` list names (`rowSupport`,
 * `LocalRelayTransport.requireCommand`). On since IST-122 L: git, the commit graph and templates; since
 * IST-122 D: drafts and the site widget; since IST-122 J: jobs, personal triggers and the quick chat;
 * since IST-122 R: pairing, the relayed road, sharing and remote attachments.
 */
export const TRACKER_GROUP_ENABLED: Readonly<Record<string, boolean>> = {
  [FEATURE_ROWS.git]: true,
  [FEATURE_ROWS.gitGraph]: true,
  [FEATURE_ROWS.jobs]: true,
  [FEATURE_ROWS.templates]: true,
  [FEATURE_ROWS.quickChat]: true,
  [FEATURE_ROWS.triggers]: true,
  [FEATURE_ROWS.widget]: true,
  [TRACKER_ROWS.drafts]: true,
  [TRACKER_ROWS.share]: true,
  [TRACKER_ROWS.remoteAttachments]: true,
  [TRACKER_ROWS.pairing]: true,
  [TRACKER_ROWS.relay]: true,
}

/**
 * One row of the app's feature table as a support level. A `tracker.*` row whose group is not
 * switched on (`TRACKER_GROUP_ENABLED`) is `unsupported` whatever the app answered, and so is a row
 * of `TRACKER_FEATURE_ROWS` none of whose commands is in the app's `commands` list (an app that
 * predates the list answers none) — unless the row stands for no protocol command at all
 * (`tracker.widget`, Tauri commands only), which the row alone answers for. Anything that is not one of the three values — absent included —
 * is `unsupported` too.
 *
 * One command of the row is enough here, so a later page does not hide a whole group from an app
 * that lacks only its newest command; each send still checks its own name
 * (`LocalRelayTransport.requireCommand`).
 */
export function rowSupport(
  rows: Readonly<Record<string, unknown>> | null | undefined,
  row: string,
  commands?: ReadonlySet<string> | null,
): AgentFeatureSupport {
  if (row.startsWith('tracker.') && TRACKER_GROUP_ENABLED[row] !== true) return 'unsupported'
  const named = Object.prototype.hasOwnProperty.call(TRACKER_FEATURE_ROWS, row)
    ? (TRACKER_FEATURE_ROWS as Readonly<Record<string, readonly string[]>>)[row]!
    : null
  if (named && named.length > 0 && !named.some((type) => commands?.has(type))) return 'unsupported'
  const value = rows?.[row]
  return typeof value === 'string' && (SUPPORT_VALUES as readonly string[]).includes(value)
    ? (value as AgentFeatureSupport)
    : 'unsupported'
}

/** Every `AgentFeature`, so a capabilities answer can be checked key by key. */
export const ALL_FEATURES = Object.keys(FEATURE_ROWS) as readonly AgentFeature[]

export const SUPPORT_VALUES: readonly AgentFeatureSupport[] = ['direct', 'native', 'unsupported']

/**
 * A method this target cannot perform, and why. The `message` is an i18n key rather than a
 * sentence: the thrower knows the reason, the screen knows the language.
 */
export class AgentFeatureUnsupportedError extends Error {
  readonly code = 'AGENT_FEATURE_UNSUPPORTED'

  constructor(
    readonly feature: AgentFeature,
    readonly support: Extract<AgentFeatureSupport, 'native' | 'unsupported'>,
  ) {
    super(support === 'native' ? 'agent.target.needsTargetComputer' : 'agent.target.unsupported')
    this.name = 'AgentFeatureUnsupportedError'
  }
}

// Both helpers are called from `async` methods, so what a caller sees is a rejected promise
// rather than a synchronous throw out of something typed `Promise<T>`.
export function unsupported(feature: AgentFeature): never {
  throw new AgentFeatureUnsupportedError(feature, 'unsupported')
}

export function nativeOnly(feature: AgentFeature): never {
  throw new AgentFeatureUnsupportedError(feature, 'native')
}

/**
 * A `command.rejected` answered to a command this browser sent (RLY-2-10).
 *
 * It stays a `RelayError('REFUSED')` — one command failed, the connection did not — but it carries
 * the app's own `code` as well, because that code is the only thing that says *what to do next*:
 * `revision_conflict` means another tab moved first, `lease_inactive` means the permission lease
 * expired, `not_routed_yet` means try again. Folding all eight into one sentence is how a user
 * ends up re-pressing a button that will never work.
 */
export class RelayCommandRejectedError extends RelayError {
  constructor(
    readonly rejectionCode: string,
    readonly detail: string,
    readonly retryable: boolean,
  ) {
    super('REFUSED', `${rejectionCode}: ${detail}`)
    this.name = 'RelayCommandRejectedError'
  }
}

/**
 * A command needs an id this tab was never told and the app's snapshot does not hold either
 * (IST-122 W1): `conversation.interrupt` with no running turn, `conversation.resume` with no runner.
 *
 * Refused here rather than sent empty, because v2's ids are at least one character
 * (`base/runtime/ids.rs`) and an empty one fails the whole frame (`403 frame-inner-schema`), which
 * this transport reads as the connection failing. The `message` is an i18n key, as on
 * `AgentFeatureUnsupportedError`.
 */
export class RelayMissingIdError extends Error {
  readonly code = 'RELAY_MISSING_ID'

  constructor(
    readonly field: 'turnId' | 'runnerId',
    readonly conversationId: string,
  ) {
    super(field === 'turnId' ? 'agent.relay.error.NO_RUNNING_TURN' : 'agent.relay.error.NO_RUNNER')
    this.name = 'RelayMissingIdError'
  }
}

/** The four values the command signature covers that the envelope does not (README §2.2). */
export function bindingOf(inner: InnerCommand, targetDeviceId: string): CommandBindingFrame {
  return {
    commandId: inner.commandId,
    clientRequestId: inner.clientRequestId,
    targetDeviceId,
    generation: inner.generation,
  }
}

/**
 * One inner command with README §3.0's common fields filled in.
 *
 * `undefined` values are dropped rather than serialised: the receiver's schema check rejects a field
 * it does not know, and `JSON.stringify` would keep an explicit `undefined` out of the JSON but not
 * out of an `Object.keys` comparison. Dropping them here means one shape reaches both transports.
 */
export function buildInnerCommand(
  newId: (prefix: string) => string,
  conversationId: string,
  // A `tracker.*` command is built the same way, and so is a v1 one still sent only behind its row
  // (IST-122 W1).
  type: InnerCommand['type'] | TrackerCommandType | TrackerV1CommandType,
  generation: number,
  expectedRevision: number | null,
  fields: Record<string, unknown>,
  issuedAtMs: number = Date.now(),
): InnerCommand {
  const clean: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) clean[key] = value
  }
  return {
    type,
    commandId: newId('cmd_'),
    clientRequestId: newId('req_'),
    conversationId,
    generation,
    issuedAtMs,
    expectedRevision,
    ...clean,
  } as InnerCommand
}

/**
 * What a share toggle tells the screen (RLY-4-3b's `command.completed.result`).
 *
 * `serverDeleteRequested` is a separate fact from `enabled: false`. The app can always stop sharing
 * locally — that half is its own — but deleting the server copy needs a login token for that
 * deployment, and it may not have one. When it does not, sharing really is off and the user must
 * simply not be told that a deletion was requested, because none was.
 */
export interface ShareResult {
  enabled: boolean
  /** False when the app had no credential for that server; then `backupRetentionDays` is null. */
  serverDeleteRequested: boolean
  /** How long a backup may still hold the ciphertext. `null` when nothing was deleted. */
  backupRetentionDays: number | null
  /** On enable, how many backlog records went to the outbox. `0` when already shared. */
  queued: number
}
