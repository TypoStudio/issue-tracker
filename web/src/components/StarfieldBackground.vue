<template>
  <!-- Ambient background of stars, meteors and waves. It sets no background color (it's transparent), so the caller supplies a dark backdrop. -->
  <div ref="root" class="starfield" aria-hidden="true">
    <div class="bg-waves">
      <div class="bg-wave bg-wave-1"></div>
      <div class="bg-wave bg-wave-2"></div>
      <div class="bg-wave bg-wave-3"></div>
    </div>

    <div class="stars">
      <div v-for="n in starCount" :key="'s' + n" class="star" :style="starStyle(n)"></div>
    </div>

    <div class="meteors">
      <div v-for="n in meteorCount" :key="'m' + n" class="meteor" :style="meteorStyle(n)"><span class="meteor-star">⭐️</span></div>
    </div>

    <!-- Moon: only between 19:00 and 06:00 local time, placed at random in one of the four corners, rotated 45° clockwise -->
    <div v-if="showMoon" class="moon" :style="moonStyle">🌒</div>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount } from 'vue'

const props = withDefaults(defineProps<{ starCount?: number; meteorCount?: number }>(), {
  starCount: 40,
  meteorCount: 3,
})

// The meteors are fixed DOM, so every iteration would start from the same spot. On each iteration
// (animationiteration) the start position is re-randomized so they fall from somewhere new — the change happens during the opacity-0 stretch.
const root = ref<HTMLElement | null>(null)

// Moon: one of the four corners is picked at random on mount (the rotation is CSS).
const MOON_CORNERS = [
  { top: '24px', left: '24px' },
  { top: '24px', right: '24px' },
  { bottom: '24px', left: '24px' },
  { bottom: '24px', right: '24px' },
]
const moonStyle = MOON_CORNERS[Math.floor(Math.random() * MOON_CORNERS.length)]
// The moon shows only at night — after 19:00 and before 06:00 local time.
const moonHour = new Date().getHours()
const showMoon = moonHour >= 19 || moonHour < 6

const placeMeteor = (el: HTMLElement) => {
  el.style.top = `${Math.random() * 120 - 20}%`
  el.style.left = `${Math.random() * 100}%`
}

// Events from the child star (starSpin) bubble up, so only reposition when it's meteorFly — the .meteor element itself.
const onIteration = (e: Event) => {
  if (e.target === e.currentTarget) placeMeteor(e.currentTarget as HTMLElement)
}
let meteorEls: HTMLElement[] = []

onMounted(() => {
  meteorEls = Array.from(root.value?.querySelectorAll<HTMLElement>('.meteor') ?? [])
  meteorEls.forEach((el) => {
    placeMeteor(el)
    el.addEventListener('animationiteration', onIteration)
  })
})

onBeforeUnmount(() => {
  meteorEls.forEach((el) => el.removeEventListener('animationiteration', onIteration))
})

// Deterministic pseudo-random in 0..1. top and left get different seeds, which breaks the linear correlation between the axes (a diagonal lattice).
const rand = (seed: number) => {
  const x = Math.sin(seed) * 43758.5453
  return x - Math.floor(x)
}

const starStyle = (n: number) => ({
  left: `${rand(n * 12.9898) * 100}%`,
  top: `${rand(n * 78.233) * 100}%`,
  animationDelay: `${rand(n * 5.1) * 4}s`,
  animationDuration: `${2 + rand(n * 7.3) * 3}s`,
  '--size': `${1 + Math.floor(rand(n * 9.7) * 3)}px`,
})

// Scatter the start points across the whole screen. Motion is down-and-left, so top starts above the fold (-20%).
// A long period (6–10s) spaces the appearances out; the actual flight is the first 25% of the keyframes and the rest is idle.
const meteorStyle = (n: number) => ({
  top: `${rand(n * 1.37) * 120 - 20}%`,
  left: `${rand(n * 2.71 + 50) * 100}%`,
  animationDelay: `${rand(n * 3.13) * 8}s`,
  animationDuration: `${6 + rand(n * 4.99) * 4}s`,
})
</script>

<style scoped lang="scss">
.starfield {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
}

/* ── background waves ── */
.bg-waves { position: absolute; inset: 0; overflow: hidden; }

.bg-wave {
  position: absolute;
  width: 200%;
  height: 200%;
  border-radius: 40%;
  opacity: 0.08;

  &.bg-wave-1 { background: linear-gradient(135deg, var(--primary-500), #7df3a8); top: -80%; left: -50%; animation: waveRotate 12s linear infinite; }
  &.bg-wave-2 { background: linear-gradient(135deg, #f5a623, #e53535); top: -60%; left: -30%; animation: waveRotate 16s linear infinite reverse; }
  &.bg-wave-3 { background: linear-gradient(135deg, #a855f7, var(--primary-500)); top: -70%; left: -40%; animation: waveRotate 20s linear infinite; }
}

@keyframes waveRotate { 0% { transform: rotate(0deg); } 100% { transform: rotate(360deg); } }

/* ── stars ── */
.stars { position: absolute; inset: 0; }

.star {
  position: absolute;
  width: var(--size);
  height: var(--size);
  background: #fff;
  border-radius: 50%;
  animation: twinkle 3s ease-in-out infinite alternate;
}

@keyframes twinkle { 0% { opacity: 0.1; transform: scale(0.5); } 100% { opacity: 0.9; transform: scale(1.2); box-shadow: 0 0 6px rgba(255,255,255,0.6); } }

/* ── meteors ── */
.meteors { position: absolute; inset: 0; pointer-events: none; }

.meteor {
  position: absolute;
  font-size: 12px;
  line-height: 1;
  opacity: 0;
  animation: meteorFly 2s linear infinite;

  /* Head star: rotates independently, without colliding with the body's translate transform. */
  .meteor-star {
    display: inline-block;
    animation: starSpin 3s linear infinite;
  }

  /* Tail: extends from the head's center opposite to the direction of travel (up and right), fading from bright to transparent. Motion is down-left (-300,300). */
  &::after {
    content: '';
    position: absolute;
    top: 50%;
    left: 50%;
    width: 80px;
    height: 1px;
    background: linear-gradient(90deg, rgba(255,255,255,0.6), transparent);
    transform: rotate(-45deg);
    transform-origin: left center;
  }
}

@keyframes meteorFly {
  0% { transform: translate(0,0); opacity: 0; }
  2% { opacity: 1; }
  18% { opacity: 0.6; }
  25% { transform: translate(-300px,300px); opacity: 0; }
  100% { transform: translate(-300px,300px); opacity: 0; } /* idle stretch — spaces out the appearances */
}

@keyframes starSpin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }

/* ── moon ── */
.moon {
  position: absolute;
  font-size: 44px;
  line-height: 1;
  transform: rotate(45deg);
  opacity: 0.5;
}
</style>
