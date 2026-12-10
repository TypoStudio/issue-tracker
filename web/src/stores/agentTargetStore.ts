// Which computer runs the agent, and what that computer can do (RLY-2-9).
//
// Before this store there was one question — `isTauri()` — and it answered two different things
// at once: "is this the desktop shell" and "can an agent run at all". Splitting them is the whole
// point of the execution target. A browser with the relay app paired can run a session; the
// desktop shell cannot pick a folder without a native dialog; the server-model quick chat can do
// neither but still answers a question. `supports(feature)` is the one question worth asking.
//
// Three targets today (design §2's table, minus the remote one, which arrives with
// `RemoteRelayTransport`):
//
//   `tauri`        the existing desktop shell — this computer, over IPC
//   `relay-local`  the relay app on this computer — loopback, end-to-end encrypted
//   `server`       the server-model quick chat, kept as an explicit choice (design §5, last line)
//
// Two rules from the design that this file is where they are kept:
//
//   - **D8**: a relay target is only ever offered for *this page's* deployment. A pairing stored
//     for another origin belongs to another server's session and its conversations are 404 here;
//     offering it would be offering a target that cannot answer.
//   - **§2**: no automatic switch to another device. A stored selection that no longer exists
//     falls back to the local default; it never silently becomes some other machine.

import { defineStore, acceptHMRUpdate } from 'pinia'
import { computed, ref, shallowRef } from 'vue'

import type { PublicJwk } from '@/agent/relay/crypto/keys'
import { PROTOCOL_VERSION as RELAY_PROTOCOL_VERSION, RelayClient } from '@/agent/relay/client'
import { loadPairing, type PairedDevice } from '@/agent/relay/tracker/pairing'
import { RemoteRelayClient, type RemoteDeviceTarget } from '@/agent/relay/tracker/remoteClient'
import { announceRelayChange, onRelayChange } from '@/agent/relay/tabs'
import {
  AppWindowError,
  appWindowFetch,
  asReason,
  connectAppWindow,
  disconnectAppWindow as disconnectAppWindowIpc,
  probeAppWindow,
  type AppWindowDisconnected,
  type AppWindowLevel,
  type AppWindowReason,
  type AppWindowStatus,
} from '@/agent/relay/appWindow'
import { createEphemeralIdentity, getOrCreateIdentity, type BrowserIdentity } from '@/agent/relay/crypto/identityStore'
import { TRACKER_FEATURE_PREFIX } from '@/agent/relay/transportShared'
import { LocalRelayTransport } from '@/agent/transport/LocalRelayTransport'
import { RemoteRelayTransport } from '@/agent/transport/RemoteRelayTransport'
import { TauriAgentTransport, TAURI_CAPABILITIES } from '@/agent/transport/TauriAgentTransport'
import type {
  AgentCapabilities,
  AgentFeature,
  AgentFeatureSupport,
  AgentTransport,
} from '@/agent/transport/AgentTransport'
import { invoke as tauriInvoke, isTauri } from '@/utils/tauri'
import { readForUser } from '@/utils/windowSession'

/**
 * The page's organisation — `getActiveOrgId` of `@/api/client`, read the same way without importing
 * that module (see `deviceFetcher` below for why it is not imported statically here).
 */
function activeOrgId(): string | null {
  return readForUser('issue-tracker.activeOrgId', 'session')
}

export type AgentTargetKind = 'tauri' | 'relay-local' | 'relay-remote' | 'relay-via-server' | 'server'

/**
 * One relay app of this owner, as `GET /api/agent/devices` returns it.
 *
 * The route is already owner-scoped server-side (`listDevicesByOwner`), so another user's device
 * cannot appear here — design §7.4: a shared org membership is not an access right. Revoked ones are
 * filtered below rather than server-side, because the settings screen wants to list them.
 */
export interface RelayDeviceRow {
  deviceId: string
  deviceName: string | null
  devicePublicKey: PublicJwk
  protocolVersions: number[]
  loopbackPort: number | null
  lastSeenAt: string | null
  revokedAt: string | null
  browsers: Array<{ browserKeyId: string; approvedAt: string | null }>
}

/** One choice in the picker. `id` is what is persisted and what `select` takes. */
export interface AgentTarget {
  id: string
  kind: AgentTargetKind
  /** The deployment this target belongs to. Only relay targets have one (D8). */
  deploymentId?: string
  deviceId?: string
  /** i18n key for the name shown in the list. */
  labelKey: string
  /**
   * A name that is data rather than a phrase — the device's own name. Takes precedence over
   * `labelKey`, so a remote row reads `업무용 Mac` and the status chip appends `· 원격 연결`,
   * which is design §2's table verbatim.
   */
  label?: string
  /** Free-form detail beside the name — the port, or nothing. */
  detail?: string
}

/**
 * The states design §2's table names, as i18n key suffixes under `agent.target.status`.
 *
 * `viaServer` is row 3 — the *same* computer reached through the relay because the browser blocked
 * the loopback. It is deliberately not the same key as `server`, which is the server-model quick
 * chat: one is your own machine taking a detour, the other is not your machine at all.
 *
 * `connecting` is RLY-4-5's: a remote target that has been selected but has not yet answered
 * `capabilities.get`. Without it a remote target reads `연결 안 됨` for the length of a round trip
 * and every control is drawn disabled before anything has actually gone wrong.
 */
export type AgentTargetStatus =
  | 'direct'
  | 'remote'
  | 'viaServer'
  | 'connecting'
  | 'server'
  | 'disconnected'
  | 'needsReauth'

/**
 * What the status chip's tooltip shows (RLY-5-6). Three numbers, whichever road answered them.
 *
 * `source` is on the object rather than inferred by the caller because the two roads measure
 * different things under the same names — `firstEventP95Ms` is the app's own p95 over the loopback
 * and the age of the oldest undelivered command over the relay — and a tooltip that said "첫 응답"
 * for both without saying which would be quietly wrong on one of them.
 */
export interface AgentTargetMetrics {
  source: 'app' | 'server'
  /** `null` when nothing has been measured yet. Never `0` for "unmeasured". */
  firstEventP95Ms: number | null
  pollsPerMinute: number
  /** Work that has not reached the other end: outbox + un-acked results, or the server's queue. */
  pending: number
}

/** The `counters` block of `GET /api/agent/relay/usage`, read defensively. */
function readUsageCounters(answer: unknown): {
  queueDepth: number
  oldestPendingAgeMs: number | null
  requestsLastMinute: number
} | null {
  const counters = (answer as { counters?: Record<string, unknown> } | null)?.counters
  if (!counters || typeof counters !== 'object') return null
  const num = (key: string): number =>
    typeof counters[key] === 'number' ? (counters[key] as number) : 0
  return {
    queueDepth: num('queueDepth'),
    oldestPendingAgeMs:
      typeof counters.oldestPendingAgeMs === 'number' ? counters.oldestPendingAgeMs : null,
    requestsLastMinute: num('requestsLastMinute'),
  }
}

export const TARGET_STORAGE_KEY = 'agent-target'

/**
 * Deployments where the user has acknowledged the `이 컴퓨터 · 서버 경유` notice.
 *
 * Design §6's last sentence: the relayed fallback is offered only for a machine the user already
 * allowed remote access to, "처음 전환할 때 알린다". Once per deployment, not once per session — the
 * point is informed consent to a different data path, and asking again every reload trains people to
 * dismiss it.
 */
export const VIA_SERVER_ACK_KEY = 'agent-via-server-ack'

/**
 * What the server-model quick chat can do. It is not a computer: there is no machine to run a CLI
 * on, no files, no jobs. It answers a question and that is all — which is exactly why it stays a
 * separate, explicitly chosen target instead of a silent fallback.
 */
const SERVER_CAPABILITIES: AgentCapabilities = {
  protocolVersions: [],
  features: {
    session: 'unsupported',
    sessionDelete: 'unsupported',
    runners: 'unsupported',
    runnerSecrets: 'unsupported',
    runnerDiscovery: 'unsupported',
    runnerAsk: 'unsupported',
    projects: 'unsupported',
    settings: 'unsupported',
    folderPick: 'unsupported',
    git: 'unsupported',
    gitGraph: 'unsupported',
    jobs: 'unsupported',
    attachments: 'unsupported',
    filePick: 'unsupported',
    templates: 'unsupported',
    // The one thing it does: answer a question, through `POST /api/agent/ask`. Kept as an
    // explicitly chosen target rather than a silent fallback (design §5, last line).
    quickChat: 'direct',
    triggers: 'unsupported',
    widget: 'unsupported',
  },
}

const NO_CAPABILITIES: AgentCapabilities = {
  protocolVersions: [],
  // Everything the server target can do, minus the one thing it can: a target that is not there
  // yet must not have a quick chat offered for it.
  features: { ...SERVER_CAPABILITIES.features, quickChat: 'unsupported' },
}

/** The registration this page may use — D8 keys it by the page's own origin. */
function loadOwnPairing(): PairedDevice | null {
  const origin = pageOrigin()
  return origin ? loadPairing(origin) : null
}

function pageOrigin(): string {
  return typeof window === 'undefined' ? '' : window.location.origin
}

/** `relay-remote:<deployment>:<deviceId>` — stable across reloads and unique per deployment (D8). */
export function remoteTargetId(deploymentId: string, deviceId: string): string {
  return `relay-remote:${deploymentId}:${deviceId}`
}

/** `relay-via-server:<deployment>` — the loopback-blocked detour to the machine already paired. */
export function viaServerTargetId(deploymentId: string): string {
  return `relay-via-server:${deploymentId}`
}

/** The two kinds that go through the server relay. Both use `RemoteRelayTransport`. */
function isRelayedKind(kind: AgentTargetKind): boolean {
  return kind === 'relay-remote' || kind === 'relay-via-server'
}

/** Every kind that reaches a relay app, by either road. */
function isRelayKind(kind: AgentTargetKind): boolean {
  return kind === 'relay-local' || isRelayedKind(kind)
}

/**
 * Whether two targets are **two roads to one machine** (RLY-5-1).
 *
 * This is the whole of design §2's path switch: `이 컴퓨터 · 직접 연결`, `이 컴퓨터 · 서버 경유` and the
 * remote row for that same `deviceId` are one conversation reached three ways, and switching between
 * them keeps the transcript, the cursor, the pending permission and the composer draft. A target with
 * a different `deviceId` is a different computer whose `conv_…` ids mean nothing here — §2's
 * "다른 기기로 자동 전환하지 않는다" — so nothing is carried and nothing could be.
 *
 * `deploymentId` is in the comparison for D8's usual reason: two servers issue ids independently.
 */
function isSamePath(a: AgentTarget | null, b: AgentTarget | null): boolean {
  if (!a || !b) return false
  if (!isRelayKind(a.kind) || !isRelayKind(b.kind)) return false
  return !!a.deviceId && a.deviceId === b.deviceId && a.deploymentId === b.deploymentId
}

/**
 * The last capability table a device answered over the loopback, keyed by `deviceId`.
 *
 * Borrowed by the remote target for the same device: the table describes what the *app* can do, and
 * the app is the same app whichever road the bytes took. Only ever a starting point — a real
 * `capabilities.get` answer replaces it the moment one arrives.
 */
export const CAPABILITY_CACHE_KEY = 'agent-capabilities'

function readCapabilityCache(deviceId: string): AgentCapabilities | null {
  if (typeof localStorage === 'undefined') return null
  try {
    const all = JSON.parse(localStorage.getItem(CAPABILITY_CACHE_KEY) ?? '{}') as Record<string, AgentCapabilities>
    return all[deviceId] ?? null
  } catch {
    return null
  }
}

function writeCapabilityCache(deviceId: string, table: AgentCapabilities): void {
  if (typeof localStorage === 'undefined') return
  try {
    const all = JSON.parse(localStorage.getItem(CAPABILITY_CACHE_KEY) ?? '{}') as Record<string, AgentCapabilities>
    all[deviceId] = table
    localStorage.setItem(CAPABILITY_CACHE_KEY, JSON.stringify(all))
  } catch {
    // Storage denied. The remote target simply starts from `연결 중`, which is where it would be.
  }
}

function readViaServerAcks(): string[] {
  if (typeof localStorage === 'undefined') return []
  try {
    const raw = JSON.parse(localStorage.getItem(VIA_SERVER_ACK_KEY) ?? '[]') as unknown
    return Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string') : []
  } catch {
    return []
  }
}

function readStoredId(): string | null {
  if (typeof localStorage === 'undefined') return null
  return localStorage.getItem(TARGET_STORAGE_KEY)
}

export const useAgentTargetStore = defineStore('agentTarget', () => {
  /**
   * IST-86-4 — whether this page is a window of the Issue Tracker Desktop app, which connects it to
   * this computer's agent without pairing (`agent/relay/appWindow.ts`).
   *
   * `pending` until the shell has answered, and only ever in a shell: a browser is `no` at once, and
   * so is the old desktop shell once its invoke has failed. While pending the old shell's `tauri`
   * target is still offered, exactly as before this existed, so nothing changes for it.
   */
  const appWindow = ref<'pending' | 'yes' | 'no'>(isTauri() ? 'pending' : 'no')
  const isAppWindow = computed(() => appWindow.value === 'yes')
  /** Why the app window has no agent, in the app's words (`agent.appWindow.reason.*`). */
  const appWindowReason = ref<AppWindowReason | 'unknown' | null>(null)
  /** This document's approval, in memory only. Never written to `relay-pairing:`. */
  const appWindowPairing = shallowRef<PairedDevice | null>(null)
  /** How far the app trusts this window (`agent_window_status`): only a server it trusts through its
   *  tracker feature (T3) has a connection a person can end from here. */
  const appWindowLevel = ref<AppWindowLevel | null>(null)
  /** "이 서버 연결 해제" is on offer: a T3 window that is attached. */
  const appWindowDisconnectable = computed(
    () => appWindow.value === 'yes' && appWindowLevel.value === 'server' && appWindowPairing.value !== null,
  )
  /** Injected so a test can stand in for the shell. */
  const appWindowProber = shallowRef<() => Promise<AppWindowStatus | null>>(() =>
    probeAppWindow(tauriInvoke),
  )
  const appWindowConnector = shallowRef<(identity: () => Promise<BrowserIdentity>) => Promise<PairedDevice>>(
    async (identity) => {
      const { post } = await import('@/api/client')
      return connectAppWindow({
        invoke: tauriInvoke,
        identity,
        onStatus: (status) => {
          appWindowLevel.value = status.level ?? null
        },
        enroll: (body) => post('/agent/devices/enroll', body),
        finalize: (pairingId, deviceKeyId) =>
          post(`/agent/devices/pairings/${pairingId}/finalize`, { deviceKeyId }),
      })
    },
  )
  /** Injected so a test can stand in for the shell. */
  const appWindowRetrier = shallowRef<() => Promise<unknown>>(() => tauriInvoke('agent_window_retry'))
  /** Injected so a test can stand in for the shell. */
  const appWindowDisconnector = shallowRef<() => Promise<AppWindowDisconnected>>(() =>
    disconnectAppWindowIpc(tauriInvoke),
  )
  /** The key this document connects with: made once, kept in memory, gone with the document. */
  let windowIdentity: Promise<BrowserIdentity> | null = null
  function appWindowIdentity(): Promise<BrowserIdentity> {
    if (!windowIdentity) windowIdentity = createEphemeralIdentity()
    return windowIdentity
  }
  let appWindowProbe: Promise<void> | null = null
  let appWindowConnecting: Promise<void> | null = null
  let lastReattachAt = 0
  let reattachTimer: ReturnType<typeof setTimeout> | null = null
  /** Bumped by every `refresh`, so one that a newer one overtook does not write its result. */
  let refreshSeq = 0

  /** The registration this page may use: the app window's own, or the one this origin paired. */
  function ownPairing(): PairedDevice | null {
    if (appWindow.value === 'yes') return appWindowPairing.value
    // Not known yet: the new app's windows must not pick up a browser pairing left in the store.
    if (appWindow.value === 'pending') return null
    return loadOwnPairing()
  }

  /**
   * The pairing for *this* origin, or null. Read at once rather than on `refresh`: it decides
   * which targets exist, and a target list that starts short would have a remembered relay
   * selection fall back to the server model for as long as it took to load.
   */
  const pairing = ref<PairedDevice | null>(ownPairing())
  const selectedId = ref<string | null>(readStoredId())
  /** Only a relay target has to be asked; the other two answer from a constant. */
  const relayCapabilities = ref<AgentCapabilities | null>(null)
  const relayReachable = ref(false)
  const relayNeedsReauth = ref(false)
  /**
   * Whether the loopback has actually been asked yet (RLY-5-45).
   *
   * `relayReachable` starts `false`, which before the first `refresh` means "not asked", and after
   * it means "asked and refused". Those are the same value and very different facts, and a screen
   * that warns on the first cannot be trusted on the second — so the moment of asking is recorded
   * rather than inferred.
   */
  const relayChecked = ref(false)
  /** Kept out of the reactive graph: it holds crypto keys and an in-flight poll loop. */
  const relayTransport = shallowRef<LocalRelayTransport | null>(null)
  /** The transports that already sent this browser's record agreement key (IST-122 R2). */
  const agreementSent = new WeakSet<LocalRelayTransport>()
  /**
   * How a relay client is built. Injected the way `pairing.ts` injects its server calls, and for
   * the same reason: the loopback is `fetch`, and a test has to be able to put the app behind it.
   */
  const clientFactory = shallowRef<(paired: PairedDevice) => RelayClient>((paired) =>
    // An app window reaches the loopback over IPC, with this document's own key — the long poll goes
    // over IPC too, where no connection limit applies (IST-86-4).
    isAppWindow.value
      ? new RelayClient(
          paired,
          { fetch: appWindowFetch(tauriInvoke), identity: () => appWindowIdentity() },
          { featurePrefix: TRACKER_FEATURE_PREFIX },
        )
      : new RelayClient(paired, {}, { featurePrefix: TRACKER_FEATURE_PREFIX }),
  )
  const tauriTransport = shallowRef<TauriAgentTransport | null>(null)

  /**
   * This owner's relay apps, from `GET /api/agent/devices`. Empty until `loadDevices` has run —
   * the route needs a session, so it cannot be read at store construction the way the pairing is.
   */
  const devices = ref<RelayDeviceRow[]>([])
  const devicesLoaded = ref(false)
  /** Deployments where `이 컴퓨터 · 서버 경유` has been acknowledged (design §6). */
  const viaServerAcks = ref<string[]>(readViaServerAcks())
  /** Kept out of the reactive graph for the same reason as `relayTransport`: keys and a poll loop. */
  const remoteTransport = shallowRef<RemoteRelayTransport | null>(null)
  /** Injected so a test can put a fake server behind the relay routes. */
  const remoteClientFactory = shallowRef<(target: RemoteDeviceTarget) => RemoteRelayClient>(
    (target) => new RemoteRelayClient(target),
  )
  /**
   * How `GET /api/agent/devices` is fetched. Injected, and **imported lazily** inside the default.
   *
   * `@/api/client` pulls in `@/i18n`, which reads `localStorage` while its module body runs. A static
   * import here would therefore make this store unimportable anywhere without a DOM — which is the
   * property `pairing.ts` keeps by injecting every server call, and which `draft.test.ts` relies on.
   */
  const deviceFetcher = shallowRef<() => Promise<unknown>>(async () => {
    const { get } = await import('@/api/client')
    return get('/agent/devices', { silent: true })
  })

  /**
   * The devices this page may offer as a remote target.
   *
   * Three filters, and each is a design rule rather than a tidiness choice:
   *   - **revoked ones are gone** — §7.2 ends a revoked device's connections, and offering one would
   *     be offering a target whose first command is refused;
   *   - **another user's are already absent** — the route is owner-scoped server-side, and this
   *     store never widens that;
   *   - **the protocol version has to intersect** — README §7: pick the maximum of the intersection,
   *     and if it is empty **do not connect**. A device advertising only versions this build cannot
   *     speak is not offered at all, because the alternative is a downgrade negotiation and §7
   *     forbids one.
   *
   * `remote_enabled` is deliberately **not** among them: it lives in the app's own per-deployment
   * table and is never sent to the server (RLY-4-3). So every surviving device is a *candidate*, and
   * what says otherwise is the first command going unanswered — which the transport reports as
   * `연결 안 됨` rather than as a refusal.
   */
  const remoteDevices = computed<RelayDeviceRow[]>(() =>
    devices.value.filter((device) => {
      if (device.revokedAt) return false
      // A device that names no version registered before v2 (IST-122 W1): it speaks v1 and cannot
      // open a v2 envelope, so it is not offered either.
      return (device.protocolVersions ?? []).includes(RELAY_PROTOCOL_VERSION)
    }),
  )

  /** Every target this page may offer, in the order the picker lists them. */
  const targets = computed<AgentTarget[]>(() => {
    const list: AgentTarget[] = []
    const origin = pageOrigin()
    // IST-86-4: an app window has this computer and the server model, nothing else — no pairing to
    // fall back on, and no other computers (U7: its key lives for one document, so no other device
    // could ever be approved for it). The entry is there before it is attached, so the screen can
    // say why it is not connected rather than offer nothing.
    if (appWindow.value === 'yes') {
      const paired = pairing.value
      list.push({
        id: `relay-local:${origin}`,
        kind: 'relay-local',
        deploymentId: origin,
        deviceId: paired?.deviceId,
        labelKey: 'agent.target.thisComputer',
        label: paired
          ? devices.value.find((row) => row.deviceId === paired.deviceId)?.deviceName || undefined
          : undefined,
      })
      list.push({ id: 'server', kind: 'server', labelKey: 'agent.target.server' })
      return list
    }
    if (isTauri()) {
      list.push({ id: 'tauri', kind: 'tauri', labelKey: 'agent.target.thisComputer' })
    }
    const paired = pairing.value
    // D8: only the pairing that belongs to the page's own origin.
    const localPaired = paired && paired.deploymentId === origin ? paired : null
    if (localPaired) {
      list.push({
        id: relayTargetId(localPaired),
        kind: 'relay-local',
        deploymentId: localPaired.deploymentId,
        deviceId: localPaired.deviceId,
        labelKey: 'agent.target.relayLocal',
        // The name the machine was given in the app's settings, which the picker prefers over the
        // i18n key exactly as it does for a remote row (RLY-5-47). Without it this entry read `이
        // 컴퓨터 · 27411` while the same machine appeared under its real name one line below.
        label: devices.value.find((row) => row.deviceId === localPaired.deviceId)?.deviceName || undefined,
        detail: String(localPaired.loopbackPort),
      })
    }

    // Design §2 row 2 — another computer, reached through the server. The device this browser is
    // paired with is left out: reaching *this* machine through the relay is row 3, and it is offered
    // separately and only as a fallback, so listing it twice would invite the detour by accident.
    for (const device of remoteDevices.value) {
      if (localPaired && device.deviceId === localPaired.deviceId) continue
      list.push({
        id: remoteTargetId(origin, device.deviceId),
        kind: 'relay-remote',
        deploymentId: origin,
        deviceId: device.deviceId,
        labelKey: 'agent.target.relayRemote',
        label: device.deviceName || undefined,
      })
    }

    // Design §2 row 3 + §6's last sentence: the same computer by way of the server, offered **only**
    // when there is a local pairing to fall back from and the loopback is actually blocked. Without
    // the second condition this would be a permanently available slower path to the same machine,
    // and people would end up on it without ever deciding to.
    if (localPaired && loopbackBlocked.value && deviceOf(localPaired.deviceId)) {
      list.push({
        id: viaServerTargetId(origin),
        kind: 'relay-via-server',
        deploymentId: origin,
        deviceId: localPaired.deviceId,
        labelKey: 'agent.target.relayViaServer',
      })
    }

    list.push({ id: 'server', kind: 'server', labelKey: 'agent.target.server' })
    return list
  })

  /** The device row behind a `deviceId`, if this owner still has one. */
  function deviceOf(deviceId: string): RelayDeviceRow | null {
    return remoteDevices.value.find((device) => device.deviceId === deviceId) ?? null
  }

  /**
   * The loopback was tried and could not be reached.
   *
   * `BLOCKED_ORIGIN` and `DISCONNECTED` both land here: from the browser's side "the app refused this
   * origin", "local network permission denied" and "the app is not running" are the same fact —
   * this page cannot talk to the port. §6 lists all three as reasons the relayed fallback exists.
   */
  const loopbackBlocked = ref(false)

  /** Whether the user has accepted the detour for this deployment (design §6). */
  const viaServerAcknowledged = computed(() => viaServerAcks.value.includes(pageOrigin()))

  /** Records the acknowledgement. Called by the notice's confirm button, never automatically. */
  function acknowledgeViaServer(): void {
    const origin = pageOrigin()
    if (!origin || viaServerAcks.value.includes(origin)) return
    viaServerAcks.value = [...viaServerAcks.value, origin]
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(VIA_SERVER_ACK_KEY, JSON.stringify(viaServerAcks.value))
    }
  }

  const selected = computed<AgentTarget | null>(() => {
    const list = targets.value
    const found = list.find((target) => target.id === selectedId.value)
    // §2: a selection that is gone falls back to the local default rather than to another device.
    return found ?? list[0] ?? null
  })

  /**
   * What the selected target can do. A computed rather than something `refresh` fills in, because
   * the desktop shell's answer is a constant and the gates are read during render — a store that
   * only knew the answer after an await would draw the whole desktop UI as unsupported until it
   * landed.
   */
  const capabilities = computed<AgentCapabilities>(() => {
    const target = selected.value
    if (!target) return NO_CAPABILITIES
    if (target.kind === 'tauri') {
      // Closed until the shell says it is the old desktop app: in an Issue Tracker Desktop window
      // the boot-time loads would otherwise call desktop commands this app does not have, fail, and
      // never run again once the real target answers (IST-86-8).
      return appWindow.value === 'no' ? TAURI_CAPABILITIES : NO_CAPABILITIES
    }
    if (target.kind === 'server') return SERVER_CAPABILITIES
    if (isRelayedKind(target.kind)) {
      // The remote transport answers from its own cache, which starts as "session only" and becomes
      // the app's real table once `capabilities.get` lands — so a selected-but-not-yet-answered
      // target draws the transcript and nothing else, rather than a screen of disabled buttons.
      return remoteTransport.value?.knownCapabilities ?? NO_CAPABILITIES
    }
    return relayCapabilities.value ?? NO_CAPABILITIES
  })

  const status = computed<AgentTargetStatus>(() => {
    const target = selected.value
    if (!target) return 'disconnected'
    if (target.kind === 'tauri') return 'direct'
    if (target.kind === 'server') return 'server'
    if (relayNeedsReauth.value) return 'needsReauth'
    if (isRelayedKind(target.kind)) {
      if (!relayReachable.value) return 'disconnected'
      // Answered means the app replied to `capabilities.get`; until then the target is reachable in
      // principle but has proved nothing, and design §2's two remote rows are claims about a working
      // connection. `연결 중` is the honest state in between.
      if (!remoteTransport.value?.answered) return 'connecting'
      return target.kind === 'relay-via-server' ? 'viaServer' : 'remote'
    }
    return relayReachable.value ? 'direct' : 'disconnected'
  })

  /**
   * The target is chosen but not reachable. Only ever true for a relay target — the desktop shell
   * and the server model are always one or the other, never "was here a moment ago".
   */
  const offline = computed(
    () => status.value === 'disconnected' || status.value === 'needsReauth',
  )

  /**
   * What the selected target can do with one feature. Synchronous on purpose — this is called
   * from render, and a promise here would draw every agent control as unavailable for a frame.
   * Until `refresh` has answered for a relay target, everything reads `unsupported`, which is the
   * safe direction: a control that appears late is better than one that fails on click.
   */
  function supports(feature: AgentFeature): AgentFeatureSupport {
    return capabilities.value.features[feature] ?? 'unsupported'
  }

  /**
   * Whether this target's attachment handles are **paths on this machine** (RLY-3-5).
   *
   * `pickFiles`/`stageDroppedFile` return an opaque handle, and what it means differs: the desktop
   * shell stages the bytes to a file and hands back its path, the relay uploads them and hands
   * back an `att_` id that only it can resolve. A caller that folds handles into the prompt text —
   * the quick chat does, because its loop composes one string per turn — is only correct for the
   * first kind.
   *
   * TODO(RLY-3-6): the quick-chat loop moves into the app, and when it does it can take
   * `attachmentIds` the way `conversation.prompt` already does. Then this goes away and the
   * palette attaches on every target.
   */
  const attachmentHandlesArePaths = computed(() => selected.value?.kind === 'tauri')

  /** The transport for the selected target, or null when there is none to build. */
  function transport(): AgentTransport | null {
    const target = selected.value
    if (!target) return null
    if (target.kind === 'tauri') {
      if (!tauriTransport.value) tauriTransport.value = new TauriAgentTransport()
      return tauriTransport.value
    }
    if (target.kind === 'relay-local') {
      const paired = pairing.value
      if (!paired || paired.deploymentId !== target.deploymentId) return null
      if (!relayTransport.value) {
        const built = new LocalRelayTransport(clientFactory.value(paired))
        // The transport is the first to know the app went away — the poll loop keeps asking long
        // after the last command. Without this the status only changed on a manual refresh, so a
        // dialog went on offering a send button for a connection that was already gone.
        // Only while it is the current one: a transport a reattach replaced fails on its way out,
        // and that failure is not the new connection's (IST-86-8).
        built.onConnectionTrouble = (error) => {
          if (relayTransport.value === built) reportTrouble(error)
        }
        // An issue code alone names a prefix; the page's organisation picks which one's (IST-122 L).
        built.activeOrgId = activeOrgId
        relayTransport.value = built
      }
      return relayTransport.value
    }
    if (isRelayedKind(target.kind)) {
      const device = target.deviceId ? deviceOf(target.deviceId) : null
      // §2: never a *different* device. A stored selection whose device is gone or revoked resolves
      // to nothing rather than to whichever machine happens to be left.
      if (!device || target.deploymentId !== pageOrigin()) return null
      // §6: the detour has to be accepted once before it carries anything.
      if (target.kind === 'relay-via-server' && !viaServerAcknowledged.value) return null
      if (!remoteTransport.value) {
        const built = new RemoteRelayTransport(
          remoteClientFactory.value({
            deploymentId: target.deploymentId,
            deviceId: device.deviceId,
            deviceName: device.deviceName || device.deviceId,
            devicePublicJwk: device.devicePublicKey,
          }),
        )
        built.onConnectionTrouble = reportTrouble
        built.activeOrgId = activeOrgId
        remoteTransport.value = built
      }
      return remoteTransport.value
    }
    // The server-model quick chat is not an AgentTransport: it has no machine behind it and goes
    // through the tracker API (`agentAskStore`). Asking for a transport here is the caller not
    // having checked `supports()`.
    return null
  }

  /**
   * A failure that is about the connection rather than about one command. Design §2's last row:
   * the conversation keeps its transcript and its half-written message and stops being able to
   * send — which is a state the screens read off `status`, so it has to be set the moment the
   * transport finds out and not at the next `refresh`.
   */
  function reportTrouble(error: unknown): void {
    const code = (error as { code?: string } | null)?.code
    // IST-86-4: an app window's approval ends with a reload elsewhere, a registration replaced from a
    // browser, or the app restarting. None of those is the user's to fix, so it attaches again.
    if (isAppWindow.value && (code === 'NEEDS_REAUTH' || code === 'BLOCKED_ORIGIN' || code === 'DISCONNECTED')) {
      relayReachable.value = false
      void reattachAppWindow()
      return
    }
    if (code === 'NEEDS_REAUTH') {
      relayNeedsReauth.value = true
      relayReachable.value = false
      return
    }
    if (code === 'DISCONNECTED' || code === 'BLOCKED_ORIGIN') {
      relayReachable.value = false
      // What makes design §2 row 3 appear. Only a *local* target failing means the loopback is the
      // problem — a remote target failing says nothing about this machine's port, and treating it as
      // if it did would offer the detour as a cure for the thing that just broke.
      if (selected.value?.kind === 'relay-local') loopbackBlocked.value = true
    }
  }

  /**
   * Re-reads the pairing, applies the stored selection and loads the capabilities of whatever is
   * selected. Cheap for the local targets (a constant); one sealed round trip for a relay target.
   */
  /**
   * This owner's relay apps. Failures are swallowed to an empty list on purpose: with
   * `RELAY_AGENT_ENABLED` off the route is a 404 (D6), and a signed-out or non-relay deployment must
   * not show an error where it simply has no remote targets.
   */
  async function loadDevices(): Promise<void> {
    try {
      const answer = (await deviceFetcher.value()) as
        | RelayDeviceRow[]
        | { devices?: RelayDeviceRow[] }
        | null
      devices.value = Array.isArray(answer) ? answer : (answer?.devices ?? [])
      // RLY-5-48 — the app signed out of this server, so the registration behind this browser's
      // pairing is gone and the runner settings must go with it.
      //
      // Only on an answer that *arrived*: the catch below swallows a failure to an empty list (the
      // flag being off is a 404), and discarding a pairing because a request failed would cost the
      // user their registration every time the feature is switched off.
      //
      // And only on a row that says `revokedAt`. The list is scoped to the active org while the
      // pairing is kept per origin, so a list without this device is what every *other* org of the
      // same server answers — reading that as "gone" threw the pairing away on an org switch.
      // Revocation marks the row rather than deleting it, so a revoked device is still listed.
      const paired = pairing.value
      // Not for an app window: its registration is the app's, and the app drops the approval itself.
      if (
        !isAppWindow.value &&
        paired &&
        devices.value.some((row) => row.deviceId === paired.deviceId && row.revokedAt)
      ) {
        const { useRelayPairingStore } = await import('@/stores/relayPairingStore')
        useRelayPairingStore().dropStalePairing(paired.deploymentId)
        pairing.value = loadOwnPairing()
        relayCapabilities.value = null
        relayReachable.value = false
        if (relayTransport.value) {
          void relayTransport.value.dispose()
          relayTransport.value = null
        }
      }
    } catch {
      devices.value = []
    } finally {
      devicesLoaded.value = true
    }
  }

  /** Asks the shell once whether this is an app window (IST-86-4). */
  function resolveAppWindow(): Promise<void> {
    if (appWindow.value !== 'pending') return Promise.resolve()
    if (!appWindowProbe) {
      appWindowProbe = appWindowProber.value()
        .then((status) => {
          appWindow.value = status ? 'yes' : 'no'
          appWindowLevel.value = status?.level ?? null
          if (status?.state === 'unavailable') appWindowReason.value = asReason(status.reason)
        })
        .catch(() => {
          appWindow.value = 'no'
        })
    }
    return appWindowProbe
  }

  /** Attaches this document to the agent, registering this computer first if the app says so. */
  function attachAppWindow(): Promise<void> {
    if (!appWindowConnecting) {
      appWindowConnecting = appWindowConnector
        .value(appWindowIdentity)
        .then((paired) => {
          appWindowPairing.value = paired
          appWindowReason.value = null
        })
        .catch((e: unknown) => {
          appWindowPairing.value = null
          appWindowReason.value = e instanceof AppWindowError ? e.reason : 'unknown'
        })
        .finally(() => {
          appWindowConnecting = null
        })
    }
    return appWindowConnecting
  }

  /**
   * The person's own "connect" after they said no in the app's question (H1). The one thing that
   * may put that question back: re-attaching and refreshing are told the no still stands.
   */
  async function retryAppWindowEnrollment(): Promise<void> {
    await appWindowRetrier.value().catch(() => {})
    await refresh()
  }

  /**
   * "이 서버 연결 해제" (T3): the app ends this computer's connection to the account — on the server
   * too — and this document's approval with it. Attaching again then reads `auto_connect_off`, and
   * the person's connect (`retryAppWindowEnrollment`) is what brings it back. Throws the app's reason.
   */
  async function disconnectAppWindow(): Promise<AppWindowDisconnected> {
    const answer = await appWindowDisconnector.value()
    appWindowPairing.value = null
    if (relayTransport.value) {
      void relayTransport.value.dispose()
      relayTransport.value = null
    }
    await refresh()
    return answer
  }

  /** Drops this document's approval and its transport, and attaches again — at most every 10 s. */
  async function reattachAppWindow(): Promise<void> {
    const now = Date.now()
    const wait = lastReattachAt + 10_000 - now
    if (wait > 0) {
      // Put off, not dropped: nothing else asks again until the window regains focus, so a
      // dropped request left the agent offline on screen until the person switched tabs (IST-86-8).
      reattachTimer ??= setTimeout(() => {
        reattachTimer = null
        if (!relayReachable.value) void reattachAppWindow()
      }, wait)
      return
    }
    lastReattachAt = now
    appWindowPairing.value = null
    if (relayTransport.value) {
      void relayTransport.value.dispose()
      relayTransport.value = null
    }
    await refresh()
  }

  async function refresh(): Promise<void> {
    const seq = ++refreshSeq
    await resolveAppWindow()
    if (appWindow.value === 'yes' && !appWindowPairing.value) await attachAppWindow()
    const before = pairing.value
    pairing.value = ownPairing()
    // A new approval is a new key and a new device id: the transport built on the last one is done.
    if (isAppWindow.value && before && before !== pairing.value && relayTransport.value) {
      void relayTransport.value.dispose()
      relayTransport.value = null
    }
    // A pairing that is gone takes its transport with it (RLY-5-42). `forget()` removes the record
    // and the target list stops offering the computer, but the poll loops built on the old
    // registration kept running against an app that no longer knows this browser, and the feature
    // table read under it kept the runner settings on screen after 연결 해제.
    if (!pairing.value && relayTransport.value) {
      void relayTransport.value.dispose()
      relayTransport.value = null
      relayCapabilities.value = null
      relayReachable.value = false
      relayNeedsReauth.value = false
    }
    await loadDevices()

    const target = selected.value
    if (!target) return

    if (isRelayedKind(target.kind)) {
      const remote = transport() as RemoteRelayTransport | null
      if (!remote) {
        relayReachable.value = false
        return
      }
      relayNeedsReauth.value = false
      relayReachable.value = true

      // The table this device last answered over the loopback, if this browser has ever been on it.
      // Preferred over asking again because asking is currently a round trip that cannot complete —
      // see below — and because the answer is about the app, which is the same app either way.
      const remembered = target.deviceId ? readCapabilityCache(target.deviceId) : null
      if (remembered) remote.adoptCapabilities(remembered)

      // **Not awaited, and not allowed to fail the target.** A relayed `capabilities.get` is a
      // control command (`conversationId: "-"`), and RLY-4-3b's outcome-on-stream only covers
      // *shared conversations* — a control command has no conversation and therefore no stream, so
      // its result exists solely as `resultEnvelope` on the device's ack, which no browser route
      // serves yet. Awaiting it would mean a 60 s hang ending in `연결 안 됨` on every remote target.
      // Until that read path lands the table stays unknown, the status stays `연결 중`, and only
      // session basics are offered — which is the honest state, not a failure.
      void remote.capabilities().catch(() => {})
      return
    }

    if (target.kind !== 'relay-local') return

    const relay = transport() as LocalRelayTransport | null
    if (!relay) {
      relayCapabilities.value = null
      relayReachable.value = false
      relayChecked.value = true
      return
    }
    try {
      const capabilities = await relay.capabilities()
      // A newer refresh (a reattach, say) owns the state now (IST-86-8).
      if (seq !== refreshSeq) return
      relayCapabilities.value = capabilities
      // Kept for the remote target of the *same* device (RLY-4-3b): the feature table describes the
      // app, and the app does not change because the bytes took a different road.
      if (target.deviceId) writeCapabilityCache(target.deviceId, relayCapabilities.value)
      relayReachable.value = true
      relayNeedsReauth.value = relay.client.needsReauth
      // A browser `sitk://pair` approved hands the app its record agreement key once per transport,
      // so the conversations it shares can be read through the server (IST-122 R2).
      if (!isAppWindow.value && !agreementSent.has(relay)) {
        agreementSent.add(relay)
        void getOrCreateIdentity(relay.client.deploymentId, { remember: true })
          .then((identity) => relay.registerRecordAgreement(identity))
          .catch(() => false)
      }
    } catch (e) {
      // Usually the transport a newer refresh replaced: its failure is not this window's state.
      if (seq !== refreshSeq) return
      // The app is shut down, the browser blocked the loopback, or the approval was revoked.
      // Design §2: `연결 안 됨` / `다시 인증 필요`, not a silent fallback to another target.
      relayCapabilities.value = null
      relayReachable.value = false
      relayNeedsReauth.value = relay.client.needsReauth || hasCode(e, 'NEEDS_REAUTH')
      // RLY-5-46 — a registration the app will not honour is thrown away rather than kept on
      // screen as a connection. RLY-5-52 — but only on the app's own word for it.
      //
      // This used to read "health answered and my call failed" as "the app has forgotten me". An
      // app **restarting** produces exactly that: the port comes back before this browser's session
      // does, so a perfectly good pairing was thrown away and the runner settings vanished on every
      // restart. `knowsYou` is the app answering the actual question, so `forgotten` is now a fact
      // rather than an inference.
      //
      // Deliberately not a re-pair. Design §6 has a person compare a six-digit code and approve on
      // the target computer; doing that without them is the one thing the step exists to prevent.
      if (isAppWindow.value) {
        // The app's port was never this page's to probe; the approval is what to renew.
        void reattachAppWindow()
      } else if (!relayNeedsReauth.value) {
        void (async () => {
          const { useRelayPairingStore } = await import('@/stores/relayPairingStore')
          const pairingStore = useRelayPairingStore()
          if ((await pairingStore.checkApp()) === 'forgotten') {
            pairingStore.dropStalePairing(target.deploymentId ?? '')
            // This tab does not hear its own broadcast, and the target it is pointed at has just
            // stopped existing.
            await refresh()
          }
        })().catch(() => {
          // The probe itself failed, so the app's side of this is unknown — and an unknown is not
          // grounds for discarding a registration.
        })
      }
    } finally {
      // Either way the question has now been put to the app, which is what the settings screen
      // needs before it may say the app does not recognise this browser.
      relayChecked.value = true
    }
  }

  /**
   * Picks a target and remembers it. Loads its capabilities before returning.
   *
   * Selecting the target that is already selected is a no-op — unless `reselect` says the target
   * itself has changed underneath (RLY-5-42): a re-pairing keeps the same id but replaces the
   * registration, and the transport built on the old one holds a session the app has since
   * dropped. Then the same teardown as a switch is what makes the new registration usable —
   * without it the screen said `연결 안 됨` until a reload built a fresh transport.
   */
  async function select(id: string, options: { reselect?: boolean } = {}): Promise<void> {
    if (id === selectedId.value && !options.reselect) return
    // What is being left. Read before the selection moves, because whether this is a *path switch*
    // or a change of computer is decided by comparing the two (RLY-5-1).
    const before = selected.value
    // Loops and keys belong to the target that opened them.
    const previous = relayTransport.value
    const previousRemote = remoteTransport.value
    relayTransport.value = null
    remoteTransport.value = null
    relayReachable.value = false
    relayNeedsReauth.value = false
    relayCapabilities.value = null
    if (previous) void previous.dispose()
    if (previousRemote) void previousRemote.dispose()

    selectedId.value = id
    // An app window's choice is its own: the windows share one storage, and the next window to load
    // should not inherit a target another one picked.
    if (typeof localStorage !== 'undefined' && !isAppWindow.value) localStorage.setItem(TARGET_STORAGE_KEY, id)
    await refresh()

    // RLY-5-1 — a switch between two roads to the *same* machine. The conversation state, the event
    // cursor and the store subscriptions live in the shared `pathScope` and are still there; what
    // the disposal above stopped is the poll loop. `resume` starts one per conversation from the
    // cursor the old loop wrote down, so the next event arrives once and in order rather than the
    // transcript being replayed from the beginning.
    //
    // Deliberately conditional: a switch to another computer must inherit nothing, and calling this
    // for one would start loops for conversations that machine has never heard of.
    if (isSamePath(before, selected.value)) {
      // `RemoteRelayTransport` extends `LocalRelayTransport`, so one check covers both roads.
      const next = transport()
      if (next instanceof LocalRelayTransport) void next.resume()
    }
    // RLY-5-2. The selection lives in `localStorage`, which a sibling tab has no reason to re-read:
    // it would keep sending to the target it was last told about. The channel carries the fact that
    // something changed and nothing else — the sibling re-reads the storage itself.
    // Not from an app window: it has no pairing to share, and its windows are not tabs of one browser.
    if (!isAppWindow.value) announceRelayChange('target-changed')
  }

  // The other half: a sibling switched target, paired this browser with an app, or dropped the
  // pairing. All three are `localStorage` edits this tab cannot observe, and all three change which
  // targets exist — so the answer to each is the same one, `refresh()`.
  //
  // `refresh()`, deliberately, and not `select(readStoredId())`: the *remembered* choice is
  // browser-wide, but the target a tab is **using** is that tab's, and swapping it under a running
  // conversation would end up sending the next message to another computer. A tab that is one
  // selection behind picks the new one up when it next loads.
  //
  // Never torn down: the store lives as long as the page, and the channel is the page's.
  onRelayChange(() => {
    if (!isAppWindow.value) void refresh()
  })

  /**
   * Brings a relay target back after the app was restarted under it (RLY-5-57).
   *
   * Restarting drops every loopback session, so the next call fails and `relayReachable` goes
   * false — which is `offline`, which every agent control on every screen reads to decide whether
   * it may be pressed. Nothing re-asked: `refresh()` runs at boot, on a target switch and on a
   * sibling tab's broadcast, and an app restart is none of those. The 작업 실행 dialog's 실행 button
   * was simply dead, with no reason on screen, until the page was reloaded.
   *
   * This lived in `LocalAgentSettings` first, which fixed exactly one screen. It belongs here: the
   * state is the store's, and so is the recovery.
   *
   * Only ever re-asks — the app still holds the registration (`knowsYou`), so a session re-opens on
   * the way. A stopped app answers nothing and leaves the target offline, which is the truth.
   */
  async function recoverIfOffline(): Promise<void> {
    // `isRelayKind`, not `isRelayedKind`: the second is the two roads *through the server*, and the
    // one that goes dead when the app restarts is the loopback.
    const kind = selected.value?.kind
    if (!kind || !isRelayKind(kind) || relayReachable.value) return
    if (isAppWindow.value) {
      await reattachAppWindow()
      return
    }
    if (relayNeedsReauth.value) return
    const { useRelayPairingStore } = await import('@/stores/relayPairingStore')
    if ((await useRelayPairingStore().checkApp()) !== 'running') return
    await refresh()
  }

  // The likeliest moment for the app to have been restarted is while this tab was in the
  // background. Never torn down, for the same reason as the channel above.
  if (typeof document !== 'undefined') {
    const onReturn = () => {
      if (document.visibilityState === 'visible') void recoverIfOffline()
    }
    document.addEventListener('visibilitychange', onReturn)
    window.addEventListener('focus', onReturn)
  }

  // ── 진단 (RLY-5-6) ──────────────────────────────────────────────────────────
  //
  // Design §9 asks for four measurements before the flag is turned on for anybody, and the two
  // roads answer them from **different ends**:
  //
  //   `relay-local`  the app's own counters, over `metrics.get` — 명령→첫 이벤트 latency and this
  //                  machine's poll rate are things only the app can see.
  //   `relay-remote` `GET /api/agent/relay/usage`, because a relayed control command's answer rides
  //                  on the device's ack and no browser route serves one (see `refresh` above). What
  //                  the *server* can see is the queue the app has not drained, which is the number
  //                  that matters on that road anyway.
  //   `tauri`        never. There is no relay in that path, and asking would be an IPC call that
  //                  answers nothing.
  //
  // Failures are swallowed to `null`: a tooltip that cannot be filled shows the status alone, and a
  // diagnostic that breaks the thing it is diagnosing is worse than no diagnostic.

  const metrics = ref<AgentTargetMetrics | null>(null)

  async function refreshMetrics(): Promise<void> {
    const target = selected.value
    if (!target || target.kind === 'tauri' || target.kind === 'server') {
      metrics.value = null
      return
    }
    try {
      if (target.kind === 'relay-local') {
        const relay = transport() as LocalRelayTransport | null
        if (!relay) {
          metrics.value = null
          return
        }
        const snapshot = await relay.metrics()
        metrics.value = {
          source: 'app',
          firstEventP95Ms: snapshot.commandToFirstEventP95Ms ?? null,
          pollsPerMinute: snapshot.pollRequestsPerMinute ?? 0,
          pending: (snapshot.outboxPendingItems ?? 0) + (snapshot.acksPending ?? 0),
        }
        return
      }
      const remote = transport() as RemoteRelayTransport | null
      if (!remote) {
        metrics.value = null
        return
      }
      const counters = readUsageCounters(await remote.client.usage())
      metrics.value = counters && {
        source: 'server',
        // The server cannot time the app's first event. What it can time is how long the oldest
        // command has been waiting for one, which is the same question asked from the other side —
        // and it is the number `docs/relay-rollout.md` gates the relay stage on.
        firstEventP95Ms: counters.oldestPendingAgeMs,
        // Not a poll rate: the server counts *its own* requests per minute, which for a browser on
        // this road is the rate the whole session is running at.
        pollsPerMinute: counters.requestsLastMinute,
        pending: counters.queueDepth,
      }
    } catch {
      metrics.value = null
    }
  }

  return {
    appWindow,
    isAppWindow,
    appWindowReason,
    appWindowProber,
    appWindowConnector,
    appWindowRetrier,
    retryAppWindowEnrollment,
    appWindowLevel,
    appWindowDisconnectable,
    appWindowDisconnector,
    disconnectAppWindow,
    pairing,
    clientFactory,
    remoteClientFactory,
    deviceFetcher,
    devices,
    devicesLoaded,
    remoteDevices,
    loadDevices,
    loopbackBlocked,
    viaServerAcknowledged,
    acknowledgeViaServer,
    selectedId,
    capabilities,
    relayCapabilities,
    relayReachable,
    relayChecked,
    relayNeedsReauth,
    targets,
    selected,
    status,
    offline,
    supports,
    transport,
    reportTrouble,
    refresh,
    recoverIfOffline,
    select,
    attachmentHandlesArePaths,
    metrics,
    refreshMetrics,
  }
})

/**
 * `supports` for the gates scattered through the agent stores, which have no store handle at
 * hand. Reads the same state as the store method; separate only so a call site stays one line.
 */
export function agentSupports(feature: AgentFeature): AgentFeatureSupport {
  return useAgentTargetStore().supports(feature)
}

/**
 * The common gate: "can the selected target do this at all". `native` counts as yes — the action
 * exists, it just has to be confirmed on the target computer, and the transport says so by
 * throwing `AgentFeatureUnsupportedError` when it is reached. Silently hiding it would leave the
 * user with no way to learn where to go (design §3).
 */
export function agentCan(feature: AgentFeature): boolean {
  return agentSupports(feature) !== 'unsupported'
}

/** Stable across reloads and unique per deployment, which is what D8 needs it to be. */
export function relayTargetId(paired: Pick<PairedDevice, 'deploymentId'>): string {
  return `relay-local:${paired.deploymentId}`
}

function hasCode(error: unknown, code: string): boolean {
  return !!error && typeof error === 'object' && (error as { code?: string }).code === code
}

if (import.meta.hot) import.meta.hot.accept(acceptHMRUpdate(useAgentTargetStore, import.meta.hot))
