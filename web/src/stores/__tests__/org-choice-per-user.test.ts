// @vitest-environment happy-dom
// IST-73: accounts sharing a browser keep their own org choices. Run through the real store and
// storage, because the bug was two accounts reading one key.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

const memberships = vi.hoisted(() => ({ value: [] as Array<{ orgId: string; slug: string }> }))
vi.mock('@/api/client', () => ({ get: vi.fn(async () => memberships.value) }))

import { useOrgStore } from '@/stores/orgStore'

const ALICE = 'alice@example.com'
const BOB = 'bob@example.com'
const ORG_A = { orgId: 'org_a', slug: 'a' }
const ORG_B = { orgId: 'org_b', slug: 'b' }

function signIn(sub: string) {
  localStorage.setItem('jwt-token', `h.${btoa(JSON.stringify({ sub }))}.s`)
}

describe('org choices are per user', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    setActivePinia(createPinia())
    memberships.value = [ORG_A, ORG_B]
  })

  it('does not open the org another account last used', async () => {
    signIn(ALICE)
    const store = useOrgStore()
    await store.fetchMemberships()
    store.setActiveOrgId(ORG_B.orgId)

    signIn(BOB)
    setActivePinia(createPinia())
    const next = useOrgStore()
    await next.fetchMemberships()

    expect(next.activeOrgId).toBe(ORG_A.orgId) // Bob has no history: the first membership
  })

  it('reopens the same account in the org it left, after signing out', async () => {
    signIn(ALICE)
    const store = useOrgStore()
    await store.fetchMemberships()
    store.setActiveOrgId(ORG_B.orgId)

    store.reset()
    localStorage.removeItem('jwt-token')
    signIn(ALICE)
    await store.fetchMemberships()

    expect(store.activeOrgId).toBe(ORG_B.orgId)
  })

  it('keeps a pin to the account that pinned it, even in a store that outlived the login', async () => {
    signIn(ALICE)
    const store = useOrgStore()
    await store.fetchMemberships()
    store.pinPreferredOrg(ORG_B.orgId)

    store.reset()
    signIn(BOB)
    await store.fetchMemberships()
    expect(store.preferredOrgId).toBeNull()

    store.reset()
    signIn(ALICE)
    await store.fetchMemberships()
    expect(store.preferredOrgId).toBe(ORG_B.orgId)
  })

  it('follows the slug the router already used, so address and org agree', async () => {
    signIn(ALICE)
    localStorage.setItem(`issue-tracker.lastSlug:${ALICE}`, ORG_B.slug)
    localStorage.setItem(`issue-tracker.activeOrgId:${ALICE}`, ORG_A.orgId)

    const store = useOrgStore()
    expect(store.activeSlug).toBe(ORG_B.slug) // what the redirect goes with before memberships load
    await store.fetchMemberships()

    expect(store.activeOrgId).toBe(ORG_B.orgId)
  })

  it('does not let a later refetch pull this tab to the org another tab moved to', async () => {
    signIn(ALICE)
    const store = useOrgStore()
    await store.fetchMemberships()
    store.setActiveOrgId(ORG_A.orgId)

    localStorage.setItem(`issue-tracker.lastSlug:${ALICE}`, ORG_B.slug)
    await store.fetchMemberships()

    expect(store.activeOrgId).toBe(ORG_A.orgId)
  })

  it('moves a value stored before this was per user, once', () => {
    localStorage.setItem('issue-tracker.preferredOrgId', ORG_B.orgId)
    signIn(ALICE)

    expect(useOrgStore().preferredOrgId).toBe(ORG_B.orgId)
    expect(localStorage.getItem('issue-tracker.preferredOrgId')).toBeNull()

    signIn(BOB)
    setActivePinia(createPinia())
    expect(useOrgStore().preferredOrgId).toBeNull()
  })

  it('stores nothing when nobody is signed in', () => {
    const store = useOrgStore()
    store.pinPreferredOrg(ORG_A.orgId)

    expect(Object.keys(localStorage).filter(k => k.includes('preferredOrgId'))).toEqual([])
  })
})
