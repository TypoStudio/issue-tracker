// IST-83: per-action "in flight" state for buttons that call the server.
//
//   const busy = useBusy()
//   const save = () => busy.run('save', async () => (await issueStore.updateIssue(...)) === true)
//   <button :disabled="busy.is('save')" @click="save"><BusySlot :state="busy.state('save')"><svg …/></BusySlot></button>
//
// run() ignores a second call with the same key while the first is still running, so a double
// click sends one request. When the action resolves truthy the key turns 'done' (the spinner
// becomes a check, see BusySlot.vue) for DONE_MS; a falsy result — cancelled, nothing changed — just clears it.
// Errors propagate to the caller unchanged.
// The top progress bar is driven by the requests themselves — don't pass `silent` on a
// user-initiated call; `silent` is for background polling and auto-sync only.
import { reactive, getCurrentScope, onScopeDispose } from 'vue'

export type BusyState = 'busy' | 'done' | null

const DONE_MS = 3000

export function useBusy() {
  const states = reactive(new Map<string, Exclude<BusyState, null>>())
  const timers = new Map<string, ReturnType<typeof setTimeout>>()

  const clearTimer = (key: string) => {
    clearTimeout(timers.get(key))
    timers.delete(key)
  }
  if (getCurrentScope()) onScopeDispose(() => timers.forEach((t) => clearTimeout(t)))

  const is = (key: string) => states.get(key) === 'busy'
  const state = (key: string): BusyState => states.get(key) ?? null

  const run = async <T>(key: string, fn: () => Promise<T>): Promise<T | undefined> => {
    if (is(key)) return undefined
    clearTimer(key)
    states.set(key, 'busy')
    let result: T
    try {
      result = await fn()
    } catch (e) {
      states.delete(key)
      throw e
    }
    if (result) {
      states.set(key, 'done')
      timers.set(key, setTimeout(() => { timers.delete(key); states.delete(key) }, DONE_MS))
    } else {
      states.delete(key)
    }
    return result
  }

  return { is, state, run }
}
