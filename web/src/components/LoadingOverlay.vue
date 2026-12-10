<template>
  <Transition name="loading-fade">
    <div v-if="show" class="loading-overlay">
      <!-- background gradient waves -->
      <div class="bg-waves">
        <div class="bg-wave bg-wave-1"></div>
        <div class="bg-wave bg-wave-2"></div>
        <div class="bg-wave bg-wave-3"></div>
      </div>

      <!-- star particles -->
      <div class="stars">
        <div v-for="n in 40" :key="'s'+n" class="star" :style="starStyle(n)"></div>
      </div>

      <div class="loading-content">
        <!-- DNA helix spinner -->
        <div class="helix-container">
          <div v-for="n in 12" :key="'h'+n" class="helix-dot" :style="{ animationDelay: `${(n - 1) * -0.15}s` }">
            <span class="helix-ball helix-ball-a"></span>
            <span class="helix-ball helix-ball-b"></span>
            <span class="helix-line"></span>
          </div>
        </div>

        <!-- glitch text -->
        <div class="glitch-wrap">
          <div class="glitch-text" data-text="ISSUE TRACKER">ISSUE TRACKER</div>
        </div>

        <!-- wave text -->
        <div class="wave-text">
          <span v-for="(char, i) in loadingChars" :key="i" class="wave-char" :style="{ animationDelay: `${i * 0.1}s` }">{{ char === ' ' ? '\u00A0' : char }}</span>
        </div>

        <!-- equalizer bars -->
        <div class="equalizer">
          <div v-for="n in 16" :key="'e'+n" class="eq-bar" :style="{ animationDelay: `${(n - 1) * 0.08}s`, animationDuration: `${0.6 + (n % 4) * 0.2}s` }"></div>
        </div>

        <!-- circular progress -->
        <svg class="circle-progress" viewBox="0 0 100 100">
          <circle class="cp-track" cx="50" cy="50" r="44" />
          <circle class="cp-fill" cx="50" cy="50" r="44" />
        </svg>
      </div>

      <!-- meteors -->
      <div class="meteors">
        <div v-for="n in 5" :key="'m'+n" class="meteor" :style="meteorStyle(n)"></div>
      </div>
    </div>
  </Transition>
</template>

<script setup lang="ts">
import { computed } from 'vue'

defineProps<{ show: boolean }>()

const loadingChars = computed(() => 'Preparing your workspace...'.split(''))

const starStyle = (n: number) => ({
  left: `${(n * 17 + 7) % 100}%`,
  top: `${(n * 23 + 11) % 100}%`,
  animationDelay: `${(n * 0.3) % 4}s`,
  animationDuration: `${2 + (n % 3)}s`,
  '--size': `${1 + (n % 3)}px`,
})

const meteorStyle = (n: number) => ({
  top: `${10 + n * 15}%`,
  left: `${60 + n * 8}%`,
  animationDelay: `${n * 1.2}s`,
  animationDuration: `${1.5 + (n % 3) * 0.5}s`,
})
</script>

<style scoped lang="scss">
.loading-overlay {
  position: fixed;
  inset: 0;
  z-index: 99999;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #080b14;
  overflow: hidden;
}

/* ── background waves ── */
.bg-waves { position: absolute; inset: 0; overflow: hidden; }

.bg-wave {
  position: absolute;
  width: 200%;
  height: 200%;
  border-radius: 40%;
  opacity: 0.08;

  &.bg-wave-1 {
    background: linear-gradient(135deg, var(--primary-500), #7df3a8);
    top: -80%;
    left: -50%;
    animation: waveRotate 12s linear infinite;
  }
  &.bg-wave-2 {
    background: linear-gradient(135deg, #f5a623, #e53535);
    top: -60%;
    left: -30%;
    animation: waveRotate 16s linear infinite reverse;
  }
  &.bg-wave-3 {
    background: linear-gradient(135deg, #a855f7, var(--primary-500));
    top: -70%;
    left: -40%;
    animation: waveRotate 20s linear infinite;
  }
}

@keyframes waveRotate {
  0% { transform: rotate(0deg); }
  100% { transform: rotate(360deg); }
}

/* ── stars ── */
.stars { position: absolute; inset: 0; }

.star {
  position: absolute;
  width: var(--size);
  height: var(--size);
  background: #fff;
  border-radius: 50%;
  animation: twinkle var(--duration, 3s) ease-in-out infinite alternate;
}

@keyframes twinkle {
  0% { opacity: 0.1; transform: scale(0.5); }
  100% { opacity: 0.9; transform: scale(1.2); box-shadow: 0 0 6px rgba(255,255,255,0.6); }
}

/* ── meteors ── */
.meteors { position: absolute; inset: 0; pointer-events: none; }

.meteor {
  position: absolute;
  width: 2px;
  height: 2px;
  background: #fff;
  border-radius: 50%;
  animation: meteorFly var(--duration, 2s) linear infinite;
  opacity: 0;

  &::after {
    content: '';
    position: absolute;
    top: 0;
    right: 0;
    width: 80px;
    height: 1px;
    background: linear-gradient(90deg, rgba(255,255,255,0.6), transparent);
    transform: rotate(-45deg);
    transform-origin: right;
  }
}

@keyframes meteorFly {
  0% { transform: translate(0, 0); opacity: 0; }
  10% { opacity: 1; }
  70% { opacity: 0.6; }
  100% { transform: translate(-300px, 300px); opacity: 0; }
}

/* ── main content ── */
.loading-content {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 28px;
  position: relative;
  z-index: 1;
}

/* ── DNA helix spinner ── */
.helix-container {
  display: flex;
  gap: 6px;
  height: 60px;
  align-items: center;
}

.helix-dot {
  display: flex;
  flex-direction: column;
  align-items: center;
  position: relative;
  height: 60px;
  width: 8px;

  .helix-ball-a { animation-delay: inherit; }
  .helix-ball-b { animation-delay: inherit; }
  .helix-line { animation-delay: inherit; }
}

.helix-ball {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  position: absolute;

  &.helix-ball-a {
    background: var(--primary-500);
    box-shadow: 0 0 10px rgba(var(--primary-rgb), 0.6);
    animation: helixA 1.8s ease-in-out infinite;
  }
  &.helix-ball-b {
    background: #7df3a8;
    box-shadow: 0 0 10px rgba(125,243,168,0.6);
    animation: helixB 1.8s ease-in-out infinite;
  }
}

.helix-line {
  position: absolute;
  width: 1px;
  top: 50%;
  left: 50%;
  transform: translateX(-50%);
  background: linear-gradient(to bottom, rgba(var(--primary-rgb), 0.3), rgba(125,243,168,0.3));
  animation: helixLine 1.8s ease-in-out infinite;
}

@keyframes helixA {
  0%, 100% { top: 0; transform: scale(1); opacity: 1; }
  50% { top: 52px; transform: scale(0.5); opacity: 0.4; }
}
@keyframes helixB {
  0%, 100% { top: 52px; transform: scale(0.5); opacity: 0.4; }
  50% { top: 0; transform: scale(1); opacity: 1; }
}
@keyframes helixLine {
  0%, 100% { height: 52px; top: 4px; }
  25%, 75% { height: 20px; }
  50% { height: 52px; top: 4px; }
}

/* ── glitch text ── */
.glitch-wrap { position: relative; }

.glitch-text {
  font-family: var(--font-display, 'Outfit', sans-serif);
  font-size: var(--text-3xl);
  font-weight: 800;
  letter-spacing: 6px;
  color: #fff;
  position: relative;
  animation: glitchShift 3s ease-in-out infinite;

  &::before,
  &::after {
    content: attr(data-text);
    position: absolute;
    left: 0;
    top: 0;
    width: 100%;
  }
  &::before {
    color: #ff006e;
    animation: glitch1 2s infinite linear;
    clip-path: inset(0 0 60% 0);
  }
  &::after {
    color: #00f5d4;
    animation: glitch2 2s infinite linear;
    clip-path: inset(40% 0 0 0);
  }
}

@keyframes glitch1 {
  0%, 100% { transform: translate(0); }
  20% { transform: translate(-3px, 2px); }
  40% { transform: translate(3px, -1px); }
  60% { transform: translate(-2px, 1px); }
  80% { transform: translate(2px, -2px); }
}
@keyframes glitch2 {
  0%, 100% { transform: translate(0); }
  20% { transform: translate(3px, -2px); }
  40% { transform: translate(-3px, 1px); }
  60% { transform: translate(2px, -1px); }
  80% { transform: translate(-2px, 2px); }
}
@keyframes glitchShift {
  0%, 90%, 100% { text-shadow: none; }
  92% { text-shadow: -3px 0 #ff006e, 3px 0 #00f5d4; }
  94% { text-shadow: 3px 0 #ff006e, -3px 0 #00f5d4; }
  96% { text-shadow: -2px 0 #ff006e, 2px 0 #00f5d4; }
}

/* ── wave text ── */
.wave-text {
  display: flex;
  font-family: var(--font-body, sans-serif);
  font-size: var(--text-sm);
  letter-spacing: 1px;
}

.wave-char {
  color: rgba(255, 255, 255, 0.25);
  animation: charBounce 2.4s ease-in-out infinite;
  display: inline-block;
}

@keyframes charBounce {
  0%, 100% { color: rgba(255,255,255,0.25); transform: translateY(0); }
  30% { color: #fff; transform: translateY(-6px); text-shadow: 0 0 8px rgba(var(--primary-rgb), 0.8); }
  60% { color: rgba(255,255,255,0.25); transform: translateY(0); }
}

/* ── equalizer ── */
.equalizer {
  display: flex;
  align-items: flex-end;
  gap: 3px;
  height: 24px;
}

.eq-bar {
  width: 4px;
  border-radius: 2px;
  background: linear-gradient(to top, var(--primary-500), #7df3a8);
  animation: eqPulse 0.8s ease-in-out infinite alternate;
}

@keyframes eqPulse {
  0% { height: 4px; opacity: 0.4; }
  100% { height: 24px; opacity: 1; }
}

/* ── circular progress ── */
.circle-progress {
  width: 48px;
  height: 48px;
  transform: rotate(-90deg);
}

.cp-track {
  fill: none;
  stroke: rgba(255,255,255,0.06);
  stroke-width: 4;
}

.cp-fill {
  fill: none;
  stroke: url(#cpGrad);
  stroke: var(--primary-500);
  stroke-width: 4;
  stroke-linecap: round;
  stroke-dasharray: 276;
  stroke-dashoffset: 276;
  animation: cpSpin 2s cubic-bezier(0.4, 0, 0.2, 1) infinite;
}

@keyframes cpSpin {
  0% { stroke-dashoffset: 276; transform: rotate(0deg); }
  50% { stroke-dashoffset: 69; }
  100% { stroke-dashoffset: 276; transform: rotate(360deg); }
}

/* ── fade transition ── */
.loading-fade-enter-active { transition: opacity 0.3s ease; }
.loading-fade-leave-active { transition: opacity 0.6s ease; }

.loading-fade-enter-from,
.loading-fade-leave-to { opacity: 0; }

/* ── mobile ── */
@media (max-width: 480px) {
  .glitch-text { font-size: var(--text-xl); letter-spacing: 4px; }
  .wave-text { font-size: var(--text-xs); }
  .helix-container { gap: 4px; }
  .helix-dot { width: 6px; }
  .helix-ball { width: 6px; height: 6px; }
}
</style>
