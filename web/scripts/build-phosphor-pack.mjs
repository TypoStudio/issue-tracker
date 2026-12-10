#!/usr/bin/env node
// Phosphor Icons (https://phosphoricons.com) → this app's IconPack generator
//
// Run:     yarn icon-pack:phosphor [weight]
// weight:  regular (default) | thin | light | bold | fill | duotone
// Output:  public/icons/phosphor-<weight>.json — activate it through theme_icon in manifest.json

import { writeFile, mkdir } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const PROJECT_ROOT = resolve(__dirname, '..')

const WEIGHT = process.argv[2] || 'regular'
const PHOSPHOR_BASE = `https://raw.githubusercontent.com/phosphor-icons/core/main/raw/${WEIGHT}`

// Maps app keys to Phosphor icon names (adjust to taste)
const MAP = {
  priority: {
    urgent:   'siren',
    critical: 'warning-octagon',
    high:     'arrow-up',
    medium:   'equals',
    low:      'arrow-down',
  },
  type: {
    bug:         'bug',
    feature:     'star',
    task:        'check-square',
    improvement: 'trend-up',
    research:    'magnifying-glass',
    subtask:     'git-branch',
    question:    'question',
  },
  statusCategory: {
    'todo':   'circle',
    'doing': 'circle-dashed',
    'done':   'check-circle',
  },
  nav: {
    dashboard:         'squares-four',
    issues:            'list-checks',
    timeline:          'chart-bar',
    release:           'package',
    team:              'users',
    settings:          'gear',
    'user-management': 'users-three',
    'my-todo':         'list-bullets',
    'my-in-progress':  'circle-dashed',
  },
  notification: {
    assigned:  'user-plus',
    commented: 'chat-text',
    mentioned: 'at',
  },
  action: {
    search:             'magnifying-glass',
    bell:               'bell',
    logout:             'sign-out',
    plus:               'plus',
    refresh:            'arrows-clockwise',
    'sidebar-collapse': 'sidebar-simple',
    'sidebar-expand':   'sidebar',
    menu:               'list',
    'chevron-down':     'caret-down',
    'chevron-up':       'caret-up',
    'chevron-left':     'caret-left',
    'chevron-right':    'caret-right',
    calendar:           'calendar-blank',
    clock:              'clock',
    alert:              'warning',
    activity:           'pulse',
    edit:               'pencil',
    history:            'clock-counter-clockwise',
    'layout-grid':      'squares-four',
    close:              'x',
    check:              'check',
    save:               'floppy-disk',
    trash:              'trash',
    folder:             'folder',
    tag:                'tag',
    attach:             'paperclip',
    eye:                'eye',
    'eye-off':          'eye-slash',
    send:               'paper-plane-tilt',
    link:               'link',
    list:               'list',
    upload:             'upload-simple',
    'drag-handle':      'dots-six-vertical',
    layers:             'stack',
    'circle-dot':       'record',
    globe:              'globe',
    shield:             'shield',
    key:                'key',
    'file-text':        'file-text',
    'octagon-alert':    'warning-octagon',
    'pie-chart':        'chart-pie',
    'list-checks':      'list-checks',
    'theme-light':      'sun',
    'theme-dark':       'moon',
  },
}

// The per-weight filename suffix for Phosphor's 'fill', 'duotone' and so on
const WEIGHT_SUFFIX = {
  regular:  '',
  thin:     '-thin',
  light:    '-light',
  bold:     '-bold',
  fill:     '-fill',
  duotone:  '-duotone',
}

async function fetchSvg(name) {
  const fname = `${name}${WEIGHT_SUFFIX[WEIGHT] ?? ''}.svg`
  const url = `${PHOSPHOR_BASE}/${fname}`
  const res = await fetch(url)
  if (!res.ok) throw new Error(`fetch ${name} (${WEIGHT}): ${res.status} ${url}`)
  return res.text()
}

function getInner(svg) {
  const m = svg.match(/<svg\b[^>]*>([\s\S]*)<\/svg>/i)
  if (!m) throw new Error('not an svg')
  // Strip hardcoded colors such as fill="#000000" so currentColor takes effect
  return m[1].trim().replace(/\s+fill="(#000000|#000|black)"/gi, '')
}

function getViewBox(svg) {
  const m = svg.match(/viewBox="([^"]+)"/i)
  return m ? m[1] : '0 0 256 256'
}

async function buildGroup(group, names) {
  const out = {}
  for (const [key, iconName] of Object.entries(names)) {
    const raw = await fetchSvg(iconName)
    const inner = getInner(raw)
    const vb = getViewBox(raw)
    if (group === 'priority') {
      // priority keeps a full <svg>, with its own viewBox
      out[key] = `<svg fill="currentColor" viewBox="${vb}" width="10" height="10">${inner}</svg>`
    } else {
      // type and statusCategory emit only a <g>, inserted into the host's <svg viewBox="0 0 24 24">
      const w = Number(vb.split(/\s+/)[2]) || 256
      const scale = +(24 / w).toFixed(6)
      out[key] = `<g fill="currentColor" transform="scale(${scale})">${inner}</g>`
    }
    process.stdout.write(`  ✓ ${group}.${key} → phosphor/${iconName}\n`)
  }
  return out
}

console.log(`[build-phosphor-pack] weight=${WEIGHT}`)
const pack = {
  name: `phosphor-${WEIGHT}`,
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
