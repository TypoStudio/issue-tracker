// The site widget loader — the only file that runs on the customer's own page.
//
// It is deliberately thin: a button, a badge, the screenshot, and a postMessage pipe to the panel.
// Everything that needs a session or an API call happens inside the panel iframe, which runs on the
// tracker origin. The host page therefore never holds a tracker token, and an XSS there cannot
// steal one.
//
// Installed as:
//   <script src="https://<tracker>/widget.js" data-key="wk_…" async></script>

import { domToBlob, domToCanvas } from 'modern-screenshot'
import { isWidgetMessage, type PageContext, type PanelToLoader } from './protocol'

// Replaced at build time. Guarded with typeof because the dev server serves this module outside an
// html entry, where the define substitution does not run — an undeclared identifier would throw.
declare const __APP_VERSION__: string | undefined
const VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev'
const ROOT_ID = 'it-widget-root'
const MASK_ATTR = 'data-it-mask'
const MAX_CAPTURE_WIDTH = 1600
// The panel fades and does nothing else. No movement, no scaling, and no animated resize — every
// one of those reads as the panel still settling, which is time spent waiting to read what was just
// clicked. The fade only keeps it from appearing out of nowhere.
const FADE_MS = 90

// Resolved from this script's own src, so the panel is always loaded from the tracker that served
// the loader — never from anything the host page can influence.
const script = (document.currentScript as HTMLScriptElement | null)
  || document.querySelector<HTMLScriptElement>('script[src*="widget.js"][data-key]')
const trackerOrigin = script ? new URL(script.src, location.href).origin : ''
const widgetKey = script?.dataset.key || ''
// RLY-3-9. Present only when the tracker's org has the relay enabled, and it is the deployment
// origin to name in the deep link. This file gets no other relay capability: it cannot reach the
// loopback API, it holds no keys, and the link it builds can do exactly one thing — open a tab.
const relayDeployment = script?.dataset.relay || ''

let iframe: HTMLIFrameElement | null = null
let host: HTMLElement | null = null
let button: HTMLButtonElement | null = null
let badge: HTMLElement | null = null
let panelReady = false
let open = false
let extra: Record<string, string> = {}
const queued: unknown[] = []

// ── page context ──

function pageContext(): PageContext {
  return {
    url: location.href,
    title: document.title || '',
    viewport: `${window.innerWidth}x${window.innerHeight}`,
    ua: navigator.userAgent,
    extra: Object.keys(extra).length ? extra : undefined,
  }
}

// ── screenshot ──
//
// Two ways to take one, because "what was on screen" and "this one broken thing" are different
// reports. Both exclude the widget's own DOM — otherwise every report arrives with a picture of the
// report button — and both drop elements the host marked with data-it-mask, which is how a customer
// keeps personal data out of an image that is about to leave their browser.
//
// The render target is <body>, not <html>: modern-screenshot works by cloning the element into an
// SVG foreignObject, and the document element is not a reliable subject for that. <body> already
// spans the scrolled page, which is what "whole page" means here.
type CaptureMode = 'full' | 'region'

interface Rect { x: number; y: number; w: number; h: number }

function captureOptions() {
  return {
    backgroundColor: getComputedStyle(document.body).backgroundColor || '#ffffff',
    filter: (node: Node) => {
      if (!(node instanceof Element)) return true
      if (node.id === ROOT_ID) return false
      return !node.hasAttribute(MASK_ATTR)
    },
  }
}

function captureScale() {
  return Math.min(1, MAX_CAPTURE_WIDTH / Math.max(1, document.body.scrollWidth))
}

// Capture failures are reported rather than swallowed: a screenshot that silently does not appear
// is indistinguishable from a broken button, and the host page's console is where a developer
// installing the widget will look.
function captureFailed(where: string, err: unknown): null {
  console.warn(`[it-widget] ${where} 실패`, err)
  return null
}

// A blob is not proof of a picture. On a heavy page — a dashboard full of charts, a tainted canvas —
// the renderer hands back something the browser then refuses to decode, and the report carries a
// broken-image icon instead of a screenshot. Decode it once here; anything that fails counts as a
// failed capture, which the panel already knows how to say out loud.
async function decodable(blob: Blob | null, where: string): Promise<Blob | null> {
  if (!blob || blob.size === 0) return captureFailed(where, 'empty blob')
  const url = URL.createObjectURL(blob)
  try {
    await new Promise<void>((resolve, reject) => {
      const probe = new Image()
      probe.onload = () => (probe.naturalWidth > 0 ? resolve() : reject(new Error('zero width')))
      probe.onerror = () => reject(new Error('decode failed'))
      probe.src = url
    })
    return blob
  } catch (err) {
    return captureFailed(where, err)
  } finally {
    URL.revokeObjectURL(url)
  }
}

async function captureFull(): Promise<Blob | null> {
  try {
    const blob = await domToBlob(document.body, { scale: captureScale(), ...captureOptions() })
    return await decodable(blob, '전체 페이지 캡처')
  } catch (err) {
    return captureFailed('전체 페이지 캡처', err)
  }
}

// A dragged rectangle. The page is rendered once and then cropped, rather than rendering the
// element under the cursor: a selection rarely lines up with one element, and the user is pointing
// at a region of the screen, not at a node.
async function captureRegion(rect: Rect): Promise<Blob | null> {
  try {
    const source = await domToCanvas(document.body, { scale: captureScale(), ...captureOptions() })
    // Derive the ratio from what was actually produced instead of assuming the scale was honoured,
    // and place the crop relative to <body>'s own page origin (margins move it off 0,0).
    const ratio = source.width / Math.max(1, document.body.scrollWidth)
    const bodyBox = document.body.getBoundingClientRect()
    const originX = bodyBox.left + window.scrollX
    const originY = bodyBox.top + window.scrollY

    const out = document.createElement('canvas')
    out.width = Math.max(1, Math.round(rect.w * ratio))
    out.height = Math.max(1, Math.round(rect.h * ratio))
    const ctx = out.getContext('2d')
    if (!ctx) return captureFailed('영역 캡처', 'no 2d context')
    ctx.drawImage(
      source,
      Math.round((rect.x - originX) * ratio), Math.round((rect.y - originY) * ratio),
      out.width, out.height,
      0, 0, out.width, out.height,
    )
    const cropped = await new Promise<Blob | null>(resolve => out.toBlob(resolve, 'image/png'))
    return await decodable(cropped, '영역 캡처')
  } catch (err) {
    return captureFailed('영역 캡처', err)
  }
}

// Drag overlay. Resolves with the selected rectangle in document coordinates, or null if the user
// pressed Escape or clicked without dragging.
//
// Pointer events with a capture, not mouse events on the overlay: with the pointer captured the
// drag keeps tracking when the cursor leaves the overlay or the window, which a mouseup listener on
// the overlay alone would miss — and a missed mouseup leaves the page stuck under a dim layer.
function pickRegion(): Promise<Rect | null> {
  return new Promise(resolve => {
    const overlay = document.createElement('div')
    Object.assign(overlay.style, {
      position: 'fixed', top: '0', left: '0', right: '0', bottom: '0',
      cursor: 'crosshair', zIndex: '2147483647',
      background: 'rgba(0,0,0,.28)', touchAction: 'none', userSelect: 'none',
      opacity: '0', transition: `opacity ${FADE_MS}ms ease`,
    } as Partial<CSSStyleDeclaration>)

    const box = document.createElement('div')
    Object.assign(box.style, {
      position: 'fixed', display: 'none', border: '2px solid #336dfc',
      background: 'rgba(51,109,252,.16)', pointerEvents: 'none',
    } as Partial<CSSStyleDeclaration>)

    const hint = document.createElement('div')
    hint.textContent = '\uc601\uc5ed\uc744 \ub4dc\ub798\uadf8\ud558\uc138\uc694 · ESC \ucde8\uc18c'
    Object.assign(hint.style, {
      position: 'fixed', top: '16px', left: '50%', transform: 'translateX(-50%)',
      background: '#1c2024', color: '#fff', font: '500 12px/1 system-ui, sans-serif',
      padding: '8px 12px', borderRadius: '8px', pointerEvents: 'none',
    } as Partial<CSSStyleDeclaration>)

    overlay.appendChild(box)
    overlay.appendChild(hint)
    host?.appendChild(overlay)
    // Next frame, so the browser has a starting opacity to animate from.
    requestAnimationFrame(() => { overlay.style.opacity = '1' })

    let startX = 0, startY = 0, dragging = false

    const finish = (rect: Rect | null) => {
      document.removeEventListener('keydown', onKey, true)
      overlay.remove()
      resolve(rect)
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); finish(null) } }
    const draw = (x: number, y: number) => {
      box.style.display = 'block'
      box.style.left = `${Math.min(startX, x)}px`
      box.style.top = `${Math.min(startY, y)}px`
      box.style.width = `${Math.abs(x - startX)}px`
      box.style.height = `${Math.abs(y - startY)}px`
    }

    overlay.addEventListener('pointerdown', (e: PointerEvent) => {
      e.preventDefault()
      dragging = true
      startX = e.clientX; startY = e.clientY
      overlay.setPointerCapture(e.pointerId)
      draw(e.clientX, e.clientY)
    })
    overlay.addEventListener('pointermove', (e: PointerEvent) => { if (dragging) draw(e.clientX, e.clientY) })
    overlay.addEventListener('pointerup', (e: PointerEvent) => {
      if (!dragging) return finish(null)
      dragging = false
      const w = Math.abs(e.clientX - startX)
      const h = Math.abs(e.clientY - startY)
      // A click, not a drag.
      if (w < 8 || h < 8) return finish(null)
      finish({
        x: Math.min(startX, e.clientX) + window.scrollX,
        y: Math.min(startY, e.clientY) + window.scrollY,
        w, h,
      })
    })
    overlay.addEventListener('pointercancel', () => finish(null))
    document.addEventListener('keydown', onKey, true)
  })
}

// Resolves after the browser has had a chance to paint. The renderer blocks the main thread once it
// starts, so without this the notice is attached and never drawn.
const painted = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))

// The panel stays on screen while the picture is taken. It never lands in the result — the capture
// filter drops the whole widget root — and leaving it up is what lets its own "캡처하는 중…" be seen.
// Only the region drag hides it, and only for as long as the user needs to reach the page beneath.
async function sendCapture(mode: CaptureMode = 'full') {
  const wasOpen = open
  try {
    let blob: Blob | null = null
    if (mode === 'region') {
      fadePanel(false)
      const rect = await pickRegion()
      fadePanel(wasOpen)
      if (!rect) {
        // Cancelled: keep whatever the form already had, and let the panel drop its progress state.
        post({ it: 1, type: 'capture-cancelled' })
        return
      }
      await painted()
      blob = await captureRegion(rect)
    } else {
      // A frame for the panel to draw its progress line before the renderer takes the main thread.
      await painted()
      blob = await captureFull()
    }
    post({ it: 1, type: 'screenshot', payload: { blob, failed: blob === null } })
  } finally {
    fadePanel(wasOpen)
  }
}

// ── panel plumbing ──

function post(message: unknown) {
  if (!panelReady || !iframe?.contentWindow) {
    queued.push(message)
    return
  }
  iframe.contentWindow.postMessage(message, trackerOrigin)
}

function flushQueue() {
  while (queued.length) {
    const message = queued.shift()
    iframe?.contentWindow?.postMessage(message, trackerOrigin)
  }
}

function ensureIframe() {
  if (iframe) return
  iframe = document.createElement('iframe')
  iframe.src = `${trackerOrigin}/widget.html?key=${encodeURIComponent(widgetKey)}`
  iframe.title = 'issue widget'
  iframe.setAttribute('allowtransparency', 'true')
  Object.assign(iframe.style, {
    position: 'fixed', right: '20px', bottom: '84px', width: '420px', height: '520px',
    maxWidth: 'calc(100vw - 40px)',
    // Two thirds of the viewport: enough to read a list without the panel becoming the page.
    maxHeight: 'min(66vh, calc(100vh - 120px))', border: '0', borderRadius: '12px',
    boxShadow: '0 12px 40px rgba(0,0,0,.24)', background: 'transparent',
    zIndex: '2147483646', colorScheme: 'normal',
    // Hidden by opacity rather than display: the panel is loaded up front so it can answer "is
    // anything I reported here fixed?" for the badge, and a display:none iframe cannot measure its
    // own content — which is what the height below is set from.
    opacity: '0', pointerEvents: 'none',
    transition: `opacity ${FADE_MS}ms ease-out`,
    willChange: 'opacity',
  } as Partial<CSSStyleDeclaration>)
  host?.appendChild(iframe)
}

// Opacity + a small rise, never display: the panel has to stay measurable, and a fade reads as the
// panel arriving rather than appearing out of nowhere. pointer-events follows the fade so a
// faded-out panel cannot swallow clicks meant for the page underneath.
function fadePanel(visible: boolean) {
  if (!iframe) return
  iframe.style.opacity = visible ? '1' : '0'
  iframe.style.pointerEvents = visible ? 'auto' : 'none'
}

// The panel opens next to whatever opened it. A host that puts its own button in the header expects
// the panel under that button, not floating up from the far corner; anchoring is what makes the two
// read as one control. Flips to whichever side has room and stays inside the viewport.
const PANEL_WIDTH = 420
const PANEL_GAP = 8

// What the panel is currently anchored to, so a resize can re-place it rather than leaving it
// pinned to coordinates the anchor has moved away from.
let lastAnchor: Element | null = null
// While the panel has the window, its own height reports are ignored — it is filling the screen,
// not sizing to its content.
let expanded = false

// Marking up a screenshot in a 420px column is not marking up anything. The panel asks for the
// window and gives it back when it is done.
const EXPAND_MARGIN = 16
function expandPanel(on: boolean) {
  if (!iframe) return
  expanded = on
  // The button sits above everything by design, which while expanded means it sits on top of the
  // panel's own footer. Visibility rather than display, so the badge keeps whatever state setBadge
  // last gave it.
  if (button) button.style.visibility = on ? 'hidden' : 'visible'
  if (badge) badge.style.visibility = on ? 'hidden' : 'visible'
  if (on) {
    // The size is spelled out in pixels because an <iframe> is a replaced element: pinning left and
    // right with `width: auto` does not stretch it, it falls back to the intrinsic 300x150 — which
    // is exactly the doll-sized panel this was meant to avoid. clientWidth/Height rather than vw/vh
    // so a page with a scrollbar does not get a sliver of horizontal scroll.
    const doc = document.documentElement
    Object.assign(iframe.style, {
      left: `${EXPAND_MARGIN}px`, top: `${EXPAND_MARGIN}px`, right: 'auto', bottom: 'auto',
      width: `${Math.max(320, doc.clientWidth - EXPAND_MARGIN * 2)}px`,
      height: `${Math.max(320, doc.clientHeight - EXPAND_MARGIN * 2)}px`,
      maxWidth: 'none', maxHeight: 'none',
    } as Partial<CSSStyleDeclaration>)
    return
  }
  Object.assign(iframe.style, {
    right: 'auto', bottom: 'auto',
    width: `${PANEL_WIDTH}px`, maxWidth: 'calc(100vw - 40px)',
    maxHeight: 'min(66vh, calc(100vh - 120px))',
  } as Partial<CSSStyleDeclaration>)
  positionPanel(lastAnchor)
  // The panel re-measures and sends a height for the restored width.
  post({ it: 1, type: 'open' })
}

// An element the host hid with CSS, or one that has been re-rendered away, still answers
// getBoundingClientRect — with an empty box at the origin. Anchoring to that put the panel in the
// top-left corner, nowhere near what the user pressed.
function boxOf(el: Element | null): DOMRect | null {
  if (!el) return null
  const rect = el.getBoundingClientRect()
  return rect.width || rect.height ? rect : null
}

// Nothing to anchor to: back to the corner the panel is built in, next to where the button would be.
function cornerPanel() {
  if (!iframe) return
  Object.assign(iframe.style, {
    left: 'auto', top: 'auto', right: '20px', bottom: '84px',
    maxHeight: 'min(66vh, calc(100vh - 120px))',
  } as Partial<CSSStyleDeclaration>)
}

function positionPanel(anchor: Element | null) {
  if (!iframe) return
  const margin = 12
  const rect = boxOf(anchor) || boxOf(button)
  if (!rect) return cornerPanel()
  const width = Math.min(PANEL_WIDTH, window.innerWidth - margin * 2)

  // Right edges line up, then pulled back inside the window.
  const left = Math.max(margin, Math.min(rect.right - width, window.innerWidth - width - margin))
  iframe.style.left = `${Math.round(left)}px`
  iframe.style.right = 'auto'

  // Below the anchor when it sits in the upper half of the screen, above it otherwise.
  if (rect.top < window.innerHeight / 2) {
    iframe.style.top = `${Math.round(rect.bottom + PANEL_GAP)}px`
    iframe.style.bottom = 'auto'
    iframe.style.maxHeight = `min(66vh, ${Math.round(window.innerHeight - rect.bottom - PANEL_GAP - margin)}px)`
  } else {
    iframe.style.bottom = `${Math.round(window.innerHeight - rect.top + PANEL_GAP)}px`
    iframe.style.top = 'auto'
    iframe.style.maxHeight = `min(66vh, ${Math.round(rect.top - PANEL_GAP - margin)}px)`
  }
}

function showPanel(show: boolean, anchor?: Element | null) {
  open = show
  ensureIframe()
  if (show) {
    lastAnchor = anchor ?? null
    positionPanel(lastAnchor)
  }
  fadePanel(show)
  if (show) {
    post({ it: 1, type: 'context', payload: pageContext() })
    post({ it: 1, type: 'open' })
    // The panel asks for the shot when the form appears. Taking one here as well meant the first
    // report had a screenshot and the second, written without reopening the panel, had none.
  }
}

// ── desktop bridge ──
//
// Inside the desktop shell this page is an `ext-*` window, which is granted exactly one command.
// Everywhere else the button simply does not appear.
interface TauriGlobal { core?: { invoke?: (cmd: string, args?: unknown) => Promise<unknown> } }
function tauriInvoke(): ((cmd: string, args?: unknown) => Promise<unknown>) | null {
  const w = window as unknown as { __TAURI__?: TauriGlobal; __TAURI_INTERNALS__?: unknown }
  return w.__TAURI__?.core?.invoke || null
}

// ── relay bridge (RLY-3-9) ──
//
// Outside the desktop shell there is no bridge to a window, and there must not be one: giving a
// third-party page a way into the relay app's loopback API is exactly what the design refuses. So
// the page gets a deep link instead. It carries the issue, the page context as *text*, and the
// origin this page claims to be — and the app treats every one of those as a claim. Nothing here
// starts a conversation; the text lands in a composer on the tracker and the user presses send.
//
// The link is the whole surface. No token, no key, no command.
const MAX_DRAFT_BYTES = 2048

/** Trims to `max` **bytes** of UTF-8, which is the cap the relay app applies on the way in. */
function capBytes(value: string, max: number): string {
  const encoder = new TextEncoder()
  if (encoder.encode(value).length <= max) return value
  let out = value
  while (out.length && encoder.encode(out).length > max) out = out.slice(0, -1)
  return out
}

/**
 * The `sitk://draft` link for this page, or null when there is nothing to make one from.
 *
 * An issue code is required: the app refuses a link without one, and a link that is silently
 * dropped is the failure mode design §3 rules out — so the button is not offered without it.
 */
function relayDraftUrl(payload: { issueCode?: string; selection?: string }): string | null {
  if (!relayDeployment || !payload.issueCode) return null
  const context = pageContext()
  const body = [
    payload.selection?.trim(),
    context.title ? `${context.title}\n${context.url}` : context.url,
  ]
    .filter(Boolean)
    .join('\n\n')
  const query = new URLSearchParams({
    deployment: relayDeployment,
    issue: payload.issueCode,
    text: capBytes(body, MAX_DRAFT_BYTES),
    source: location.origin,
  })
  return `sitk://draft?${query.toString()}`
}

/** Whether this page can hand a context to an agent at all — the desktop bridge or the deep link. */
function agentAvailable(): boolean {
  return !!tauriInvoke() || !!relayDeployment
}

async function openAgent(payload: { issueCode?: string; selection?: string }) {
  const invoke = tauriInvoke()
  if (!invoke) {
    const url = relayDraftUrl(payload)
    // Assigning `location` rather than opening a window: an unregistered scheme leaves the page
    // where it is, and a popup blocker has no say in a protocol hand-off.
    if (url) location.href = url
    return
  }
  const context = pageContext()
  await invoke('widget_open_agent', {
    payload: {
      trackerOrigin,
      key: widgetKey,
      hostOrigin: location.origin,
      pageUrl: context.url,
      pageTitle: context.title,
      issueCode: payload.issueCode ?? null,
      selection: payload.selection ?? null,
    },
  }).catch((e: unknown) => console.warn('[it-widget] widget_open_agent 실패', e))
}

// ── chrome ──

function mount() {
  host = document.createElement('div')
  host.id = ROOT_ID
  host.setAttribute(MASK_ATTR, '')
  document.body.appendChild(host)

  button = document.createElement('button')
  button.type = 'button'
  button.setAttribute('aria-label', 'issue widget')
  Object.assign(button.style, {
    position: 'fixed', right: '20px', bottom: '20px', width: '52px', height: '52px',
    borderRadius: '50%', border: '0', cursor: 'pointer', background: '#336dfc', color: '#fff',
    boxShadow: '0 6px 20px rgba(0,0,0,.28)', zIndex: '2147483647',
    display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0',
    transition: `transform ${FADE_MS}ms ease, box-shadow ${FADE_MS}ms ease`,
  } as Partial<CSSStyleDeclaration>)
  button.addEventListener('pointerenter', () => {
    if (button) button.style.transform = 'scale(1.06)'
  })
  button.addEventListener('pointerleave', () => {
    if (button) button.style.transform = 'scale(1)'
  })
  // lucide `ticket-check`. Inlined rather than read from the app's icon pack: this file runs on the
  // customer's page and must not fetch anything beyond the panel.
  button.innerHTML = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">'
    + '<path d="M2 9a3 3 0 1 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 1 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z"/>'
    + '<path d="m9 12 2 2 4-4"/></svg>'
  button.addEventListener('click', () => showPanel(!open, button))
  host.appendChild(button)

  badge = document.createElement('span')
  Object.assign(badge.style, {
    position: 'fixed', right: '14px', bottom: '54px', minWidth: '18px', height: '18px',
    padding: '0 5px', borderRadius: '9px', background: '#e5484d', color: '#fff',
    font: '600 11px/18px system-ui, sans-serif', textAlign: 'center', display: 'none',
    zIndex: '2147483647', pointerEvents: 'none',
    opacity: '0', transition: `opacity ${FADE_MS}ms ease`,
  } as Partial<CSSStyleDeclaration>)
  host.appendChild(badge)

  // The panel is created up front but stays hidden: it needs a session to answer "is anything I
  // reported on this page fixed?", and that answer is the badge.
  // The panel is built when the browser is next idle, not while the host page is still loading.
  // It is a whole second application; starting it inline made it compete with the page it is
  // supposed to be reporting on. A click before then builds it on the spot (showPanel).
  // …but with a deadline. Idle can be a long way off on a busy page, and the panel is what fetches
  // the list — leaving it unbuilt means the first click waits for a whole application to start.
  // Built by then either way, it is warm and the list is already loaded when the button is pressed.
  const start = () => {
    ensureIframe()
    post({ it: 1, type: 'context', payload: pageContext() })
  }
  if (window.requestIdleCallback) window.requestIdleCallback(start, { timeout: 1500 })
  else setTimeout(start, 300)
}

function setBadge(count: number, dot: boolean) {
  if (!badge) return
  const show = dot || count > 0
  if (show) {
    if (dot) {
      badge.textContent = ''
      Object.assign(badge.style, { minWidth: '10px', height: '10px', padding: '0', borderRadius: '5px' })
    } else {
      badge.textContent = String(count > 99 ? '99+' : count)
      Object.assign(badge.style, { minWidth: '18px', height: '18px', padding: '0 5px', borderRadius: '9px' })
    }
    badge.style.display = 'block'
    requestAnimationFrame(() => { if (badge) badge.style.opacity = '1' })
  } else {
    badge.style.opacity = '0'
    // Leave the element in place until the fade has run; hiding it immediately would cut it off.
    setTimeout(() => { if (badge && badge.style.opacity === '0') badge.style.display = 'none' }, FADE_MS)
  }
}

window.addEventListener('resize', () => {
  if (expanded) expandPanel(true)
  else if (open) positionPanel(lastAnchor)
})

// ── message pump ──

window.addEventListener('message', (event: MessageEvent) => {
  if (event.origin !== trackerOrigin) return
  if (!isWidgetMessage(event.data)) return
  const message = event.data as PanelToLoader
  switch (message.type) {
    case 'ready':
      panelReady = true
      iframe?.contentWindow?.postMessage(
        {
          it: 1,
          type: 'hello',
          payload: {
            key: widgetKey,
            hostOrigin: location.origin,
            desktop: !!tauriInvoke(),
            agent: agentAvailable(),
          },
        },
        trackerOrigin,
      )
      flushQueue()
      break
    case 'expand':
      expandPanel(!!message.payload?.on)
      break
    case 'resize':
      if (expanded) break
      if (iframe && message.payload?.height) {
        iframe.style.height = `${Math.min(message.payload.height, window.innerHeight - 120)}px`
      }
      break
    case 'recapture':
      void sendCapture(message.payload?.mode === 'region' ? 'region' : 'full')
      break
    case 'badge':
      setBadge(message.payload?.count || 0, !!message.payload?.dot)
      break
    case 'open-agent':
      void openAgent(message.payload || {})
      break
    case 'close':
      showPanel(false)
      break
  }
})

// ── public API ──

const api = {
  version: VERSION,
  /** Optionally anchored to the element that opened it — a host's own button, say. */
  open: (anchor?: Element | null) => showPanel(true, anchor ?? null),
  close: () => showPanel(false),
  /** Extra fields the host wants on every report (tenant, internal user id, build number…). */
  setContext: (values: Record<string, string>) => {
    extra = { ...extra, ...values }
    post({ it: 1, type: 'context', payload: pageContext() })
  },
  /** Blank an element out of the screenshot without editing its markup. */
  mask: (selector: string) => {
    document.querySelectorAll(selector).forEach(el => el.setAttribute(MASK_ATTR, ''))
  },
}
;(window as unknown as { ItWidget: typeof api }).ItWidget = api

if (!widgetKey || !trackerOrigin) {
  console.warn('[it-widget] data-key 가 없어 위젯을 띄우지 않습니다')
} else if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', mount, { once: true })
} else {
  mount()
}
