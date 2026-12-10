// Local agent configuration — Runner + project mapping + template wrappers.
// Every call goes through the agent transport and is meaningful only on a reachable execution
// target. Guard with `agentCan(<feature>)` (stores/agentTargetStore) before use — which target is
// selected decides what is reachable, not which shell the page is running in.
//
// The wire types these functions exchange belong to the transport contract
// (`@/agent/transport`). They are re-exported here so the modules that have always imported them
// from this file keep working.

import { AgentFeatureUnsupportedError, getAgentTransport } from '@/agent/transport'
import builtinExecuteTemplate from '@/agent/templates/execute.md?raw'
import { scanReleaseBranches, deployRuleState } from '@/utils/deployRule'
import type {
  BranchResult,
  Candidate,
  CliRunner,
  CliType,
  FileProposal,
  HttpRunner,
  HttpType,
  ProjectMapping,
  Runner,
  RunnerAskArgs,
  SessionSettings,
  StageOptions,
  TaskResult,
  TemplateKind,
} from '@/agent/transport'

export type {
  BranchResult,
  BranchStatus,
  Candidate,
  CliCandidate,
  CliRunner,
  CliType,
  DevStage,
  FileProposal,
  HttpCandidate,
  HttpRunner,
  HttpType,
  IssueGitStatus,
  IssueStage,
  NativeSessionSpec,
  ProjectMapping,
  PushState,
  RemoteBranch,
  RepoStage,
  RepoStatus,
  Runner,
  SessionSettings,
  TaskResult,
  TemplateKind,
  TestResult,
  WorktreeStatus,
} from '@/agent/transport'

// ---------- Runners ----------

export const probeRunners = async () => getAgentTransport().probeRunners()

// Module-level cache — results are reused even on page re-entry. Re-fetched only on explicit refresh.
import { ref as _ref } from 'vue'
const _probeCache = _ref<Candidate[]>([])
const _probeLoaded = _ref(false)
const _probeLoading = _ref(false)
const _probeAt = _ref<number | null>(null)
// Whether the latest scan failed. `loaded` stays true after one good scan, and the items it left
// behind cannot say whether they are still the answer.
const _probeFailed = _ref(false)

export function probeCache() {
  return { items: _probeCache, loaded: _probeLoaded, loading: _probeLoading, at: _probeAt, failed: _probeFailed }
}

export async function refreshProbeCache(): Promise<Candidate[]> {
  _probeLoading.value = true
  try {
    const items = await probeRunners()
    _probeCache.value = items
    _probeLoaded.value = true
    _probeAt.value = Date.now()
    _probeFailed.value = false
    return items
  } catch (e) {
    _probeFailed.value = true
    throw e
  } finally {
    _probeLoading.value = false
  }
}

export async function ensureProbeCache(): Promise<Candidate[]> {
  if (_probeLoaded.value) return _probeCache.value
  return refreshProbeCache()
}

/**
 * The file picker on the machine the agent runs on. Returns **handles**, not paths: the Tauri
 * target's handle happens to be an absolute path, the relay's is an `att_` id (RLY-3-5). Callers
 * keep them opaque and hand them back to `sendPrompt`.
 */
export const pickFiles = async (title?: string, conversationId?: string) =>
  getAgentTransport().pickFiles(title, conversationId)

/** Hands a dropped file to the target — staged to disk (Tauri) or uploaded in chunks (relay). */
export const stageDroppedFile = async (name: string, data: string, options?: StageOptions) =>
  getAgentTransport().stageDroppedFile(name, data, options)

/** Data URL for an attached image, or null when it is not one (or is too big to inline). */
export const readAttachmentPreview = async (handle: string) =>
  getAgentTransport().readAttachmentPreview(handle)

export const listRunners = async () => getAgentTransport().listRunners()
/** One question to a runner, its answer as text (RLY-5-106). */
export const askRunner = async (args: RunnerAskArgs) => getAgentTransport().askRunner(args)
export const addRunner = async (runner: Runner) => getAgentTransport().addRunner(runner)
export const updateRunner = async (id: string, runner: Runner) =>
  getAgentTransport().updateRunner(id, runner)
export const removeRunner = async (id: string) => getAgentTransport().removeRunner(id)
export const testRunner = async (id: string) => getAgentTransport().testRunner(id)
/** What the runner itself says it can be asked for (RLY-5-74). `[]` when it cannot say. */
export const listRunnerModels = async (id: string) => getAgentTransport().listRunnerModels(id)

// ---------- Projects ----------

export const listProjectMappings = async () => getAgentTransport().listProjectMappings()

/**
 * Native folder picker. Resolves to null when the user cancels, which is not an error.
 *
 * Typing an absolute path by hand is where this setting went wrong most often — a typo, a stale
 * path after a move, a path from the other machine. None of those survive a picker.
 */
export const pickFolder = async (title?: string) => getAgentTransport().pickFolder(title)
/**
 * A working folder for the quick chat (IST-6), on whichever computer the target is.
 *
 * A relay puts the dialog up over there and answers a workspace id (kept per organisation, `orgId`);
 * the shell's picker answers here and the path is the handle.
 */
export const pickWorkFolder = async (
  title?: string,
  orgId?: string,
): Promise<{ id: string; name?: string } | null> => {
  const transport = getAgentTransport()
  if (transport.pickWorkFolder) return transport.pickWorkFolder(orgId)
  const path = await transport.pickFolder(title)
  return path ? { id: path, name: path.split(/[\\/]/).filter(Boolean).pop() || path } : null
}
/**
 * Gives a mapping its checkout on whichever computer the target is (RLY-5-53).
 *
 * The shell picks a folder and hands back a path; the relay asks the app to put the dialog up over
 * there and hands back the mapping, because the path never crosses the protocol. Both end with the
 * same thing being true, so the screen calls one function.
 */
export const registerProjectRoot = async (mapping: {
  prefix: string
  orgId?: string
  workspaceId?: string
}) => {
  const transport = getAgentTransport()
  if (transport.registerProjectRoot) return transport.registerProjectRoot(mapping)
  // A shell that owns the disk: the picker answers here and the path is the answer.
  const picked = await transport.pickFolder()
  return picked ? { ...mapping, sourcePath: picked } : null
}
export const setProjectMapping = async (mapping: ProjectMapping) =>
  getAgentTransport().setProjectMapping(mapping)
export const removeProjectMapping = async (prefix: string, orgId?: string) =>
  getAgentTransport().removeProjectMapping(prefix, orgId)

/**
 * What the selected target calls this mapping's checkout (RLY-3-11).
 *
 * The desktop shell answers an absolute path; a relay answers a `wks_` id and never a path, because
 * design §5 keeps those off the protocol. Every caller that used to read `sourcePath` and hand it on
 * as a `cwd` goes through here instead, so neither target has to be special-cased at the call site
 * and neither one is handed the other's kind of handle.
 *
 * `''` when the target has not finished setting the mapping up — see [`mappingIsReady`].
 */
export function mappingTarget(mapping?: ProjectMapping | null): string {
  if (!mapping) return ''
  return mapping.workspaceId || mapping.sourcePath || ''
}

/**
 * Whether work can actually start in this mapping's checkout.
 *
 * Two different facts spelled one way. The shell has a path or it has nothing; a relay always has a
 * `workspaceId` and says separately whether a folder has been chosen for it (`hasRoot`), because the
 * folder is chosen in the dialog on that computer. A caller that tested `sourcePath` alone read every
 * relay mapping as unset — defect D-6, which failed 이슈 작업 outright with
 * `agent.target.unsupported`.
 */
export function mappingIsReady(mapping?: ProjectMapping | null): boolean {
  if (!mapping) return false
  if (mapping.workspaceId) return mapping.hasRoot !== false
  return !!mapping.sourcePath?.trim()
}

/** `fetch` updates remote-tracking refs first — slower, but sees branches pushed elsewhere. */
export const scanIssueGitStatus = async (issueCode: string, fetch = false) =>
  getAgentTransport().scanIssueGitStatus(issueCode, fetch)

/** Changed files and commits per branch. Also finds commits already in the baseline by issue
 *  code, which is the only trace left once a released issue's branch is deleted (IST-20). */
export const scanIssueChanges = async (issueCode: string) =>
  getAgentTransport().scanIssueChanges(issueCode)

/**
 * Coarse stage for many issues at once (issue lists). Reads each repo's refs once instead of
 * a full per-issue scan, and never fetches. Codes whose project prefix has no local mapping
 * are omitted from the result rather than reported as "not started".
 */
/**
 * Every stage scan goes through here, so the deploy branches (IST-115-4) apply to the issue list,
 * 배포관리 and the agent lanes alike. Each project can name its own, so the codes are scanned in
 * groups that share a branch list. An app older than the field refuses it; that group is then
 * scanned again without it, and the settings screen says the app needs an update.
 */
export const scanIssueStages = async (issueCodes: string[]) => {
  const groups = new Map<string, { branches?: string[]; codes: string[] }>()
  for (const code of issueCodes) {
    const branches = scanReleaseBranches(code)
    const key = branches ? JSON.stringify(branches) : ''
    const group = groups.get(key)
    if (group) group.codes.push(code)
    else groups.set(key, { branches, codes: [code] })
  }
  const answers = await Promise.all([...groups.values()].map((g) => scanGroup(g.codes, g.branches)))
  return answers.flat()
}

async function scanGroup(codes: string[], releaseBranches?: string[]) {
  if (!releaseBranches) return getAgentTransport().scanIssueStages(codes)
  try {
    const stages = await getAgentTransport().scanIssueStages(codes, releaseBranches)
    deployRuleState.branchesUnsupported = false
    return stages
  } catch (e) {
    const stages = await getAgentTransport().scanIssueStages(codes)
    // Only now is it the field's fault: the same scan without it went through.
    deployRuleState.branchesUnsupported = true
    console.warn('[agent] release branches refused, using the app default', e)
    return stages
  }
}

// ---------- Session settings ----------

export const getSessionSettings = async () => getAgentTransport().getSessionSettings()
export const setSessionSettings = async (settings: SessionSettings) =>
  getAgentTransport().setSessionSettings(settings)
/**
 * The default working folder over a relay (RLY-5-122): the dialog is on the target computer and
 * the app saves what was chosen. Null on a transport without that road — a shell that owns the disk
 * picks with `pickFolder` and saves the path like any other field.
 */
export const pickDefaultCwd = async (opts: { clear?: boolean } = {}) => {
  const transport = getAgentTransport()
  return transport.pickDefaultCwd ? transport.pickDefaultCwd(opts) : null
}

// ---------- Templates ----------

/**
 * The issue-work brief as it ships (IST-122 W1) — the v1 app's `runtime/templates/execute.md`, kept
 * here because an app on protocol v2 has no templates yet (`tracker.templates`, plan IST-122 §5.3).
 */
const BUILTIN_TEMPLATES: Record<TemplateKind, string> = { execute: builtinExecuteTemplate }

/**
 * The template the issue-work brief is rendered from. A target without templates answers the
 * shipped one, so starting work on an issue does not depend on the app having them.
 */
export const readTemplate = async (kind: TemplateKind = 'execute') => {
  try {
    return await getAgentTransport().readTemplate(kind)
  } catch (error) {
    if (error instanceof AgentFeatureUnsupportedError) return BUILTIN_TEMPLATES[kind]
    throw error
  }
}
export const writeTemplate = async (kind: TemplateKind, content: string) =>
  getAgentTransport().writeTemplate(kind, content)
/** The template as it ships. `readTemplate` returns the edited copy, so it cannot answer this. */
export const readDefaultTemplate = async (kind: TemplateKind = 'execute') => {
  try {
    return await getAgentTransport().readDefaultTemplate(kind)
  } catch (error) {
    if (error instanceof AgentFeatureUnsupportedError) return BUILTIN_TEMPLATES[kind]
    throw error
  }
}

// ---------- Default CLI presets (used when adding runners manually) ----------

/**
 * CLI types that accept a model on the command line, and can therefore be offered a picker.
 *
 * Mirrors `model_flag` in app/src-tauri/src/base/runtime/transports/cli.rs — the sidecar is what actually
 * passes the flag, so a type listed here and not there would give the user a control that does
 * nothing. Both lists were taken from each CLI's own `--help`.
 */
export const CLI_MODEL_FLAG: Partial<Record<CliType, string>> = {
  claude: '--model',
  codex: '--model',
  gemini: '--model',
  antigravity: '--model',
}

/**
 * Models to offer when a registered runner has no list of its own — which is every CLI runner,
 * since the presets ship none and nobody fills them in by hand.
 *
 * Aliases rather than dated ids: `claude --help` documents these as "the latest model", so they
 * stay correct as models are released. Only claude is listed because only its aliases are
 * documented; for the others the model editor is where a list comes from.
 */
export const CLI_MODEL_SUGGESTIONS: Partial<Record<CliType, string[]>> = {
  claude: ['fable', 'opus', 'sonnet', 'haiku'],
}

export const CLI_PRESET_DEFAULTS: Record<CliType, Omit<CliRunner, 'id' | 'name'>> = {
  claude: {
    kind: 'cli', type: 'claude', binary: 'claude',
    argsTemplate: ['-p'], stdinMode: 'stdin', models: [], cwdRequired: true, env: {},
    // claude --output-format json: { result, session_id, ... }
    // resume: claude --resume <id> -p ...
    nativeSession: {
      initArgs: ['--output-format', 'json'],
      resumeArgs: ['--resume', '{{sessionId}}', '-p', '--output-format', 'json'],
      sessionIdJsonPath: 'session_id',
      resultJsonPath: 'result',
    },
  },
  codex: { kind: 'cli', type: 'codex', binary: 'codex', argsTemplate: ['exec', '--cd', '{{cwd}}', '{{prompt}}'], stdinMode: 'arg', models: [], cwdRequired: true, env: {} },
  gemini: { kind: 'cli', type: 'gemini', binary: 'gemini', argsTemplate: ['-p'], stdinMode: 'stdin', models: [], cwdRequired: true, env: {} },
  // Google's agent CLI ships as `agy`, beside the Gemini CLI rather than in place of it
  // (RLY-5-98). `-p` takes the prompt as an argument, and `--output-format json` answers
  // `{ conversation_id, response }` — which is a native session, the same shape claude has.
  antigravity: {
    kind: 'cli', type: 'antigravity', binary: 'agy',
    argsTemplate: ['-p', '{{prompt}}'], stdinMode: 'arg', models: [], cwdRequired: true, env: {},
    nativeSession: {
      initArgs: ['--output-format', 'json'],
      resumeArgs: ['--conversation', '{{sessionId}}', '-p', '{{prompt}}', '--output-format', 'json'],
      sessionIdJsonPath: 'conversation_id',
      resultJsonPath: 'response',
    },
  },
  'cursor-agent': { kind: 'cli', type: 'cursor-agent', binary: 'cursor-agent', argsTemplate: ['{{prompt}}'], stdinMode: 'arg', models: [], cwdRequired: true, env: {} },
  aider: { kind: 'cli', type: 'aider', binary: 'aider', argsTemplate: ['--message', '{{prompt}}', '--yes'], stdinMode: 'arg', models: [], cwdRequired: true, env: {} },
  q: { kind: 'cli', type: 'q', binary: 'q', argsTemplate: ['chat', '{{prompt}}'], stdinMode: 'arg', models: [], cwdRequired: true, env: {} },
  goose: { kind: 'cli', type: 'goose', binary: 'goose', argsTemplate: ['run'], stdinMode: 'stdin', models: [], cwdRequired: true, env: {} },
  plandex: { kind: 'cli', type: 'plandex', binary: 'plandex', argsTemplate: ['new', '{{prompt}}'], stdinMode: 'arg', models: [], cwdRequired: true, env: {} },
  openhands: { kind: 'cli', type: 'openhands', binary: 'openhands', argsTemplate: [], stdinMode: 'stdin', models: [], cwdRequired: true, env: {} },
  gptme: { kind: 'cli', type: 'gptme', binary: 'gptme', argsTemplate: ['{{prompt}}'], stdinMode: 'arg', models: [], cwdRequired: true, env: {} },
  continue: { kind: 'cli', type: 'continue', binary: 'continue', argsTemplate: [], stdinMode: 'stdin', models: [], cwdRequired: true, env: {} },
  custom: { kind: 'cli', type: 'custom', binary: '', argsTemplate: ['{{prompt}}'], stdinMode: 'arg', models: [], cwdRequired: true, env: {} },
}

/** Parse line-by-line "KEY=VALUE" text into a Record. Empty lines and comments (`#`) are ignored. */
export function parseEnvText(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const k = line.slice(0, eq).trim()
    const v = line.slice(eq + 1).trim()
    if (k) out[k] = v
  }
  return out
}

export function stringifyEnv(env?: Record<string, string>): string {
  if (!env) return ''
  return Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n')
}

export const HTTP_PRESET_DEFAULTS: Record<HttpType, Omit<HttpRunner, 'id' | 'name'>> = {
  ollama: { kind: 'http', type: 'ollama', baseUrl: 'http://localhost:11434/v1', models: [] },
  lmstudio: { kind: 'http', type: 'lmstudio', baseUrl: 'http://localhost:1234/v1', models: [] },
  llamacpp: { kind: 'http', type: 'llamacpp', baseUrl: 'http://localhost:8080/v1', models: [] },
  jan: { kind: 'http', type: 'jan', baseUrl: 'http://localhost:1337/v1', models: [] },
  localai: { kind: 'http', type: 'localai', baseUrl: 'http://localhost:8080/v1', models: [] },
  vllm: { kind: 'http', type: 'vllm', baseUrl: 'http://localhost:8000/v1', models: [] },
  llamafile: { kind: 'http', type: 'llamafile', baseUrl: 'http://localhost:8080/v1', models: [] },
  koboldcpp: { kind: 'http', type: 'koboldcpp', baseUrl: 'http://localhost:5001/v1', models: [] },
  'mlx-lm': { kind: 'http', type: 'mlx-lm', baseUrl: 'http://localhost:8080/v1', models: [] },
  oobabooga: { kind: 'http', type: 'oobabooga', baseUrl: 'http://localhost:5000/v1', models: [] },
  'openai-compat': { kind: 'http', type: 'openai-compat', baseUrl: '', models: [] },
  anthropic: {
    kind: 'http', type: 'anthropic', baseUrl: 'https://api.anthropic.com',
    models: ['claude-opus-4-7', 'claude-sonnet-4-6', 'claude-haiku-4-5-20251001'],
  },
}

// ── AIW-5-4: run a project script ────────────────────────────────────────────
// Desktop only. The command is validated against the project's package.json and a fixed
// read/build-only list on the Rust side before anything spawns; a rejected command comes back as
// a thrown error carrying the reason, which is what the user needs to see.

export async function runTask(command: string, cwd: string): Promise<TaskResult> {
  return getAgentTransport().runTask(command, cwd)
}

/** AIW-5-6: what a file change would look like. Writes nothing. */
export async function proposeFileChange(
  cwd: string,
  path: string,
  content: string
): Promise<FileProposal> {
  return getAgentTransport().proposeFileChange(cwd, path, content)
}

/** AIW-5-7: create a branch. Does not check it out, so uncommitted work is never disturbed. */
export async function createBranch(
  cwd: string,
  name: string,
  base?: string
): Promise<BranchResult> {
  return getAgentTransport().createBranch(cwd, name, base ?? null)
}
