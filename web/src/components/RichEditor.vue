<template>
  <div class="editor-outer">
  <div class="editor-wrap" :class="{ focused }">
    <div class="editor-toolbar">
      <template v-if="mode === 'rich' && editor">
        <button type="button" :class="{ active: editor.isActive('bold') }" @click="editor.chain().focus().toggleBold().run()" :title="t('views.richEditor.bold')"><strong>B</strong></button>
        <button type="button" :class="{ active: editor.isActive('italic') }" @click="editor.chain().focus().toggleItalic().run()" :title="t('views.richEditor.italic')"><em>I</em></button>
        <button type="button" :class="{ active: editor.isActive('strike') }" @click="editor.chain().focus().toggleStrike().run()" :title="t('views.richEditor.strike')"><s>S</s></button>
        <span class="toolbar-sep"></span>
        <button type="button" :class="{ active: editor.isActive('bulletList') }" @click="editor.chain().focus().toggleBulletList().run()" :title="t('views.richEditor.bulletList')">•</button>
        <button type="button" :class="{ active: editor.isActive('orderedList') }" @click="editor.chain().focus().toggleOrderedList().run()" :title="t('views.richEditor.orderedList')">1.</button>
        <span class="toolbar-sep"></span>
        <button type="button" :class="{ active: editor.isActive('codeBlock') }" @click="editor.chain().focus().toggleCodeBlock().run()" :title="t('views.richEditor.codeBlock')">&lt;/&gt;</button>
        <button type="button" :class="{ active: editor.isActive('blockquote') }" @click="editor.chain().focus().toggleBlockquote().run()" :title="t('views.richEditor.blockquote')">"</button>
        <button type="button" :class="{ active: editor.isActive('link') }" @click="promptLink" :title="t('views.richEditor.link')" class="link-btn">
          <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('link')"></svg>
        </button>
        <span class="toolbar-sep"></span>
        <button type="button" @click="triggerImageUpload" :title="t('views.richEditor.image')" class="img-btn">
          <svg fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('editor-image')"></svg>
        </button>
        <template v-if="editor.isActive('image')">
          <span class="toolbar-sep"></span>
          <button type="button" class="size-btn" :class="{ active: currentImageSize === '25' }" @click="setImageSize('25%')" title="25%">S</button>
          <button type="button" class="size-btn" :class="{ active: currentImageSize === '50' }" @click="setImageSize('50%')" title="50%">M</button>
          <button type="button" class="size-btn" :class="{ active: currentImageSize === '100' }" @click="setImageSize('100%')" title="100%">L</button>
        </template>
        <span class="toolbar-sep"></span>
        <button type="button" :class="{ active: editor.isActive('table') }" @click="insertTable" :title="t('views.richEditor.table')" class="table-btn">
          <svg fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('editor-table')"></svg>
        </button>
        <template v-if="editor.isActive('table')">
          <button type="button" @click="editor.chain().focus().addColumnAfter().run()" :title="t('views.richEditor.tableAddColumn')">＋열</button>
          <button type="button" @click="editor.chain().focus().addRowAfter().run()" :title="t('views.richEditor.tableAddRow')">＋행</button>
          <button type="button" @click="editor.chain().focus().deleteColumn().run()" :title="t('views.richEditor.tableDelColumn')">－열</button>
          <button type="button" @click="editor.chain().focus().deleteRow().run()" :title="t('views.richEditor.tableDelRow')">－행</button>
          <button type="button" class="danger" @click="editor.chain().focus().deleteTable().run()" :title="t('views.richEditor.tableDelete')">✕표</button>
        </template>
        <input ref="fileInput" type="file" accept="image/*" multiple class="hidden-input" @change="onFileSelect" />
      </template>
      <template v-else>
        <button type="button" class="preview-btn" :class="{ active: previewOpen }" @click="previewOpen = !previewOpen" :title="t('views.richEditor.preview')">{{ t('views.richEditor.preview') }}</button>
      </template>
      <span v-if="!hideModes" class="mode-group">
        <button type="button" :class="{ active: mode === 'rich' }" @click="setMode('rich')" :title="t('views.richEditor.modeRich')">Rich</button>
        <button type="button" :class="{ active: mode === 'md' }" @click="setMode('md')" :title="t('views.richEditor.modeMarkdown')">MD</button>
        <button type="button" :class="{ active: mode === 'jira' }" @click="setMode('jira')" :title="t('views.richEditor.modeJira')">Jira</button>
        <button type="button" :class="{ active: mode === 'html' }" @click="setMode('html')" :title="t('views.richEditor.modeHtml')">HTML</button>
      </span>
    </div>
    <div v-if="mdPaste && mode === 'rich'" class="md-paste-notice">
      <span>{{ t('views.richEditor.mdPasteConverted') }}</span>
      <button type="button" class="md-paste-undo" @click="keepMdPasteRaw">{{ t('views.richEditor.mdPasteKeepRaw') }}</button>
      <button type="button" class="md-paste-close" :aria-label="t('common.close')" @click="mdPaste = null">&times;</button>
    </div>
    <div v-show="mode === 'rich'" class="editor-content" @click="focusEditor">
      <EditorContent :editor="editor" />
    </div>
    <div v-if="mode !== 'rich'" class="source-pane" :class="{ 'with-preview': previewOpen }">
      <textarea
        class="source-text"
        v-model="sourceText"
        @input="onSourceInput"
        @focus="focused = true"
        @blur="focused = false"
        spellcheck="false"
        :placeholder="placeholder || t('views.richEditor.placeholder')"
      ></textarea>
      <div v-if="previewOpen" class="source-preview" v-html="sourcePreviewHtml"></div>
    </div>
  </div>
  <div v-if="linkDialogOpen" class="link-dialog" @click.stop>
    <input
      ref="linkUrlInput"
      v-model="linkUrl"
      type="text"
      class="link-dialog-input"
      :placeholder="t('views.richEditor.linkPlaceholder')"
      @keydown.enter.prevent="applyLink"
      @keydown.escape.prevent="closeLinkDialog"
    />
    <button type="button" class="link-dialog-btn primary" @click="applyLink">{{ t('common.confirm') }}</button>
    <button v-if="linkIsActive" type="button" class="link-dialog-btn danger" @click="removeLink">{{ t('views.richEditor.unsetLink') }}</button>
    <button type="button" class="link-dialog-btn" @click="closeLinkDialog">{{ t('common.cancel') }}</button>
  </div>
  <MentionDropdown v-if="assignees?.length" :open="mentionOpen" :items="mentionFiltered" :active-index="mentionIdx" placement="bottom" @select="selectMention" />
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, watch, ref, computed, nextTick } from 'vue'
import { useI18n } from 'vue-i18n'
const { t } = useI18n()
import { useEditor, EditorContent } from '@tiptap/vue-3'
import StarterKit from '@tiptap/starter-kit'
import Italic from '@tiptap/extension-italic'
import Placeholder from '@tiptap/extension-placeholder'
import Image from '@tiptap/extension-image'

// prevent underscore (`_text_`) from auto-converting to italic: remove inputRules/pasteRules
const NoUnderscoreItalic = Italic.extend({
  addInputRules() { return [] },
  addPasteRules() { return [] },
})
import MentionDropdown from '@/components/MentionDropdown.vue'
import { TableKit } from '@tiptap/extension-table'
import { markdownToHtml, jiraToHtml, htmlToMarkdown, htmlToJira, renderMarkup, hasMarkdownSyntax, hasJiraSyntax } from '@/utils/jiraMarkup'
import { actionIcon } from '@/utils/uiIcons'

type EditorMode = 'rich' | 'md' | 'jira' | 'html'

const props = defineProps<{
  modelValue: string
  placeholder?: string
  assignees?: Array<{ id: string; name: string; color: string; teamId?: string }>
  /** Hide the Rich/MD/Jira/HTML switch and stay in rich text. For hosts whose users are reporting a
   *  problem, not authoring a document — the site-widget panel. */
  hideModes?: boolean
  /** Where a pasted image goes. Defaults to the app's own endpoint, using the app session.
   *  The site-widget panel supplies its own: it runs in an iframe with a widget token, and the
   *  default client would answer a 401 by navigating the panel to /login mid-report. */
  uploader?: (file: File) => Promise<{ uploadUrl: string; viewUrl: string; s3Key: string; contentType?: string; claim?: string }>
}>()
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

// The app client is imported on demand, not at module scope: it reaches the session stores, and a
// host that supplies its own uploader (the site-widget panel) would otherwise pull all of that into
// its bundle for a code path it never runs.
async function requestUpload(file: File) {
  if (props.uploader) return props.uploader(file)
  const { post } = await import('@/api/client')
  return post<{ uploadUrl: string; viewUrl: string; s3Key: string; contentType?: string; claim?: string }>('/manage/editor/image-upload', {
    fileName: file.name,
    contentType: file.type,
  })
}

const focused = ref(false)
const fileInput = ref<HTMLInputElement | null>(null)
const pendingImages = new Map<string, File>()
const mode = ref<EditorMode>('rich')
const previewOpen = ref(true)
const sourceText = ref('')

const mentionOpen = ref(false)
const mentionQuery = ref('')
const mentionIdx = ref(0)
const mentionFiltered = computed(() => {
  if (!props.assignees?.length) return []
  const q = mentionQuery.value.toLowerCase()
  return props.assignees.filter(a => a.name.toLowerCase().includes(q) || a.id.toLowerCase().includes(q)).slice(0, 8)
})
const selectMention = (item: { name: string }) => {
  if (!editor.value) return
  const { from } = editor.value.state.selection
  editor.value.chain().focus().deleteRange({ from: from - mentionQuery.value.length - 1, to: from }).insertContent('@' + item.name + ' ').run()
  mentionOpen.value = false
}

function prettyHtml(html: string): string {
  const B = 'p|div|ul|ol|li|h[1-6]|pre|blockquote|table|thead|tbody|tfoot|tr|td|th'
  const s = html
    .replace(/<br\s*\/?>/gi, '<br>\n')
    .replace(new RegExp(`(<(?:${B})(?:\\s[^>]*)?>)`, 'gi'), '\n$1\n')
    .replace(new RegExp(`(<\\/(?:${B})>)`, 'gi'), '\n$1\n')
  const openRe = new RegExp(`^<(?:${B})(?:\\s[^>]*)?>$`, 'i')
  const closeRe = new RegExp(`^<\\/(?:${B})>$`, 'i')
  const tab = '  '
  let depth = 0
  return s
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean)
    .map(line => {
      if (closeRe.test(line)) depth = Math.max(0, depth - 1)
      const out = tab.repeat(depth) + line
      if (openRe.test(line)) depth++
      return out
    })
    .join('\n')
}

function htmlFromSource(text: string, m: EditorMode): string {
  if (m === 'md') return markdownToHtml(text || '')
  if (m === 'jira') return jiraToHtml(text || '')
  if (m === 'html') return text || ''
  return text || ''
}

function sourceFromHtml(html: string, m: EditorMode): string {
  if (m === 'md') return htmlToMarkdown(html || '')
  if (m === 'jira') return htmlToJira(html || '')
  if (m === 'html') return prettyHtml(html || '')
  return html || ''
}

const sourcePreviewHtml = computed(() => {
  if (mode.value === 'rich') return ''
  return renderMarkup(htmlFromSource(sourceText.value, mode.value))
})

const setMode = (next: EditorMode) => {
  if (next === mode.value) return
  if (next === 'rich') {
    const html = htmlFromSource(sourceText.value, mode.value)
    if (editor.value) {
      editor.value.commands.setContent(html || '', { emitUpdate: false })
      emitValue(editor.value.getHTML())
    } else {
      emit('update:modelValue', html)
    }
    mode.value = next
    return
  }
  const currentHtml = mode.value === 'rich'
    ? (editor.value?.getHTML() || '')
    : htmlFromSource(sourceText.value, mode.value)
  sourceText.value = sourceFromHtml(currentHtml, next)
  mode.value = next
  emitValue(htmlFromSource(sourceText.value, next))
}

const onSourceInput = () => {
  emitValue(htmlFromSource(sourceText.value, mode.value))
}

const insertTable = () => {
  if (!editor.value) return
  editor.value.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
}

// add style attribute to Image extension
const CustomImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      style: { default: null, parseHTML: el => el.getAttribute('style'), renderHTML: attrs => attrs.style ? { style: attrs.style } : {} },
    }
  },
})

// convert legacy plain-text stored with \n in DB to TipTap HTML.
// returns as-is if already HTML.
const prepareContent = (val: string): string => {
  if (!val) return ''
  if (/<\s*(?:p|ul|ol|li|pre|h[1-6]|blockquote|br|table)\b/i.test(val)) return val
  // Markdown or Jira syntax is converted to HTML so it renders formatted on first load, in rich mode.
  // (Without this the raw source shows, and it only renders after switching modes and back.)
  if (hasMarkdownSyntax(val) || hasJiraSyntax(val)) return renderMarkup(val)
  const esc = (l: string) => l.replace(/&/g, '&amp;').replace(/</g, '&lt;')
  // Plain text: blank lines separate paragraphs, and line breaks within a paragraph are preserved as <br>.
  return val
    .split(/\n{2,}/)
    .map(block => `<p>${block.split('\n').map(esc).join('<br>') || '<br>'}</p>`)
    .join('')
}

// The value this editor last emitted. Vue runs the modelValue watcher only after the emit has
// returned, so a flag raised around the emit was already down by then: in a source mode the watcher
// converted our own echo back into source, replaced the textarea text, and sent the cursor to the end
// (IST-21). Comparing against what we sent tells our echo apart from a change made by the host.
let lastEmitted: string | null = null
const emitValue = (value: string) => {
  lastEmitted = value
  emit('update:modelValue', value)
}
const editor = useEditor({
  content: prepareContent(props.modelValue || ''),
  extensions: [
    StarterKit.configure({ italic: false }),
    NoUnderscoreItalic,
    Placeholder.configure({ placeholder: props.placeholder || t('views.richEditor.placeholder') }),
    CustomImage.configure({ inline: false, allowBase64: false }),
    TableKit.configure({ table: { resizable: true } }),
  ],
  onUpdate: ({ editor: e }) => {
    emitValue(e.getHTML())
    if (props.assignees?.length) {
      const { $from } = e.state.selection
      const textBefore = $from.parent.textContent.slice(0, $from.parentOffset)
      const match = textBefore.match(/@([^\s@]*)$/)
      if (match) {
        mentionOpen.value = true
        mentionQuery.value = match[1]!
        mentionIdx.value = 0
      } else {
        mentionOpen.value = false
      }
    }
  },
  onFocus: () => {
    // Don't touch the selection here. Toolbar buttons blur the editor and refocus it through
    // chain().focus(), so moving the cursor to the end would drop the text the user just selected
    // (and it also overrode a click made in the middle of a long body). Clicking blank space below
    // the text still lands at the end — focusEditor does that explicitly.
    focused.value = true
  },
  onBlur: () => { focused.value = false },
  editorProps: {
    handleKeyDown: (_view, event) => {
      if (!mentionOpen.value) return false
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        mentionIdx.value = Math.min(mentionIdx.value + 1, mentionFiltered.value.length - 1)
        return true
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        mentionIdx.value = Math.max(mentionIdx.value - 1, 0)
        return true
      }
      if (event.key === 'Enter' && mentionFiltered.value.length) {
        event.preventDefault()
        selectMention(mentionFiltered.value[mentionIdx.value]!)
        return true
      }
      if (event.key === 'Escape') {
        event.stopPropagation()
        mentionOpen.value = false
        return true
      }
      return false
    },
    handleDrop: (view, event, _slice, moved) => {
      if (moved || !event.dataTransfer?.files?.length) return false
      const files = Array.from(event.dataTransfer.files).filter(f => f.type.startsWith('image/'))
      if (!files.length) return false
      event.preventDefault()
      insertLocalImages(files)
      return true
    },
    handlePaste: (view, event) => {
      const data = event.clipboardData
      if (!data) return false
      const files: File[] = []
      for (const item of data.items) {
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile()
          if (file) files.push(file)
        }
      }
      if (files.length) {
        event.preventDefault()
        insertLocalImages(files)
        return true
      }
      // Copying from a web page or another rich editor puts text/html on the clipboard; ProseMirror
      // already handles that well, so leave it alone. Only plain text can be raw Markdown.
      if (data.getData('text/html')) return false
      const text = data.getData('text/plain')
      if (!text || !looksLikeMarkdown(text)) return false
      event.preventDefault()
      pasteAsMarkdown(text, view.state.selection.from)
      return true
    },
  },
})

// detect currently selected image size
const currentImageSize = computed(() => {
  if (!editor.value) return ''
  const attrs = editor.value.getAttributes('image')
  const style = attrs.style || ''
  if (style.includes('25%')) return '25'
  if (style.includes('50%')) return '50'
  return '100'
})

const setImageSize = (width: string) => {
  if (!editor.value) return
  editor.value.chain().focus().updateAttributes('image', { style: `width: ${width}; height: auto;` }).run()
}

const focusEditor = () => {
  if (editor.value && !editor.value.isFocused) {
    const end = editor.value.state.doc.content.size
    editor.value.chain().focus().setTextSelection(end).run()
  }
}

const triggerImageUpload = () => {
  fileInput.value?.click()
}

const linkDialogOpen = ref(false)
const linkUrl = ref('')
const linkIsActive = ref(false)
const linkUrlInput = ref<HTMLInputElement | null>(null)

const promptLink = () => {
  if (!editor.value) return
  const ed = editor.value
  linkIsActive.value = ed.isActive('link')
  linkUrl.value = (ed.getAttributes('link') as { href?: string })?.href || ''
  linkDialogOpen.value = true
  nextTick(() => { linkUrlInput.value?.focus(); linkUrlInput.value?.select() })
}

const applyLink = () => {
  if (!editor.value) return
  const trimmed = linkUrl.value.trim()
  const chain = editor.value.chain().focus().extendMarkRange('link')
  if (!trimmed) chain.unsetLink().run()
  else chain.setLink({ href: trimmed, target: '_blank', rel: 'noopener noreferrer nofollow' }).run()
  closeLinkDialog()
}

const removeLink = () => {
  if (!editor.value) return
  editor.value.chain().focus().extendMarkRange('link').unsetLink().run()
  closeLinkDialog()
}

const closeLinkDialog = () => {
  linkDialogOpen.value = false
  linkUrl.value = ''
  linkIsActive.value = false
}

const onFileSelect = (e: Event) => {
  const input = e.target as HTMLInputElement
  if (!input.files?.length) return
  const files = Array.from(input.files).filter(f => f.type.startsWith('image/'))
  if (files.length) insertLocalImages(files)
  input.value = ''
}

// ── Markdown paste ──────────────────────────────────────────────────────────────────────────────
// Pasting raw Markdown into the rich editor used to land as-is: TipTap's input rules convert a few
// markers while typing but not on paste, so headings and links stayed literal. Detection below is
// deliberately stricter than hasMarkdownSyntax (which decides how to render an already-saved body)
// because a wrong guess rewrites what the user just pasted — one unmistakable marker, or two
// independent weaker ones.
const MD_PASTE_STRONG: RegExp[] = [
  /(?:^|\n)#{1,6}\s+\S/,                     // heading
  /\[[^\]\n]+\]\([^)\s]+\)/,                 // link
  /(?:^|\n)\s*```/,                          // code fence
  /(?:^|\n)[^\n]*\|[^\n]*\n[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)+\|?/, // table
]
const MD_PASTE_WEAK: RegExp[] = [
  /(?:^|\n)\s*(?:[-*+]\s+\S|\d+\.\s+\S)/,    // list item
  /(?<!\w)\*\*[^*\n]+\*\*(?!\w)/,            // bold
  /(?:^|\n)\s*>\s+\S/,                       // blockquote
  /(?<!`)`[^`\n]+`(?!`)/,                    // inline code
]
const looksLikeMarkdown = (text: string): boolean =>
  MD_PASTE_STRONG.some(re => re.test(text)) ||
  MD_PASTE_WEAK.filter(re => re.test(text)).length >= 2

// Notice bar for a converted paste — keeps the original text and the range it landed in so the user
// can put the raw text back.
const mdPaste = ref<{ raw: string; from: number; to: number } | null>(null)
let mdPasteTimer: ReturnType<typeof setTimeout> | null = null

const pasteAsMarkdown = (text: string, from: number) => {
  const ed = editor.value
  if (!ed) return
  // Same conversion the MD → Rich mode switch uses, so a pasted body matches a typed one.
  ed.chain().focus().insertContent(markdownToHtml(text)).run()
  mdPaste.value = { raw: text, from, to: ed.state.selection.from }
  if (mdPasteTimer) clearTimeout(mdPasteTimer)
  mdPasteTimer = setTimeout(() => { mdPaste.value = null }, 10000)
}

// "Keep the original" — swap the converted block back for the plain text, one paragraph per line.
const keepMdPasteRaw = () => {
  const info = mdPaste.value
  const ed = editor.value
  mdPaste.value = null
  if (!info || !ed) return
  const paragraphs = info.raw.split(/\r?\n/).map(line =>
    line ? { type: 'paragraph', content: [{ type: 'text', text: line }] } : { type: 'paragraph' })
  ed.chain().focus().insertContentAt({ from: info.from, to: info.to }, paragraphs).run()
}

// `at: 'end'` appends instead of replacing the selection. A paste belongs at the cursor, but a
// caller that inserts while the editor is not focused — the site-widget panel, adding a screenshot
// after the user dragged a region on the page behind it — restores a selection that may still cover
// the whole body, and setImage would then write over everything the user had typed.
const insertLocalImages = (files: File[], opts?: { at?: 'cursor' | 'end' }): string[] => {
  if (!editor.value) return []
  const urls: string[] = []
  for (const file of files) {
    const blobUrl = URL.createObjectURL(file)
    pendingImages.set(blobUrl, file)
    editor.value.chain().focus(opts?.at === 'end' ? 'end' : null).setImage({ src: blobUrl }).run()
    urls.push(blobUrl)
  }
  // The caller needs these to take an image back out again: the blob URL here is not the one it
  // made for its own preview.
  return urls
}

/** Removes an image this editor inserted, by the blob URL insertLocalImages returned. */
const removeLocalImage = (src: string) => {
  const ed = editor.value
  if (!ed || !src) return
  const hits: Array<{ pos: number; size: number }> = []
  ed.state.doc.descendants((node, pos) => {
    if (node.type.name === 'image' && node.attrs.src === src) hits.push({ pos, size: node.nodeSize })
  })
  if (hits.length) {
    const tr = ed.state.tr
    // Back to front, so an earlier deletion does not shift the positions still to come.
    for (const hit of hits.reverse()) tr.delete(hit.pos, hit.pos + hit.size)
    ed.view.dispatch(tr)
  }
  pendingImages.delete(src)
  URL.revokeObjectURL(src)
}

// Proof the server issued each uploaded key to this user; sent with the keys when the issue is saved.
let imageClaims: Record<string, string> = {}
const takeImageClaims = (): Record<string, string> => {
  const claims = imageClaims
  imageClaims = {}
  return claims
}

const flushImages = async (): Promise<string[]> => {
  // pre-save: if in source mode, commit the body as HTML then process image uploads.
  if (mode.value !== 'rich') setMode('rich')
  if (!editor.value || pendingImages.size === 0) return []
  let html = editor.value.getHTML()
  const uploadedKeys: string[] = []
  for (const [blobUrl, file] of pendingImages) {
    try {
      const result = await requestUpload(file)
      const res = await fetch(result.uploadUrl, { method: 'PUT', body: file, headers: { 'Content-Type': result.contentType || file.type } })
      if (!res.ok) throw new Error(`S3 PUT ${res.status}`)
      html = html.split(blobUrl).join(result.viewUrl)
      uploadedKeys.push(result.s3Key)
      if (result.claim) imageClaims[result.s3Key] = result.claim
      URL.revokeObjectURL(blobUrl)
      pendingImages.delete(blobUrl)
    } catch (err) {
      console.error(t('views.richEditor.imageUploadFailed') + ':', err)
    }
  }
  editor.value.commands.setContent(html, { emitUpdate: false })
  emitValue(editor.value.getHTML())
  return uploadedKeys
}

// insertLocalImages is the paste path: the picture shows in the body straight away as a blob, and
// flushImages() swaps it for a stored URL at save time. Exposed so a host can put an image in the
// body the same way — the site-widget panel does it with a screenshot.
defineExpose({ flushImages, takeImageClaims, insertLocalImages, removeLocalImage })

watch(() => props.modelValue, (val) => {
  if (val === lastEmitted) return
  // A host value has replaced ours; if the host later sets our old value back, that is not an echo.
  lastEmitted = null
  if (mode.value === 'rich') {
    const prepared = prepareContent(val || '')
    if (editor.value && editor.value.getHTML() !== prepared) {
      editor.value.commands.setContent(prepared)
    }
  } else {
    const next = sourceFromHtml(val || '', mode.value)
    if (next !== sourceText.value) sourceText.value = next
  }
})

onBeforeUnmount(() => {
  editor.value?.destroy()
  if (mdPasteTimer) clearTimeout(mdPasteTimer)
  for (const blobUrl of pendingImages.keys()) URL.revokeObjectURL(blobUrl)
})
</script>

<style scoped lang="scss">
.editor-outer {
  position: relative;
}

.editor-wrap {
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-lg);
  /* clip, not hidden: both round off the corners, but `hidden` makes this a scroll container and
     the sticky toolbar below would then have nothing to stick to. */
  overflow: clip;
  transition: border-color .15s, box-shadow .15s;

  &.focused {
    border-color: var(--primary-400);
    box-shadow: 0 0 0 3px var(--primary-50);
  }
}

.editor-toolbar {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 4px 8px;
  /* Where the editor grows with its content (the issue form) the surrounding panel is the scroller,
     so the toolbar would scroll out of reach on a long body. Pin it to the top of that scroller.
     The negative offset cancels the host panel's top padding — with top:0 it pins one padding step
     low and leaves a gap above itself. Same trick as .ic-header in IssueDetailContent. */
  position: sticky;
  top: calc(var(--space-4) * -1);
  z-index: 10;
  background: var(--neutral-25);
  border-bottom: 1px solid var(--neutral-100);
  flex-wrap: wrap;

  button {
    width: 28px;
    height: 26px;
    display: flex;
    align-items: center;
    justify-content: center;
    border: none;
    background: none;
    border-radius: var(--radius-sm);
    color: var(--neutral-600);
    font-size: var(--text-sm);
    transition: all .1s;
    cursor: pointer;

    &:hover { background: var(--neutral-100); color: var(--neutral-900); }
    &.active { background: var(--primary-50); color: var(--primary-600); }
  }

  .preview-btn {
    width: auto;
    padding: 0 10px;
    font-size: var(--text-xs);
    font-weight: 500;
  }

  .mode-group {
    margin-left: auto;
    display: inline-flex;
    align-items: center;
    gap: 0;
    padding: 2px;
    background: var(--neutral-100);
    border-radius: var(--radius-md);

    button {
      width: auto;
      height: 22px;
      padding: 0 8px;
      font-size: var(--text-xs);
      font-weight: 500;
      border-radius: var(--radius-sm);
      color: var(--neutral-500);

      &:hover { background: var(--neutral-0); color: var(--neutral-800); }
      &.active { background: var(--neutral-0); color: var(--primary-600); box-shadow: 0 1px 2px rgba(0,0,0,0.04); }
    }
  }
}

.toolbar-sep {
  width: 1px;
  height: 16px;
  background: var(--neutral-200);
  margin: 0 4px;
}

.img-btn { font-size: var(--text-xs) !important; }
.size-btn { font-size: var(--text-xxs) !important; font-weight: 700; width: 24px !important; }

.hidden-input { display: none; }

.md-paste-notice {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: 5px 8px;
  background: var(--primary-50);
  border-bottom: 1px solid var(--primary-100);
  color: var(--primary-700);
  font-size: var(--text-xs);

  .md-paste-undo {
    border: none;
    background: none;
    padding: 0;
    color: var(--primary-600);
    font-size: var(--text-xs);
    font-weight: 600;
    text-decoration: underline;
    cursor: pointer;
  }

  .md-paste-close {
    margin-left: auto;
    border: none;
    background: none;
    padding: 0 2px;
    color: var(--primary-500);
    font-size: var(--text-sm);
    line-height: 1;
    cursor: pointer;
  }
}

.link-dialog {
  position: absolute;
  top: 38px;
  left: 8px;
  right: 8px;
  z-index: 20;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  background: var(--neutral-0);
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-md);
  max-width: 520px;
}

.link-dialog-input {
  flex: 1;
  min-width: 0;
  height: 28px;
  padding: 0 8px;
  font: inherit;
  font-size: var(--text-sm);
  color: var(--neutral-800);
  background: var(--neutral-0);
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-sm);
  outline: none;

  &:focus { border-color: var(--primary-400); box-shadow: 0 0 0 2px var(--primary-50); }
}

.link-dialog-btn {
  height: 28px;
  padding: 0 10px;
  font: inherit;
  font-size: var(--text-xs);
  font-weight: 500;
  color: var(--neutral-700);
  background: var(--neutral-0);
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-sm);
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;

  &:hover { background: var(--neutral-50); }
  &.primary { background: var(--primary-500); color: #fff; border-color: var(--primary-500); &:hover { background: var(--primary-600); } }
  &.danger { color: var(--danger-base); border-color: var(--danger-light); &:hover { background: var(--danger-light); } }
}

.source-pane {
  display: flex;
  min-height: 200px;
  max-height: 400px;
  border-top: 1px solid var(--neutral-100);

  &.with-preview {
    .source-text { width: 50%; border-right: 1px solid var(--neutral-100); }
    .source-preview { width: 50%; }
  }
}

.source-text {
  flex: 1;
  min-width: 0;
  padding: var(--space-3) var(--space-4);
  border: none;
  outline: none;
  background: var(--neutral-25);
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--neutral-800);
  line-height: 1.6;
  box-sizing: border-box;
  resize: none;
  overflow-y: auto;
}

.source-preview {
  flex: 1;
  min-width: 0;
  padding: var(--space-3) var(--space-4);
  background: var(--neutral-0);
  overflow-y: auto;
  font-size: var(--text-sm);
  color: var(--neutral-800);
  line-height: 1.7;

  :deep(p) { margin: 0 0 var(--space-2) 0; }
  :deep(p:last-child) { margin-bottom: 0; }
  :deep(ul), :deep(ol) { padding-left: var(--space-5); margin: 0 0 var(--space-2) 0; }
  :deep(blockquote) {
    border-left: 3px solid var(--neutral-200);
    padding-left: var(--space-3);
    color: var(--neutral-500);
    margin: 0 0 var(--space-2) 0;
  }
  :deep(code) {
    background: var(--neutral-50);
    padding: 1px 4px;
    border-radius: 3px;
    font-family: var(--font-mono);
    font-size: var(--text-xs);
  }
  :deep(pre) {
    background: var(--neutral-50);
    padding: var(--space-3);
    border-radius: var(--radius-md);
    margin: 0 0 var(--space-2) 0;
    overflow-x: auto;

    code { background: none; padding: 0; }
  }
  :deep(img) { max-width: 100%; height: auto; border-radius: var(--radius-md); margin: var(--space-2) 0; }
  :deep(h1), :deep(h2), :deep(h3), :deep(h4), :deep(h5), :deep(h6) {
    margin: var(--space-3) 0 var(--space-2);
    line-height: 1.3;
  }
  :deep(table) {
    border-collapse: collapse;
    margin: 0 0 var(--space-2) 0;
    th, td { border: 1px solid var(--neutral-200); padding: 4px 8px; }
    th { background: var(--neutral-50); }
  }
}

.editor-content {
  min-height: 140px;
  max-height: 300px;
  overflow-y: auto;
  padding: var(--space-3) var(--space-4);
  cursor: text;
  flex: 1;
  background: var(--neutral-0);

  :deep(.tiptap) {
    outline: none;
    font-size: var(--text-sm);
    color: var(--neutral-800);
    line-height: 1.7;

    a { pointer-events: none; }
    p { margin: 0 0 var(--space-2) 0; }
    p:last-child { margin-bottom: 0; }

    ul,
    ol { padding-left: var(--space-5); margin: 0 0 var(--space-2) 0; }

    blockquote {
      border-left: 3px solid var(--neutral-200);
      padding-left: var(--space-3);
      color: var(--neutral-500);
      margin: 0 0 var(--space-2) 0;
    }

    code {
      background: var(--neutral-50);
      padding: 1px 4px;
      border-radius: 3px;
      font-family: var(--font-mono);
      font-size: var(--text-xs);
    }

    pre {
      background: var(--neutral-50);
      padding: var(--space-3);
      border-radius: var(--radius-md);
      margin: 0 0 var(--space-2) 0;
      overflow-x: auto;

      code { background: none; padding: 0; }
    }

    img {
      max-width: 100%;
      height: auto;
      border-radius: var(--radius-md);
      margin: var(--space-2) 0;
      cursor: pointer;

      &.ProseMirror-selectednode {
        outline: 2px solid var(--primary-400);
        outline-offset: 2px;
      }
    }

    table {
      border-collapse: collapse;
      table-layout: fixed;
      width: 100%;
      margin: 0 0 var(--space-2) 0;
      overflow: hidden;

      td, th {
        border: 1px solid var(--neutral-200);
        padding: 4px 8px;
        vertical-align: top;
        position: relative;
        min-width: 3em;
      }
      th { background: var(--neutral-50); font-weight: 600; text-align: left; }

      .selectedCell::after {
        content: '';
        position: absolute;
        inset: 0;
        background: var(--primary-100, rgba(59,130,246,0.12));
        pointer-events: none;
      }
      .column-resize-handle {
        position: absolute;
        right: -2px;
        top: 0;
        bottom: 0;
        width: 4px;
        background: var(--primary-400);
        cursor: col-resize;
      }
    }
    &.resize-cursor { cursor: col-resize; }

    .is-editor-empty:first-child::before {
      content: attr(data-placeholder);
      color: var(--neutral-400);
      pointer-events: none;
      float: left;
      height: 0;
    }
  }
}
</style>
