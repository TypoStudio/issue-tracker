// Native IPC projections. Field names mirror the Rust serde camelCase DTOs.

export type ConnectionStatus = 'connected' | 'disconnected' | 'paused'

export interface DeploymentView {
  deploymentId: string
  label: string
  addedAt: string
  status: ConnectionStatus
  statusLabel: string
}

export interface SettingsView {
  appVersion: string
  /** Which build of that version (RLY-5-82). The menu bar shows a short form of it. */
  buildId: string | null
  deviceName: string
  installId: string | null
  loopbackPort: number | null
  protectedStoreUnavailable: boolean
  /**
   * Whether this app is in the OS login items (RLY-5-5). Opt-in, default off. `false` also means
   * "the platform would not say", so the checkbox shows unchecked and ticking it reports the real
   * error rather than appearing to work.
   */
  autostart: boolean
  /** IST-86-4: whether the app's windows keep their logins across a restart. */
  keepWindowLogins: boolean
  /** Whether a launch starts in the tray with no window, running only the agent. */
  startInTray: boolean
  /** Where the app's own updates come from. Empty is the public GitHub release. */
  updateAddress: string
  deployments: DeploymentView[]
}

export interface LogLine {
  at: number
  text: string
}

export interface ConfirmView {
  /** Which question this is (S-30). Sent back with the answer so it decides this question only. */
  id: number
  deploymentId: string
  summary: string
  detail: string
  /** S-01: a page asks to approve tools or run an agent unasked; the summary is the question. */
  isElevation: boolean
}

export type AppUpdateState =
  | { state: 'notChecked' | 'latest' | 'notPublished' | 'installing' }
  /** `date` is when it was published (RFC 3339); absent from apps older than 0.3.17. */
  | { state: 'available'; version: string; changes: string | null; date?: string | null; source: string }
  | { state: 'failed'; error: string }

export type UiUpdateState =
  | { state: 'notChecked' | 'notPublished' | 'latest' | 'downloading' }
  /** Verified and stored; it applies at the next launch. */
  | { state: 'ready'; build: number }
  /** Downloaded but it did not start, so the embedded screens are in use until a newer one. */
  | { state: 'skipped'; build: number }
  | { state: 'failed'; error: string }

export interface UpdateStatusView {
  appVersion: string
  /** Which build of that version, shown beside it. */
  buildId: string | null
  uiBuild: number
  /** Whether the screens on show came from a downloaded bundle rather than the executable. */
  uiDownloaded: boolean
  checking: boolean
  checkedAt: string | null
  app: AppUpdateState
  ui: UiUpdateState
}

export type StandaloneStatus =
  | { state: 'stopped' }
  /**
   * `stage` is the server's latest step, `label` its words for it (run contract §2). Absent until
   * the first, and always with a package that reports none; `label` only when the server gave one.
   */
  | { state: 'starting'; stage?: string; label?: { ko?: string; en?: string } }
  | { state: 'running'; origin: string; version: string }
  | { state: 'stopping' }
  | { state: 'failed'; code: string; message: string }
  | { state: 'crashed'; message: string }

export interface StandaloneProgress {
  phase: 'downloading' | 'verifying' | 'unpacking'
  done: number
  total: number
}

export interface StandaloneView {
  installed: boolean
  version: string | null
  status: StandaloneStatus
  /** The install in flight, if any. It answers once finished; this is what the bar reads. */
  installing: boolean
  progress: StandaloneProgress | null
  packageDir: string
  dataDir: string
  dataExists: boolean
  /** A debug build: a local package file may be installed. A release build has no such path. */
  localInstall: boolean
  /** A debug build: the server may run from a source folder (repository root) instead of the package. */
  devSourceAllowed: boolean
  /** The source folder the server runs from, when one is chosen; `dataDir` is then its own folder. */
  devSource: string | null
  /** What the release location last said. */
  release: StandaloneRelease
  /** A deletion is under way. Held by the app, so it is true on a page opened again during one. */
  deleting: boolean
  /** Why the last install or deletion failed, until the next one. */
  lastFailure: StandaloneFailure | null
  /** The performance level the next start uses. */
  resources: StandaloneResources
  /** What the running server made of its level; null when stopped or its package predates levels. */
  appliedResources: StandaloneAppliedResources | null
  /** API tokens an agent outside the app could be using (running, or as last seen). Any keeps the server up. */
  clients: number | null
  /** 소스 설치: running the server from a checkout of the product's own repository. */
  source: SourceView
}

/** One build step of a source install, in the order they run. */
export type SourceStep = 'clone' | 'prepare' | 'node' | 'yarn' | 'rootDeps' | 'serverDeps' | 'apiDeps' | 'web' | 'check'

export interface SourceState {
  dir: string
  /** `cloned`: the app made the folder. `linked`: a checkout the user already had. */
  mode: 'cloned' | 'linked'
  workBranch: string
  upstreamRemote: string
  done: SourceStep[]
  installed: boolean
  /** The server runs from this folder (else from the package). */
  active: boolean
  github: boolean | null
  autoReflect: boolean
  nodeVersion: string | null
  builtFrom: string | null
  migrations: string[]
  lastFetch: string | null
  /** Commits on the official main not yet in the work branch, as of `lastFetch`. */
  behind: number | null
  behindTitles: string[]
  /** The last update, while it can still be taken back. */
  previous: { commit: string; after: string; backup: string | null } | null
}

export interface SourceJob {
  /** `install`, `update`, `rebuild`, `revert`, `git`, `restore`, `remove`. */
  kind: string
  steps: SourceStep[]
  step: SourceStep | null
  done: SourceStep[]
  /** Bytes of a download: [done, total]. */
  progress: [number, number] | null
  log: string[]
  running: boolean
  error: StandaloneFailure | null
  /** An update stopped on a conflict; the merge was taken back. */
  conflict: boolean
}

export interface SourceBackup {
  id: string
  /** `source`, `update`, `agent`, `restore`, `manual`. */
  reason: string
  createdAt: string
  bytes: number
}

export interface SourceView {
  /** This build offers source installs (a product with a source repository). */
  offered: boolean
  /** `owner/name` on GitHub. */
  repo: string
  state: SourceState | null
  job: SourceJob | null
  branch: string | null
  uncommitted: number | null
  /** The source expects another app version (a warning, not a refusal). */
  warning: string | null
  backups: SourceBackup[]
  defaultDir: string
}

export interface SourceRequirements {
  platform: 'macos' | 'windows' | 'linux'
  git: string | null
  gitVersion: string | null
  /** `xcode`: Apple's Command Line Tools. `mingit`: the app downloads it. `manual`: install it yourself. */
  gitInstall: 'xcode' | 'mingit' | 'manual'
  freeBytes: number | null
}

/** What a folder is, for the wizard's location step. */
export interface SourceInspection {
  dir: string
  ok: boolean
  problem: string | null
  branch: string | null
  /** On main or develop (or no branch): work goes on a branch the app makes. */
  protectedBranch: boolean
  /** The branch the work happens on: the folder's own, or one the app makes or reuses. */
  workBranch: string | null
  /** Whether `workBranch` is not the folder's current branch. */
  newWorkBranch: boolean
  uncommitted: number
  officialRemote: string | null
  /** The name an `upstream` remote would be added under. */
  addRemote: string | null
  missing: SourceStep[]
}

/** How much of this computer the server may use. Connections and cache are read for `custom` only. */
export type StandaloneResourceLevel = 'saver' | 'normal' | 'max' | 'custom'

export interface StandaloneResources {
  level: StandaloneResourceLevel
  connections: number
  cacheMb: number
  /** Stop after this many unused minutes: 10, 30 or 60; 0 is 항상 켜 두기. */
  autoStopMinutes: number
}

export interface StandaloneAppliedResources {
  /** A level this app may not know, from a newer package. */
  level: string
  connections: number
  cacheMb: number
}

export interface StandaloneFailure {
  code: string
  detail: string
}

export interface StandaloneChange {
  version: string
  ko: string
  en: string
}

export interface StandaloneRelease {
  state: 'notChecked' | 'latest' | 'update' | 'available' | 'noRelease' | 'unknown'
  latestVersion: string | null
  /** The archive's size in bytes. */
  downloadSize: number | null
  /** False when this app cannot run the published package. */
  compatible: boolean
  /** Newest first: what changed since the installed version, or the latest version's entry. */
  changelog: StandaloneChange[]
}

export type LocalModelTools = 'yes' | 'no' | 'unknown'

/** A LoRA adapter added to a model: each shows as its own model in a conversation's model list. `source`: the Hugging Face repo, or `picked` for a file the user picked. */
export interface LocalModelAdapter {
  id: string
  kind: 'hub' | 'found'
  label: string
  bytes: number
  source: string
  missing: boolean
}

/** A model added to the built-in model. `missing`: its file is gone or changed. `server`: its own server, started by the first conversation that asks for it. */
export interface LocalModelAdded {
  kind: 'pinned' | 'found' | 'hub'
  id: string
  label: string
  bytes: number
  ctx: number
  tools: LocalModelTools
  source: string
  missing: boolean
  engine: 'llama' | 'mlx'
  server: 'stopped' | 'starting' | 'running' | 'failed'
  /** Why its server failed. */
  failure: string | null
  /**
   * What 삭제 does to its file: `deletes_file`; or only the list loses it — `shared_file` (another
   * Ari app uses the file), `found_file` (another program's file), `unsure` (could not tell; kept).
   */
  removal: 'deletes_file' | 'shared_file' | 'found_file' | 'unsure'
  /** The GGUF `general.architecture`, when known: a LoRA fits a model of the same one. */
  arch: string | null
  /** Its quantisation (`Q4_K_M`; `MLX` for the MLX engine), when its file's name or header says. */
  quant: string | null
  /** Up to 8 LoRA adapters; each is its own model name in conversations. */
  adapters: LocalModelAdapter[]
}

/** The built-in model (`localmodel_status`): what this computer can run, and where the download is. */
export interface LocalModelStatus {
  supported: boolean
  /** Why this computer cannot run it. */
  reason: string | null
  ramBytes: number
  freeDiskBytes: number | null
  engine: { tag: string; license: string; installed: boolean }
  /** The MLX engine (Ollama's server), on a Mac with Apple Silicon only: it runs Ollama's MLX models. */
  mlxEngine: { tag: string; license: string; installed: boolean } | null
  models: {
    id: string
    label: string
    bytes: number
    minRamBytes: number
    /** As its file's name says (`Q4_K_M`). */
    quant: string | null
    license: string
    page: string
    fits: boolean
    recommended: boolean
    /** Already in the shared model folder (any Ari app downloaded it): adding it downloads nothing. */
    onDisk?: boolean
  }[]
  /** The default model: the first added. */
  selected: LocalModelAdded | null
  /** Every model added, the default first. Each runs on a server of its own, as many at once as RAM holds. */
  added: LocalModelAdded[]
  /** A download stopped part-way (kept across restarts), while none runs: `localModelDownload(id)` goes on from `received`. */
  paused: { id: string; label: string; received: number; total: number; kind: 'pinned' | 'hub' } | null
  phase:
    | { state: 'unsupported' | 'absent' | 'ready' | 'starting' | 'running' }
    /** `checking`: what an earlier run kept is read back before the download goes on — `received` of `total` of it. */
    | { state: 'downloading'; what: 'engine' | 'model' | 'adapter'; received: number; total: number; checking?: boolean }
    | { state: 'failed'; message: string }
}

/** A model file other tools keep on this computer (`localmodel_found`), used in place. */
export interface LocalModelFoundEntry {
  id: string
  label: string
  source: 'ollama' | 'lmstudio' | 'huggingface' | 'llamacpp' | 'picked' | 'ari'
  bytes: number
  usable: boolean
  reason: null | 'not_gguf' | 'ollama_tensors' | 'projector' | 'adapter' | 'embedding' | 'split' | 'too_large' | 'no_template' | 'small_context'
  ctx: number | null
  quant: string | null
  /** Which engine runs it: `llama` (GGUF) or `mlx` (an Ollama MLX model). */
  engine: 'llama' | 'mlx'
}
export interface LocalModelFound {
  scanned: boolean
  entries: LocalModelFoundEntry[]
}

/** A chat model or LoRA adapter on Hugging Face (any publisher) that fits this computer (`localmodel_hub`). */
export interface LocalModelHubEntry {
  id: string
  label: string
  repo: string
  publisher: string
  bytes: number
  license: string
  page: string
  updated: string
  /** `lora`: an adapter for a model (`quant` is "LoRA", listed whatever the RAM). */
  kind: 'model' | 'lora'
  quant: string
  toolsHint: boolean | null
  /** The GGUF `general.architecture`. */
  arch: string | null
  /** For a LoRA, the model it adapts. */
  baseModel: string | null
}
export interface LocalModelHub {
  /** The search this answers; `null` for the list of what is popular. */
  query: string | null
  fetchedAt: number | null
  failure: string | null
  skipped: number
  entries: LocalModelHubEntry[]
}
