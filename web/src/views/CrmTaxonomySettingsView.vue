<template>
  <!-- Same structure as project settings (SettingsView): .settings-wrap > section.card. Item and hierarchy editing lives in CrmTaxonomyItems (recursive). -->
  <div class="settings-wrap">
    <div class="settings-cols">
    <div v-for="(col, ci) in taxColumns" :key="ci" class="settings-col">
    <!-- CRM status management (moved here from project settings; crm_ is added automatically and
         stripped for display). It opens the first column, above the taxonomies. -->
    <StatusManager
      v-if="ci === 0"
      class="crm-status-card"
      mode="crm"
      :title="t('views.crm.taxonomy.statusTitle')"
      :key-placeholder="t('views.crm.taxonomy.statusKeyPlaceholder')"
    />

    <section v-for="tax in col" :key="tax.key" class="card" :class="{ 'sec-collapsed': isSecCollapsed(tax.key) }">
      <div class="card-head sec-head">
        <h2 class="card-title sec-toggle" @click="toggleSec(tax.key)">
          <svg class="card-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('tag')"></svg>
          {{ label(tax.label) }}
          <code class="tax-key">{{ tax.key }}</code>
          <span class="card-count">{{ tax.items.length }}</span>
          <span v-if="tax.levels && tax.levels > 1" class="level-pill">{{ t('views.crm.taxonomy.levels', { n: tax.levels }) }}</span>
          <svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg>
        </h2>
        <button type="button" class="btn-seed-default" :disabled="seedingKey === tax.key" @click="seedTax(tax.key)">
          <span v-if="seedingKey === tax.key" class="btn-spin"></span>{{ t('views.crm.taxonomy.seedDefaults') }}
        </button>
      </div>

      <CrmTaxonomyItems
        :items="tax.items"
        :depth="0"
        :max-depth="tax.levels || 1"
        :tax-key="tax.key"
        @change="persist(tax)"
      />
    </section>
    </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { actionIcon } from '@/utils/uiIcons'
import { useCrmStore } from '@/stores/crmStore'
import { useIssueStore } from '@/stores/issueStore'
import CrmTaxonomyItems from '@/components/CrmTaxonomyItems.vue'
import StatusManager from '@/components/StatusManager.vue'
import type { Taxonomy, TaxonomyNode } from '@/types/issue'
import { useCollapsibleSections } from '@/composables/useCollapsibleSections'

// Sections fold away so a long settings page stays scannable (styles: main.scss).
const { isSecCollapsed, toggleSec } = useCollapsibleSections('crm-taxonomy-collapsed')

const { t, locale } = useI18n()
const crmStore = useCrmStore()
const issueStore = useIssueStore()

const editable = ref<Taxonomy[]>([])
// Fixed two-column split in list order, so a card never moves column when another one is collapsed
// and the single-column stack (below 960px) reads in the same order.
const taxColumns = computed(() => {
  // floor, not ceil: the first column also carries the status card
  const half = Math.floor(editable.value.length / 2)
  return [editable.value.slice(0, half), editable.value.slice(half)]
})
const seedingKey = ref('')

const label = (l: TaxonomyNode['label']): string =>
  typeof l === 'string' ? l : (l?.[locale.value as 'ko' | 'en' | 'ja'] || (locale.value === 'ko' ? l?.ko || l?.en : l?.en || l?.ko) || '')

// Labels are stored in their original shape (a plain string, or the legacy {ko,en}); the label() helper handles both for display.
function normalizeItems(items: TaxonomyNode[]): TaxonomyNode[] {
  return (items || []).map((n) => ({
    key: n.key,
    label: n.label,
    ...(n.color ? { color: n.color } : {}),
    ...(n.isFault ? { isFault: true } : {}),
    ...(n.isTransfer ? { isTransfer: true } : {}),
    ...(n.children ? { children: normalizeItems(n.children) } : {}),
  }))
}

function hydrate() {
  editable.value = crmStore.taxonomies.map((tx) => ({
    key: tx.key,
    label: typeof tx.label === 'string' ? { ko: tx.label, en: tx.label } : { ko: tx.label?.ko || '', en: tx.label?.en || '' },
    levels: tx.levels || 1,
    items: normalizeItems(tx.items || []),
  }))
}

async function persist(tax: Taxonomy) {
  await crmStore.putTaxonomy(JSON.parse(JSON.stringify(tax)))
}

async function seedTax(key: string) {
  seedingKey.value = key
  try {
    await crmStore.seedCrmDefaults(key)
    hydrate()
  } finally {
    seedingKey.value = ''
  }
}

watch(() => crmStore.taxonomies, hydrate, { deep: false })

onMounted(async () => {
  // StatusManager needs statusOptions, so meta loading is guaranteed here for deep links; it's a no-op once cached.
  await Promise.all([crmStore.loadTaxonomies(true), issueStore.loadMeta()])
  hydrate()
})
</script>

<style scoped>
/* Columns come from .settings-cols/.settings-col (main.scss). */

.tax-key { display: none; font-family: var(--font-mono); font-size: var(--text-xs); color: var(--neutral-500); }
.card-title .tax-key { margin-left: 2px; }
.level-pill {
  font-size: var(--text-xs); color: var(--primary-600);
  background: var(--primary-50); padding: 1px 8px; border-radius: var(--radius-full);
}
.btn-seed-default {
  flex-shrink: 0; display: inline-flex; align-items: center; gap: 6px;
  padding: 4px 10px; font-size: var(--text-xs);
  border: 1px solid var(--neutral-300); border-radius: 6px;
  background: transparent; color: var(--neutral-700); cursor: pointer;
}
.btn-seed-default:hover { background: var(--neutral-100); }
.btn-seed-default:disabled { opacity: 0.6; cursor: default; }
/* The status card is just the last card of the right column — no layout of its own. */
</style>
