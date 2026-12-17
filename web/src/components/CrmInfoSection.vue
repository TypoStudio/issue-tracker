<template>
  <!-- CRM ticket info, shared by the popup, page and side detail views.
       variant='info'       — company, contact and intake details: the summary that fits the narrow right panel.
       variant='resolution' — resolved-at, handling time and the resolution note. It can run long, so it sits in the body, below the description. -->
  <section class="crm-info panel">
    <div class="crm-info-head">
      <h2 class="card-title">
        <svg class="card-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="variant === 'resolution' ? actionIcon('check') : navIcon('crm')"></svg>
        {{ variant === 'resolution' ? t('views.crm.form.resolutionSection') : t('views.crm.info.title') }}
      </h2>
      <!-- IST-11: hand the ticket to development. Hidden once the ticket is closed. -->
      <button v-if="canEscalate" type="button" class="crm-escalate-btn" @click="escalateOpen = true">
        <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('plus')"></svg>
        {{ t('views.crm.escalate.action') }}
      </button>
    </div>
    <div class="crm-info-body">
      <dl v-if="variant === 'info'" class="crm-grid">
        <template v-if="accountName"><dt>{{ t('views.crm.form.account') }}</dt><dd class="crm-value-strong">{{ accountName }}</dd></template>
        <template v-if="contactName"><dt>{{ t('views.crm.form.contact') }}</dt><dd>{{ contactName }}</dd></template>
        <template v-if="contactPhoneText"><dt>{{ t('views.crm.form.contactPhone') }}</dt><dd>{{ contactPhoneText }}</dd></template>
        <template v-if="receivedAt"><dt>{{ t('views.crm.form.receivedAt') }}</dt><dd class="crm-tabular">{{ fmt(receivedAt) }}</dd></template>
        <template v-if="firstResponseText"><dt>{{ t('views.crm.sla.firstResponse') }}</dt><dd class="crm-tabular">{{ firstResponseText }}</dd></template>
        <template v-if="slaBadge"><dt>{{ t('views.crm.sla.compliance') }}</dt><dd><span class="sla-badge" :class="slaBadge.tone">{{ slaBadge.text }}</span></dd></template>
        <template v-if="chLabel"><dt>{{ t('views.crm.form.channel') }}</dt><dd><span v-if="chColor" class="crm-dot" :style="{ background: chColor }"></span>{{ chLabel }}</dd></template>
        <template v-if="rtLabel"><dt>{{ t('views.crm.form.receptionType') }}</dt><dd><span v-if="rtColor" class="crm-dot" :style="{ background: rtColor }"></span>{{ rtLabel }}</dd></template>
        <template v-if="stLabel"><dt>{{ t('views.crm.form.serviceType') }}</dt><dd><span v-if="stColor" class="crm-dot" :style="{ background: stColor }"></span>{{ stLabel }}</dd></template>
        <template v-if="causeLabel"><dt>{{ t('views.crm.form.cause') }}</dt><dd><span v-if="causeColor" class="crm-dot" :style="{ background: causeColor }"></span>{{ causeLabel }}</dd></template>
        <template v-if="catLabel"><dt>{{ t('views.crm.form.category') }}</dt><dd><span v-if="catColor" class="crm-dot" :style="{ background: catColor }"></span>{{ catLabel }}</dd></template>
        <template v-if="rmLabel"><dt>{{ t('views.crm.form.resolutionMethod') }}</dt><dd><span v-if="rmColor" class="crm-dot" :style="{ background: rmColor }"></span>{{ rmLabel }}</dd></template>
        <template v-if="crm.misjudgedFault"><dt>{{ t('views.crm.form.misjudgedFault') }}</dt><dd>{{ t('common.yes') }}</dd></template>
      </dl>
      <template v-else>
        <dl v-if="resolvedAt" class="crm-grid crm-resolution-grid">
          <dt>{{ t('views.crm.info.resolvedAt') }}</dt>
          <dd class="crm-tabular">{{ fmt(resolvedAt) }} <span v-if="durationText" class="crm-dur">· {{ durationText }}</span></dd>
        </dl>
        <div v-if="crm.resolutionNote" class="crm-note markup-body" v-html="renderMarkup(crm.resolutionNote)"></div>
      </template>
    </div>

    <CrmEscalateModal v-if="escalateOpen" :issue="issue" @close="escalateOpen = false" />
  </section>
</template>

<script setup lang="ts">
import { ref, computed, defineAsyncComponent, onMounted, onUnmounted, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { navIcon, actionIcon } from '@/utils/uiIcons'
import { contactPhones, getStatusCategory } from '@/utils/issue'
import { renderMarkup } from '@/utils/jiraMarkup'
import { evaluateCrmSla, formatMinutes } from '@/utils/crmSla'
import { useCrmStore } from '@/stores/crmStore'
import { useIssueStore } from '@/stores/issueStore'
import type { Account, Contact, Issue, TaxonomyNode } from '@/types/issue'

const CrmEscalateModal = defineAsyncComponent(() => import('@/components/CrmEscalateModal.vue'))

const props = withDefaults(defineProps<{ issue: Issue; variant?: 'info' | 'resolution' }>(), { variant: 'info' })
const { t, locale } = useI18n()
const crmStore = useCrmStore()
const issueStore = useIssueStore()

const escalateOpen = ref(false)
// Only on the ticket summary, only while the ticket is still open, and never in public (read-only) mode.
const canEscalate = computed(() =>
  props.variant === 'info' && !issueStore.readOnly && getStatusCategory(props.issue.status) !== 'done',
)

const account = ref<Account | null>(null)
// The ticket's contact is fetched on its own rather than picked out of account.contacts, because that
// list comes back masked — the detail view is entitled to the real name and number for this one person.
const contact = ref<Contact | null>(null)
const crm = computed(() => props.issue.crm || {})
const receivedAt = computed(() => crm.value.receivedAt || '')
const resolvedAt = computed(() => props.issue.resolvedAt || '')

const lbl = (l: TaxonomyNode['label']): string =>
  typeof l === 'string' ? l : (l?.[locale.value as 'ko' | 'en' | 'ja'] || (locale.value === 'ko' ? l?.ko || l?.en : l?.en || l?.ko) || '')

// Recursively find a key's label in the taxonomy tree.
function taxLabel(taxKey: string, itemKey?: string): string {
  if (!itemKey) return ''
  const tax = crmStore.taxonomy(taxKey)
  const walk = (nodes: TaxonomyNode[]): TaxonomyNode | null => {
    for (const n of nodes || []) {
      if (n.key === itemKey) return n
      const c = n.children && walk(n.children)
      if (c) return c
    }
    return null
  }
  const hit = tax ? walk(tax.items) : null
  return hit ? lbl(hit.label) : itemKey
}

// Recursively find a key's color in the taxonomy tree.
function taxColor(taxKey: string, itemKey?: string): string {
  if (!itemKey) return ''
  const tax = crmStore.taxonomy(taxKey)
  const walk = (nodes: TaxonomyNode[]): TaxonomyNode | null => {
    for (const n of nodes || []) {
      if (n.key === itemKey) return n
      const c = n.children && walk(n.children)
      if (c) return c
    }
    return null
  }
  const hit = tax ? walk(tax.items) : null
  return hit?.color || ''
}

const chLabel = computed(() => (crm.value.channel ? taxLabel('channel', crm.value.channel) : ''))
const chColor = computed(() => taxColor('channel', crm.value.channel))
const rtLabel = computed(() => (crm.value.receptionType ? taxLabel('reception_type', crm.value.receptionType) : ''))
const rtColor = computed(() => taxColor('reception_type', crm.value.receptionType))
const stLabel = computed(() => (crm.value.serviceType ? taxLabel('service_type', crm.value.serviceType) : ''))
const stColor = computed(() => taxColor('service_type', crm.value.serviceType))
const causeLabel = computed(() => (crm.value.cause ? taxLabel('cause', crm.value.cause) : ''))
const causeColor = computed(() => taxColor('cause', crm.value.cause))
const rmLabel = computed(() => (crm.value.resolutionMethod ? taxLabel('resolution_method', crm.value.resolutionMethod) : ''))
const rmColor = computed(() => taxColor('resolution_method', crm.value.resolutionMethod))
const catLabel = computed(() => {
  const c = crm.value.category
  if (!c) return ''
  return [c.major, c.mid, c.request].filter(Boolean).map((k) => taxLabel('category', k)).join(' › ')
})
// The category color comes from the most specific level that sets one (request > mid > major).
const catColor = computed(() => {
  const c = crm.value.category
  if (!c) return ''
  return taxColor('category', c.request) || taxColor('category', c.mid) || taxColor('category', c.major)
})

const accountName = computed(() => account.value?.name || '')
const contactName = computed(() => contact.value?.name || '')
// If the ticket names a number, show only that one; otherwise show every number the contact holds.
const contactPhoneText = computed(() => crm.value.contactPhone || contactPhones(contact.value).join(' · '))

// SLA (IST-10). The targets hang off the ticket's reception type; the facts come from issue.sla,
// which only the server writes. evaluateCrmSla is the same arithmetic the KPI dashboard uses, so
// the badge here and the monthly figures cannot disagree.
const slaTargets = computed<TaxonomyNode | null>(() => {
  const key = crm.value.receptionType
  if (!key) return null
  return (crmStore.taxonomy('reception_type')?.items || []).find((n) => n.key === key) || null
})
// A countdown has to move. The evaluation is a computed, so without a reactive clock it would
// freeze at whatever `new Date()` returned when the panel opened. One minute is the resolution the
// badge shows; a finished ticket has nothing left to count, so the timer only runs while it is open.
const clock = ref(new Date())
let clockTimer: ReturnType<typeof setInterval> | null = null
const sla = computed(() => evaluateCrmSla(props.issue, slaTargets.value, clock.value))

const firstResponseText = computed(() => {
  const min = sla.value.firstResponseMinutes
  return min == null ? '' : formatMinutes(min)
})

// Remaining / overdue against the resolution target. A ticket on hold shows that instead — its
// clock is stopped, so a countdown would be a lie.
const slaBadge = computed<{ text: string; tone: string } | null>(() => {
  const target = sla.value.resolve
  if (!target) return null
  if (sla.value.onHold) return { text: t('views.crm.sla.paused'), tone: 'is-paused' }
  if (target.overdueMin) return { text: t('views.crm.sla.overdue', { time: formatMinutes(target.overdueMin) }), tone: 'is-overdue' }
  if (sla.value.resolved) return { text: t('views.crm.sla.met'), tone: 'is-met' }
  return { text: t('views.crm.sla.remaining', { time: formatMinutes(target.remainingMin || 0) }), tone: 'is-remaining' }
})

// Handling time excludes hold, matching the dashboard's average.
const durationText = computed(() => {
  if (!receivedAt.value || !resolvedAt.value) return ''
  const min = sla.value.handlingMinutes
  if (min == null) return ''
  return t('views.crm.info.processing', { time: formatMinutes(min) })
})

function fmt(iso: string): string {
  const d = new Date(iso)
  if (isNaN(d.getTime())) return iso
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

async function loadAccount() {
  account.value = null
  contact.value = null
  // The resolution-info variant uses neither company nor contact, so the lookup is skipped entirely.
  if (props.variant !== 'info' || !props.issue.accountId) return
  try {
    account.value = await crmStore.getAccount(props.issue.accountId)
  } catch { /* ignore */ }
  if (!props.issue.contactId) return
  try {
    contact.value = await crmStore.getContact(props.issue.accountId, props.issue.contactId)
  } catch { /* a deleted contact just leaves the row empty */ }
}

watch(() => props.issue.id, loadAccount)

// Starts the clock for an unresolved ticket, stops it once the ticket is done (or the panel goes).
function syncClock() {
  const needed = !props.issue.resolvedAt
  if (needed && !clockTimer) clockTimer = setInterval(() => { clock.value = new Date() }, 60000)
  if (!needed && clockTimer) { clearInterval(clockTimer); clockTimer = null }
}
watch(() => props.issue.resolvedAt, syncClock)

onMounted(async () => {
  syncClock()
  await crmStore.loadTaxonomies()
  await loadAccount()
})
onUnmounted(() => { if (clockTimer) clearInterval(clockTimer) })
</script>

<style scoped>
/* Hallmark · pre-emit critique: P4 H5 E4 S5 R5 V4
 * genre: modern-minimal · macrostructure: Workbench summary · design-system: design.md · designed-as-app
 * contrast: pass (40–41) · tokens: pass (48) · responsive: static pass (49–57)
 */
.crm-info { box-shadow: none; }
.crm-info-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--space-3) var(--space-4);
  border-bottom: 1px solid var(--neutral-100);
}
.crm-info-head .card-title { margin-bottom: 0; }
.crm-escalate-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex-shrink: 0;
  font-size: var(--text-xs);
  font-weight: 500;
  color: var(--primary-500);
  padding: 2px 8px;
  border: none;
  border-radius: var(--radius-md);
  background: none;
  cursor: pointer;
  transition: background .1s;
}
.crm-escalate-btn:hover { background: var(--primary-50); }
.crm-info-body { padding: var(--space-3) var(--space-4) var(--space-4); }
.crm-grid {
  display: grid;
  grid-template-columns: minmax(88px, max-content) minmax(0, 1fr);
  gap: var(--space-2) var(--space-4);
  margin: 0;
}
.crm-grid dt { font-size: var(--text-sm); color: var(--neutral-500); }
.crm-grid dd { min-width: 0; margin: 0; font-size: var(--text-sm); color: var(--neutral-800); overflow-wrap: anywhere; }
.crm-value-strong { font-weight: 600; color: var(--neutral-900) !important; }
.crm-tabular { font-variant-numeric: tabular-nums; }
.crm-dot { display: inline-block; width: 9px; height: 9px; border-radius: 50%; margin-right: 6px; vertical-align: middle; flex-shrink: 0; }
.crm-dur { color: var(--neutral-500); }
.sla-badge {
  display: inline-block;
  font-size: var(--text-xxs); font-weight: 600;
  padding: 1px 7px; border-radius: var(--radius-full);
}
.sla-badge.is-overdue { color: var(--danger-dark); background: var(--danger-light); }
.sla-badge.is-paused { color: var(--warning-dark); background: var(--warning-light); }
.sla-badge.is-met { color: var(--success-dark); background: var(--success-light); }
.sla-badge.is-remaining { color: var(--neutral-600); background: var(--neutral-100); }
.crm-note {
  margin: var(--space-3) 0 0;
  padding-top: var(--space-3);
  border-top: 1px solid var(--neutral-100);
}

@media (max-width: 32rem) {
  /* Keep label | value on narrow screens; only tighten the label column and gap */
  .crm-grid { grid-template-columns: minmax(72px, max-content) minmax(0, 1fr); column-gap: var(--space-3); }
}
</style>
