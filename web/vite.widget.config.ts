// Build for the loader script only — the one file that runs on a customer's own page.
//
// It ships as a classic script (no modules, no import map) so a `<script src>` tag works on any
// page, however old its build tooling is. Run after the main build: `emptyOutDir: false` keeps the
// app's output in place.
import { fileURLToPath, URL } from 'node:url'
import { readFileSync } from 'node:fs'
import { writeFileSync, readFileSync as read } from 'node:fs'
import { defineConfig, type Plugin } from 'vite'

const pkg = JSON.parse(readFileSync(fileURLToPath(new URL('./package.json', import.meta.url)), 'utf-8'))

// Usage notes carried in the built file itself.
const BANNER = `/*!
 * Simple Issue Tracker — site widget loader (v${pkg.version})
 *
 * WHAT THIS IS
 *   A floating "report an issue" button for a page that is not part of the tracker. Clicking it
 *   opens a panel that files an issue on the tracker, with this page's URL and a screenshot
 *   attached, and shows the issues you already have on this page.
 *
 * INSTALL — one tag, just before </body>. Nothing else to build or bundle.
 *   <script src="https://<tracker-host>/widget.js" data-key="wk_..." async></script>
 *
 *   The src is the tracker's own address, so the widget updates when the tracker does. Get the key
 *   from the tracker under 조직 관리 > 사이트 위젯 (Organization > Site widget); that screen also
 *   prints the finished tag. The site's origin must be on that widget's allowed-origin list or the
 *   panel refuses to render — a copied key alone does nothing.
 *
 * PRIVACY — keep things out of the screenshot
 *   Any element carrying data-it-mask is dropped before the picture is taken:
 *     <td data-it-mask>010-1234-5678</td>
 *   The widget's own DOM is always excluded, so the button never appears in its own screenshot.
 *
 * HOST API — window.ItWidget
 *   ItWidget.open(el?)                                open the panel; pass your own button and the
 *                                                     panel opens beside it instead of the corner
 *   ItWidget.close()
 *   ItWidget.setContext({ tenant: 'acme', build: '…' })  extra fields recorded on every report
 *   ItWidget.mask('.customer-phone, .ssn')            hide by selector when markup cannot be edited
 *   ItWidget.version                                  loader version
 *
 * HOW IT IS PUT TOGETHER
 *   This file only draws the button, collects the page context and takes the screenshot. The panel
 *   is an iframe served from the tracker, and every API call and the session token live inside it —
 *   so no tracker credential is ever stored on this page, and an XSS here cannot reach one.
 *   The two talk over postMessage, each checking the other's origin.
 *
 * WHO SEES WHAT
 *   The panel lists only issues the signed-in viewer reported, is assigned to, or watches. Issues
 *   belonging to other people are not listed and not counted.
 *
 * Source: web/src/widget/loader.ts in the tracker repository.
 */`

// The shipped file is minified, so the loader's own comments are gone. rollup's output.banner does
// not survive this lib+minify combination, so the note is written onto the finished file — it is the
// only documentation anyone reading /widget.js will find, whether that is a developer who inherited
// the page or an agent asked why the button is there.
function prependUsageBanner(): Plugin {
  return {
    name: 'widget-usage-banner',
    closeBundle() {
      const out = fileURLToPath(new URL('./dist/widget.js', import.meta.url))
      try {
        const code = read(out, 'utf-8')
        if (!code.startsWith('/*!')) writeFileSync(out, `${BANNER}\n${code}`)
      } catch { /* nothing was built */ }
    },
  }
}

export default defineConfig({
  plugins: [prependUsageBanner()],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  build: {
    emptyOutDir: false,
    // public/ was copied by the main build, which also put the site name into manifest.json;
    // copying it again here would put the file back without the name.
    copyPublicDir: false,

    // The tag customers paste is `/widget.js`, so the name must not be content-hashed. The deploy
    // script uploads it with no-cache for the same reason.
    lib: {
      entry: fileURLToPath(new URL('./src/widget/loader.ts', import.meta.url)),
      name: 'ItWidget',
      formats: ['iife'],
      fileName: () => 'widget.js',
    },
  },
})
