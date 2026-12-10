// @vitest-environment happy-dom
//
// One app card on the downloads page (IST-86-2).
//
// The relay app was replaced by the desktop app (Simple Issue Tracker), published under the desktop record, so the page draws a
// single block from `desktopApp`. A leftover `relayApp` on the org (published before the merge)
// must not bring the old second block back.

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'

let relayOn = true

vi.mock('@/api/client', () => ({
  get: vi.fn(async (path: string) =>
    path === '/agent/manifest' ? { relay: { enabled: relayOn } } : {},
  ),
  post: vi.fn(async () => ({})),
  patch: vi.fn(async () => ({})),
  del: vi.fn(async () => ({})),
  pendingRequests: { value: 0 },
}))
// The page asks the shell what is installed; in a browser there is no shell.
vi.mock('@/utils/tauri', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/tauri')>()),
  isTauri: () => false,
  appUpdateError: { value: '' },
}))

const DESKTOP = { version: '0.3.0', macUrl: 'https://cdn.test/app.dmg', winUrl: '', releaseNotesUrl: '' }
const RELAY = { version: '0.1.22', macUrl: 'https://cdn.test/relay.dmg', winUrl: '', releaseNotesUrl: '' }

beforeEach(() => {
  setActivePinia(createPinia())
  relayOn = true
  // The size probe is a HEAD request per link; nothing here asserts on it.
  vi.stubGlobal('fetch', vi.fn(async () => ({ headers: { get: () => null } })))
})

async function mountDownloads(relayApp: unknown = RELAY): Promise<VueWrapper> {
  const { useOrgStore } = await import('@/stores/orgStore')
  const { i18n } = await import('@/i18n')
  i18n.global.locale.value = 'ko'
  const DownloadsView = (await import('@/views/DownloadsView.vue')).default

  const orgStore = useOrgStore()
  orgStore.activeOrgId = 'org_1'
  orgStore.memberships = [
    { orgId: 'org_1', slug: 'acme', name: 'Acme', orgRole: 'owner', desktopApp: DESKTOP, relayApp },
  ] as never
  vi.spyOn(orgStore, 'fetchMemberships').mockResolvedValue(undefined as never)

  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'home', component: { template: '<div />' } },
      { path: '/settings/org', name: 'settings-org', component: { template: '<div />' } },
    ],
  })
  await router.push('/')
  await router.isReady()

  const wrapper = mount(DownloadsView, { global: { plugins: [i18n, router] } })
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0))
  return wrapper
}

describe('the downloads page', () => {
  it('draws a single desktop block, ignoring a leftover relayApp record', async () => {
    const wrapper = await mountDownloads()

    expect(wrapper.find('.dl-relay').exists()).toBe(false)
    expect(wrapper.findAll('.dl-desktop')).toHaveLength(1)
    expect(wrapper.find('.dl-desktop .dl-version').text()).toBe('v0.3.0')
    expect(wrapper.html()).not.toContain('relay.dmg')
    // Alone on the page it *is* the page — no heading, no rule above it.
    expect(wrapper.find('.dl-desktop').classes()).not.toContain('dl-stacked')
  })

  it('shows the same block whether or not the server runs the relay agent', async () => {
    relayOn = false
    const wrapper = await mountDownloads(null)

    expect(wrapper.find('.dl-desktop').exists()).toBe(true)
    // Browser pairing is still the path for external browsers, so the local-network hint stays.
    expect(wrapper.find('.dl-desktop .dl-callout').exists()).toBe(true)
  })
})
