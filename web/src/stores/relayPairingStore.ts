// "이 컴퓨터 연결" — the registration this browser holds for this deployment (RLY-2-4).
//
// One deployment per page (D8: the `deploymentId` *is* this page's origin), so the store keeps one
// registration and one status. What it owns is small on purpose: the flow lives in
// `agent/relay/pairing.ts`, which knows nothing about Vue and is unit-tested without a browser.
// This is where the real server calls are wired in, and where the screen reads the result from.
//
// The status wording is design §2's table: `이 컴퓨터 · 직접 연결` when a session opened,
// `연결 안 됨` otherwise. A remembered registration is *not* reported as connected — the app may
// be shut down since — so it stays `연결 안 됨` until something opens a session with it.

import { defineStore, acceptHMRUpdate } from 'pinia'
import { computed, ref } from 'vue'

import { del, get, post } from '@/api/client'
import { announceRelayChange } from '@/agent/relay/tabs'
import { PROTOCOL_VERSION } from '@/agent/relay/protocol'
import {
  PairingFailure,
  browserLabel,
  browserPairingDeps,
  forgetPairing,
  loadPairing,
  startPairing,
  type EnrolledPairing,
  type FinalizedDevice,
  type PairedDevice,
  type PairingCandidate,
  type PairingDeps,
  type PairingProposalList,
  type PairingStep,
  type RelayManifestInfo,
} from '@/agent/relay/tracker/pairing'

/** The one-line status the settings screen shows. */
export type RelayConnectionStatus = 'unknown' | 'unsupported' | 'disconnected' | 'direct'

/**
 * Whether the relay app is running on *this* computer, as far as this page can tell.
 * `unknown` until the first check, `checking` while one is in flight.
 */
export type RelayAppState =
  | 'unknown'
  | 'checking'
  | 'running'
  /**
   * The app answered, and says it holds no registration for this deployment (RLY-5-52).
   *
   * Its own word for it, from `/v1/health`'s `knowsYou`, rather than something this page worked out
   * from a call that failed while the app happened to be up — which is also what an app that is
   * *restarting* looks like, and acting on it threw away a working pairing.
   */
  | 'forgotten'
  | 'stopped'

/**
 * The app's default loopback port (`app/src-tauri/src/base/transport/local.rs::DEFAULT_PORT`). Before
 * pairing, the page has no other way to learn the port: the app reports it only through a pairing.
 */
export const RELAY_DEFAULT_PORT = 27411

/** How long one port may take to answer before it counts as nobody home. Loopback is sub-ms. */
const APP_PROBE_TIMEOUT_MS = 1500

export const useRelayPairingStore = defineStore('relayPairing', () => {
  const relay = ref<RelayManifestInfo | null>(null)
  const manifestLoaded = ref(false)
  const paired = ref<PairedDevice | null>(null)
  const connected = ref(false)
  const running = ref(false)
  const appState = ref<RelayAppState>('unknown')
  /**
   * The step `connect` was on when it failed. `step` itself is cleared in the `finally` below, but
   * *where* a registration stopped is most of what tells two failures apart — the dialog shows it
   * next to the reason.
   */
  const failedStep = ref<PairingStep | null>(null)
  const step = ref<PairingStep | null>(null)
  const confirmCode = ref('')
  /**
   * The two key fingerprints shown under the code (RLY-4-4, condition C3). They answer the question
   * a bare mismatch cannot — *which* key differs — so they travel with the code rather than instead
   * of it.
   */
  const browserFingerprint = ref('')
  const deviceFingerprint = ref('')
  const expiresAt = ref('')
  /**
   * The proposal the user is being asked about, and the answer's resolver (RLY-4-11).
   *
   * The flow in `agent/relay/pairing.ts` blocks on `options.confirm` until one of these is called,
   * which is what makes the browser's "yes" the thing that authorises the registration. It is a
   * promise rather than a step flag because the confirmation has to *gate* the next call, not follow
   * it — nothing is registered while this is on screen.
   */
  const candidate = ref<PairingCandidate | null>(null)
  let answer: ((ok: boolean) => void) | null = null
  /** The last refusal, kept so the dialog can explain it and offer a retry. */
  const failure = ref<PairingFailure | null>(null)

  /**
   * Whether the entry point may be shown at all (D6 — the server's feature flag).
   *
   * And only when the server relays this build's protocol version (IST-122 W1). A browser learns the
   * app's feature table only after pairing, so it cannot see the `tracker.pairing` row before it is
   * needed; the server's manifest is what it can see. A server that relays v1 only (`[1]`) is one no
   * v2 app pairs with (the v2 app pairs browsers again since IST-122 R).
   */
  const available = computed(
    () =>
      !!relay.value?.enabled &&
      !!relay.value.deploymentOrigin &&
      (relay.value.protocolVersions ?? []).includes(PROTOCOL_VERSION),
  )

  const status = computed<RelayConnectionStatus>(() => {
    if (!manifestLoaded.value) return 'unknown'
    if (!available.value) return 'unsupported'
    return connected.value ? 'direct' : 'disconnected'
  })

  /** The manifest's relay block, fetched once. Silent: this decides whether a button exists. */
  async function loadManifest(): Promise<void> {
    if (manifestLoaded.value) return
    try {
      const manifest = await get<{ relay?: RelayManifestInfo | null }>('/agent/manifest', {
        silent: true,
      })
      relay.value = manifest?.relay ?? null
    } catch {
      // A server that cannot answer its own manifest has no relay to offer.
      relay.value = null
    } finally {
      manifestLoaded.value = true
      const deploymentId = relay.value?.deploymentOrigin
      if (deploymentId) paired.value = loadPairing(deploymentId)
    }
  }

  function deps(): PairingDeps {
    return {
      ...browserPairingDeps(),
      manifest: () => get<{ relay?: RelayManifestInfo | null }>('/agent/manifest', { silent: true }),
      enroll: (body) => post<EnrolledPairing>('/agent/devices/enroll', body),
      listProposals: (pairingId) =>
        get<PairingProposalList>(`/agent/devices/pairings/${pairingId}/proposals`, { silent: true }),
      finalize: (pairingId, deviceKeyId) =>
        post<FinalizedDevice>(`/agent/devices/pairings/${pairingId}/finalize`, { deviceKeyId }),
      revokeDevice: async (deviceId) => {
        await del(`/agent/devices/${deviceId}`)
      },
    }
  }

  /** The user says the two codes match. Resolves the question the flow is blocked on. */
  function confirmCandidate(): void {
    candidate.value = null
    const resolve = answer
    answer = null
    resolve?.(true)
  }

  /** The user says they do not, or closes the dialog. Nothing has been registered at this point. */
  function rejectCandidate(): void {
    candidate.value = null
    const resolve = answer
    answer = null
    resolve?.(false)
  }

  /** Runs the whole registration. Resolves to the device, or `null` when it was refused. */
  async function connect(options: { remember: boolean }): Promise<PairedDevice | null> {
    if (running.value) return null
    running.value = true
    failure.value = null
    failedStep.value = null
    confirmCode.value = ''
    browserFingerprint.value = ''
    deviceFingerprint.value = ''
    expiresAt.value = ''
    try {
      const device = await startPairing(deps(), {
        remember: options.remember,
        deviceName: browserLabel(),
        confirm: (next) =>
          new Promise<boolean>((resolve) => {
            candidate.value = next
            answer = resolve
          }),
        onStep: (next, info) => {
          step.value = next
          if (info?.confirmCode) confirmCode.value = info.confirmCode
          if (info?.browserFingerprint) browserFingerprint.value = info.browserFingerprint
          if (info?.deviceFingerprint) deviceFingerprint.value = info.deviceFingerprint
          if (info?.expiresAt) expiresAt.value = info.expiresAt
        },
      })
      paired.value = device
      connected.value = true
      // Point this tab at the computer it has just registered (RLY-5-37).
      //
      // Capabilities are only read for the *selected* target, and a selection is not implied by a
      // pairing — so without this the runner, mapping and template settings stayed hidden behind
      // `canConfigure` after a successful connection, with no picker on that screen to fix it.
      //
      // This tab only. The broadcast below tells the others a pairing exists; deciding what they
      // are pointed at is theirs, because swapping a target under a running conversation would send
      // the next message to another computer (RLY-5-2).
      //
      // `reselect`: a re-pairing keeps the target id, and a plain `select` of the current id
      // returns without doing anything — which left the transport of the *previous* registration
      // in place, and its first call refused (RLY-5-42).
      try {
        const { useAgentTargetStore, relayTargetId } = await import('@/stores/agentTargetStore')
        await useAgentTargetStore().select(relayTargetId(device), { reselect: true })
      } catch {
        // The target store refused or is not loaded: the registration still stands, and the picker
        // on the sessions screen can still point at it.
      }
      // RLY-5-2. A pairing is stored per origin and shared by every tab, so the sibling tabs have a
      // relay target they do not know about yet. They re-read it themselves; the message is the
      // fact, not the record.
      announceRelayChange('paired')
      return device
    } catch (e) {
      failedStep.value = step.value
      failure.value =
        e instanceof PairingFailure
          ? e
          : new PairingFailure('SERVER', (e as Error)?.message ?? String(e))
      connected.value = false
      return null
    } finally {
      running.value = false
      step.value = null
      // A run that ended for any other reason must not leave the question on screen, and must not
      // leave a promise nobody will ever resolve.
      rejectCandidate()
    }
  }

  /**
   * Asks the app's `GET /v1/health` whether it is running. That route is the one plaintext answer
   * the loopback gives, needs no session, and echoes this page's origin in CORS even before any
   * pairing (`transport/guard.rs` exempts it from the known-deployment check), so a fresh browser
   * can ask it too.
   *
   * The remembered port is tried first, then the default. An app that could not bind 27411 fell
   * back to an OS-assigned port, which an unpaired page cannot discover — that case reads as
   * `stopped`, and the pairing deep link still reaches the app.
   */
  async function checkApp(): Promise<RelayAppState> {
    appState.value = 'checking'
    const ports = [...new Set([paired.value?.loopbackPort, RELAY_DEFAULT_PORT])].filter(
      (port): port is number => typeof port === 'number' && port > 0,
    )
    for (const port of ports) {
      const abort = new AbortController()
      const timer = setTimeout(() => abort.abort(), APP_PROBE_TIMEOUT_MS)
      try {
        const response = await fetch(`http://127.0.0.1:${port}/v1/health`, {
          method: 'GET',
          signal: abort.signal,
        })
        if (response.ok) {
          // An older app answers `{ ok: true }` with no `knowsYou`. Absent is not `false`: treating
          // it as such would report every such app as having forgotten this browser.
          const body = (await response.json().catch(() => null)) as { knowsYou?: unknown } | null
          appState.value = body?.knowsYou === false ? 'forgotten' : 'running'
          // The app was asked and said it holds no registration for this origin, so this browser is
          // not connected — and the record saying otherwise goes (RLY-5-91).
          //
          // It used to be dropped only inside `agentTargetStore`'s catch, which needs *another*
          // call to fail first: after revoking every browser in the app, a tab that was merely
          // sitting there went on showing a connection until something else broke. `knowsYou` is
          // the definitive answer RLY-5-52 asked for, and this is where it arrives.
          if (appState.value === 'forgotten' && paired.value) {
            dropStalePairing(paired.value.deploymentId)
          }
          return appState.value
        }
      } catch {
        // Refused, blocked or timed out: nobody on this port. Try the next one.
      } finally {
        clearTimeout(timer)
      }
    }
    appState.value = 'stopped'
    return appState.value
  }

  /**
   * A registration this browser held was dropped because the app would not honour it any more
   * (RLY-5-46). Read by the settings card, which says so once and then clears it.
   *
   * Kept apart from `forget()` on purpose: the user pressing 연결 해제 already knows what they did,
   * and a notice explaining it would be noise.
   */
  const staleCleared = ref(false)

  /**
   * Drops a registration the app is refusing, without being asked (RLY-5-46).
   *
   * Only ever called when the app **answered** `/v1/health` and then refused to open a session: it
   * is up, it read its registry before it started listening, and it does not have this browser in
   * it. There is no state in which that record works again — the way back is to pair, which mints a
   * new browser key — so keeping it only produces a screen that claims 연결됨 while nothing works,
   * which is what this was reported as three times over.
   *
   * Not silent: `staleCleared` puts one line on the card. Re-pairing is *not* done automatically
   * and cannot be — design §6 has the user compare a six-digit code and approve on the computer
   * itself, which is the whole point of the step.
   */
  function dropStalePairing(deploymentId: string): void {
    // Named by the caller rather than read off `relay`, which is the manifest: the manifest is
    // loaded by whichever screen got there first, and a record that cannot be cleared because a
    // fetch has not returned is the bug this is here to remove.
    if (!deploymentId) return
    forgetPairing(deploymentId)
    if (paired.value?.deploymentId === deploymentId) paired.value = null
    connected.value = false
    failure.value = null
    staleCleared.value = true
    announceRelayChange('logged-out')
  }

  /** Drops the remembered registration. The device itself is revoked on the server, separately. */
  function forget(): void {
    const deploymentId = relay.value?.deploymentOrigin
    if (deploymentId) forgetPairing(deploymentId)
    paired.value = null
    connected.value = false
    failure.value = null
    // The relay target has just stopped existing for every tab of this browser. One that kept it
    // selected would send commands into a registration that is gone (RLY-5-2).
    announceRelayChange('logged-out')
    // …and this tab does not hear its own broadcast, so it re-reads the pairing itself — which is
    // what takes the runner and mapping settings off the screen after 연결 해제 (RLY-5-42).
    void import('@/stores/agentTargetStore')
      .then(({ useAgentTargetStore }) => useAgentTargetStore().refresh())
      .catch(() => {})
  }

  return {
    relay,
    manifestLoaded,
    paired,
    connected,
    running,
    appState,
    step,
    failedStep,
    confirmCode,
    browserFingerprint,
    deviceFingerprint,
    expiresAt,
    candidate,
    failure,
    available,
    status,
    loadManifest,
    checkApp,
    staleCleared,
    dropStalePairing,
    connect,
    confirmCandidate,
    rejectCandidate,
    forget,
  }
})

if (import.meta.hot) import.meta.hot.accept(acceptHMRUpdate(useRelayPairingStore, import.meta.hot))
