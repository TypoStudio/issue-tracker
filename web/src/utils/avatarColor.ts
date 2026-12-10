// Picks a deterministic avatar color from a seed string such as a name or email. It's the default
// when the user hasn't chosen a color, so the same person always gets the same one.
// The palette and hash are kept identical to the backend's (authService.colorFromSeed).
const AVATAR_PALETTE = [
  '#e0544e', '#e8743b', '#d9883e', '#c8a23a', '#7ea63f',
  '#46a06e', '#3aa6a0', '#3f8fce', '#5a6fd1', '#8a5fd1',
  '#c25bb5', '#d65a8a', '#7a8290', '#5f9ea0', '#b07d4f',
]

export function colorFromSeed(seed: string | undefined | null): string {
  const s = String(seed || '')
  let h = 5381
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0
  return AVATAR_PALETTE[h % AVATAR_PALETTE.length] as string
}
