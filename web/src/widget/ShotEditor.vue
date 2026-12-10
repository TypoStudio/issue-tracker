<template>
  <div class="se">
    <div class="se-head">
      <span class="wp-label">{{ wt('editor.title') }}</span>
      <div class="se-actions">
        <button type="button" class="btn-mini se-icon-btn" :disabled="!boxes.length" :title="wt('editor.undo')" :aria-label="wt('editor.undo')" @click="boxes.pop()">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"/></svg>
        </button>
        <button type="button" class="btn-mini se-icon-btn" :disabled="!boxes.length" :title="wt('editor.clear')" :aria-label="wt('editor.clear')" @click="boxes = []">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>
        </button>
      </div>
    </div>

    <!-- The image is shown at its own aspect ratio and the boxes are kept in its pixel space, so a
         narrow panel does not distort where the marks land in the saved file. -->
    <div
      ref="stage"
      class="se-stage"
      @pointerdown="onDown"
      @pointermove="onMove"
      @pointerup="onUp"
      @pointercancel="onUp"
    >
      <!-- Image and marks share one box, so centring the picture in a larger stage does not shift
           the marks off it. -->
      <div class="se-canvas">
        <!-- draggable + pointer-events off: an <img> starts the browser's own drag on mousedown,
             which is what happened instead of a box being drawn. -->
        <img :src="src" class="se-img" alt="" draggable="false" @load="onImageLoad" />
        <div
          v-for="(box, i) in boxes"
          :key="i"
          class="se-box"
          :class="{ 'is-selected': selected === i }"
          :style="boxStyle(box)"
          @pointerdown.stop="onBoxDown($event, i)"
        >
          <span class="se-del" @pointerdown.stop @click.stop="removeBox(i)">×</span>
          <span class="se-handle" @pointerdown.stop="onHandleDown($event, i)"></span>
        </div>
        <div v-if="draft" class="se-box is-draft" :style="boxStyle(draft)"></div>
      </div>
    </div>

    <p class="wp-sub se-hint">{{ wt('editor.hint') }}</p>

    <footer class="modal-footer">
      <button type="button" class="btn btn-ghost" @click="$emit('cancel')">{{ wt('form.cancel') }}</button>
      <button type="button" class="btn btn-primary" :disabled="saving" @click="save">{{ wt('editor.save') }}</button>
    </footer>
  </div>
</template>

<script setup lang="ts">
// Marking up a screenshot: drag to draw a red rectangle, drag a box to move it, drag its corner to
// resize, × to remove. Saving flattens the marks into the image, so what leaves here is one file —
// the tracker, mail and exports all show the same picture without needing to know about boxes.
import { ref } from 'vue'
import { wt } from './i18n'

const props = defineProps<{ file: File }>()
const emit = defineEmits<{ cancel: []; save: [file: File] }>()

interface Box { x: number; y: number; w: number; h: number }

const src = URL.createObjectURL(props.file)
const stage = ref<HTMLElement | null>(null)
const boxes = ref<Box[]>([])
const draft = ref<Box | null>(null)
const selected = ref<number | null>(null)
const saving = ref(false)

// Natural pixel size of the image, and the factor it is displayed at.
const natural = ref({ w: 0, h: 0 })
function onImageLoad(e: Event) {
  const img = e.target as HTMLImageElement
  natural.value = { w: img.naturalWidth, h: img.naturalHeight }
}
function scale() {
  const img = stage.value?.querySelector('img')
  if (!img || !natural.value.w) return 1
  return img.clientWidth / natural.value.w
}

// Boxes are stored in image pixels; the style converts to displayed pixels.
function boxStyle(box: Box) {
  const s = scale()
  return {
    left: `${box.x * s}px`,
    top: `${box.y * s}px`,
    width: `${box.w * s}px`,
    height: `${box.h * s}px`,
  }
}

function pointAt(e: PointerEvent): { x: number; y: number } {
  const img = stage.value?.querySelector('img')
  if (!img) return { x: 0, y: 0 }
  const rect = img.getBoundingClientRect()
  const s = scale() || 1
  return {
    x: Math.max(0, Math.min((e.clientX - rect.left) / s, natural.value.w)),
    y: Math.max(0, Math.min((e.clientY - rect.top) / s, natural.value.h)),
  }
}

type Drag =
  | { kind: 'draw'; from: { x: number; y: number } }
  | { kind: 'move'; index: number; from: { x: number; y: number }; origin: Box }
  | { kind: 'resize'; index: number; origin: Box }
let drag: Drag | null = null

function onDown(e: PointerEvent) {
  e.preventDefault()
  selected.value = null
  drag = { kind: 'draw', from: pointAt(e) }
  stage.value?.setPointerCapture(e.pointerId)
}

function onBoxDown(e: PointerEvent, index: number) {
  const origin = boxes.value[index]
  if (!origin) return
  selected.value = index
  drag = { kind: 'move', index, from: pointAt(e), origin: { ...origin } }
  stage.value?.setPointerCapture(e.pointerId)
}

function onHandleDown(e: PointerEvent, index: number) {
  const origin = boxes.value[index]
  if (!origin) return
  selected.value = index
  drag = { kind: 'resize', index, origin: { ...origin } }
  stage.value?.setPointerCapture(e.pointerId)
}

function onMove(e: PointerEvent) {
  if (!drag) return
  const at = pointAt(e)
  if (drag.kind === 'draw') {
    draft.value = {
      x: Math.min(drag.from.x, at.x),
      y: Math.min(drag.from.y, at.y),
      w: Math.abs(at.x - drag.from.x),
      h: Math.abs(at.y - drag.from.y),
    }
    return
  }
  if (drag.kind === 'move') {
    const dx = at.x - drag.from.x
    const dy = at.y - drag.from.y
    boxes.value[drag.index] = {
      ...drag.origin,
      x: Math.max(0, Math.min(drag.origin.x + dx, natural.value.w - drag.origin.w)),
      y: Math.max(0, Math.min(drag.origin.y + dy, natural.value.h - drag.origin.h)),
    }
    return
  }
  boxes.value[drag.index] = {
    ...drag.origin,
    w: Math.max(8, at.x - drag.origin.x),
    h: Math.max(8, at.y - drag.origin.y),
  }
}

function onUp() {
  if (drag?.kind === 'draw' && draft.value && draft.value.w > 8 && draft.value.h > 8) {
    boxes.value = [...boxes.value, draft.value]
  }
  draft.value = null
  drag = null
}

function removeBox(index: number) {
  boxes.value = boxes.value.filter((_, i) => i !== index)
  selected.value = null
}

// Flatten: the marks are burned into the pixels rather than carried alongside them.
async function save() {
  saving.value = true
  try {
    const img = new Image()
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve()
      img.onerror = () => reject(new Error('load failed'))
      img.src = src
    })
    const canvas = document.createElement('canvas')
    canvas.width = img.naturalWidth
    canvas.height = img.naturalHeight
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('no 2d context')
    ctx.drawImage(img, 0, 0)
    // Thickness scales with the image so a mark on a large capture is not a hairline.
    ctx.lineWidth = Math.max(2, Math.round(canvas.width / 400))
    ctx.strokeStyle = '#e5484d'
    for (const box of boxes.value) ctx.strokeRect(box.x, box.y, box.w, box.h)

    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
    if (!blob) throw new Error('encode failed')
    emit('save', new File([blob], props.file.name, { type: 'image/png' }))
  } catch (err) {
    console.warn('[it-widget] 스크린샷 편집 저장 실패', err)
    emit('cancel')
  } finally {
    saving.value = false
  }
}
</script>

<style scoped lang="scss">
.se { display: flex; flex-direction: column; height: 100%; overflow: hidden; }
.se-head {
  display: flex; align-items: center; justify-content: space-between; gap: var(--space-2);
  padding: var(--space-3) var(--space-4) 0;
}
.se-actions { display: flex; gap: var(--space-1); }
.se-icon-btn { padding: 4px 6px; }
.se-stage {
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  margin: var(--space-2) var(--space-4);
  padding: var(--space-2);
  background: var(--neutral-50);
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  cursor: crosshair;
  touch-action: none;
  user-select: none;
}
/* Shrink-wraps the image, whatever its shape, so the marks sit in the same box as the picture. */
.se-canvas { position: relative; display: inline-block; max-width: 100%; max-height: 100%; line-height: 0; }
.se-img {
  display: block;
  max-width: 100%;
  max-height: 100%;
  width: auto;
  height: auto;
  object-fit: contain;
  pointer-events: none;
  -webkit-user-drag: none;
  user-select: none;
}
.se-box {
  position: absolute;
  border: 2px solid var(--danger-base);
  cursor: move;
  &.is-draft { pointer-events: none; }
  &.is-selected { box-shadow: 0 0 0 1px var(--neutral-0); }
}
.se-del {
  position: absolute; top: -10px; right: -10px;
  width: 18px; height: 18px; line-height: 16px; text-align: center;
  background: var(--danger-base); color: var(--neutral-0);
  border-radius: 50%; font-size: 12px; cursor: pointer;
}
.se-handle {
  position: absolute; right: -6px; bottom: -6px;
  width: 12px; height: 12px;
  background: var(--neutral-0); border: 2px solid var(--danger-base);
  border-radius: 2px; cursor: nwse-resize;
}
.se-hint { padding: 0 var(--space-4) var(--space-2); }
</style>
