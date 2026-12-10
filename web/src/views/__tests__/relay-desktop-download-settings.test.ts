// @vitest-environment happy-dom
//
// Publishing the desktop app's (Simple Issue Tracker) download links from 조직 관리 (originally RLY-5-70's relay form).
//
// IST-86-2 folded the relay app's `relayApp` record into `desktopApp`, so the settings screen has
// one download form again and it never writes `relayApp`.

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'

const org = {
  id: 'org_1',
  slug: 'acme',
  name: 'Acme',
  desktopApp: { version: '0.3.0', macUrl: 'https://cdn.test/app.dmg', winUrl: '', releaseNotesUrl: '' },
}
const patched: { path: string; body: Record<string, unknown> }[] = []

vi.mock('@/api/client', () => ({
  get: vi.fn(async (path: string) => {
    if (path === '/agent/manifest') return { relay: { enabled: relayOn } }
    if (path.startsWith('/orgs/org_1')) return org
    return {}
  }),
  patch: vi.fn(async (path: string, body: Record<string, unknown>) => {
    patched.push({ path, body })
    return { ...org, ...body }
  }),
  post: vi.fn(async () => ({})),
  del: vi.fn(async () => ({})),
  pendingRequests: { value: 0 },
}))

let relayOn = true

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  patched.length = 0
  relayOn = true
})

async function mountSettings(): Promise<VueWrapper> {
  const { useOrgStore } = await import('@/stores/orgStore')
  const { useAuthStore } = await import('@/stores/authStore')
  const { i18n } = await import('@/i18n')
  i18n.global.locale.value = 'ko'
  const OrgSettingsView = (await import('@/views/OrgSettingsView.vue')).default

  const orgStore = useOrgStore()
  orgStore.activeOrgId = org.id
  // `orgId`, not `id`: `activeMembership` matches on that, and `isOrgAdmin` reads its `orgRole`.
  orgStore.memberships = [
    { orgId: org.id, slug: org.slug, name: org.name, orgRole: 'owner' },
  ] as never
  vi.spyOn(orgStore, 'fetchMemberships').mockResolvedValue(undefined as never)
  useAuthStore().user = { id: 'u1', role: 'master' } as never

  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/', name: 'home', component: { template: '<div />' } }],
  })
  await router.push('/')
  await router.isReady()

  const wrapper = mount(OrgSettingsView, {
    global: {
      plugins: [i18n, router],
      stubs: {
        OrgInfoEditModal: true,
        PurgeConfirmModal: true,
        CsvRangeModal: true,
        ComboSelect: true,
        LangIcon: true,
      },
    },
  })
  await flush()
  return wrapper
}

/** The view loads several things on mount; a few ticks is enough for all of them to settle. */
async function flush() {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0))
}

describe('desktop app download settings', () => {
  // The first mount pays for importing OrgSettingsView, which alone can pass 5s on a busy machine.
  it('has no separate relay form where the server runs the relay', async () => {
    const wrapper = await mountSettings()
    expect(wrapper.find('.sec-relay').exists()).toBe(false)
    expect(wrapper.find('.sec-desktop').exists()).toBe(true)
  }, 20_000)

  it('keeps the desktop form where the server does not run the relay', async () => {
    relayOn = false
    const wrapper = await mountSettings()
    expect(wrapper.find('.sec-desktop').exists()).toBe(true)
  })

  it('publishes the links under desktopApp and never sends relayApp', async () => {
    const wrapper = await mountSettings()
    const section = wrapper.find('.sec-desktop')

    const fields = section.findAll('input')
    expect((fields[0]!.element as HTMLInputElement).value).toBe('0.3.0')
    await fields[0]!.setValue('0.3.1')
    await section.find('form').trigger('submit')
    await flush()

    expect(patched).toHaveLength(1)
    expect(patched[0]!.path).toBe('/orgs/org_1')
    expect(patched[0]!.body).toEqual({
      desktopApp: {
        version: '0.3.1',
        macUrl: 'https://cdn.test/app.dmg',
        winUrl: '',
        releaseNotesUrl: '',
      },
    })
    expect(patched[0]!.body.relayApp).toBeUndefined()
  })
})
