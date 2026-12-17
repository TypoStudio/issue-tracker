<template>
  <!-- The host (.content) supplies horizontal padding and height, so the root follows the same contract as DashboardView (.dashboard): a vertical flex that scrolls itself -->
  <div class="flex flex-col gap-5 h-full overflow-y-auto overflow-x-hidden">
    <!-- Project selection uses ProjectPicker in the header slot (.header-project-slot), as on other pages. Refresh is the header's global button. -->
    <Teleport v-if="!issueStore.readOnly && headerSlotReady" to=".header-project-slot">
      <ProjectPicker
        v-model="projectId"
        :projects="crmProjects"
        :placeholder="t('views.crm.dashboard.selectProject')"
        @update:modelValue="reload"
      />
    </Teleport>
    <div class="flex gap-2 items-center flex-wrap flex-shrink-0 pt-2 print:hidden">
      <div class="inline-flex gap-1">
        <button type="button" class="btn btn-sm" :class="tab === 'kpi' ? 'btn-primary' : 'btn-outline'" @click="tab = 'kpi'">{{ t('views.crm.dashboard.kpiTab') }}</button>
        <button type="button" class="btn btn-sm" :class="tab === 'report' ? 'btn-primary' : 'btn-outline'" @click="tab = 'report'">{{ t('views.crm.dashboard.reportTab') }}</button>
      </div>
      <input v-model="month" type="month" class="field" @change="reload" />
      <button v-if="stats" type="button" class="btn btn-outline btn-sm ml-auto" @click="downloadCsv">{{ t('views.crm.dashboard.exportCsv') }}</button>
    </div>

    <div v-if="!projectId" class="ui-empty">{{ t('views.crm.dashboard.selectPrompt') }}</div>
    <template v-else-if="stats">
      <!-- KPI tab -->
      <template v-if="tab === 'kpi'">
        <div class="grid grid-cols-4 gap-3 flex-shrink-0 max-[900px]:grid-cols-2">
          <div class="card kpi-card" role="button" tabindex="0" @click="goList({})" @keydown.enter="goList({})"><strong class="font-mono text-xl font-bold text-neutral-950 leading-none">{{ stats.totals.received }}</strong><span class="text-xs text-neutral-500">{{ t('views.crm.dashboard.received') }}</span></div>
          <div class="card kpi-card" role="button" tabindex="0" @click="goList({ statusDetail: doneStatuses.join(',') })" @keydown.enter="goList({ statusDetail: doneStatuses.join(',') })"><strong class="font-mono text-xl font-bold text-neutral-950 leading-none">{{ stats.totals.resolved }}</strong><span class="text-xs text-neutral-500">{{ t('views.crm.dashboard.resolved') }}</span></div>
          <div class="card kpi-card" role="button" tabindex="0" @click="goList({ statusDetail: nonDoneStatuses.join(',') })" @keydown.enter="goList({ statusDetail: nonDoneStatuses.join(',') })"><strong class="font-mono text-xl font-bold text-neutral-950 leading-none">{{ stats.totals.unresolved }}</strong><span class="text-xs text-neutral-500">{{ t('views.crm.dashboard.unresolved') }}</span></div>
          <div class="card kpi-card" role="button" tabindex="0" @click="goList({ receptionType: faultKeys.join(',') })" @keydown.enter="goList({ receptionType: faultKeys.join(',') })"><strong class="font-mono text-xl font-bold text-neutral-950 leading-none">{{ stats.fault.rate }}%</strong><span class="text-xs text-neutral-500">{{ t('views.crm.dashboard.faultRate') }}</span></div>
          <div class="card kpi-card" role="button" tabindex="0" @click="goList({ misjudged: '1' })" @keydown.enter="goList({ misjudged: '1' })"><strong class="font-mono text-xl font-bold text-neutral-950 leading-none">{{ stats.fault.misjudgedRate }}%</strong><span class="text-xs text-neutral-500">{{ t('views.crm.dashboard.misjudgedRate') }}</span></div>
          <div class="card flex flex-col gap-2 p-4"><strong class="font-mono text-xl font-bold text-neutral-950 leading-none">{{ avgHm }}</strong><span class="text-xs text-neutral-500">{{ t('views.crm.dashboard.avgResolution') }}</span></div>
          <div class="card flex flex-col gap-2 p-4"><strong class="font-mono text-xl font-bold text-neutral-950 leading-none">{{ stats.firstCallResolution.rate }}%</strong><span class="text-xs text-neutral-500">{{ t('views.crm.dashboard.fcr') }}</span></div>
          <div class="card kpi-card" role="button" tabindex="0" @click="goList({ resolutionMethod: transferKeys.join(',') })" @keydown.enter="goList({ resolutionMethod: transferKeys.join(',') })"><strong class="font-mono text-xl font-bold text-neutral-950 leading-none">{{ stats.transferredCount }}</strong><span class="text-xs text-neutral-500">{{ t('views.crm.dashboard.transferred') }}</span></div>
          <!-- SLA (IST-10). These count only tickets whose SLA facts the server recorded, so a month of older tickets reads as 0. -->
          <div class="card flex flex-col gap-2 p-4"><strong class="font-mono text-xl font-bold text-neutral-950 leading-none">{{ firstResponseHm }}</strong><span class="text-xs text-neutral-500">{{ t('views.crm.sla.avgFirstResponse') }}</span></div>
          <div class="card flex flex-col gap-2 p-4"><strong class="font-mono text-xl font-bold text-neutral-950 leading-none">{{ stats.sla?.resolve?.rate ?? 0 }}%</strong><span class="text-xs text-neutral-500">{{ t('views.crm.sla.compliance') }}</span></div>
          <div class="card flex flex-col gap-2 p-4"><strong class="font-mono text-xl font-bold text-neutral-950 leading-none">{{ stats.reopen?.rate ?? 0 }}%</strong><span class="text-xs text-neutral-500">{{ t('views.crm.sla.reopenRate') }}</span></div>
        </div>

        <div class="grid grid-cols-2 gap-4 max-[900px]:grid-cols-1">
          <div class="panel">
            <div class="px-4 py-3 border-b border-b-solid border-neutral-50 text-sm font-semibold text-neutral-800 flex-shrink-0 flex items-center gap-1.5"><svg class="w-3.5 h-3.5 text-neutral-400" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('message-circle')"></svg>{{ t('views.crm.dashboard.byChannel') }}</div>
            <div class="p-4 flex flex-col gap-2">
              <div v-for="row in bars(stats.byChannel, 'channel')" :key="row.key" class="flex items-center gap-2 crm-bar-row" role="button" tabindex="0" @click="goList({ channel: row.key })" @keydown.enter="goList({ channel: row.key })">
                <span class="w-24 text-xs text-neutral-600 truncate">{{ row.label }}</span>
                <span class="flex-1 h-1.5 bg-neutral-100 rounded-full overflow-hidden"><span class="block h-full rounded-full" :style="{ width: row.pct + '%', background: row.color || 'var(--primary-500)' }"></span></span>
                <span class="w-8 text-right text-xs text-neutral-700">{{ row.value }}</span>
              </div>
              <div v-if="!Object.keys(stats.byChannel).length" class="ui-empty">—</div>
            </div>
          </div>
          <div class="panel">
            <div class="px-4 py-3 border-b border-b-solid border-neutral-50 text-sm font-semibold text-neutral-800 flex-shrink-0 flex items-center gap-1.5"><svg class="w-3.5 h-3.5 text-neutral-400" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('layers')"></svg>{{ t('views.crm.dashboard.byServiceType') }}</div>
            <div class="p-4 flex flex-col gap-2">
              <div v-for="row in bars(stats.byServiceType, 'service_type')" :key="row.key" class="flex items-center gap-2 crm-bar-row" role="button" tabindex="0" @click="goList({ serviceType: row.key })" @keydown.enter="goList({ serviceType: row.key })">
                <span class="w-24 text-xs text-neutral-600 truncate">{{ row.label }}</span>
                <span class="flex-1 h-1.5 bg-neutral-100 rounded-full overflow-hidden"><span class="block h-full rounded-full" :style="{ width: row.pct + '%', background: row.color || 'var(--primary-500)' }"></span></span>
                <span class="w-8 text-right text-xs text-neutral-700">{{ row.value }}</span>
              </div>
              <div v-if="!Object.keys(stats.byServiceType).length" class="ui-empty">—</div>
            </div>
          </div>
          <div class="panel">
            <div class="px-4 py-3 border-b border-b-solid border-neutral-50 text-sm font-semibold text-neutral-800 flex-shrink-0 flex items-center gap-1.5"><svg class="w-3.5 h-3.5 text-neutral-400" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('list-checks')"></svg>{{ t('views.crm.dashboard.byMajorCategory') }}</div>
            <div class="p-4 flex flex-col gap-2">
              <div v-for="row in bars(stats.byMajorCategory, 'category')" :key="row.key" class="flex items-center gap-2 crm-bar-row" role="button" tabindex="0" @click="goList({ categoryMajor: row.key })" @keydown.enter="goList({ categoryMajor: row.key })">
                <span class="w-24 text-xs text-neutral-600 truncate">{{ row.label }}</span>
                <span class="flex-1 h-1.5 bg-neutral-100 rounded-full overflow-hidden"><span class="block h-full rounded-full" :style="{ width: row.pct + '%', background: row.color || 'var(--primary-500)' }"></span></span>
                <span class="w-8 text-right text-xs text-neutral-700">{{ row.value }}</span>
              </div>
              <div v-if="!Object.keys(stats.byMajorCategory).length" class="ui-empty">—</div>
            </div>
          </div>
          <div class="panel">
            <div class="px-4 py-3 border-b border-b-solid border-neutral-50 text-sm font-semibold text-neutral-800 flex-shrink-0 flex items-center gap-1.5"><svg class="w-3.5 h-3.5 text-neutral-400" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('folder')"></svg>{{ t('views.crm.dashboard.byAccount') }}</div>
            <div class="p-4 flex flex-col gap-2">
              <div v-for="row in accountBars" :key="row.accountId" class="flex items-center gap-2 crm-bar-row" role="button" tabindex="0" @click="goList({ accountId: row.accountId })" @keydown.enter="goList({ accountId: row.accountId })">
                <span class="w-24 text-xs text-neutral-600 truncate">{{ row.name }}</span>
                <span class="flex-1 h-1.5 bg-neutral-100 rounded-full overflow-hidden"><span class="block h-full rounded-full" :style="{ width: row.pct + '%', background: row.color || 'var(--primary-500)' }"></span></span>
                <span class="w-8 text-right text-xs text-neutral-700">{{ row.count }}</span>
              </div>
              <div v-if="!accountBars.length" class="ui-empty">—</div>
            </div>
          </div>
        </div>
      </template>

      <!-- Monthly report tab -->
      <template v-else>
        <div class="card max-w-[640px]">
          <h3 class="card-title">{{ t('views.crm.dashboard.reportHeading', { month: stats.month }) }}</h3>
          <p class="text-sm text-neutral-700 leading-relaxed mb-4">{{ reportSummary }}</p>
          <table class="w-full border-collapse text-sm">
            <tbody>
              <tr v-for="r in reportRows" :key="r.label">
                <th class="text-left py-2 px-2.5 text-neutral-600 font-semibold border-b border-b-solid border-neutral-100 w-2/5">{{ r.label }}</th>
                <td class="py-2 px-2.5 text-neutral-800 border-b border-b-solid border-neutral-100">{{ r.value }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>
    </template>
    <div v-else class="ui-empty">{{ t('common.loading') }}</div>
  </div>
</template>

<script setup lang="ts">
import { csvSafeText } from '@/utils/csv'
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { actionIcon } from '@/utils/uiIcons'
import { statusCategoryMap } from '@/utils/issue'
import { formatMinutes } from '@/utils/crmSla'
import { useCrmStore } from '@/stores/crmStore'
import { useIssueStore } from '@/stores/issueStore'
import ProjectPicker from '@/components/ProjectPicker.vue'
import type { CrmStats, Project, TaxonomyNode } from '@/types/issue'

const { t, locale } = useI18n()
const router = useRouter()
const crmStore = useCrmStore()
const issueStore = useIssueStore()

const projectId = ref('')
const month = ref(defaultMonth())
const tab = ref<'kpi' | 'report'>('kpi')
const stats = ref<CrmStats | null>(null)

function defaultMonth(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

const crmProjects = computed<Project[]>(() =>
  issueStore.projects.filter((p) => p.template === 'crm')
)

const lbl = (l: TaxonomyNode['label']): string =>
  typeof l === 'string' ? l : (l?.[locale.value as 'ko' | 'en' | 'ja'] || (locale.value === 'ko' ? l?.ko || l?.en : l?.en || l?.ko) || '')

function taxLabel(taxKey: string, itemKey: string): string {
  const tax = crmStore.taxonomy(taxKey)
  const node = (tax?.items || []).find((n) => n.key === itemKey)
  return node ? lbl(node.label) : itemKey
}

interface BarRow { key: string; label: string; value: number; pct: number; color: string }
function taxColor(taxKey: string, itemKey: string): string {
  const tax = crmStore.taxonomy(taxKey)
  return (tax?.items || []).find((n) => n.key === itemKey)?.color || ''
}
function bars(dist: Record<string, number>, taxKey: string): BarRow[] {
  const entries = Object.entries(dist || {})
  const max = Math.max(1, ...entries.map(([, v]) => v))
  return entries
    .sort((a, b) => b[1] - a[1])
    .map(([key, value]) => ({ key, label: taxLabel(taxKey, key), value, pct: Math.round((value / max) * 100), color: taxColor(taxKey, key) }))
}
const accountBars = computed(() => {
  const list = stats.value?.byAccount || []
  const max = Math.max(1, ...list.map((a) => a.count))
  return list.map((a) => ({ ...a, pct: Math.round((a.count / max) * 100), color: '' }))
})

// formatMinutes is shared with the ticket detail's SLA badge so both read the same way.
const avgHm = computed(() => formatMinutes(stats.value?.avgResolutionMinutes || 0))
const firstResponseHm = computed(() => formatMinutes(stats.value?.avgFirstResponseMinutes || 0))

// The SLA block is optional in practice (an older API, a cached response): a missing one must not
// take the whole KPI tab down with it.
function rateWithCount(v?: { met: number; breached: number; rate: number }): string {
  if (!v) return '0% (0/0)'
  return `${v.rate}% (${v.met}/${v.met + v.breached})`
}

const reportSummary = computed(() => {
  const s = stats.value
  if (!s) return ''
  return t('views.crm.dashboard.reportSummary', {
    month: s.month,
    received: s.totals.received,
    resolved: s.totals.resolved,
    avg: avgHm.value,
    faultRate: s.fault.rate,
  })
})

const reportRows = computed(() => {
  const s = stats.value
  if (!s) return []
  return [
    { label: t('views.crm.dashboard.received'), value: String(s.totals.received) },
    { label: t('views.crm.dashboard.resolved'), value: String(s.totals.resolved) },
    { label: t('views.crm.dashboard.unresolved'), value: String(s.totals.unresolved) },
    { label: t('views.crm.dashboard.faultRate'), value: `${s.fault.rate}% (${s.fault.count})` },
    { label: t('views.crm.dashboard.misjudgedRate'), value: `${s.fault.misjudgedRate}% (${s.fault.misjudgedCount})` },
    { label: t('views.crm.dashboard.avgResolution'), value: avgHm.value },
    { label: t('views.crm.sla.avgFirstResponse'), value: firstResponseHm.value },
    { label: t('views.crm.sla.complianceFirstResponse'), value: rateWithCount(s.sla?.firstResponse) },
    { label: t('views.crm.sla.complianceResolve'), value: rateWithCount(s.sla?.resolve) },
    { label: t('views.crm.sla.reopenRate'), value: `${s.reopen?.rate ?? 0}% (${s.reopen?.count ?? 0})` },
    { label: t('views.crm.dashboard.fcr'), value: `${s.firstCallResolution.rate}% (${s.firstCallResolution.count})` },
    { label: t('views.crm.dashboard.transferred'), value: String(s.transferredCount) },
  ]
})

// ── Aggregate drill-down: clicking an entry opens the ticket list (/issues) for that month and filter ──
const crmProject = computed<Project | null>(() => crmProjects.value.find((p) => p.id === projectId.value) || null)
const crmStatuses = computed(() => issueStore.statusOptions.filter((k) => String(k).startsWith('crm_')))
const doneStatuses = computed(() => crmStatuses.value.filter((k) => statusCategoryMap[k] === 'done'))
const nonDoneStatuses = computed(() => crmStatuses.value.filter((k) => statusCategoryMap[k] !== 'done'))
const faultKeys = computed(() => (crmStore.taxonomy('reception_type')?.items || []).filter((n) => n.isFault).map((n) => n.key))
const transferKeys = computed(() => (crmStore.taxonomy('resolution_method')?.items || []).filter((n) => n.isTransfer).map((n) => n.key))

function monthRange(m: string): { createdAfter: string; createdBefore: string } {
  const parts = m.split('-')
  const y = Number(parts[0]) || 0
  const mo = Number(parts[1]) || 1
  const next = mo === 12 ? `${y + 1}-01-01` : `${y}-${String(mo + 1).padStart(2, '0')}-01`
  return { createdAfter: `${m}-01`, createdBefore: next }
}

// Navigate to the list with the extra filters applied. The dashboard groups by receivedAt month; the list approximates with createdAt month.
function goList(extra: Record<string, string>) {
  const p = crmProject.value
  if (!p || issueStore.readOnly) return
  const query: Record<string, string> = { project: p.prefix || p.id, ...monthRange(month.value), ...extra }
  for (const k of Object.keys(query)) if (!query[k]) delete query[k]
  router.push({ path: '/issues', query })
}

async function reload() {
  if (!projectId.value) { stats.value = null; return }
  stats.value = null
  stats.value = await crmStore.loadCrmStats(projectId.value, month.value)
}

// Reloads on the view:refresh event fired by the header's global refresh button (the header owns the spinner).
async function refresh() {
  await Promise.all([issueStore.loadMeta(true), crmStore.loadTaxonomies(true)])
  await reload()
}
const headerSlotReady = ref(false)

function downloadCsv() {
  const s = stats.value
  if (!s) return
  const rows: string[][] = [[t('views.crm.dashboard.metric'), t('views.crm.dashboard.value')], ...reportRows.value.map((r) => [r.label, r.value])]
  const csv = '﻿' + rows.map((r) => r.map((c) => `"${csvSafeText(c).replace(/"/g, '""')}"`).join(',')).join('\r\n')
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `crm-${s.month}.csv`
  a.click()
  URL.revokeObjectURL(url)
}

onMounted(async () => {
  headerSlotReady.value = true
  window.addEventListener('view:refresh', refresh)
  await Promise.all([issueStore.loadMeta(true), crmStore.loadTaxonomies()])
  const first = crmProjects.value[0]
  if (first) { projectId.value = first.id; await reload() }
})
onUnmounted(() => window.removeEventListener('view:refresh', refresh))
</script>

<style scoped>
/* Clickable KPI card — replaces .card's layout utilities (flex/gap/padding) and adds a hover accent */
.kpi-card {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  padding: 1rem;
  cursor: pointer;
  transition: border-color 0.15s;
}
.kpi-card:hover { border-color: var(--primary-300); }
.kpi-card:focus-visible { outline: 2px solid var(--primary-400); outline-offset: 2px; }
/* Clickable distribution bar row */
.crm-bar-row {
  cursor: pointer;
  margin: 0 -0.25rem;
  padding: 0.125rem 0.25rem;
  border-radius: 6px;
  transition: background 0.15s;
}
.crm-bar-row:hover { background: var(--neutral-50); }
.crm-bar-row:focus-visible { outline: 2px solid var(--primary-400); outline-offset: 1px; }
</style>
