// Whether this page is served by the Standalone server (IST-86-5): the app's own local server, with
// one account and no mail, no sign-in screen and nothing to publish. Everything that assumes those
// hides itself behind this.
//
// The answer comes from the server (`standalone` in /auth/setup-status, set from the server's own
// environment), not from anything the page could set. It is asked only of an http://127.0.0.1 origin,
// which is the only place a Standalone server can be, so every other deployment does nothing here.

import { ref } from 'vue'

export const isStandalone = ref(false)

/** Settles `isStandalone`. Before the router and the session load, so the first screen is right. */
export async function detectStandalone(): Promise<void> {
  if (typeof location === 'undefined' || location.protocol !== 'http:' || location.hostname !== '127.0.0.1') return
  try {
    const res = await fetch('/api/auth/setup-status', { cache: 'no-store' })
    if (!res.ok) return
    const json = await res.json()
    isStandalone.value = json?.data?.standalone === true
  } catch {
    /* a server that does not answer is not one to hide anything from */
  }
}
