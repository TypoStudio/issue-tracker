<template>
  <div class="grid gap-3">
    <form class="flex items-center gap-2 flex-wrap" @submit.prevent="saveQuota">
      <label class="text-sm text-neutral-600">{{ t('views.orgSettings.holidays.quota') }}</label>
      <input v-model.number="quota" type="number" min="1" max="24" step="0.5" class="field w-[80px]" />
      <span class="text-sm text-neutral-600">{{ t('views.orgSettings.holidays.hours') }}</span>
      <button type="submit" class="btn" :disabled="busy || quota === (props.dailyQuotaHours || 8)">{{ t('views.orgSettings.save') }}</button>
    </form>
    <div class="flex items-center gap-2 flex-wrap">
      <label class="text-sm text-neutral-600">{{ t('views.orgSettings.holidays.country') }}</label>
      <input v-model="country" type="text" class="field w-[64px] uppercase" maxlength="2" />
      <select v-model.number="year" class="field w-[96px]">
        <option v-for="y in yearOptions" :key="y" :value="y">{{ y }}</option>
      </select>
      <button type="button" class="btn btn-primary" :disabled="busy" @click="importYear">
        <span v-if="importing" class="btn-spin"></span>{{ t('views.orgSettings.holidays.import') }}
      </button>
    </div>
    <p class="text-xs text-neutral-500 m-0">
      <a :href="COUNTRY_CODES_URL" target="_blank" rel="noopener noreferrer" class="text-primary">{{ t('views.orgSettings.holidays.countryCodes') }} ↗</a>
      · {{ t('views.orgSettings.holidays.source') }}
      <a :href="SOURCE_URL" target="_blank" rel="noopener noreferrer" class="text-primary">Nager.Date ↗</a>
    </p>

    <div v-if="!yearItems.length" class="text-sm text-neutral-500">{{ t('views.orgSettings.holidays.empty', { year }) }}</div>
    <ul v-else class="list-none m-0 p-0 grid gap-1">
      <li v-for="h in yearItems" :key="h.date" class="flex items-center gap-3 text-sm py-1 border-b border-solid border-neutral-100 border-x-0 border-t-0">
        <span class="w-[96px] tabular-nums text-neutral-700">{{ h.date }}</span>
        <span class="w-[32px] text-neutral-500">{{ weekday(h.date) }}</span>
        <span class="flex-1 text-neutral-800">{{ h.name }}</span>
        <span class="pill pill-sm">{{ h.source === 'api' ? t('views.orgSettings.holidays.sourceApi') : t('views.orgSettings.holidays.sourceCustom') }}</span>
        <button type="button" class="btn btn-text btn-sm" :disabled="busy" @click="remove(h.date)">{{ t('common.delete') }}</button>
      </li>
    </ul>

    <form class="flex items-center gap-2 flex-wrap" @submit.prevent="add">
      <DateField v-model="newDate" compact />
      <input v-model="newName" type="text" class="field flex-1 min-w-[160px]" maxlength="60" :placeholder="t('views.orgSettings.holidays.namePlaceholder')" />
      <button type="submit" class="btn" :disabled="busy || !newDate || !newName.trim()">{{ t('views.orgSettings.holidays.add') }}</button>
    </form>
    <p v-if="message" :class="['msg', isError ? 'msg-error' : 'msg-ok']">{{ message }}</p>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { patch, post } from '@/api/client'
import DateField from '@/components/DateField.vue'
import type { OrgHoliday } from '@/stores/orgStore'

const props = defineProps<{ orgId: string; holidays: OrgHoliday[] | null | undefined; holidayCountry: string | null | undefined; dailyQuotaHours?: number | null }>()
const emit = defineEmits<{ (e: 'updated', org: any): void }>()
const { t, locale } = useI18n()

// Supported country codes come straight from the API the import calls, so the list never drifts.
const COUNTRY_CODES_URL = 'https://date.nager.at/api/v3/AvailableCountries'
const SOURCE_URL = 'https://nagerholidays.com/'

const thisYear = new Date().getFullYear()
const yearOptions = [thisYear - 1, thisYear, thisYear + 1, thisYear + 2]
const year = ref(thisYear)
const country = ref(props.holidayCountry || 'KR')
watch(() => props.holidayCountry, (v) => { if (v) country.value = v })

// Daily workload quota (IST-65) — what one full work day holds before issues get pushed.
const quota = ref<number>(props.dailyQuotaHours || 8)
watch(() => props.dailyQuotaHours, (v) => { quota.value = v || 8 })

const newDate = ref<string | null>('')
const newName = ref('')
const importing = ref(false)
const saving = ref(false)
const busy = computed(() => importing.value || saving.value)
const message = ref<string | null>(null)
const isError = ref(false)

const all = computed(() => props.holidays ?? [])
const yearItems = computed(() => all.value.filter((h) => h.date.startsWith(`${year.value}-`)))

const weekday = (date: string) =>
  new Intl.DateTimeFormat(locale.value, { weekday: 'short' }).format(new Date(`${date}T00:00:00`))

function report(err: any, fallbackKey: string) {
  isError.value = !!err
  message.value = err ? (err?.message || t(fallbackKey)) : t(fallbackKey)
}

async function importYear() {
  importing.value = true
  message.value = null
  try {
    const org = await post<any>(`/orgs/${props.orgId}/holidays/import`, { year: year.value, countryCode: country.value.trim().toUpperCase() })
    if (org) emit('updated', org)
    report(null, 'views.orgSettings.holidays.imported')
  } catch (err: any) {
    report(err, 'views.orgSettings.holidays.saveFailed')
  } finally {
    importing.value = false
  }
}

async function saveList(list: OrgHoliday[]) {
  saving.value = true
  message.value = null
  try {
    const org = await patch<any>(`/orgs/${props.orgId}`, { holidays: list })
    if (org) emit('updated', org)
    return true
  } catch (err: any) {
    report(err, 'views.orgSettings.holidays.saveFailed')
    return false
  } finally {
    saving.value = false
  }
}

async function saveQuota() {
  saving.value = true
  message.value = null
  try {
    const org = await patch<any>(`/orgs/${props.orgId}`, { dailyQuotaHours: quota.value })
    if (org) emit('updated', org)
    report(null, 'views.orgSettings.holidays.quotaSaved')
  } catch (err: any) {
    report(err, 'views.orgSettings.holidays.saveFailed')
  } finally {
    saving.value = false
  }
}

async function add() {
  const date = newDate.value
  const name = newName.value.trim()
  if (!date || !name) return
  // A custom entry replaces whatever was on that date (the server keeps one entry per date).
  const ok = await saveList([...all.value.filter((h) => h.date !== date), { date, name, source: 'custom' }])
  if (ok) {
    newDate.value = ''
    newName.value = ''
    year.value = Number(date.slice(0, 4)) || year.value
  }
}

function remove(date: string) {
  saveList(all.value.filter((h) => h.date !== date))
}
</script>
