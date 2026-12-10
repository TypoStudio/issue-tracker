// The v1 commands and events that agent protocol v2 does not carry (IST-122 W1).
//
// Protocol v2 (`../protocol.ts`, vendored from packages/agent-client) is the base contract: 33
// commands and 13 events. The issue tracker's own features — git, jobs and personal triggers,
// templates, the app-run quick chat, drafts, sharing, record keys and remote attachments — had
// commands in v1 and have none in v2 yet. They come back as `tracker.*` feature commands, one
// stage at a time (plan IST-122 §5.3); until a stage lands, the app's capability table has no
// `tracker.*` row for it and the transport never sends one of these.
//
// The shapes are kept here, unchanged from v1, so the code that builds and reads them still
// compiles and the stage that re-enables a feature starts from it rather than from git history.
// `CommandBase` and `EventBase` are v2's and did not change.
//
// A stage that lands moves its group out of this file: git and templates (IST-122 L), and jobs,
// personal triggers and the quick chat (IST-122 J) are now `tracker.*` commands and events typed in
// `../trackerProtocol.ts`, vendored from protocol/tracker.

import type { CommandBase, EventBase } from '../protocol'
import type { TrackerEventFields, TrackerEventType } from '../trackerProtocol'
import type { PublicJwk } from '../crypto/keys'

/**
 * Turns the server's copy of this conversation on or off (RLY-4-5, design §7).
 *
 * Sharing is **explicit and per conversation**: turning remote access on does not upload anything by
 * itself, and an unshared conversation has no row, no event and no key envelope on the server at all.
 * That is why this is a command rather than a browser-side setting — the plaintext lives on the
 * target computer, so only the app can encrypt it and only the app can decide to start.
 *
 * On `enabled: true` the app uploads the snapshot, the backlog and the attachments that conversation
 * needs, each sealed with the record key, and keeps syncing from then on — including while a browser
 * is connected over the loopback ("이때부터 공유 중인 대화는 직접 연결 중에도 동기화한다").
 *
 * On `enabled: false` it stops uploading **and then** deletes the server copy, in that order, because
 * the reverse races its own outbox. The `command.completed` result carries `backupRetentionDays` so
 * the screen can say how long a backup may still hold the ciphertext; a number the browser read from
 * its own `DELETE` response would be a delivery confirmation rather than an outcome (design §8).
 *
 * `expectedRevision` is `null`: sharing does not change what the conversation *is*, and refusing to
 * stop sharing because another tab typed a message would be the wrong answer.
 */
export interface ConversationShareCommand extends CommandBase {
  type: 'tracker.conversation.share'
  enabled: boolean
}

/**
 * The draft a site widget or a third-party page left behind (RLY-3-9). Taken, not read: the draft
 * is handed over once and the user still presses send — a page this app does not control fills an
 * input, never runs anything (설계서 §3, 사이트 위젯).
 */
export interface DraftTakeCommand extends CommandBase {
  type: 'draft.take'
  draftId: string
}

/**
 * IST-6 — a working folder for a quick chat, chosen in the target computer's own folder dialog.
 *
 * No arguments and no path either way: the answer is `{ folderId: 'fld_…', name? }` — `name` (the
 * folder's last component) only for this computer's own browser — and the id goes into the quick
 * chat's `conversation.start.workspaceId`. It lives in the app's memory, so a restart forgets it.
 */
export interface WorkspacePickFolderCommand extends CommandBase {
  type: 'workspace.pick-folder'
}

/**
 * A file a **remote** browser sealed and uploaded to the object store itself (RLY-4-6).
 *
 * The relayed counterpart of `attachment.put`, and deliberately not the same command. Over the
 * loopback the bytes ride in the frame; over the relay they would be megabytes through a queue whose
 * envelope cap is 256 KiB, so they go to S3 sealed with the conversation's **record key** — 1 MiB
 * chunks, with the name and the media type inside the sealed manifest that is chunk 0. What travels
 * here is only the shape of what is waiting.
 *
 * Nothing in it is trusted: the app presigns a GET for the same id, downloads, checks the digest,
 * opens every chunk under the record key, and re-runs every RLY-3-5 check against the plaintext
 * before a byte reaches its store (설계서 §7.1). A refusal deletes the object.
 */
export interface AttachmentPutRemoteCommand extends CommandBase {
  type: 'tracker.attachment.put-remote'
  attachmentId: string
  /** Including chunk 0, the sealed manifest. At least 2 for a file with any bytes in it. */
  chunkCount: number
  /** Ciphertext bytes of the whole object, as this browser uploaded it. */
  sizeBytes: number
  /** base64url of SHA-256 over the **ciphertext**. The app re-computes it over what it downloads. */
  sha256OfCiphertext: string
}

// --- RLY-3-6: 빠른대화 -------------------------------------------------------------------------

/**
 * Hands the target app the long-term ECDH key this browser wants its **record keys** wrapped to,
 * with the browser's own signature over it (RLY-4-4, README §3.2 기록 키 수신자 등록).
 *
 * A control command (`conversationId: '-'`): it is about this browser, not about one conversation.
 *
 * There is deliberately **no `browserKeyId` field**. The subject is the approved key the transport
 * saw sign the frame; a claim that named its own subject would let one approved browser register a
 * record-key recipient for another. And it travels on the **loopback** rather than through the
 * relay because design §7.2 does not let the app trust a public key the deployment server offered —
 * the loopback is the path that paragraph already calls the trusted one.
 */
export interface BrowserRegisterAgreementCommand extends CommandBase {
  type: 'tracker.browser.register-agreement'
  /** P-256 JWK. The public half of `BrowserIdentity.recordAgreeKeys`. */
  agreePublicJwk: PublicJwk
  /**
   * base64url of the 64-byte `r ‖ s` this browser's **identity** key made over
   * `"SITKRELAY-RECAGREE-v1" ‖ lp(deploymentId) ‖ lp(browserKeyId) ‖ lp(agreePub SEC1)`.
   * Built by `crypto/records.ts::claimAgreementKey`.
   */
  claim: string
}

/**
 * An attachment of a shared conversation is on the server, sealed (RLY-4-6, 설계서 §7).
 *
 * Recorded by the app when it seals a stored attachment into a shared conversation, so a remote
 * browser learns the id exists without asking — the event stream is the only channel it has.
 *
 * **Three fields, and no name.** The name, the media type and the plaintext size are inside chunk 0,
 * which is ciphertext by the time this event is sealed; a browser that wants the chip's label
 * downloads the object and opens the manifest.
 */
export interface AttachmentSharedEvent extends EventBase {
  type: 'tracker.attachment.shared'
  attachmentId: string
  /** Including chunk 0, the sealed manifest. */
  chunkCount: number
  /** Ciphertext bytes of the object this browser will download. */
  sizeBytes: number
  /** base64url SHA-256 over that object; the download is checked against it before it is opened. */
  sha256OfCiphertext: string
  /** base64url of the object's salt (its first 16 bytes), which picks its key; checked the same way. */
  salt: string
}

/** Every v1-only command. The transport sends one only when the app's table has its feature row. */
export type TrackerInnerCommand =
  | ConversationShareCommand
  | DraftTakeCommand
  | WorkspacePickFolderCommand
  | AttachmentPutRemoteCommand
  | BrowserRegisterAgreementCommand

/** The tracker's own events (`tracker.quick.*`), as the base client hands them on with the `tracker` prefix. */
export type TrackerFeatureEvent = {
  [T in TrackerEventType]: EventBase & { type: T } & TrackerEventFields[T]
}[TrackerEventType]

/** Every tracker event the transport reads: the `tracker.*` ones, and v1's not yet moved. */
export type TrackerInnerEvent = TrackerFeatureEvent | AttachmentSharedEvent

export type TrackerV1CommandType = TrackerInnerCommand['type']
