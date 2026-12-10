<template>
  <!-- 감사 로그 패널(z-1100) 위에서도 열리므로 z-1200 유지. -->
  <BaseModal
    :title="t('views.orgSettings.editModal.title')"
    :dirty="dirty"
    @close="emit('close')"
  >
    <!-- Avatar -->
    <div class="mb-4">
      <span class="block text-sm font-semibold mb-2 text-neutral-700">{{ t('views.orgSettings.editModal.avatarLabel') }}</span>
      <div class="flex items-center gap-3">
        <span class="inline-flex items-center justify-center w-14 h-14 rounded-full text-white font-bold text-[1.4rem] shrink-0 overflow-hidden" :style="avatarStyle">
          <img v-if="previewUrl" :src="previewUrl" alt="" class="w-full h-full object-cover" />
          <template v-else>{{ initial }}</template>
        </span>
        <div class="flex flex-col gap-2">
          <button type="button" class="btn btn-ghost btn-xs" @click="pickFile">{{ t('views.orgSettings.editModal.uploadImage') }}</button>
          <button v-if="previewUrl" type="button" class="btn btn-ghost btn-xs" @click="removeImage">{{ t('views.orgSettings.editModal.removeImage') }}</button>
          <input ref="fileInput" type="file" accept="image/*" hidden @change="onFilePicked" />
        </div>
      </div>
      <div class="flex flex-wrap gap-2 mt-3">
        <button
          v-for="c in PALETTE"
          :key="c"
          type="button"
          class="oie-swatch"
          :class="{ active: avatarColor === c }"
          :style="{ backgroundColor: c }"
          :aria-label="t('views.orgSettings.editModal.swatchAria', { color: c })"
          @click="avatarColor = c"
        ></button>
        <button
          type="button"
          class="oie-swatch-auto"
          :class="{ active: !avatarColor }"
          :aria-label="t('views.orgSettings.editModal.autoColor')"
          :title="t('views.orgSettings.editModal.autoColorTitle')"
          @click="avatarColor = ''"
        >{{ t('views.orgSettings.editModal.autoColor') }}</button>
      </div>
      <small class="block mt-2 text-xs text-neutral-500">{{ t('views.orgSettings.editModal.help') }}</small>
    </div>

    <!-- Org name -->
    <div class="mb-4">
      <label class="block text-sm font-semibold mb-2 text-neutral-700" for="oie-name">{{ t('views.orgSettings.editModal.nameLabel') }}</label>
      <input id="oie-name" v-model="name" type="text" class="field" maxlength="80" :placeholder="t('views.orgSettings.editModal.namePlaceholder')" />
    </div>

    <!-- Email language -->
    <div class="mb-4">
      <label class="block text-sm font-semibold mb-2 text-neutral-700" for="oie-lang">{{ t('views.orgSettings.fieldEmailLang') }}</label>
      <select id="oie-lang" v-model="emailLang" class="field">
        <option v-for="l in EMAIL_LANGS" :key="l" :value="l">{{ t('views.emailTemplates.lang.' + l) }}</option>
      </select>
      <small class="block mt-1 text-xs text-neutral-500">{{ t('views.orgSettings.emailLangHint') }}</small>
    </div>

    <!-- Password expiry -->
    <div v-if="!isStandalone" class="mb-4">
      <label class="block text-sm font-semibold mb-2 text-neutral-700" for="oie-pwexp">{{ t('views.orgSettings.fieldPwExpire') }}</label>
      <select id="oie-pwexp" v-model.number="pwExpireDays" class="field">
        <option :value="0">{{ t('views.orgSettings.pwExpireNever') }}</option>
        <option :value="60">{{ t('views.orgSettings.pwExpireDaysN', { days: 60 }) }}</option>
        <option :value="90">{{ t('views.orgSettings.pwExpireDaysN', { days: 90 }) }}</option>
        <option :value="180">{{ t('views.orgSettings.pwExpireDaysN', { days: 180 }) }}</option>
      </select>
      <small class="block mt-1 text-xs text-neutral-500">{{ t('views.orgSettings.pwExpireHint') }}</small>
    </div>

    <!-- Branding (theme/mode/icon) — applied as the fallback for members with no personal theme. The logo reuses the avatar above. -->
    <div class="mb-4">
      <span class="block text-sm font-semibold mb-2 text-neutral-700">{{ t('views.orgSettings.editModal.brandingLabel') }}</span>
      <div class="grid gap-3">
        <div>
          <label class="block text-xs text-neutral-600 mb-1" for="oie-theme">{{ t('views.orgSettings.editModal.themeLabel') }}</label>
          <select id="oie-theme" v-model="themeId" class="field">
            <option value="">{{ t('views.orgSettings.editModal.brandingDefault') }}</option>
            <option v-for="th in themeStore.themes" :key="th.id" :value="th.id">{{ th.name }}</option>
          </select>
        </div>
        <div>
          <label class="block text-xs text-neutral-600 mb-1" for="oie-mode">{{ t('views.orgSettings.editModal.modeLabel') }}</label>
          <select id="oie-mode" v-model="themeMode" class="field">
            <option value="">{{ t('views.orgSettings.editModal.brandingDefault') }}</option>
            <option value="light">{{ t('app.lightMode') }}</option>
            <option value="dark">{{ t('app.darkMode') }}</option>
          </select>
        </div>
        <div v-if="iconStore.packs.length">
          <label class="block text-xs text-neutral-600 mb-1" for="oie-icon">{{ t('views.orgSettings.editModal.iconLabel') }}</label>
          <select id="oie-icon" v-model="iconId" class="field">
            <option value="">{{ t('views.orgSettings.editModal.brandingDefault') }}</option>
            <option v-for="p in iconStore.packs" :key="p.id" :value="p.id">{{ p.name }}</option>
          </select>
        </div>
      </div>
      <small class="block mt-2 text-xs text-neutral-500">{{ t('views.orgSettings.editModal.brandingHint') }}</small>
    </div>

    <p v-if="error" class="msg msg-error">{{ error }}</p>

    <template #footer="{ close }">
      <button type="button" class="btn btn-text" @click="close()">{{ t('common.cancel') }}</button>
      <button type="button" class="btn btn-primary" :disabled="saving || !name.trim()" @click="save">
        <span v-if="saving" class="btn-spin"></span>{{ saving ? t('views.orgSettings.editModal.saving') : t('views.orgSettings.editModal.save') }}
      </button>
    </template>
  </BaseModal>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'
import { isStandalone } from '@/utils/standalone'
import { useI18n } from 'vue-i18n'
import { post, patch } from '@/api/client'
import { themeHex } from '@/utils/themeColor'
import BaseModal from '@/components/BaseModal.vue'
import { useThemeStore } from '@/stores/themeStore'
import { useIconStore } from '@/stores/iconStore'

const props = defineProps<{ org: any }>()
const emit = defineEmits<{ close: []; saved: [org: any] }>()

const { t } = useI18n()

// The palette is drawn from the active theme's color tokens so it follows the theme, avoiding hardcoded values.
// The stored value has to be a real hex (it's used directly as the avatar background), so the token's computed value is read.
const PALETTE = ref<string[]>([])
onMounted(() => {
  const tokens = [
    '--primary-500', '--info-base', '--success-base', '--warning-base', '--danger-base',
    '--purple-base', '--primary-300', '--primary-700', '--success-dark', '--warning-dark',
  ]
  PALETTE.value = [...new Set(tokens.map(tk => themeHex(tk)))]
})

function colorOf(orgId: string): string {
  let h = 0
  for (let i = 0; i < orgId.length; i++) h = (h * 31 + orgId.charCodeAt(i)) >>> 0
  return `hsl(${h % 360} 60% 55%)`
}

const name = ref<string>(props.org?.name || '')
const avatarColor = ref<string>(props.org?.avatarColor || '')
const EMAIL_LANGS = ['ko', 'en']
const emailLang = ref<string>(props.org?.emailLang || 'ko')
const pwExpireDays = ref<number>(Number(props.org?.passwordExpireDays) || 0)

// Org branding — the catalog reuses the same store (manifest) as the personal theme settings. '' means unset (the default).
const themeStore = useThemeStore()
const iconStore = useIconStore()
const themeId = ref<string>(props.org?.themeId || '')
const themeMode = ref<string>(props.org?.themeMode || '')
const iconId = ref<string>(props.org?.iconId || '')

// Image state: a newly picked file (filePreview) wins over the existing server image (org.avatarUrl), unless it was removed
const pickedFile = ref<File | null>(null)
const filePreview = ref<string>('')
const removed = ref(false)
const fileInput = ref<HTMLInputElement | null>(null)

const previewUrl = computed(() => {
  if (filePreview.value) return filePreview.value
  if (!removed.value && props.org?.avatarUrl) return props.org.avatarUrl
  return ''
})

const initial = computed(() => ((name.value || props.org?.slug || '?').charAt(0) || '?').toUpperCase())
const avatarStyle = computed(() => ({
  backgroundColor: previewUrl.value ? 'transparent' : (avatarColor.value || colorOf(props.org?.id || '')),
}))

const saving = ref(false)
const error = ref<string | null>(null)

// BaseModal confirms before closing while this is true.
const dirty = computed(() =>
  name.value !== (props.org?.name || '') ||
  avatarColor.value !== (props.org?.avatarColor || '') ||
  emailLang.value !== (props.org?.emailLang || 'ko') ||
  pwExpireDays.value !== (Number(props.org?.passwordExpireDays) || 0) ||
  themeId.value !== (props.org?.themeId || '') ||
  themeMode.value !== (props.org?.themeMode || '') ||
  iconId.value !== (props.org?.iconId || '') ||
  !!pickedFile.value ||
  removed.value,
)

function pickFile() { fileInput.value?.click() }

function onFilePicked(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  if (!file.type.startsWith('image/')) { error.value = t('views.orgSettings.editModal.errImageOnly'); return }
  if (file.size > 3 * 1024 * 1024) { error.value = t('views.orgSettings.editModal.errImageSize'); return }
  error.value = null
  if (filePreview.value) URL.revokeObjectURL(filePreview.value)
  pickedFile.value = file
  filePreview.value = URL.createObjectURL(file)
  removed.value = false
}

function removeImage() {
  if (filePreview.value) URL.revokeObjectURL(filePreview.value)
  filePreview.value = ''
  pickedFile.value = null
  removed.value = true
}

async function save() {
  if (saving.value) return
  saving.value = true
  error.value = null
  try {
    // avatarKey semantics: undefined = unchanged, null = removed, string = a new image
    let avatarKeyUpdate: string | null | undefined
    if (pickedFile.value) {
      const { uploadUrl, avatarKey, contentType } = await post<{ uploadUrl: string; avatarKey: string; contentType?: string }>(
        `/orgs/${props.org.id}/avatar/upload-url`,
        { fileName: pickedFile.value.name, contentType: pickedFile.value.type },
      )
      const res = await fetch(uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': contentType || pickedFile.value.type || 'application/octet-stream' },
        body: pickedFile.value,
      })
      if (!res.ok) throw new Error(t('views.orgSettings.editModal.errUploadFail'))
      avatarKeyUpdate = avatarKey
    } else if (removed.value) {
      avatarKeyUpdate = null
    }

    const payload: Record<string, any> = { name: name.value.trim() }
    if (avatarColor.value !== (props.org?.avatarColor || '')) payload.avatarColor = avatarColor.value || null
    if (avatarKeyUpdate !== undefined) payload.avatarKey = avatarKeyUpdate
    if (emailLang.value !== (props.org?.emailLang || 'ko')) payload.emailLang = emailLang.value
    if (pwExpireDays.value !== (Number(props.org?.passwordExpireDays) || 0)) payload.passwordExpireDays = pwExpireDays.value
    // Branding: '' becomes null (cleared).
    if (themeId.value !== (props.org?.themeId || '')) payload.themeId = themeId.value || null
    if (themeMode.value !== (props.org?.themeMode || '')) payload.themeMode = themeMode.value || null
    if (iconId.value !== (props.org?.iconId || '')) payload.iconId = iconId.value || null

    const updated = await patch<any>(`/orgs/${props.org.id}`, payload)
    emit('saved', updated)
  } catch (e: any) {
    error.value = e?.message || t('views.orgSettings.editModal.errSaveFail')
  } finally {
    saving.value = false
  }
}

onBeforeUnmount(() => { if (filePreview.value) URL.revokeObjectURL(filePreview.value) })
</script>

<style scoped lang="scss">
.oie-swatch {
  width: 24px; height: 24px; border-radius: 50%; border: 2px solid transparent; cursor: pointer; padding: 0;
  &.active { border-color: var(--neutral-800); box-shadow: 0 0 0 2px var(--neutral-0) inset; }
}
.oie-swatch-auto {
  height: 24px;
  padding: 0 10px;
  border-radius: var(--radius-full);
  border: 1px solid var(--neutral-200);
  background: var(--neutral-100);
  color: var(--neutral-600);
  font-size: 0.75rem;
  font-weight: 600;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  &.active { border-color: var(--primary-500); color: var(--primary-500); }
}
</style>
