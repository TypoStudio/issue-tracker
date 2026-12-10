<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useIssueStore } from '@/stores/issueStore'
import { colorFromSeed } from '@/utils/avatarColor'

interface Props {
  id?: string
  name?: string
  color?: string
  photoUrl?: string | null
  teamId?: string
  teamColor?: string
  size?: number
  showTeamBorder?: boolean
  gradient?: boolean
  fallbackLetter?: string
  radius?: string
  /** Force the archived (withdrawn) member treatment. When unset it's derived from the store's assignee.withdrawn. */
  withdrawn?: boolean
}

const props = withDefaults(defineProps<Props>(), {
  size: 24,
  showTeamBorder: true,
  gradient: false,
  radius: '50%',
})

const issueStore = useIssueStore()
const { t } = useI18n()

const assignee = computed(() => (props.id ? issueStore.getAssigneeById(props.id) : null))
const isWithdrawn = computed(() => props.withdrawn ?? assignee.value?.withdrawn ?? false)
// Inactive — either archived on withdrawal or deactivated by an admin — shown dimmed with a dashed outline. Withdrawn additionally gets a gray background, a hidden photo and its own title.
const isInactive = computed(() => isWithdrawn.value || assignee.value?.active === false)
const displayName = computed(() => props.name ?? assignee.value?.name ?? '')
const displayColor = computed(() =>
  props.color ?? assignee.value?.color ?? colorFromSeed(props.id ?? displayName.value)
)
const displayPhoto = computed(() =>
  isWithdrawn.value ? null : (props.photoUrl !== undefined ? props.photoUrl : assignee.value?.photoUrl ?? null)
)
const displayTeamColor = computed(() => {
  if (props.teamColor !== undefined) return props.teamColor
  const tid = props.teamId ?? assignee.value?.teamId
  return tid ? issueStore.getTeamColor(tid) : ''
})

const letter = computed(() => {
  const src = props.fallbackLetter ?? displayName.value ?? ''
  return (src || '?').charAt(0)
})

function darken(hex: string): string {
  const h = (hex || '#6a748a').replace('#', '')
  if (h.length !== 6) return hex
  const r = Math.max(0, parseInt(h.substring(0, 2), 16) - 40)
  const g = Math.max(0, parseInt(h.substring(2, 4), 16) - 40)
  const b = Math.max(0, parseInt(h.substring(4, 6), 16) - 40)
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`
}

const bg = computed(() => {
  if (isWithdrawn.value) return 'var(--neutral-300)' // withdrawn member — neutral gray
  const c = displayColor.value
  return props.gradient ? `linear-gradient(135deg, ${c}, ${darken(c)})` : c
})

const ringWidth = computed(() => Math.max(2, Math.round(props.size / 14)))

const rootStyle = computed(() => ({
  width: `${props.size}px`,
  height: `${props.size}px`,
  fontSize: `${Math.max(Math.round(props.size * 0.4), 9)}px`,
  background: bg.value,
  borderRadius: props.radius,
  boxShadow:
    !isInactive.value && props.showTeamBorder && displayTeamColor.value
      ? `0 0 0 ${ringWidth.value}px ${displayTeamColor.value}`
      : 'none',
}))
</script>

<template>
  <span
    class="inline-flex items-center justify-center overflow-hidden shrink-0 relative leading-1 border box-border font-semibold text-white"
    :class="isInactive ? 'border-dashed border-neutral-400 opacity-70' : 'border-solid border-white'"
    :style="rootStyle"
    :title="isWithdrawn ? t('common.withdrawnMember') : undefined"
  >
    <img v-if="displayPhoto" :src="displayPhoto" :alt="displayName" class="absolute inset-0 w-full h-full object-cover" />
    <template v-else>{{ letter }}</template>
  </span>
</template>
