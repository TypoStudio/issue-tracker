import { describe, expect, it, vi, beforeEach } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'

const state = vi.hoisted(() => ({
  isLoggedIn: true,
  activeSlug: null as string | null,
  fetches: 0,
  membershipSlug: 'local' as string | null,
}))

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ get isLoggedIn() { return state.isLoggedIn }, load: async () => {} }),
}))
vi.mock('@/stores/orgStore', () => ({
  useOrgStore: () => ({
    get activeSlug() { return state.activeSlug },
    fetchMemberships: async () => {
      state.fetches++
      state.activeSlug = state.membershipSlug
    },
  }),
}))

import { standaloneHiddenRoute } from '../standaloneGuard'

const Empty = { template: '<div />' }

// The shape of the real table: '/' needs an org and sends everyone else to /login.
function makeRouter() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/login', name: 'login', component: Empty },
      { path: '/', redirect: () => (state.activeSlug ? { path: `/${state.activeSlug}` } : { name: 'login' }) },
      { path: '/:orgSlug', name: 'dashboard', component: Empty },
    ],
  })
  let guardRuns = 0
  router.beforeEach((to) => {
    // A failure here rather than a worker that never comes back.
    if (++guardRuns > 20) throw new Error('redirect loop')
    if (to.name === 'login') return standaloneHiddenRoute(to)
  })
  return router
}

describe('standaloneHiddenRoute', () => {
  beforeEach(() => {
    state.isLoggedIn = true
    state.activeSlug = null
    state.fetches = 0
    state.membershipSlug = 'local'
  })

  it('waits for the memberships instead of bouncing between / and /login on a first boot', async () => {
    const router = makeRouter()
    await router.push('/')
    expect(router.currentRoute.value.fullPath).toBe('/local')
    expect(state.fetches).toBe(1)
  })

  it('does not fetch again when an org is already known', async () => {
    state.activeSlug = 'local'
    const router = makeRouter()
    await router.push('/login')
    expect(router.currentRoute.value.fullPath).toBe('/local')
    expect(state.fetches).toBe(0)
  })

  it('stays on /login when the account turns out to have no org', async () => {
    state.membershipSlug = null
    const router = makeRouter()
    await router.push('/')
    expect(router.currentRoute.value.name).toBe('login')
  })

  it('stays on /login when nobody is signed in', async () => {
    state.isLoggedIn = false
    const router = makeRouter()
    await router.push('/')
    expect(router.currentRoute.value.name).toBe('login')
    expect(state.fetches).toBe(0)
  })
})
