import { ref } from 'vue'

export interface IconPlugin {
  priorityIcon?: (priority: string) => string | undefined
  statusCatIcon?: (status: string) => string | undefined
  categoryIcon?: (cat: string) => string | undefined
  typeIcon?: (type: string) => string | undefined
  navIcon?: (key: string) => string | undefined
  notificationIcon?: (key: string) => string | undefined
  actionIcon?: (key: string) => string | undefined
}

// JSON-serializable icon pack shape (for runtime loading)
export interface IconPack {
  name?: string
  priority?: Record<string, string>          // priority key → SVG inner/HTML
  type?: Record<string, string>              // type key → SVG inner/HTML
  status?: Record<string, string>            // status key (e.g. 'done') → SVG inner
  statusCategory?: Record<string, string>    // category name (e.g. 'done') → SVG inner
  nav?: Record<string, string>               // sidebar nav key (e.g. 'dashboard') → SVG inner
  notification?: Record<string, string>      // notification type (e.g. 'assigned') → SVG inner
  action?: Record<string, string>            // action button (e.g. 'search', 'plus', 'refresh') → SVG inner
}

const _plugin = ref<IconPlugin>({})

export function installIconPlugin(plugin: Partial<IconPlugin>): void {
  _plugin.value = { ..._plugin.value, ...plugin }
}

export function getIconPlugin(): IconPlugin {
  return _plugin.value
}

export function clearIconPlugin(): void {
  _plugin.value = {}
}

export function applyIconPack(pack: IconPack): void {
  installIconPlugin({
    priorityIcon: pack.priority ? (p) => pack.priority![p] : undefined,
    typeIcon: pack.type ? (k) => pack.type![k] : undefined,
    statusCatIcon: pack.status ? (s) => pack.status![s] : undefined,
    categoryIcon: pack.statusCategory ? (c) => pack.statusCategory![c] : undefined,
    navIcon: pack.nav ? (k) => pack.nav![k] : undefined,
    notificationIcon: pack.notification ? (k) => pack.notification![k] : undefined,
    actionIcon: pack.action ? (k) => pack.action![k] : undefined,
  })
}

export async function loadIconPack(url: string): Promise<IconPack> {
  const res = await fetch(url, { cache: 'no-cache' })
  if (!res.ok) throw new Error(`Failed to load icon pack: ${res.status} ${url}`)
  const pack = (await res.json()) as IconPack
  applyIconPack(pack)
  return pack
}
