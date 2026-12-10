// The single source for the site name, used by the intro logo and document title.
// Each installation sets it through VITE_SITE_NAME in .env, falling back to a default.
export const SITE_NAME =
  (import.meta.env.VITE_SITE_NAME as string | undefined)?.trim() || 'Simple Issue Tracker'

// The first word, uppercased, for the intro logo. E.g. "Simple Issue Tracker" → "SIMPLE"
export const SITE_LOGO_WORD = (SITE_NAME.toUpperCase().split(/\s+/)[0] || '')
