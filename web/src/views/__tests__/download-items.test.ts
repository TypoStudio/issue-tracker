// @vitest-environment happy-dom
//
// The downloads page lists the org's own extra entries below the app cards.

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'

const relayOn = false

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

const DESKTOP = { version: '0.2.64', macUrl: 'https://cdn.test/app.dmg', winUrl: '', releaseNotesUrl: '' }
const ITEMS = [
  { id: 'a', type: 'ios', title: 'Tracker iOS', version: '1.2', url: 'https://apps.apple.test/app/id1' },
  { id: 'b', type: 'web', title: 'Helpdesk', version: null, url: 'https://help.example.test/' },
]

beforeEach(() => {
  setActivePinia(createPinia())
  vi.stubGlobal('fetch', vi.fn(async () => ({ headers: { get: () => null } })))
})

async function mountDownloads(desktopApp: unknown, downloadItems: unknown): Promise<VueWrapper> {
  const { useOrgStore } = await import('@/stores/orgStore')
  const { i18n } = await import('@/i18n')
  i18n.global.locale.value = 'ko'
  const DownloadsView = (await import('@/views/DownloadsView.vue')).default

  const orgStore = useOrgStore()
  orgStore.activeOrgId = 'org_1'
  orgStore.memberships = [
    { orgId: 'org_1', slug: 'acme', name: 'Acme', orgRole: 'member', desktopApp, downloadItems },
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

describe('org-managed download items (IST-56)', () => {
  it('lists them below the desktop block in stored order', async () => {
    const wrapper = await mountDownloads(DESKTOP, ITEMS)
    const sections = wrapper.findAll('section')
    const desktopAt = sections.findIndex((s) => s.classes('dl-desktop'))
    const extraAt = sections.findIndex((s) => s.classes('dl-extra'))
    expect(extraAt).toBeGreaterThan(desktopAt)
    expect(wrapper.find('.dl-extra').classes()).toContain('dl-stacked')

    const cards = wrapper.findAll('.dl-extra .dl-card')
    expect(cards.map((c) => c.find('.dl-card-os').text())).toEqual(['Tracker iOS', 'Helpdesk'])
    expect(cards[0].attributes('href')).toBe('https://apps.apple.test/app/id1')
    expect(cards[0].find('.dl-card-req').text()).toBe('iOS · v1.2')
    expect(cards[1].find('.dl-card-req').text()).toBe('웹')
  })

  it('shows them alone without the empty notice when no app is published', async () => {
    const wrapper = await mountDownloads(null, ITEMS)
    expect(wrapper.find('.dl-empty').exists()).toBe(false)
    expect(wrapper.findAll('.dl-extra .dl-card')).toHaveLength(2)
    expect(wrapper.find('.dl-extra').classes()).not.toContain('dl-stacked')
  })

  it('renders nothing extra when there are no items', async () => {
    const wrapper = await mountDownloads(DESKTOP, null)
    expect(wrapper.find('.dl-extra').exists()).toBe(false)
    expect(wrapper.find('.dl-desktop').exists()).toBe(true)
  })
})
