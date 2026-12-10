<template>
  <div class="ps-form">
    <!-- Audience: who sees the menu and may run the plugin. -->
    <fieldset class="ps-group">
      <legend>{{ t('views.plugins.settings.audience') }}</legend>
      <p class="ps-help">{{ t('views.plugins.settings.audienceHelp') }}</p>
      <label class="ps-check">
        <input type="checkbox" :checked="model.audience.all" @change="set((s) => (s.audience.all = !s.audience.all))" />
        {{ t('views.plugins.settings.audienceAll') }}
      </label>
      <div class="ps-cols">
        <div>
          <div class="ps-sub">{{ t('views.plugins.settings.teams') }}</div>
          <CheckList :model-value="model.audience.teamIds" :options="teamOptions" :disabled="model.audience.all" @update:model-value="(v) => set((s) => (s.audience.teamIds = v))" />
        </div>
        <div>
          <div class="ps-sub">{{ t('views.plugins.settings.users') }}</div>
          <CheckList :model-value="model.audience.userIds" :options="userOptions" :disabled="model.audience.all" @update:model-value="(v) => set((s) => (s.audience.userIds = v))" />
        </div>
      </div>
      <p v-if="!audienceValid" class="ps-error">{{ t('views.plugins.settings.audienceRequired') }}</p>
    </fieldset>

    <fieldset class="ps-group">
      <legend>{{ t('views.plugins.settings.projects') }}</legend>
      <p class="ps-help">{{ t('views.plugins.settings.projectsHelp') }}</p>
      <CheckList :model-value="model.projectIds" :options="projectOptions" :locked-title="t('views.plugins.settings.confidential')" @update:model-value="(v) => set((s) => (s.projectIds = v))" />
    </fieldset>

    <!-- Target teams: whose workload the plugin calendar shows, in whatever project it is. -->
    <fieldset class="ps-group">
      <legend>{{ t('views.plugins.settings.targetTeams') }}</legend>
      <p class="ps-help">{{ t('views.plugins.settings.targetTeamsHelp') }}</p>
      <CheckList :model-value="model.teamIds || []" :options="teamOptions" @update:model-value="(v) => set((s) => (s.teamIds = v))" />
    </fieldset>
  </div>
</template>

<script setup lang="ts">
// Install settings of a plugin (IST-60 D4/D5/D8): audience, target projects, target teams.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import CheckList from '@/components/plugins/CheckList.vue'
import type { PluginSettings } from '@/api/plugins'
import { useIssueStore } from '@/stores/issueStore'


const props = defineProps<{ modelValue: PluginSettings }>()
const emit = defineEmits<{ (e: 'update:modelValue', v: PluginSettings): void }>()
const { t } = useI18n()
const issueStore = useIssueStore()

const model = computed(() => props.modelValue)
// Every edit emits a fresh copy, so the parent's object is never mutated in place.
function set(mutate: (s: PluginSettings) => void) {
  const next: PluginSettings = JSON.parse(JSON.stringify(props.modelValue))
  mutate(next)
  emit('update:modelValue', next)
}

const teamOptions = computed(() => issueStore.teams.map((tm) => ({ value: tm.id, label: tm.name, color: tm.color || undefined })))
const userOptions = computed(() =>
  issueStore.assignees
    .filter((a) => a.active && a.actorType !== 'device')
    .map((a) => ({ value: a.id, label: a.name, hint: issueStore.getTeamName(a.teamId) || undefined })),
)
const projectOptions = computed(() =>
  issueStore.projects.map((p) => ({ value: p.id, label: `${p.name} (${p.prefix})`, color: p.color, hint: issueStore.getTeamName(p.teamId) || undefined, locked: !!p.confidential })),
)

const audienceValid = computed(
  () => model.value.audience.all || model.value.audience.teamIds.length > 0 || model.value.audience.userIds.length > 0,
)
</script>

<style scoped lang="scss">
.ps-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}
.ps-group {
  margin: 0;
  padding: 0;
  border: none;
  display: flex;
  flex-direction: column;
  gap: 6px;
  legend {
    padding: 0;
    margin-bottom: 2px;
    font-size: var(--text-sm);
    font-weight: 700;
    color: var(--neutral-800);
  }
}
.ps-help {
  margin: 0;
  font-size: var(--text-xs);
  color: var(--neutral-500);
}
.ps-cols {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--space-3);
}
.ps-sub {
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--neutral-600);
  margin: 2px 0;
}
.ps-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--text-sm);
  color: var(--neutral-800);
  cursor: pointer;
}
.ps-error {
  margin: 0;
  font-size: var(--text-xs);
  color: var(--danger-dark);
}
</style>
