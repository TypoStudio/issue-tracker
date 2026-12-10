// Reads the computed value of the active theme's CSS color tokens (--primary-500 and friends).
// For places that can't use a CSS variable directly — an input[type=color] default, or a palette —
// it computes at call time and returns a hex, so a theme change carries through.
const HEX_RE = /^#([0-9a-f]{6}|[0-9a-f]{3})$/i

export function themeHex(token: string, fallback = '#4f90cc'): string {
  if (typeof window === 'undefined') return fallback
  const v = getComputedStyle(document.documentElement).getPropertyValue(token).trim()
  return HEX_RE.test(v) ? v : fallback
}

// The theme's primary color, used as the color picker's default.
export const themePrimaryHex = () => themeHex('--primary-500')
