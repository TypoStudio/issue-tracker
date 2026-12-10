// The single source for the site name, used by the intro logo and document title.
// Each installation sets it through VITE_SITE_NAME in .env, or at run time through
// /runtime-config.js (a prebuilt bundle such as the Docker image), falling back to a default.
import { runtimeSetting } from './runtimeConfig'

export const SITE_NAME =
  runtimeSetting('siteName', import.meta.env.VITE_SITE_NAME as string | undefined) || 'Simple Issue Tracker'

// The first word, uppercased, for the intro logo. E.g. "Simple Issue Tracker" → "SIMPLE"
export const SITE_LOGO_WORD = (SITE_NAME.toUpperCase().split(/\s+/)[0] || '')
