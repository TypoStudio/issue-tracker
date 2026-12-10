// Panel entry. A standalone Vue app, not the tracker SPA: no router, no Pinia, no i18n bundle —
// it is loaded inside a customer's page and should carry only what that panel needs.
// The app's utility layer, so the panel's controls are literally the tracker's controls
// (btn / field / pill / dropdown-item — see uno.config.ts shortcuts), theme variables included.
import 'virtual:uno.css'
// The same stylesheet the app loads. It carries the pieces the shortcuts deliberately leave out —
// pill tones, .markup-body typography, the element reset in base.css — so a control here renders
// identically to the one in the tracker instead of merely resembling it.
import '@/assets/main.scss'
import { createApp } from 'vue'
import { i18n } from '@/i18n'
import PanelApp from './PanelApp.vue'

// The theme supplies every colour the panel uses. The manifest is the app's single catalogue, so
// the panel reads the default from there rather than hardcoding a stylesheet name.
async function applyTheme() {
  try {
    const res = await fetch('/manifest.json', { cache: 'no-cache' })
    const manifest = await res.json()
    const id = manifest.theme_default
    const theme = (manifest.themes || []).find((t: { id: string }) => t.id === id) || (manifest.themes || [])[0]
    if (!theme?.path) return
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.href = theme.path
    document.head.appendChild(link)
    document.documentElement.setAttribute('data-theme', manifest.theme_default_mode || 'light')
    await new Promise<void>(resolve => { link.onload = () => resolve(); link.onerror = () => resolve() })
  } catch { /* the panel still renders, with the browser's default colours */ }
}

// RichEditor and MentionDropdown call useI18n(), so the app's i18n has to be installed here even
// though the panel's own strings come from ./i18n. That is the cost of using the real editor.
applyTheme().finally(() => { createApp(PanelApp).use(i18n).mount('#widget-panel') })
