// Password policy (mirrors backend authService.validatePasswordStrength):
// 8+ chars containing letters, digits, and a special character.
export const PASSWORD_MIN = 8

export function isStrongPassword(pw: string): boolean {
  return (
    pw.length >= PASSWORD_MIN &&
    /[a-zA-Z]/.test(pw) &&
    /[0-9]/.test(pw) &&
    /[^a-zA-Z0-9]/.test(pw)
  )
}
