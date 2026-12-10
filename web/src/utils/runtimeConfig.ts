// A setting of this deployment: the value /runtime-config.js gives when the page loads, otherwise
// the one compiled into the bundle.
//
// The compiled value alone ties a bundle to one installation. A prebuilt bundle (the Docker image)
// is the same for everyone who runs it, so the site name and the sign-in client ids have to come
// from where it runs. public/runtime-config.js is the empty default; docker/web-entrypoint.sh
// writes the real one from the container's environment.
export type RuntimeConfigKey = 'siteName' | 'googleClientId' | 'slackClientId' | 'deployLogUrl'

type RuntimeConfig = Partial<Record<RuntimeConfigKey, unknown>>

function loaded(): RuntimeConfig {
  const value = (globalThis as { __ISSUE_TRACKER_CONFIG__?: unknown }).__ISSUE_TRACKER_CONFIG__
  return value && typeof value === 'object' ? (value as RuntimeConfig) : {}
}

export function runtimeSetting(key: RuntimeConfigKey, compiled: string | undefined): string {
  const atRuntime = loaded()[key]
  if (typeof atRuntime === 'string' && atRuntime.trim()) return atRuntime.trim()
  return (compiled || '').trim()
}
