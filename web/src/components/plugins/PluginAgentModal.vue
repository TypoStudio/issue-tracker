<template>
  <BaseModal
    :title="t('views.plugins.agent.newTitle')"
    width="600px"
    teleport
    :closable="!busy"
    :dirty="!!request.trim()"
    @close="emit('close')"
  >
    <div class="pa-body">
      <p v-if="!canSession" class="plugin-notice is-info">{{ t('views.plugins.agent.unsupported') }}</p>
      <template v-else>
        <p class="pa-help">{{ t('views.plugins.agent.help') }}</p>

        <label class="pa-field">
          <span class="pa-label">{{ t('views.plugins.agent.requestNew') }} *</span>
          <textarea v-model="request" rows="6" class="pa-input" :placeholder="t('views.plugins.agent.requestPlaceholder')" :disabled="busy"></textarea>
        </label>

        <div class="pa-row">
          <label class="pa-field">
            <span class="pa-label">{{ t('views.plugins.agent.id') }} *</span>
            <input v-model.trim="pluginId" class="pa-input mono" placeholder="design-request" :disabled="busy" />
            <span v-if="pluginId && !idOk" class="pa-error">{{ t('views.plugins.agent.idInvalid') }}</span>
          </label>
          <label class="pa-field">
            <span class="pa-label">{{ t('views.plugins.agent.name') }} *</span>
            <input v-model="name" class="pa-input" :disabled="busy" />
          </label>
        </div>

      </template>
    </div>
    <template #footer="{ close }">
      <button type="button" class="btn btn-ghost" :disabled="busy" @click="close()">{{ t('common.cancel') }}</button>
      <button v-if="canSession" type="button" class="btn btn-primary" :disabled="!canSubmit" @click="submit">
        {{ busy ? t('views.plugins.agent.starting') : t('views.plugins.agent.submit') }}
      </button>
    </template>
  </BaseModal>
</template>

<script setup lang="ts">
// "에이전트와 만들기" (IST-60) — the form for a new plugin, which needs an id and a name first.
// "에이전트로 고치기" skips it (startPluginSession directly). Starts a dedicated plugin build conversation on the
// user's relay app — no issue is filed, and the agent writes nothing into the folder it starts in
// (a plugin is installed separately, it is not that project's source). The server renders the
// opening prompt; the agent hands its work back only through MCP save_plugin_draft, and the admin
// previews and installs drafts from the drafts card.
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import BaseModal from '@/components/BaseModal.vue'
import { isValidPluginId } from '@/plugins-host/agentBrief'
import { startPluginSession } from '@/plugins-host/startPluginSession'
import { agentCan } from '@/stores/agentTargetStore'
import { useDialog } from '@/stores/dialogStore'

const emit = defineEmits<{ (e: 'close'): void }>()

const { t } = useI18n()
const dialog = useDialog()

const canSession = computed(() => agentCan('session'))

const request = ref('')
const pluginId = ref('')
const name = ref('')
const busy = ref(false)

const idOk = computed(() => isValidPluginId(pluginId.value))

const canSubmit = computed(() => {
  if (busy.value || !request.value.trim()) return false
  return idOk.value && !!name.value.trim()
})

async function submit() {
  if (!canSubmit.value) return
  busy.value = true
  try {
    await startPluginSession({
      pluginId: pluginId.value,
      name: name.value.trim(),
      request: request.value,
    })
    emit('close')
  } catch (e: any) {
    await dialog.alert({ title: t('views.plugins.agent.startFailedTitle'), message: e?.message || String(e) })
  } finally {
    busy.value = false
  }
}
</script>

<style scoped lang="scss">
.pa-body {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding-bottom: var(--space-3);
}
.pa-help,
.pa-hint {
  margin: 0;
  font-size: var(--text-xs);
  color: var(--neutral-500);
}
.pa-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--space-3);
}
.pa-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.pa-label {
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--neutral-700);
}
.pa-input {
  box-sizing: border-box;
  width: 100%;
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  background: var(--neutral-0);
  color: var(--neutral-900);
  font: inherit;
  font-size: var(--text-sm);
  &:focus {
    outline: none;
    border-color: var(--primary-400);
  }
}
textarea.pa-input {
  resize: vertical;
}
.pa-error {
  font-size: var(--text-xs);
  color: var(--danger-dark);
}
.mono {
  font-family: var(--font-mono, monospace);
}
.plugin-notice {
  margin: 0;
  padding: 6px 10px;
  border-radius: var(--radius-md);
  font-size: var(--text-xs);
  &.is-info {
    background: var(--info-light);
    color: var(--info-dark);
  }
  &.is-warn {
    background: var(--warning-light);
    color: var(--warning-dark);
  }
}
</style>
