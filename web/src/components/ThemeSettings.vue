<template>
  <div class="grid gap-4">
    <div class="flex items-center gap-3">
      <label class="text-sm text-neutral-600 min-w-[96px]">{{ t('views.userProfile.theme.themeLabel') }}</label>
      <select
        class="flex-1 h-[34px] px-2.5 border border-solid border-neutral-200 rounded-md bg-neutral-0 text-neutral-800 text-sm outline-none focus:border-primary-400 focus:shadow-[var(--focus-ring)]"
        :value="themeStore.activeId"
        @change="onSelectTheme"
      >
        <option v-for="th in themeStore.themes" :key="th.id" :value="th.id">{{ th.name }}</option>
      </select>
      <div class="inline-flex border border-solid border-neutral-200 rounded-md overflow-hidden shrink-0 h-[34px]" role="group" :aria-label="t('views.userProfile.theme.modeLabel')">
        <button
          type="button"
          class="inline-flex items-center justify-center w-[34px] h-[34px] border-none p-0"
          :class="themeStore.preference === 'light' ? 'bg-primary text-white hover:bg-primary hover:text-white' : 'bg-neutral-0 text-neutral-600 hover:bg-neutral-50 hover:text-neutral-800'"
          :title="t('app.lightMode')"
          :aria-label="t('app.lightMode')"
          :aria-pressed="themeStore.preference === 'light'"
          @click="themeStore.setPreference('light')"
        >
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" v-html="actionIcon('theme-light')"></svg>
        </button>
        <button
          type="button"
          class="inline-flex items-center justify-center w-[34px] h-[34px] border-l border-y-0 border-r-0 border-solid border-neutral-200 p-0"
          :class="themeStore.preference === 'dark' ? 'bg-primary text-white hover:bg-primary hover:text-white' : 'bg-neutral-0 text-neutral-600 hover:bg-neutral-50 hover:text-neutral-800'"
          :title="t('app.darkMode')"
          :aria-label="t('app.darkMode')"
          :aria-pressed="themeStore.preference === 'dark'"
          @click="themeStore.setPreference('dark')"
        >
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" v-html="actionIcon('theme-dark')"></svg>
        </button>
        <button
          type="button"
          class="inline-flex items-center justify-center w-[34px] h-[34px] border-l border-y-0 border-r-0 border-solid border-neutral-200 p-0"
          :class="themeStore.preference === 'auto' ? 'bg-primary text-white hover:bg-primary hover:text-white' : 'bg-neutral-0 text-neutral-600 hover:bg-neutral-50 hover:text-neutral-800'"
          :title="t('app.autoMode')"
          :aria-label="t('app.autoMode')"
          :aria-pressed="themeStore.preference === 'auto'"
          @click="themeStore.setPreference('auto')"
        >
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" v-html="actionIcon('theme-auto')"></svg>
        </button>
      </div>
    </div>

    <div class="flex items-center gap-3" v-if="iconStore.packs.length">
      <label class="text-sm text-neutral-600 min-w-[96px]">{{ t('views.userProfile.theme.iconLabel') }}</label>
      <select
        class="flex-1 h-[34px] px-2.5 border border-solid border-neutral-200 rounded-md bg-neutral-0 text-neutral-800 text-sm outline-none focus:border-primary-400 focus:shadow-[var(--focus-ring)]"
        :value="iconStore.activeId || iconStore.defaultId || ''"
        @change="onSelectIcon"
      >
        <option v-for="p in iconStore.packs" :key="p.id" :value="p.id">{{ p.name }}</option>
      </select>
    </div>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { useThemeStore } from '@/stores/themeStore'
import { useIconStore } from '@/stores/iconStore'
import { actionIcon } from '@/utils/uiIcons'

const { t } = useI18n()
const themeStore = useThemeStore()
const iconStore = useIconStore()

function onSelectTheme(e: Event) {
  themeStore.setActiveTheme((e.target as HTMLSelectElement).value)
}

function onSelectIcon(e: Event) {
  iconStore.setActiveIcon((e.target as HTMLSelectElement).value)
}
</script>
