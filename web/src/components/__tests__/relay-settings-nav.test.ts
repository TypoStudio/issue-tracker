// @vitest-environment happy-dom
//
// The settings sidebar's entry to the agent screen.
//
// This gate was `isTauri()` alone, which was right only while the desktop shell was the only way
// to run an agent. The relay app gave browsers a second way, and `LocalAgentSettings.vue` was
// updated for it — but the nav entry was not, so in a browser the screen existed and nothing led
// to it. Connecting a relay app is done *from* that screen, so hiding it removed the only entry
// point a browser user has.
//
// The pair of cases below is the point: the link must appear when the deployment advertises the
// relay, and must stay hidden when it does not. A test that only asserted the first would pass on
// a gate that was simply always true.

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'

const getMock = vi.fn()

vi.mock('@/api/client', () => ({
  get: (...args: unknown[]) => getMock(...args),
  post: vi.fn(async () => ({})),
  patch: vi.fn(async () => ({})),
  put: vi.fn(async () => ({})),
  del: vi.fn(async () => ({})),
  pendingRequests: { value: 0 },
}))
// A browser, not the desktop shell — the case the gate used to get wrong.
vi.mock('@/utils/tauri', () => ({ isTauri: () => false }))

const ORIGIN = 'http://localhost:5173'

async function mountSidebar(): Promise<VueWrapper> {
  const { i18n } = await import('@/i18n')
  i18n.global.locale.value = 'ko'
  const SidebarSettingsPanel = (await import('@/components/SidebarSettingsPanel.vue')).default

  const wrapper = mount(SidebarSettingsPanel, {
    global: {
      plugins: [i18n],
      // Every entry highlights itself off `$route.name`; the panel is not routed here.
      mocks: { $route: { name: 'settings' } },
      stubs: { RouterLink: { template: '<a><slot /></a>', props: ['to'] } },
    },
  })
  // Let the manifest fetch the sidebar starts on mount settle.
  await new Promise((r) => setTimeout(r, 0))
  await wrapper.vm.$nextTick()
  return wrapper
}

/** The link is identified by its label rather than its position, which reorders freely. */
function hasAgentLink(wrapper: VueWrapper): boolean {
  return wrapper.findAll('a').some((a) => a.text().includes('에이전트'))
}

describe('the settings sidebar in a browser', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    getMock.mockReset()
  })

  it('offers the agent screen when the deployment advertises the relay', async () => {
    getMock.mockResolvedValue({ relay: { enabled: true, protocolVersions: [2], deploymentOrigin: ORIGIN } })

    const wrapper = await mountSidebar()

    expect(hasAgentLink(wrapper)).toBe(true)
    // Asked for once, and silently — this decides whether a menu item exists, so a server that is
    // slow or unreachable must not put an error toast on an unrelated screen.
    expect(getMock).toHaveBeenCalledWith('/agent/manifest', { silent: true })
  })

  it('hides it when the relay flag is off, rather than linking to a dead screen', async () => {
    getMock.mockResolvedValue({ relay: { enabled: false, deploymentOrigin: ORIGIN } })

    expect(hasAgentLink(await mountSidebar())).toBe(false)
  })

  // IST-122 W1. This web speaks protocol v2 only, and a browser pairs through the server's relay —
  // a server that relays v1 only has no app this browser could pair with.
  it('hides it when the server relays only a protocol version this web does not speak', async () => {
    getMock.mockResolvedValue({ relay: { enabled: true, protocolVersions: [1], deploymentOrigin: ORIGIN } })

    expect(hasAgentLink(await mountSidebar())).toBe(false)
  })

  it('hides it when the server declares no deployment origin', async () => {
    // `FRONT_URL` unset — the flag alone is not enough, because the origin *is* the deploymentId
    // every relay session is bound to, and there is nothing to pair against without it.
    getMock.mockResolvedValue({ relay: { enabled: true, protocolVersions: [2], deploymentOrigin: null } })

    expect(hasAgentLink(await mountSidebar())).toBe(false)
  })
})
