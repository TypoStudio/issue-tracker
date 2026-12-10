#!/usr/bin/env node
// Lucide Icons (https://lucide.dev) → this app's IconPack generator
//
// Run:     yarn icon-pack:lucide
// Output:  public/icons/lucide.json — activate it through theme_icon in manifest.json
//
// Lucide uses a 24x24 viewBox and a currentColor stroke, so its icons drop straight into
// our host template (<svg viewBox="0 0 24 24">) with no scaling.

import { writeFile, mkdir } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const PROJECT_ROOT = resolve(__dirname, '..')

const LUCIDE_BASE = 'https://raw.githubusercontent.com/lucide-icons/lucide/main/icons'

const MAP = {
  priority: {
    urgent:   'siren',
    critical: 'octagon-alert',
    high:     'arrow-up',
    medium:   'equal',
    low:      'arrow-down',
  },
  type: {
    bug:         'bug',
    feature:     'star',
    task:        'square-check',
    improvement: 'trending-up',
    research:    'search',
    subtask:     'git-branch',
    question:    'circle-question-mark',
  },
  statusCategory: {
    'todo':   'circle',
    'doing': 'loader-circle',
    'done':   'check-check',
  },
  nav: {
    dashboard:         'layout-dashboard',
    issues:            'list-checks',
    timeline:          'chart-gantt',
    release:           'package',
    team:              'users',
    settings:          'settings',
    'user-management': 'users-round',
    'my-todo':         'list-todo',
    'my-in-progress':  'loader-circle',
  },
  notification: {
    assigned:  'user-plus',
    commented: 'message-square',
    mentioned: 'at-sign',
  },
  action: {
    search:             'search',
    bell:               'bell',
    logout:             'log-out',
    plus:               'plus',
    refresh:            'refresh-cw',
    'sidebar-collapse': 'panel-left-close',
    'sidebar-expand':   'panel-left-open',
    menu:               'menu',
    'chevron-down':     'chevron-down',
    'chevron-up':       'chevron-up',
    'chevron-left':     'chevron-left',
    'chevron-right':    'chevron-right',
    calendar:           'calendar',
    clock:              'clock',
    alert:              'triangle-alert',
    activity:           'activity',
    edit:               'pencil',
    history:            'history',
    'layout-grid':      'layout-grid',
    close:              'x',
    check:              'check',
    save:               'save',
    trash:              'trash-2',
    folder:             'folder',
    tag:                'tag',
    attach:             'paperclip',
    eye:                'eye',
    'eye-off':          'eye-off',
    send:               'send',
    link:               'link',
    list:               'list',
    upload:             'upload',
    'drag-handle':      'grip-vertical',
    layers:             'layers',
    'circle-dot':       'circle-dot',
    globe:              'globe',
    shield:             'shield',
    key:                'key',
    'file-text':        'file-text',
    'octagon-alert':    'octagon-alert',
    'pie-chart':        'chart-pie',
    'list-checks':      'list-checks',
    'theme-light':      'sun',
    'theme-dark':       'moon',
  },
}

async function fetchSvg(name) {
  const url = `${LUCIDE_BASE}/${name}.svg`
  const res = await fetch(url)
  if (!res.ok) throw new Error(`fetch ${name}: ${res.status} ${url}`)
  return res.text()
}

function getInner(svg) {
  const m = svg.match(/<svg\b[^>]*>([\s\S]*)<\/svg>/i)
  if (!m) throw new Error('not an svg')
  return m[1].trim()
}

async function buildGroup(group, names) {
  const out = {}
  for (const [key, iconName] of Object.entries(names)) {
    const raw = await fetchSvg(iconName)
    const inner = getInner(raw)
    if (group === 'priority') {
      // a full <svg> — the priority cell hosts its own SVG
      out[key] = `<svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="10" height="10">${inner}</svg>`
    } else {
      // type / statusCategory / nav / notification — the host already sets viewBox=0 0 24 24, so emit the inner markup plus Lucide's standard attributes
      out[key] = `<g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${inner}</g>`
    }
    process.stdout.write(`  ✓ ${group}.${key} → lucide/${iconName}\n`)
  }
  return out
}

console.log(`[build-lucide-pack]`)
const pack = {
  name: 'lucide',
  priority:       await buildGroup('priority', MAP.priority),
  type:           await buildGroup('type', MAP.type),
  statusCategory: await buildGroup('statusCategory', MAP.statusCategory),
  nav:            await buildGroup('nav', MAP.nav),
  notification:   await buildGroup('notification', MAP.notification),
  action:         await buildGroup('action', MAP.action),
}

const outDir = resolve(PROJECT_ROOT, 'public', 'icons')
await mkdir(outDir, { recursive: true })

const jsonPath = resolve(outDir, `${pack.name}.json`)
await writeFile(jsonPath, JSON.stringify(pack, null, 2) + '\n')
console.log(`✓ ${jsonPath}`)
