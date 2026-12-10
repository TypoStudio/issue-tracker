// 에이전트로 다듬기 on the issue form (RLY-5-106).
//
// Runs on the project's mapped runner (else the session default) through `runners.ask`, shows the
// answer as a proposal, and changes the form only when 적용 is pressed — with one 되돌리기 after.

import { marked } from 'marked'
import { computed, ref, type Ref } from 'vue'

import { i18n } from '@/i18n'
import { useAgentTargetStore } from '@/stores/agentTargetStore'
import { useIssueStore } from '@/stores/issueStore'
import { useOrgStore } from '@/stores/orgStore'
import { agentErrorMessage } from '@/utils/agentErrorMessage'
import { sanitizeHtml } from '@/utils/jiraMarkup'
import { typeLabelMap } from '@/utils/issue'
import {
  askRunner,
  getSessionSettings,
  listProjectMappings,
  listRunners,
  stageDroppedFile,
} from '@/utils/localAgent'
import {
  buildDraftPrompt,
  draftEffort,
  draftRunnerFor,
  htmlToPlain,
  parseDraftReply,
  type DraftAttachment,
} from '@/utils/issueDraftAgent'

export interface PreparedImage {
  name: string
  mime: string
  base64: string
}

/** Images past this many are named but not sent: a draft is not a photo album. */
export const MAX_DRAFT_IMAGES = 6

interface DraftForm {
  title: string
  description: string
  type: string
  projectId: string
}

export function useIssueDraftAgent(
  form: Ref<DraftForm>,
  pendingFiles: Ref<File[]>,
  deps: { prepareImage?: (file: File) => Promise<PreparedImage | null> } = {},
) {
  const t = i18n.global.t
  const targetStore = useAgentTargetStore()
  const prepareImage = deps.prepareImage ?? shrinkImage

  const running = ref(false)
  /**
   * Where a run is (RLY-5-111): finding the runner, sending the images, then waiting on the model —
   * which is most of the time, so it carries a clock. `null` when nothing is running.
   */
  const phase = ref<'runner' | 'images' | 'asking' | null>(null)
  const imagesDone = ref(0)
  const imagesTotal = ref(0)
  const elapsed = ref(0)
  let clock: ReturnType<typeof setInterval> | undefined
  const error = ref('')
  const proposal = ref<{ title: string; descriptionHtml: string } | null>(null)
  const runnerLabel = ref('')
  const previous = ref<{ title: string; description: string } | null>(null)

  const available = computed(() => targetStore.supports('runnerAsk') === 'direct')

  async function run() {
    if (running.value) return
    error.value = ''
    proposal.value = null
    if (!form.value.title.trim() && !htmlToPlain(form.value.description) && !pendingFiles.value.length) {
      error.value = t('views.issueRegisterModal.agentDraft.emptyDraft')
      return
    }
    running.value = true
    phase.value = 'runner'
    imagesDone.value = 0
    imagesTotal.value = 0
    elapsed.value = 0
    const started = Date.now()
    clock = setInterval(() => {
      elapsed.value = Math.floor((Date.now() - started) / 1000)
    }, 1000)
    try {
      const [mappings, settings, runners] = await Promise.all([
        listProjectMappings().catch(() => []),
        getSessionSettings().catch(() => null),
        listRunners().catch(() => []),
      ])
      const project = useIssueStore().projects.find((p) => p.id === form.value.projectId)
      const choice = draftRunnerFor({
        mappings,
        prefix: project?.prefix ?? '',
        orgId: useOrgStore().activeOrgId || '',
        settings,
        runnerIds: runners.map((r) => r.id),
      })
      if (!choice) {
        error.value = t('views.issueRegisterModal.agentDraft.noRunner')
        return
      }
      const runner = runners.find((r) => r.id === choice.runnerId)
      runnerLabel.value = [runner?.name, choice.model].filter(Boolean).join(' · ')

      const attachments: DraftAttachment[] = []
      const attachmentIds: string[] = []
      imagesTotal.value = Math.min(
        MAX_DRAFT_IMAGES,
        pendingFiles.value.filter((file) => file.type.startsWith('image/')).length,
      )
      if (imagesTotal.value) phase.value = 'images'
      for (const file of pendingFiles.value) {
        const image = file.type.startsWith('image/') && imagesDone.value < imagesTotal.value
        const prepared = image ? await prepareImage(file).catch(() => null) : null
        if (prepared) {
          attachmentIds.push(await stageDroppedFile(prepared.name, prepared.base64, { mime: prepared.mime }))
        }
        if (image) imagesDone.value++
        attachments.push({ name: file.name, mime: file.type, sent: !!prepared })
      }

      phase.value = 'asking'

      const typeKey = form.value.type
      const text = await askRunner({
        runnerId: choice.runnerId,
        model: choice.model,
        prompt: buildDraftPrompt({
          typeKey,
          typeLabel: (typeLabelMap as Record<string, string>)[typeKey] || typeKey,
          projectName: project?.name ?? '',
          title: form.value.title,
          descriptionHtml: form.value.description,
          attachments,
        }),
        attachmentIds,
        effort: draftEffort({
          title: form.value.title,
          descriptionHtml: form.value.description,
          images: attachmentIds.length,
        }),
      })
      const parsed = parseDraftReply(text)
      if (!parsed) {
        error.value = t('views.issueRegisterModal.agentDraft.badReply')
        return
      }
      proposal.value = {
        title: parsed.title || form.value.title,
        // `marked`, as the conversation dialogs render a runner's markdown: headings, lists and
        // checklists are what the prompt asked for, and the tracker's own converter keeps none of them.
        descriptionHtml: parsed.description
          ? sanitizeHtml(marked.parse(parsed.description, { breaks: true, async: false }) as string)
          : form.value.description,
      }
    } catch (e) {
      const mapped = agentErrorMessage(e)
      error.value = mapped || String(e)
    } finally {
      running.value = false
      phase.value = null
      clearInterval(clock)
      clock = undefined
    }
  }

  function apply() {
    if (!proposal.value) return
    previous.value = { title: form.value.title, description: form.value.description }
    form.value.title = proposal.value.title
    form.value.description = proposal.value.descriptionHtml
    proposal.value = null
  }

  function undo() {
    if (!previous.value) return
    form.value.title = previous.value.title
    form.value.description = previous.value.description
    previous.value = null
  }

  function discard() {
    proposal.value = null
  }

  const applied = computed(() => previous.value !== null)

  return {
    available,
    running,
    phase,
    imagesDone,
    imagesTotal,
    elapsed,
    error,
    proposal,
    runnerLabel,
    applied,
    run,
    apply,
    undo,
    discard,
  }
}

/**
 * An image the runner can open without paying for megapixels it does not need.
 *
 * Longest side capped at 1600 px and re-encoded as JPEG when it is bigger than that or than 1 MB;
 * a small image goes as it is. A format the browser cannot decode (HEIC, SVG) answers `null` and is
 * named rather than sent.
 */
export async function shrinkImage(file: File, maxSide = 1600, maxBytes = 1_000_000): Promise<PreparedImage | null> {
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file)
  } catch {
    return null
  }
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height))
  if (scale === 1 && file.size <= maxBytes) {
    bitmap.close()
    return { name: file.name, mime: file.type, base64: await blobToBase64(file) }
  }
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85))
  if (!blob) return null
  return { name: file.name.replace(/\.[^.]+$/, '') + '.jpg', mime: 'image/jpeg', base64: await blobToBase64(blob) }
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}
