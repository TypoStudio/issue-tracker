import { fileURLToPath, URL } from 'node:url'
import { readFileSync, writeFileSync } from 'node:fs'

import { defineConfig, loadEnv, type Plugin } from 'vite'
import UnoCSS from 'unocss/vite'
import vue from '@vitejs/plugin-vue'
import vueJsx from '@vitejs/plugin-vue-jsx'
import vueDevTools from 'vite-plugin-vue-devtools'

const pkg = JSON.parse(readFileSync(fileURLToPath(new URL('./package.json', import.meta.url)), 'utf-8'))

// .env / .env.local are not in process.env while this config is evaluated, so load them
// here to let file-based envs (e.g. VITE_PROXY_TARGET) drive the dev proxy too.
const fileEnv = loadEnv(process.env.NODE_ENV || 'development', fileURLToPath(new URL('.', import.meta.url)), 'VITE_')

// VITE_SITE_NAME in .env is the single source for the site name. manifest.json doesn't carry name or
// short_name (only the theme and icon catalogs); this plugin injects the env value into both the dev
// server's responses and the build output.
function injectManifestName(): Plugin {
  const src = fileURLToPath(new URL('./public/manifest.json', import.meta.url))
  let siteName = 'Simple Issue Tracker'
  let outDir = 'dist'
  const withName = (raw: string) => {
    const m = JSON.parse(raw)
    return JSON.stringify({ name: siteName, short_name: siteName, ...m }, null, 2)
  }
  return {
    name: 'inject-manifest-name',
    configResolved(cfg) {
      siteName = (cfg.env.VITE_SITE_NAME as string | undefined)?.trim() || siteName
      outDir = cfg.build.outDir
    },
    // Substitutes the %VITE_SITE_NAME% token in index.html. Vite's built-in %ENV% substitution only fires when
    // VITE_SITE_NAME is defined, so the fallback siteName is always injected when the env is unset — keeping
    // the literal from shipping and showing up (in both dev and build).
    transformIndexHtml(html) {
      return html.replace(/%VITE_SITE_NAME%/g, siteName)
    },
    configureServer(server) {
      // Middleware registered directly in configureServer runs before Vite's built-in static/public middleware.
      server.middlewares.use((req, res, next) => {
        if ((req.url || '').split('?')[0] !== '/manifest.json') return next()
        try {
          res.setHeader('Content-Type', 'application/json')
          res.end(withName(readFileSync(src, 'utf-8')))
        } catch {
          next()
        }
      })
    },
    closeBundle() {
      const out = fileURLToPath(new URL(`./${outDir}/manifest.json`, import.meta.url))
      try {
        writeFileSync(out, withName(readFileSync(out, 'utf-8')))
      } catch { /* publicDir disabled, and the like — ignore */ }
    },
  }
}

// The site widget is installed as `<script src="<tracker>/widget.js">`, and that URL has to work in
// development too — otherwise the only way to try the widget is to build and deploy. The production
// file is an IIFE bundle produced by vite.widget.config.ts; here the same path serves a one-line
// classic script that pulls the module entry through Vite's own transform pipeline, so edits to
// src/widget/* show up on reload. The loader finds its own <script> tag by src (document.currentScript
// is null inside a dynamic import), so it still reads data-key and resolves the tracker origin.
function serveWidgetLoaderInDev(): Plugin {
  return {
    name: 'serve-widget-loader-dev',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if ((req.url || '').split('?')[0] !== '/widget.js') return next()
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8')
        res.setHeader('Cache-Control', 'no-store')
        // The host page is a different origin from the dev server.
        res.setHeader('Access-Control-Allow-Origin', '*')
        // The specifier must be absolute to THIS server: the script runs on the customer's page,
        // where a root-relative path would resolve against their origin and 404.
        const host = req.headers.host || 'localhost:5173'
        const proto = (req.headers['x-forwarded-proto'] as string) || 'http'
        // Same note the built file carries, so /widget.js explains itself in development too.
        res.end(
          `/*! Simple Issue Tracker — site widget loader (dev)\n`
          + ` * Install: <script src="${proto}://${host}/widget.js" data-key="wk_..." async></script>\n`
          + ` * Key: 조직 관리 > 사이트 위젯. The page's origin must be on that widget's allowed list.\n`
          + ` * data-it-mask on an element keeps it out of the screenshot.\n`
          + ` * window.ItWidget: open() close() setContext(obj) mask(selector) version\n`
          + ` * Built file carries the full note; source is web/src/widget/loader.ts.\n */\n`
          + `import('${proto}://${host}/src/widget/loader.ts')\n`,
        )
      })
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    UnoCSS(),
    vue(),
    vueJsx(),
    vueDevTools(),
    injectManifestName(),
    serveWidgetLoaderInDev(),
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url))
    },
  },
  server: {
    // The widget loader is fetched as a module by a page on a different origin (the customer's
    // admin page), so dev-server assets have to be readable cross-origin. Dev only.
    cors: true,
    // Self-hosted setups reach the app through arbitrary hostnames (.local, an IP) in S3_PUBLIC_ENDPOINT and
    // FRONT_URL, so Vite's default host blocking (everything but localhost) is lifted. Dev server only, so there's no exposure.
    allowedHosts: true,
    // colima and Docker volume mounts don't propagate inotify change events, so HMR doesn't work. When
    // running in a container (VITE_USE_POLLING=true) it switches to polling so changes come through.
    watch: process.env.VITE_USE_POLLING === 'true'
      ? { usePolling: true, interval: 300 }
      : undefined,
    // Proxies /api to the backend on the same origin, paired with VITE_API_URL=/api — no CORS and no hardcoded IP:port.
    // The target comes from the env: docker compose uses the service name api:4000, a host-side yarn dev uses localhost:4000.
    proxy: {
      '/api': {
        target: process.env.VITE_PROXY_TARGET || fileEnv.VITE_PROXY_TARGET || 'http://localhost:4000',
        changeOrigin: true,
      },
    },
  },
  build: {
    rollupOptions: {
      // Two documents: the app, and the site widget's panel. The panel is a separate entry so an
      // iframe on a customer's admin page does not pull in the whole tracker bundle.
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        widget: fileURLToPath(new URL('./widget.html', import.meta.url)),
      },
    },
  },
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
})
