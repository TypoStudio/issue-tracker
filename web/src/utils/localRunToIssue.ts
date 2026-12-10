// AIW-5-5 — run a project script and record the result on the issue, in one step.
//
// The two halves already existed and stayed unconnected: `run_task` produces the outcome on the
// user's machine, `attach_run_result` records it on the server, and nothing joined them. That gap
// is where the value leaks — a test run that only ever appears in one person's terminal is
// exactly the evidence the rest of the team never sees.
//
// Deliberately a plain function rather than an agent tool. The model can call the two tools
// itself; this is for the button a person presses, where a dropped second step would silently
// lose the result.

import { runTask, type TaskResult } from '@/utils/localAgent'
import { post } from '@/api/client'

export interface RunAndAttachResult {
  task: TaskResult
  attached: boolean
  attachError: string | null
}

/**
 * @param issueCode  Where the result is recorded.
 * @param command    Checked against the project's own scripts on the Rust side before spawning.
 * @param cwd        Must be inside a registered project source.
 * @param kind       How the comment labels the run.
 */
export async function runTaskAndAttach(
  issueCode: string,
  command: string,
  cwd: string,
  kind: 'test' | 'build' | 'script' | 'lint' | 'other' = 'test'
): Promise<RunAndAttachResult> {
  // Throws if the command or directory is not allowed — that failure belongs to the caller, who
  // needs to show the reason rather than record a run that never happened.
  const task = await runTask(command, cwd)

  const log = [task.stdout, task.stderr].filter(Boolean).join('\n')

  try {
    await post('/agent/intents', {
      intent: 'attach_run_result',
      params: {
        issueCode,
        kind,
        command: task.command,
        exitCode: task.exitCode ?? undefined,
        log: log || undefined,
        durationMs: task.durationMs,
        summary: task.timedOut ? '시간 초과로 중단됨' : undefined,
      },
    })
    return { task, attached: true, attachError: null }
  } catch (e: any) {
    // The run happened; only the record failed. Returning the result anyway lets the caller show
    // the output and offer a retry rather than discarding work that already ran.
    return { task, attached: false, attachError: e?.message || 'attach failed' }
  }
}
