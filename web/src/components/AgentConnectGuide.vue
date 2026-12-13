<template>
  <div class="flex flex-col gap-3 mt-3 text-sm text-neutral-700">
    <h3 v-if="!hideTitle" class="m-0 text-sm font-semibold text-neutral-900">{{ t('agentConnect.title') }}</h3>

    <div v-for="row in tokenRows" :key="row.key" class="flex flex-col gap-1">
      <div class="flex items-center justify-between gap-2">
        <span class="text-xs text-neutral-500">{{ row.label }}</span>
        <button type="button" class="btn btn-ghost btn-sm shrink-0" @click="copy(row.key, row.value)">{{ copiedKey === row.key ? t('agentConnect.copied') : t('agentConnect.copy') }}</button>
      </div>
      <pre v-if="row.multiline" class="m-0 p-2 rounded-md bg-neutral-50 border border-solid border-neutral-200 font-mono text-xs text-neutral-900 whitespace-pre-wrap break-all select-all">{{ row.value }}</pre>
      <code v-else class="block p-2 rounded-md bg-neutral-50 border border-solid border-neutral-200 font-mono text-xs text-neutral-900 break-all select-all">{{ row.value }}</code>
    </div>

    <p class="m-0 text-xs text-neutral-500">{{ t('agentConnect.tokenHelp') }}</p>

    <!-- OAuth connections are made by a person signing in, which Standalone has no screen for. -->
    <template v-if="variant === 'full' && !isStandalone">
      <div class="flex flex-col gap-2 pt-3 border-t border-x-0 border-b-0 border-solid border-neutral-100">
        <h3 class="m-0 text-sm font-semibold text-neutral-900">{{ t('agentConnect.oauth.title') }}</h3>
        <p class="m-0">{{ t('agentConnect.oauth.intro') }}</p>

        <div v-for="row in oauthRows" :key="row.key" class="flex flex-col gap-1">
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs text-neutral-500">{{ row.label }}</span>
            <button type="button" class="btn btn-ghost btn-sm shrink-0" @click="copy(row.key, row.value)">{{ copiedKey === row.key ? t('agentConnect.copied') : t('agentConnect.copy') }}</button>
          </div>
          <code class="block p-2 rounded-md bg-neutral-50 border border-solid border-neutral-200 font-mono text-xs text-neutral-900 break-all select-all">{{ row.value }}</code>
        </div>

        <p class="m-0 text-xs text-neutral-500">{{ t('agentConnect.oauth.spec', { scopes: MCP_SCOPES.join(' · ') }) }}</p>

        <div class="flex flex-col gap-1">
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs text-neutral-500">{{ t('agentConnect.oauth.cli') }}</span>
            <button type="button" class="btn btn-ghost btn-sm shrink-0" @click="copy('cli', info.cliCommand)">{{ copiedKey === 'cli' ? t('agentConnect.copied') : t('agentConnect.copy') }}</button>
          </div>
          <code class="block p-2 rounded-md bg-neutral-50 border border-solid border-neutral-200 font-mono text-xs text-neutral-900 break-all select-all">{{ info.cliCommand }}</code>
        </div>

        <p class="m-0 text-xs text-neutral-500">{{ t('agentConnect.oauth.person') }}</p>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { isStandalone } from '@/utils/standalone'
import { buildAgentConnect, buildAgentPrompt, resolveApiBase, MCP_SCOPES } from '@/utils/agentConnect'

// hideTitle: for a host that already shows its own "how to connect" heading.
withDefaults(defineProps<{ variant?: 'token' | 'full'; hideTitle?: boolean }>(), { variant: 'token', hideTitle: false })

const { t } = useI18n()

const info = computed(() => buildAgentConnect(resolveApiBase(), window.location.origin))
const prompt = computed(() => buildAgentPrompt(info.value, (params) => t('agentConnect.prompt', params)))

const tokenRows = computed(() => [
  { key: 'mcp', label: t('agentConnect.mcpUrl'), value: info.value.mcpUrl, multiline: false },
  { key: 'claude', label: t('agentConnect.claudeCommand'), value: info.value.claudeCommand, multiline: false },
  { key: 'prompt', label: t('agentConnect.promptLabel'), value: prompt.value, multiline: true },
])
const oauthRows = computed(() => [
  { key: 'authorize', label: t('agentConnect.oauth.authorize'), value: info.value.oauth.authorizeUrl },
  { key: 'token', label: t('agentConnect.oauth.token'), value: info.value.oauth.tokenUrl },
  { key: 'register', label: t('agentConnect.oauth.register'), value: info.value.oauth.registerUrl },
  { key: 'metadata', label: t('agentConnect.oauth.metadata'), value: info.value.oauth.metadataUrl },
])

const copiedKey = ref('')
let timer: ReturnType<typeof setTimeout> | undefined
async function copy(key: string, value: string) {
  try {
    await navigator.clipboard.writeText(value)
    copiedKey.value = key
    clearTimeout(timer)
    timer = setTimeout(() => { copiedKey.value = '' }, 1500)
  } catch { /* clipboard permission denied */ }
}
onBeforeUnmount(() => clearTimeout(timer))
</script>
