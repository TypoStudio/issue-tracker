// AgentTransport over the server relay — the relay app on *another* computer (RLY-4-5).
//
// **Why this is a subclass and not a second transport.** `LocalRelayTransport` is misnamed by
// history: it is the relay *command engine*, and every one of its ~60 methods reaches its target
// through the nine members of `RelayChannel` (`agent/relay/transportShared.ts`). Sealing, the
// revision and generation bookkeeping of README §3.3, the refusal handling of `absorb`, the
// event→UI mapping of `apply`, the pollers, the subscription channels — none of it knows or cares
// whether the bytes went to a loopback port or through the tracker. Copying 1800 lines of that to
// change three reads would have meant two engines drifting apart, which is exactly what RLY-3-10
// caught `deviceDouble.ts` doing against the app's own feature table (defect D-2).
//
// So what is left here is only what genuinely differs, and it is four things:
//
//   1. **Capabilities come from a command, not a route.** The device record carries no feature
//      table on purpose (RLY-4-3's answer: a copy on a server row goes stale the moment the app
//      updates). Until the answer arrives every feature reads `unsupported` and the target store
//      shows `연결 중` — design §2's rule that a control which cannot work is not drawn.
//   2. **Native stays native.** A `native` feature is one that physically requires the target
//      computer's own window (a folder picker). Being remote does not make that more possible, and
//      the design gives no remote override — so the app's answer passes through untouched.
//   3. **The browser's own files are out of reach.** `pickFiles` and `stageDroppedFile` read bytes
//      on *this* computer and hand them to the target. Over the relay that means uploading them,
//      which is RLY-4-6's encrypted-attachment work and is not here yet. They refuse rather than
//      resolve empty — design §3: 조용히 실패시키지 않는다.
//   4. **Sharing.** `conversation.share` is the command that decides whether a conversation exists
//      on the server at all (design §7), and it is the one method the remote path adds rather than
//      removes. It lives on the base class because it is equally meaningful over the loopback — in
//      fact that is where it is normally used, since you share a conversation *before* you go and
//      read it from somewhere else.

import { LocalRelayTransport } from './LocalRelayTransport'
import type { AttachmentChip } from './LocalRelayTransport'
import { CONTROL_CONVERSATION_ID } from '@/agent/relay/protocol'
import { RelayError } from '@/agent/relay/client'
import {
  MAX_FILE_BYTES,
  decodeBase64,
  downloadSealed,
  guessMime,
  openAttachment,
  renderPreview,
  sealAttachment,
  uploadSealed,
} from '@/agent/relay/tracker/remoteAttachments'
import type { ShareResult } from '@/agent/relay/transportShared'
import {
  ALL_FEATURES,
  unsupported,
  nativeOnly,
  RelayCommandRejectedError,
} from '@/agent/relay/transportShared'
import type { RemoteRelayClient } from '@/agent/relay/tracker/remoteClient'
import type { TrackerInnerEvent } from '@/agent/relay/tracker/protocol'
import type { InnerEvent } from '@/agent/relay/protocol'
import { isNativeOnly } from '@/utils/agentPermission'
import type {
  AgentCapabilities,
  AgentFeature,
  AgentFeatureSupport,
  PermissionAnswer,
  StageOptions,
} from './AgentTransport'

/**
 * Everything `unsupported` except the session basics, which is what a target answers with while its
 * capability table is still unknown.
 *
 * "Session basics" is `session` alone, and deliberately not `sessionDelete`: reading and continuing a
 * shared conversation is what the remote path is *for*, so hiding the transcript until the round trip
 * lands would blank the screen for a second on every open. Deleting one is a mutation, and a mutation
 * offered before the target said it supports it is a button that throws.
 */
const CONNECTING_CAPABILITIES: AgentCapabilities = {
  protocolVersions: [],
  features: ALL_FEATURES.reduce(
    (table, feature) => {
      table[feature] = feature === 'session' ? 'direct' : 'unsupported'
      return table
    },
    {} as Record<AgentFeature, AgentFeatureSupport>,
  ),
}

/**
 * The three features that are about *this* computer rather than about the app, applied to whatever
 * table arrives. The app is answering about itself and has no way to know that the files in question
 * are on the other end of the relay.
 */
function withRemoteFileRules(table: AgentCapabilities): AgentCapabilities {
  const features = { ...table.features }
  // A *picker* opens on the computer that owns the files, and this browser's files are not on that
  // computer. `native` says exactly that, and the design gives no remote override.
  features.filePick = 'native'
  // RLY-4-6: attachments *are* carried over the relay now — sealed here, uploaded to the object
  // store, announced with `attachment.put-remote`. Left at whatever the app answered, because the
  // app is still the one that decides whether it will take a file at all: an app with no attachment
  // store answers `unsupported`, and sealing something it will refuse is not an improvement.
  //
  // A folder dialog has to open on the computer that owns the folders, same as `filePick`.
  if (features.folderPick === 'direct') features.folderPick = 'native'
  return { protocolVersions: table.protocolVersions, features }
}

export class RemoteRelayTransport extends LocalRelayTransport {
  /** Narrowed from the base's `RelayChannel` so the relay-only members are reachable. */
  declare readonly client: RemoteRelayClient

  /** RLY-4-7 — see `AgentTransport.decidesPermissionsOnStream`. */
  readonly decidesPermissionsOnStream = true

  /** What `capabilities()` last answered, so the synchronous gate below has something to read. */
  private table: AgentCapabilities | null = null

  /**
   * Which conversation each `att_` id's object lives under (RLY-4-6).
   *
   * An object's key is `upload/relay/<orgId>/<conversationId>/<attachmentId>`, and
   * `readAttachmentPreview` is handed an id and nothing else — so without this there is no presign to
   * ask for. Filled by `stageDroppedFile` and by `listAttachments`, which are the two ways an id
   * reaches this browser. In memory only, like the record keys: a reload re-lists.
   */
  private readonly attachmentHomes = new Map<string, string>()

  /**
   * The ciphertext digest and salt of each object this browser knows to expect: its own uploads, and
   * the app's shares as `tracker.attachment.shared` announced them. A download is checked against
   * both before anything is opened, and an object with no entry here is not opened at all — after a
   * reload the announcement is gone, and an unannounced object is the relay's word alone. In memory
   * only, like `attachmentHomes`.
   */
  private readonly attachmentObjects = new Map<string, { sha256OfCiphertext: string; salt: string }>()

  constructor(client: RemoteRelayClient) {
    super(client)
  }

  /** Notes the digest an app share announces, then applies the event as every other. */
  protected override apply(conversationId: string, event: InnerEvent | TrackerInnerEvent): void {
    if (event.type === 'tracker.attachment.shared') {
      this.attachmentHomes.set(event.attachmentId, conversationId)
      this.attachmentObjects.set(event.attachmentId, {
        sha256OfCiphertext: event.sha256OfCiphertext,
        salt: event.salt,
      })
    }
    super.apply(conversationId, event)
  }

  /** The device as the picker names it — design §2's `업무용 Mac · 원격 연결`. */
  get deviceName(): string {
    return this.client.target.deviceName
  }

  /**
   * The last capability answer, or the connecting table. Synchronous, for the target store's
   * `supports()` — which is called during render and must never return a promise.
   */
  get knownCapabilities(): AgentCapabilities {
    return this.table ?? CONNECTING_CAPABILITIES
  }

  /** True once a capability table is known, from the app's answer or from the loopback cache. */
  get answered(): boolean {
    return this.table !== null
  }

  /**
   * Takes a table this device answered over the loopback (RLY-4-3b).
   *
   * A starting point, never an override: a real `capabilities.get` answer replaces it. It exists
   * because a relayed control command has no outcome path yet, so asking the app directly currently
   * cannot complete — and a table from the same app over a different road is a far better guess than
   * "everything unsupported".
   */
  adoptCapabilities(table: AgentCapabilities): void {
    if (this.table) return
    this.table = withRemoteFileRules(table)
  }

  // ── 1. Capabilities ────────────────────────────────────────────────────────

  /**
   * `capabilities.get` over the relay, read exactly as the loopback reads it (`super`): each feature
   * through its row (`FEATURE_ROWS`), and the rows kept, so `requireRow`/`hasRow` do not send another
   * relayed `capabilities.get` — up to a 60 s round trip — per call.
   *
   * The three features that need *this* computer are overridden to `unsupported` afterwards, no
   * matter what the app said — the app is answering about itself, and it has no way to know that the
   * files in question are on the other end of the relay.
   */
  override async capabilities(): Promise<AgentCapabilities> {
    this.table = withRemoteFileRules(await super.capabilities())
    return this.table
  }

  // ── 2. The browser's own files ─────────────────────────────────────────────

  /**
   * Refused, not empty. A picker that resolves to `[]` is indistinguishable from the user pressing
   * Cancel, and the caller would carry on as if no file had been wanted.
   */
  override async pickFiles(): Promise<string[]> {
    return nativeOnly('filePick')
  }

  /**
   * A dropped or pasted file, **sealed here and uploaded to the object store** (RLY-4-6).
   *
   * Four steps, and the order is the property:
   *
   *  1. seal — 1 MiB chunks under the conversation's record key, with the name, the media type, the
   *     size and the digest inside the sealed manifest that is chunk 0. Nothing after this point
   *     knows what the file is called;
   *  2. presign — `POST …/attachments/presign`, whose body is four opaque fields;
   *  3. PUT — straight to the object store, with no `Authorization` header on it;
   *  4. `attachment.put-remote` — an ordinary sealed command carrying the *shape* of what is waiting.
   *
   * The command goes last, because it is what makes the app fetch: announcing before uploading would
   * hand the app a 404 it could not tell from a lost upload. The app then downloads, opens, and
   * re-runs every check against the plaintext before storing (design §7.1); a refusal comes back as
   * `attachment_limit` or `attachment_checksum_mismatch` and deletes the object.
   *
   * `onProgress` is reported in two steps rather than per chunk: the upload is one PUT, so there is
   * no per-chunk moment to report. Half once the sealing is done, all once the command settles —
   * enough that the chip does not read as a hang.
   */
  /**
   * Yes on this road (RLY-5-76). A relayed command is enqueued and answered by an event on the
   * conversation it named — `-` for a control command — so the loop that reads those is what makes
   * `capabilities.get`, `runners.*` and the rest settle at all when the ack does not come back.
   */
  /**
   * Not rationed (RLY-5-125): these polls go to the deployment server, not to the app's loopback,
   * so the six-connection ceiling that made the loopback ration them is not this road's, and the
   * server answers `wait` on its own terms.
   */
  protected override get holdsPollsSelectively(): boolean {
    return false
  }

  protected override get pollsControlConversation(): boolean {
    return true
  }

  override async stageDroppedFile(name: string, data: string, options?: StageOptions): Promise<string> {
    // A remote upload belongs to a conversation (`tracker.attachment.put-remote`, IST-122 R4): its
    // bytes are sealed under that conversation's key and stored as its attachment by the app.
    if (!options?.conversationId) unsupported('attachments')
    await this.requireCommand('tracker.attachment.put-remote', 'attachments')
    const conversationId = options.conversationId
    const bytes = decodeBase64(data)
    if (bytes.length > MAX_FILE_BYTES) {
      throw new RelayError('PROTOCOL', `an attachment may be at most ${MAX_FILE_BYTES} bytes`)
    }
    const attachmentId = this.client.newId('att_')

    const sealed = await this.guard(async () => {
      const { recordKey, context } = await this.client.attachmentContext(conversationId)
      return sealAttachment(
        recordKey,
        context,
        attachmentId,
        { name, mime: options?.mime || guessMime(name) },
        bytes,
      )
    })
    options?.onProgress?.(Math.floor(bytes.length / 2), bytes.length)

    const presign = await this.guard(() =>
      this.client.presignAttachment(conversationId, {
        attachmentId,
        direction: 'put',
        sizeBytes: sealed.sizeBytes,
        sha256OfCiphertext: sealed.sha256OfCiphertext,
      }),
    )
    await uploadSealed(presign.url, sealed.object)

    await this.attachmentCommand(conversationId, 'tracker.attachment.put-remote', {
      attachmentId,
      chunkCount: sealed.chunkCount,
      sizeBytes: sealed.sizeBytes,
      sha256OfCiphertext: sealed.sha256OfCiphertext,
    })
    options?.onProgress?.(bytes.length, bytes.length)

    // Remembered so a preview can presign a GET for it: `readAttachmentPreview` is handed an id and
    // nothing else, and an object's key is per conversation.
    this.attachmentHomes.set(attachmentId, conversationId)
    this.attachmentObjects.set(attachmentId, { sha256OfCiphertext: sealed.sha256OfCiphertext, salt: sealed.salt })
    return attachmentId
  }

  /**
   * What this conversation is carrying, as the app lists it.
   *
   * An ordinary command — `attachment.list` answers names and sizes, not bytes, and it is sealed like
   * every other command. The one thing this adds is remembering which conversation each id belongs
   * to, so a preview can presign for it.
   */
  override async listAttachments(conversationId?: string): Promise<AttachmentChip[]> {
    const chips = await super.listAttachments(conversationId)
    const home = conversationId ?? CONTROL_CONVERSATION_ID
    for (const chip of chips) this.attachmentHomes.set(chip.attachmentId, home)
    return chips
  }

  /**
   * The preview, **rendered here** (RLY-4-6).
   *
   * Not `attachment.preview`: that would ask the app to send the file's contents back through the
   * relay so that this browser could look at them — and this browser is the one that sealed them. So
   * the object is presigned, downloaded, opened and drawn locally. **No plaintext leaves.**
   *
   * `null` rather than a throw, in both the "nothing to show" case and the "this id has no object
   * here" one: an attachment with no preview is not a failed operation, and a file the app picked on
   * its own machine was never uploaded. A chip is drawn either way.
   */
  override async readAttachmentPreview(handle: string): Promise<string | null> {
    const conversationId = this.attachmentHomes.get(handle)
    // Fail closed: no announced digest, nothing downloaded or opened (see `attachmentObjects`).
    const announced = this.attachmentObjects.get(handle)
    if (!conversationId || !announced) return null
    try {
      const presign = await this.client.presignAttachment(conversationId, {
        attachmentId: handle,
        direction: 'get',
      })
      const object = await downloadSealed(presign.url, announced.sha256OfCiphertext)
      const { recordKey, context } = await this.client.attachmentContext(conversationId)
      const { manifest, bytes } = await openAttachment(recordKey, context, handle, object, announced.salt)
      return renderPreview(manifest, bytes)
    } catch {
      return null
    }
  }

  /** An ordinary command: the app removes its own copy, and share-off removes the server's. */
  override async removeAttachment(handle: string): Promise<void> {
    await super.removeAttachment(handle)
    this.attachmentHomes.delete(handle)
    this.attachmentObjects.delete(handle)
  }

  /** The folder dialog belongs to the target computer's own window (design §3). */
  override async pickFolder(): Promise<string | null> {
    return nativeOnly('folderPick')
  }

  /**
   * RLY-5-106. `runners.ask` is a control command, and over the relay a control command's result
   * arrives only on the device's ack, which no browser route serves yet — the question would go out
   * and the answer would never come back. Refused up front, as needing that computer. The table is
   * left alone on purpose: it describes the app, which does answer this over its own loopback.
   */
  override async askRunner(): Promise<string> {
    return nativeOnly('runnerAsk')
  }

  // ── 3. Permissions ─────────────────────────────────────────────────────────

  /**
   * `permission.respond` over the relay (RLY-4-7).
   *
   * **There is no `…/permissions/:id/respond` here.** The loopback has that route; the relay has one
   * queue and one route for everything (`POST /agent/relay/conversations/:id/commands`), so the
   * answer travels as an ordinary §3.2 command frame and the app runs it through the same
   * `CommandCore` the route would have — with the same re-verification design §8 asks for (hash,
   * turn, generation, expiry, offered option, first-answer-wins). `RemoteRelayClient.respondPermission`
   * is where that difference lives; the base class's method is unchanged above it.
   *
   * Two things this adds:
   *
   * 1. **A native-only prompt is not sent at all.** Design §8's last line — "대상 컴퓨터의 네이티브
   *    확인이 필요한 동작은 원격 승인으로 우회하지 않는다". The app refuses it anyway
   *    (`native_confirm_required`), and the dialog draws no approve button, so this is the third of
   *    three statements of one rule rather than the only one. It is here because a *refusal* is
   *    clearer to a caller than a round trip that comes back refused.
   * 2. **A timeout keeps the prompt.** `RemoteRelayClient` waits for the app's own `command.*` event
   *    and reports `DISCONNECTED` when none comes — but the envelope is *queued on the server*, and a
   *    target that is asleep or has remote access switched off may fetch and decide it minutes
   *    later. The base class deletes its pending record on a successful answer, after the await; on
   *    this path the throw happens first, so the record survives and the box stays answerable. The
   *    caller renders that wait as `agent.relay.pending`.
   *
   * What is deliberately *not* here is a success path that closes the box. See
   * `decidesPermissionsOnStream`: only `permission.decided` does that, on this transport.
   */
  override async respondPermission(answer: PermissionAnswer): Promise<void> {
    const pending = this.permissions.get(String(answer.requestId ?? ''))
    if (pending && isNativeOnly(pending.request)) {
      // The app's own code for it, so the screen says the same sentence whether the refusal was
      // taken here or came back from the target.
      throw new RelayCommandRejectedError(
        'native_confirm_required',
        '대상 컴퓨터에서 확인해야 하는 요청입니다.',
        false,
      )
    }
    await super.respondPermission(answer)
  }

  // ── 4. Sharing ─────────────────────────────────────────────────────────────
  //
  // The toggle itself is on the base class — see `LocalRelayTransport.shareConversation`. Over the
  // relay, turning it on keys the conversation in the app, so the keys this browser derived for it
  // from the control key are dropped and its own envelope is fetched next (IST-122 R3).
  override async shareConversation(conversationId: string, enabled: boolean): Promise<ShareResult> {
    const result = await super.shareConversation(conversationId, enabled)
    if (result.enabled) this.client.forgetConversationKeys(conversationId)
    return result
  }

  // What is below is only the escape hatch for when the app that owns the conversation is never
  // coming back.

  /**
   * The fallback delete, for a share that was turned off while the app was unreachable.
   *
   * Not the normal path — see `shareConversation`. It exists because a conversation whose app is
   * gone for good would otherwise keep its ciphertext on the server until the retention window
   * expired, with no way for the owner to ask for it back.
   */
  async forceDeleteServerCopy(conversationId: string): Promise<ShareResult> {
    const answer = await this.guard(() => this.client.deleteConversation(conversationId))
    return {
      enabled: false,
      serverDeleteRequested: true,
      backupRetentionDays: answer.backupRetentionDays,
      queued: 0,
    }
  }

  override async dispose(): Promise<void> {
    await super.dispose()
    await this.client.dispose()
  }
}
