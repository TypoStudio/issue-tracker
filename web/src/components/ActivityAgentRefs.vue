<template>
  <!-- IST-50: the session and job an agent history line is about. A session opens its
       conversation when this computer has it; one that ran elsewhere is only named. -->
  <span v-if="sessionId || jobId" class="inline-flex flex-wrap gap-x-2 ml-1">
    <template v-if="sessionId">
      <button
        v-if="sessionKnown"
        type="button"
        class="aar-link"
        data-test="activity-session-link"
        @click.stop="sessionStore.open(sessionId)"
      >{{ t('activity.agentRef.session', { id: sessionId.slice(0, 8) }) }}</button>
      <span v-else class="font-mono text-neutral-500" :title="t('activity.agentRef.sessionElsewhere')">
        {{ t('activity.agentRef.session', { id: sessionId.slice(0, 8) }) }}
      </span>
    </template>
    <button
      v-if="jobId"
      type="button"
      class="aar-link"
      data-test="activity-job-link"
      @click.stop="openJob"
    >{{ t('activity.agentRef.job', { id: jobId.slice(0, 8) }) }}</button>
  </span>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { useAgentSessionStore } from '@/stores/agentSessionStore'

const props = defineProps<{ act: { type?: string; params?: Record<string, any> | null } }>()
const { t } = useI18n()
const router = useRouter()
const sessionStore = useAgentSessionStore()

const isAgent = computed(() => String(props.act.type || '').startsWith('agent_'))
const sessionId = computed(() => (isAgent.value && typeof props.act.params?.sessionId === 'string' ? props.act.params.sessionId : ''))
const jobId = computed(() => (isAgent.value && typeof props.act.params?.jobId === 'string' ? props.act.params.jobId : ''))
const sessionKnown = computed(() => !!sessionId.value && sessionStore.sessions.has(sessionId.value))

// No close emit, same as the profile link: the modal unmounts once the route changes.
function openJob() {
  router.push({ path: '/settings/triggers', query: { job: jobId.value } })
}
</script>

<style scoped>
.aar-link {
  padding: 0;
  border: 0;
  background: none;
  font-family: var(--font-mono, monospace);
  color: var(--primary-600);
  cursor: pointer;
}
.aar-link:hover { text-decoration: underline; }
</style>
