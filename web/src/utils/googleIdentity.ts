// Google Identity Services (GIS) loader.
// GIS renders the sign-in button in an iframe and hands the ID token back through a callback,
// so signing in needs neither a popup window nor a full-page redirect.
// Types are declared here because GIS ships no type package.

export interface GoogleIdConfig {
  client_id: string
  callback: (res: { credential?: string }) => void
  auto_select?: boolean
  cancel_on_tap_outside?: boolean
  use_fedcm_for_prompt?: boolean
  use_fedcm_for_button?: boolean
  context?: 'signin' | 'signup' | 'use'
}

export interface GoogleIdButtonOptions {
  type?: 'standard' | 'icon'
  theme?: 'outline' | 'filled_blue' | 'filled_black'
  size?: 'small' | 'medium' | 'large'
  text?: 'signin_with' | 'signup_with' | 'continue_with' | 'signin'
  shape?: 'rectangular' | 'pill' | 'circle' | 'square'
  logo_alignment?: 'left' | 'center'
  width?: number
  locale?: string
}

export interface GoogleIdApi {
  initialize(config: GoogleIdConfig): void
  renderButton(parent: HTMLElement, options: GoogleIdButtonOptions): void
  prompt(): void
  cancel(): void
  disableAutoSelect(): void
}

const GSI_SRC = 'https://accounts.google.com/gsi/client'
let loading: Promise<GoogleIdApi> | null = null

function existingApi(): GoogleIdApi | undefined {
  return (window as any).google?.accounts?.id
}

// Resolves with `google.accounts.id`. Rejects when the script can't load (offline, blocked by an
// extension or a corporate proxy) — callers fall back to the redirect flow in that case.
export function loadGoogleIdentity(): Promise<GoogleIdApi> {
  if (loading) return loading
  loading = new Promise<GoogleIdApi>((resolve, reject) => {
    const ready = existingApi()
    if (ready) { resolve(ready); return }
    const script = document.createElement('script')
    script.src = GSI_SRC
    script.async = true
    script.onload = () => {
      const api = existingApi()
      if (api) resolve(api)
      else { loading = null; reject(new Error('GIS loaded without accounts.id')) }
    }
    script.onerror = () => { loading = null; reject(new Error('GIS script failed to load')) }
    document.head.appendChild(script)
  })
  return loading
}
