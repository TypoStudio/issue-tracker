// The CRM store — companies (Account), contacts (Contact), the taxonomy and KPIs.
// Split out to keep issueStore from growing further. accounts and taxonomies load lazily on first access,
// so orgs that don't use CRM pay nothing — they're deliberately not part of loadMeta.
import { defineStore } from 'pinia'
import { ref } from 'vue'
import { get, post, put, del } from '@/api/client'
import type { Account, Contact, ContactLookupHit, Taxonomy, CrmStats } from '@/types/issue'

export const useCrmStore = defineStore('crm', () => {
  const accounts = ref<Account[]>([])
  const accountsLoaded = ref(false)
  const taxonomies = ref<Taxonomy[]>([])
  const taxonomiesLoaded = ref(false)
  const crmStats = ref<CrmStats | null>(null)

  // ── Accounts ──
  async function loadAccounts(force = false) {
    if (accountsLoaded.value && !force) return
    accounts.value = (await get<Account[]>('/manage/accounts')) || []
    accountsLoaded.value = true
  }
  async function searchAccounts(keyword: string): Promise<Account[]> {
    const q = keyword ? `?keyword=${encodeURIComponent(keyword)}` : ''
    return (await get<Account[]>(`/manage/accounts${q}`)) || []
  }
  /*
   * Company detail. The contact list is personal data, so the server masks it (contactsMasked=true)
   * unless `reveal` is passed with a reason — that path is audited server-side.
   */
  async function getAccount(id: string, opts?: { reveal?: boolean; reason?: string }): Promise<Account> {
    const q = opts?.reveal ? `?reveal=1&reason=${encodeURIComponent(opts.reason || '')}` : ''
    return await get<Account>(`/manage/accounts/${id}${q}`)
  }
  // One contact, unmasked. Reading a single person is the detail view, so it needs no reason —
  // the screens that require a real phone number (ticket detail, intake form, contact edit) use this.
  async function getContact(accountId: string, cid: string): Promise<Contact> {
    return await get<Contact>(`/manage/accounts/${accountId}/contacts/${cid}`)
  }
  /*
   * Reverse lookup: a phone number, a contact name or an e-mail finds the person and their company.
   * A list response, so the contacts come back masked — whatever is picked has to be re-read through
   * getContact before any of its values reach a form field. Queries under two characters are what
   * the server rejects, so they are not sent at all.
   */
  async function lookupContacts(q: string): Promise<ContactLookupHit[]> {
    const term = q.trim()
    if (term.length < 2) return []
    return (await get<ContactLookupHit[]>(`/manage/contacts/lookup?q=${encodeURIComponent(term)}`)) || []
  }
  // Export source for the companies/contacts download. The reason is mandatory even when masked.
  async function exportAccounts(reason: string, reveal: boolean): Promise<{ accounts: Account[]; revealed: boolean }> {
    return await post<{ accounts: Account[]; revealed: boolean }>('/manage/accounts/export', { reason, reveal })
  }
  async function createAccount(payload: { name: string; memo?: string; serviceTypes?: string[] }): Promise<Account> {
    const acc = await post<Account>('/manage/accounts', payload)
    accounts.value.push(acc)
    return acc
  }
  async function updateAccount(id: string, payload: Partial<Account>): Promise<Account> {
    const acc = await put<Account>(`/manage/accounts/${id}`, payload)
    const i = accounts.value.findIndex((a) => a.id === id)
    if (i >= 0) accounts.value[i] = acc
    return acc
  }
  async function deleteAccount(id: string): Promise<void> {
    await del(`/manage/accounts/${id}`)
    accounts.value = accounts.value.filter((a) => a.id !== id)
  }

  // ── Contacts ──
  async function createContact(accountId: string, payload: Partial<Contact>): Promise<Contact> {
    return await post<Contact>(`/manage/accounts/${accountId}/contacts`, payload)
  }
  async function updateContact(accountId: string, cid: string, payload: Partial<Contact>): Promise<Contact> {
    return await put<Contact>(`/manage/accounts/${accountId}/contacts/${cid}`, payload)
  }
  async function deleteContact(accountId: string, cid: string): Promise<void> {
    await del(`/manage/accounts/${accountId}/contacts/${cid}`)
  }

  // ── Taxonomies ──
  async function loadTaxonomies(force = false) {
    if (taxonomiesLoaded.value && !force) return
    taxonomies.value = (await get<Taxonomy[]>('/manage/config/taxonomies')) || []
    taxonomiesLoaded.value = true
  }
  function taxonomy(key: string): Taxonomy | null {
    return taxonomies.value.find((t) => t.key === key) || null
  }
  async function putTaxonomy(item: Taxonomy): Promise<Taxonomy> {
    const saved = await put<Taxonomy>('/manage/config/taxonomies', item)
    const i = taxonomies.value.findIndex((t) => t.key === item.key)
    if (i >= 0) taxonomies.value[i] = saved
    else taxonomies.value.push(saved)
    return saved
  }
  async function deleteTaxonomy(key: string): Promise<void> {
    await del(`/manage/config/taxonomies/${key}`)
    taxonomies.value = taxonomies.value.filter((t) => t.key !== key)
  }
  async function seedCrmDefaults(key?: string): Promise<void> {
    await post('/manage/config/taxonomies/seed', key ? { key } : {})
    await loadTaxonomies(true)
  }

  // ── KPI ──
  async function loadCrmStats(projectId: string, month?: string): Promise<CrmStats> {
    const q = new URLSearchParams({ projectId })
    if (month) q.set('month', month)
    crmStats.value = await get<CrmStats>(`/manage/stats/crm?${q.toString()}`)
    return crmStats.value
  }

  function reset() {
    accounts.value = []
    accountsLoaded.value = false
    taxonomies.value = []
    taxonomiesLoaded.value = false
    crmStats.value = null
  }

  return {
    accounts, accountsLoaded, taxonomies, taxonomiesLoaded, crmStats,
    loadAccounts, searchAccounts, getAccount, getContact, lookupContacts, exportAccounts, createAccount, updateAccount, deleteAccount,
    createContact, updateContact, deleteContact,
    loadTaxonomies, taxonomy, putTaxonomy, deleteTaxonomy, seedCrmDefaults,
    loadCrmStats, reset,
  }
})
