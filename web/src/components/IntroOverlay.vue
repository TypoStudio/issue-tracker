<template>
  <Transition name="intro-fade">
    <div v-if="visible" class="intro-overlay">
      <!-- ambient background (waves + stars + meteors) -->
      <StarfieldBackground />

      <!-- laser lines -->
      <div class="laser-lines">
        <div class="laser laser-h"></div>
        <div class="laser laser-v"></div>
      </div>

      <div class="intro-content">
        <!-- top area: logo or loading content (above progress bar) -->
        <div class="intro-main">
          <!-- logo (fade out) -->
          <Transition name="logo-fade">
            <div v-if="showLogo" class="logo-area">
              <div class="explode-ring ring-1"></div>
              <div class="explode-ring ring-2"></div>
              <div class="explode-ring ring-3"></div>
              <div class="logo-text">
                <span v-for="(char, i) in logoChars" :key="'l'+i" class="logo-char" :style="{ animationDelay: `${0.6 + i * 0.08}s` }">{{ char }}</span>
              </div>
              <div class="logo-underline"></div>
            </div>
          </Transition>

          <!-- loading content (fade in) -->
          <Transition name="phase-fade">
            <div v-if="phase === 'loading'" class="loading-section">
              <div class="welcome-msg">
                <span class="welcome-hi">{{ greeting }}</span>
                <span class="welcome-name">{{ t('views.intro.nameSuffix', { name: userName || '' }) }}</span>
                <span class="welcome-wait">{{ waitMessage }}</span>
              </div>
            </div>
          </Transition>
        </div>

        <!-- progress bar (always fixed) -->
        <div class="progress-wrap" style="animation: fadeInUp 0.5s 1s ease both;">
          <div class="progress-bar">
            <div class="progress-fill" :style="{ width: progress + '%' }"></div>
            <div class="progress-glow" :style="{ left: progress + '%' }"></div>
          </div>
          <div class="progress-info">
            <span class="progress-step">{{ step || t('views.intro.preparingDefault') }}</span>
            <span class="progress-pct">{{ progress }}%</span>
          </div>
        </div>

        <!-- ISSUE TRACKER text -->
        <div style="animation: fadeInUp 0.3s 1.2s ease both; margin-top: 16px;">
          <FuzzyText
            :fontSize="18"
            :fontWeight="800"
            fontFamily="Outfit, sans-serif"
            color="#fff"
            :enableHover="false"
            :baseIntensity="0.2"
            :fuzzRange="15"
            :fps="30"
            direction="horizontal"
            :letterSpacing="6"
          >ISSUE TRACKER</FuzzyText>
        </div>

        <!-- quote (below progress bar) -->
        <div class="intro-bottom">
        <Transition name="phase-fade">
          <div v-if="phase === 'loading'" class="quote-card">
            <div class="quote-mark">"</div>
            <div class="quote-body">
              <span class="quote-label">TODAY'S QUOTE</span>
              <p class="quote-text">{{ quote.text }}</p>
              <span class="quote-author">— {{ quote.author }}</span>
            </div>
          </div>
        </Transition>
        </div>
      </div>

    </div>
  </Transition>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { getRandomQuote } from '@/utils/quotes'
import FuzzyText from '@/components/FuzzyText.vue'
import StarfieldBackground from '@/components/StarfieldBackground.vue'
import { SITE_LOGO_WORD } from '@/utils/siteName'

// quick: the intro on refresh or boot. It ignores the minimum display time and closes as soon as content finishes loading.
// (An explicit login passes quick=false and plays the full animation.)
const props = defineProps<{ loading: boolean; progress: number; step: string; userName?: string; teamName?: string; orgName?: string; quick?: boolean }>()
const emit = defineEmits<{ done: [] }>()

const { t, tm, rt } = useI18n()

const visible = ref(true)
const phase = ref<'intro' | 'loading'>('intro')
const showLogo = ref(true)
const minTimeReached = ref(false)
const loadStarted = ref(false)

// Intro logo: the active org's name when there is one, otherwise the first word of the site name (SITE_LOGO_WORD).
const logoChars = computed<string[]>(() =>
  ((props.orgName || '').trim() || SITE_LOGO_WORD).toUpperCase().split('')
)

const pickFromI18nArray = (key: string): string => {
  const arr = tm(key) as unknown[]
  if (!Array.isArray(arr) || arr.length === 0) return ''
  const picked = arr[Math.floor(Math.random() * arr.length)]
  return rt(picked as any)
}

const greeting = computed(() => {
  const h = new Date().getHours()
  let bucket: string
  if (h < 6) bucket = 'dawn'
  else if (h < 12) bucket = 'morning'
  else if (h < 14) bucket = 'lunch'
  else if (h < 18) bucket = 'afternoon'
  else if (h < 22) bucket = 'evening'
  else bucket = 'night'
  return pickFromI18nArray(`views.intro.greetings.${bucket}`)
})

const waitMessage = pickFromI18nArray('views.intro.waitMessages')

const isDeveloper = computed(() => (props.teamName || '').includes('개발'))
const quote = computed(() => getRandomQuote(isDeveloper.value))

const close = () => {
  if (!visible.value) return
  visible.value = false
  setTimeout(() => emit('done'), 600)
}

const tryClose = () => {
  if (props.loading) return
  // quick (refresh or boot): once loading has started and then finished, close immediately with no minimum display time.
  if (props.quick) {
    if (loadStarted.value) close()
  } else if (minTimeReached.value) {
    close()
  }
}

onMounted(() => {
  // logo starts fading after 2s, loading shown after 2.6s
  setTimeout(() => { showLogo.value = false }, 2000)
  setTimeout(() => { phase.value = 'loading' }, 2600)
  setTimeout(() => { minTimeReached.value = true; tryClose() }, 3500)
  // A safety net for quick mode: if the loading signal never arrives, close after a timeout.
  if (props.quick) setTimeout(() => { loadStarted.value = true; tryClose() }, 1500)
})

watch(() => props.loading, (val) => {
  if (val) loadStarted.value = true
  tryClose()
})
</script>

<style scoped lang="scss">
.intro-overlay {
  position: fixed;
  inset: 0;
  z-index: 99999;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #050810;
  overflow: hidden;
}

/* ── laser ── */
.laser-lines { position: absolute; inset: 0; pointer-events: none; }

.laser { position: absolute; animation-fill-mode: forwards; }

.laser-h {
  width: 100%;
  height: 2px;
  top: 50%;
  background: linear-gradient(90deg, transparent, rgba(var(--primary-rgb), 0.8), transparent);
  transform: scaleX(0);
  animation: laserH 0.6s 0.3s cubic-bezier(0.16,1,0.3,1) forwards;
  box-shadow: 0 0 20px rgba(var(--primary-rgb), 0.6);
}

.laser-v {
  height: 100%;
  width: 2px;
  left: 50%;
  background: linear-gradient(180deg, transparent, rgba(125,243,168,0.8), transparent);
  transform: scaleY(0);
  animation: laserV 0.6s 0.5s cubic-bezier(0.16,1,0.3,1) forwards;
  box-shadow: 0 0 20px rgba(125,243,168,0.6);
}

@keyframes laserH { 0% { transform: scaleX(0); opacity: 1; } 60% { transform: scaleX(1); opacity: 1; } 100% { transform: scaleX(1); opacity: 0; } }
@keyframes laserV { 0% { transform: scaleY(0); opacity: 1; } 60% { transform: scaleY(1); opacity: 1; } 100% { transform: scaleY(1); opacity: 0; } }

/* ── center ── */
.intro-content {
  position: absolute;
  inset: 0;
  z-index: 2;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  pointer-events: none;
}

.intro-main {
  height: 160px;
  display: flex;
  align-items: center;
  justify-content: center;
  position: relative;
  width: 100%;
  max-width: 400px;
}

.progress-wrap { flex-shrink: 0; }

.sub-title {
  font-family: var(--font-display, 'Outfit', sans-serif);
  font-size: var(--text-lg);
  font-weight: 900;
  letter-spacing: 8px;
  color: #fff;
  position: relative;
  white-space: nowrap;
  cursor: default;
  user-select: none;
  --after-duration: 1.5s;
  --before-duration: 1s;

  &::before,
  &::after {
    content: attr(data-text);
    position: absolute;
    top: 0;
    color: #fff;
    background: transparent;
    overflow: hidden;
    clip-path: inset(0 0 0 0);
  }
  &::before {
    left: -5px;
    text-shadow: 5px 0 cyan;
    animation: animate-glitch var(--before-duration) infinite linear alternate-reverse;
  }
  &::after {
    left: 5px;
    text-shadow: -5px 0 red;
    animation: animate-glitch var(--after-duration) infinite linear alternate-reverse;
  }
}

@keyframes animate-glitch {
  0% { clip-path: inset(20% 0 50% 0); }
  5% { clip-path: inset(10% 0 60% 0); }
  10% { clip-path: inset(15% 0 55% 0); }
  15% { clip-path: inset(25% 0 35% 0); }
  20% { clip-path: inset(30% 0 40% 0); }
  25% { clip-path: inset(40% 0 20% 0); }
  30% { clip-path: inset(10% 0 60% 0); }
  35% { clip-path: inset(15% 0 55% 0); }
  40% { clip-path: inset(25% 0 35% 0); }
  45% { clip-path: inset(30% 0 40% 0); }
  50% { clip-path: inset(20% 0 50% 0); }
  55% { clip-path: inset(10% 0 60% 0); }
  60% { clip-path: inset(15% 0 55% 0); }
  65% { clip-path: inset(25% 0 35% 0); }
  70% { clip-path: inset(30% 0 40% 0); }
  75% { clip-path: inset(40% 0 20% 0); }
  80% { clip-path: inset(20% 0 50% 0); }
  85% { clip-path: inset(10% 0 60% 0); }
  90% { clip-path: inset(15% 0 55% 0); }
  95% { clip-path: inset(25% 0 35% 0); }
  100% { clip-path: inset(30% 0 40% 0); }
}

.intro-bottom { min-height: 120px; display: flex; align-items: flex-start; justify-content: center; margin-top: 24px; }

.logo-area { display: flex; flex-direction: column; align-items: center; gap: 16px; position: absolute; }

/* logo fade out */
.logo-fade-leave-active { transition: opacity 0.5s ease, transform 0.5s ease; }
.logo-fade-leave-to { opacity: 0; transform: translateY(-20px) scale(0.9); }

/* ── explosion ring ── */
.explode-ring {
  position: absolute;
  top: 50%;
  left: 50%;
  border: 2px solid;
  border-radius: 50%;
  transform: translate(-50%,-50%) scale(0);
  opacity: 0;

  &.ring-1 { width: 300px; height: 300px; border-color: rgba(var(--primary-rgb), 0.5); animation: ringExplode 1.5s 0.8s cubic-bezier(0.16,1,0.3,1) forwards; }
  &.ring-2 { width: 400px; height: 400px; border-color: rgba(125,243,168,0.3); animation: ringExplode 1.5s 1.0s cubic-bezier(0.16,1,0.3,1) forwards; }
  &.ring-3 { width: 500px; height: 500px; border-color: rgba(168,85,247,0.2); animation: ringExplode 1.5s 1.2s cubic-bezier(0.16,1,0.3,1) forwards; }
}

@keyframes ringExplode { 0% { transform: translate(-50%,-50%) scale(0); opacity: 0.8; } 100% { transform: translate(-50%,-50%) scale(1); opacity: 0; } }

/* ── logo text ── */
.logo-text { display: flex; gap: 2px; font-family: var(--font-display, 'Outfit', sans-serif); font-size: var(--text-5xl); font-weight: 800; letter-spacing: 8px; }

.logo-char { display: inline-block; color: transparent; animation: charReveal 0.6s cubic-bezier(0.16,1,0.3,1) forwards; }

@keyframes charReveal {
  0% { color: transparent; transform: translateY(40px) rotateX(90deg) scale(0.5); filter: blur(10px); }
  60% { color: #fff; transform: translateY(-5px) rotateX(-10deg) scale(1.05); filter: blur(0); }
  80% { text-shadow: 0 0 30px rgba(var(--primary-rgb), 0.8), 0 0 60px rgba(var(--primary-rgb), 0.4); }
  100% { color: #fff; transform: translateY(0) rotateX(0) scale(1); filter: blur(0); text-shadow: 0 0 10px rgba(var(--primary-rgb), 0.3); }
}

/* ── underline ── */
.logo-underline {
  width: 0;
  height: 2px;
  background: linear-gradient(90deg, transparent, var(--primary-500), #7df3a8, #a855f7, transparent);
  animation: underlineSweep 0.8s 1.4s cubic-bezier(0.16,1,0.3,1) forwards;
  border-radius: 2px;
  box-shadow: 0 0 12px rgba(var(--primary-rgb), 0.4);
}

@keyframes underlineSweep { 0% { width: 0; } 100% { width: 280px; } }

/* ── loading section ── */
.loading-section { display: flex; flex-direction: column; align-items: center; gap: 24px; position: absolute; width: 100%; max-width: 400px; }

/* ── welcome message ── */
.welcome-msg { display: flex; flex-direction: column; align-items: center; gap: 6px; }

.welcome-hi { font-size: var(--text-sm); color: rgba(255,255,255,0.4); font-family: var(--font-body, sans-serif); animation: fadeInUp 0.5s ease forwards; }
.welcome-name { font-size: var(--text-2xl); font-weight: 700; color: #fff; font-family: var(--font-display, 'Outfit', sans-serif); animation: fadeInUp 0.5s 0.1s ease both; text-shadow: 0 0 20px rgba(var(--primary-rgb), 0.4); }
.welcome-wait { font-size: var(--text-xs); color: rgba(255,255,255,0.3); font-family: var(--font-body, sans-serif); animation: fadeInUp 0.5s 0.2s ease both; margin-top: 4px; }

@keyframes fadeInUp { 0% { opacity: 0; transform: translateY(8px); } 100% { opacity: 1; transform: translateY(0); } }

/* ── orbital spinner ── */
.orbital { position: relative; width: 80px; height: 80px; }

.orbital-ring {
  position: absolute;
  inset: 0;
  border-radius: 50%;
  border: 1.5px solid transparent;

  &.orbital-ring-1 { border-top-color: var(--primary-500); border-right-color: var(--primary-500); animation: orbitalSpin 1.6s linear infinite; filter: drop-shadow(0 0 6px rgba(var(--primary-rgb), 0.5)); }
  &.orbital-ring-2 { inset: 10px; border-bottom-color: #7df3a8; border-left-color: #7df3a8; animation: orbitalSpin 2.2s linear infinite reverse; filter: drop-shadow(0 0 6px rgba(125,243,168,0.5)); }
  &.orbital-ring-3 { inset: 20px; border-top-color: #a855f7; border-right-color: #a855f7; animation: orbitalSpin 2.8s linear infinite; filter: drop-shadow(0 0 6px rgba(168,85,247,0.5)); }

  .orbital-dot { position: absolute; width: 5px; height: 5px; border-radius: 50%; top: -2px; left: 50%; transform: translateX(-50%); }

  &.orbital-ring-1 .orbital-dot { background: var(--primary-500); box-shadow: 0 0 8px var(--primary-500); }
  &.orbital-ring-2 .orbital-dot { background: #7df3a8; box-shadow: 0 0 8px #7df3a8; }
  &.orbital-ring-3 .orbital-dot { background: #a855f7; box-shadow: 0 0 8px #a855f7; }
}

.orbital-core {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 8px;
  height: 8px;
  margin: -4px 0 0 -4px;
  border-radius: 50%;
  background: #fff;
  animation: corePulse 1.5s ease-in-out infinite;
  box-shadow: 0 0 12px rgba(255,255,255,0.6), 0 0 30px rgba(var(--primary-rgb), 0.4);
}

@keyframes orbitalSpin { 0% { transform: rotate(0deg); } 100% { transform: rotate(360deg); } }
@keyframes corePulse { 0%,100% { transform: scale(1); opacity: 1; } 50% { transform: scale(1.4); opacity: 0.5; } }

/* ── progress bar ── */
.progress-wrap {
  width: 280px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.progress-bar {
  width: 100%;
  height: 4px;
  background: rgba(255,255,255,0.08);
  border-radius: 4px;
  overflow: visible;
  position: relative;
}

.progress-fill {
  height: 100%;
  border-radius: 4px;
  background: linear-gradient(90deg, var(--primary-500), #7df3a8);
  transition: width 0.4s ease;
  box-shadow: 0 0 10px rgba(var(--primary-rgb), 0.5);
}

.progress-glow {
  position: absolute;
  top: -4px;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: #7df3a8;
  filter: blur(4px);
  transform: translateX(-50%);
  transition: left 0.4s ease;
  opacity: 0.8;
}

.progress-info { display: flex; justify-content: space-between; align-items: center; }
.progress-step { font-size: var(--text-xs); color: rgba(255,255,255,0.35); font-family: var(--font-body, sans-serif); }
.progress-pct { font-size: var(--text-xs); color: rgba(255,255,255,0.5); font-family: var(--font-mono, monospace); font-weight: 600; }

/* ── quote card ── */
.quote-card {
  display: flex;
  gap: 10px;
  background: rgba(255,255,255,0.03);
  border: 1px solid rgba(255,255,255,0.07);
  border-radius: 14px;
  padding: 16px 20px;
  max-width: 360px;
  width: max-content;
  animation: quoteIn 0.6s 0.3s ease both;
}

.quote-mark { font-size: var(--text-4xl); font-weight: 800; color: rgba(var(--primary-rgb), 0.3); line-height: 1; flex-shrink: 0; font-family: Georgia, serif; }

.quote-body { display: flex; flex-direction: column; gap: 6px; }

.quote-label { font-size: var(--text-xxs); font-weight: 700; letter-spacing: 3px; color: rgba(125,243,168,0.5); font-family: var(--font-mono, monospace); }
.quote-text { font-size: var(--text-sm); color: rgba(255,255,255,0.6); line-height: 1.6; margin: 0; font-family: var(--font-body, sans-serif); }
.quote-author { font-size: var(--text-xs); color: rgba(255,255,255,0.3); font-style: italic; }

@keyframes quoteIn { 0% { opacity: 0; transform: translateY(10px) scale(0.95); } 100% { opacity: 1; transform: translateY(0) scale(1); } }

/* ── phase transition ── */
.phase-fade-enter-active { transition: opacity 0.6s cubic-bezier(0.16, 1, 0.3, 1), transform 0.6s cubic-bezier(0.16, 1, 0.3, 1); }
.phase-fade-enter-from { opacity: 0; transform: translateY(30px); }

/* ── fade out ── */
.intro-fade-leave-active { transition: opacity 0.6s ease, transform 0.6s ease; }
.intro-fade-leave-to { opacity: 0; transform: scale(1.05); }

/* ── mobile ── */
@media (max-width: 480px) {
  .logo-text { font-size: var(--text-4xl); letter-spacing: 4px; }
  .welcome-name { font-size: var(--text-lg); }
  .progress-wrap { width: 240px; }
  .orbital { width: 60px; height: 60px; }
  .quote-card { max-width: 280px; padding: 12px 14px; }
  .quote-text { font-size: var(--text-xs); }
  .quote-mark { font-size: var(--text-3xl); }
  .explode-ring {
    &.ring-1 { width: 200px; height: 200px; }
    &.ring-2 { width: 280px; height: 280px; }
    &.ring-3 { width: 360px; height: 360px; }
  }
  @keyframes underlineSweep { 0% { width: 0; } 100% { width: 200px; } }
}
</style>
