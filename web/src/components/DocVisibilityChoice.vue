<template>
  <section class="mb-4" data-test="doc-visibility">
    <div class="text-xs font-semibold text-neutral-600 mb-1">{{ t('views.docTransfer.visibilityTitle') }}</div>
    <p class="m-0 mb-2 text-xs text-neutral-500">{{ t('views.docTransfer.visibilityHint') }}</p>
    <div v-if="counts.org" class="flex items-center gap-2 py-1 text-sm">
      <div class="flex-1 min-w-0 text-neutral-700">{{ t('views.docTransfer.sourceOrg', { count: counts.org }) }}</div>
      <select v-model="orgChoice" class="field w-56 shrink-0" data-test="vis-org">
        <option value="org">{{ t('views.docTransfer.keepOrg') }}</option>
        <option value="private">{{ t('views.docTransfer.onlyAuthor') }}</option>
        <option v-for="team in teams" :key="team.id" :value="team.id">{{ team.name }}</option>
      </select>
    </div>
    <div v-if="counts.team" class="flex items-center gap-2 py-1 text-sm">
      <div class="flex-1 min-w-0 text-neutral-700">{{ t('views.docTransfer.sourceTeam', { count: counts.team }) }}</div>
      <select v-model="teamChoice" class="field w-56 shrink-0" data-test="vis-team">
        <option value="private">{{ t('views.docTransfer.onlyAuthor') }}</option>
        <option v-for="team in teams" :key="team.id" :value="team.id">{{ team.name }}</option>
      </select>
    </div>
    <div v-if="counts.private" class="py-1 text-sm text-neutral-700">{{ t('views.docTransfer.sourcePrivate', { count: counts.private }) }}</div>
  </section>
</template>

<script setup lang="ts">
// What each source visibility becomes on this server. Teams do not travel, and nothing here can make
// a document visible to more people than it was.
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { DocVisibilityChoice } from '@/utils/itkDocs'

defineProps<{ counts: { org: number; team: number; private: number }; teams: { id: string; name: string }[] }>()
const model = defineModel<DocVisibilityChoice>({ required: true })
const { t } = useI18n()

const orgChoice = ref('org')
const teamChoice = ref('private')
const asChoice = (v: string) => (v === 'org' || v === 'private' ? { mode: v } : { mode: 'team', teamIds: [v] })
const choice = computed(() => ({ org: asChoice(orgChoice.value), team: asChoice(teamChoice.value) }) as DocVisibilityChoice)
watch(choice, (v) => { model.value = v }, { immediate: true })
</script>
