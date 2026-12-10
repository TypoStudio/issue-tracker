// @vitest-environment happy-dom
//
// 에이전트로 다듬기 on the issue form (RLY-5-106): which runner answers, what it is asked, how the
// answer is read, and that the form changes only when the proposal is applied.

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

import { FakeAgentTransport, capabilitiesWith } from '@/agent/transport/fakeTransport'
import type { ProjectMapping, Runner } from '@/agent/transport/AgentTransport'
import {
  buildDraftPrompt,
  draftEffort,
  draftRunnerFor,
  htmlToPlain,
  LOW_EFFORT_MAX_CHARS,
  parseDraftReply,
} from '@/utils/issueDraftAgent'

const fake = new FakeAgentTransport()
vi.mock('@/agent/transport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/agent/transport')>()
  return { ...actual, getAgentTransport: () => fake }
})
vi.mock('@/api/client', () => ({
  get: vi.fn(async () => ({})),
  post: vi.fn(async () => ({})),
  patch: vi.fn(async () => ({})),
  put: vi.fn(async () => ({})),
  del: vi.fn(async () => ({})),
  pendingRequests: { value: 0 },
}))

const mapping = (over: Partial<ProjectMapping>): ProjectMapping => ({ prefix: 'DEV', orgId: 'org_1', ...over }) as ProjectMapping

describe('which runner tidies a draft', () => {
  const base = { prefix: 'DEV', orgId: 'org_1', runnerIds: ['rnr_claude', 'rnr_codex'] }

  it("is the project's mapped runner, with its model", () => {
    expect(
      draftRunnerFor({
        ...base,
        mappings: [mapping({ defaultRunnerId: 'rnr_codex', defaultModel: 'gpt-6-astra' })],
        settings: { defaultRunnerId: 'rnr_claude' },
      }),
    ).toEqual({ runnerId: 'rnr_codex', model: 'gpt-6-astra' })
  })

  it('falls back to the session default, without borrowing the mapping model', () => {
    expect(
      draftRunnerFor({ ...base, mappings: [mapping({ defaultModel: 'gpt-6-astra' })], settings: { defaultRunnerId: 'rnr_claude' } }),
    ).toEqual({ runnerId: 'rnr_claude', model: '' })
  })

  it("ignores another org's mapping for the same prefix, and a runner that no longer exists", () => {
    expect(
      draftRunnerFor({
        ...base,
        mappings: [mapping({ orgId: 'org_2', defaultRunnerId: 'rnr_codex' }), mapping({ defaultRunnerId: 'rnr_deleted' })],
        settings: { defaultRunnerId: 'rnr_gone' },
      }),
    ).toBeNull()
  })
})

describe('what the runner is asked', () => {
  it("names the type's sections, carries the draft, and says which files it can open", () => {
    const prompt = buildDraftPrompt({
      typeKey: 'bug',
      typeLabel: '버그',
      projectName: '폰트',
      title: '로그인 안됨',
      descriptionHtml: '<p>크롬에서 로그인 누르면</p><ul><li>500 에러</li></ul>',
      attachments: [
        { name: 'shot.png', mime: 'image/png', sent: true },
        { name: 'har.json', mime: 'application/json', sent: false },
      ],
    })
    expect(prompt).toContain('steps to reproduce')
    expect(prompt).toContain('버그 (bug)')
    expect(prompt).toContain('로그인 안됨')
    expect(prompt).toContain('- 500 에러')
    expect(prompt).toContain('shot.png (image/png, attached)')
    expect(prompt).toContain('har.json (application/json, not attached')
  })

  it('gives a custom type the general shape rather than a guess', () => {
    const prompt = buildDraftPrompt({ typeKey: 'incident', typeLabel: '장애', projectName: '', title: 't', descriptionHtml: '', attachments: [] })
    expect(prompt).toContain('a clear summary')
    expect(prompt).not.toContain('steps to reproduce')
  })

  it('reads the editor HTML as lines', () => {
    expect(htmlToPlain('<p>a<br>b</p><ol><li>one</li><li>two</li></ol>')).toBe('a\nb\n- one\n- two')
  })
})

// RLY-5-112. A rewrite is not a puzzle: agy took 57.9 s thinking about a short draft at its default
// effort and 11.8 s at `low`.
describe('how hard the runner is asked to think', () => {
  it('is low for a short draft with no images', () => {
    expect(draftEffort({ title: '로그인 안됨', descriptionHtml: '<p>500 에러</p>', images: 0 })).toBe('low')
  })

  it('is medium when there are images to read, or a long draft', () => {
    expect(draftEffort({ title: '로그인 안됨', descriptionHtml: '', images: 1 })).toBe('medium')
    const long = '<p>' + '가'.repeat(LOW_EFFORT_MAX_CHARS + 1) + '</p>'
    expect(draftEffort({ title: 't', descriptionHtml: long, images: 0 })).toBe('medium')
  })

  it('counts the text a runner reads, not the markup around it', () => {
    // The negative control for the length rule: a short description in heavy HTML is still short.
    const heavy = '<p><strong><em><span style="color:red">짧음</span></em></strong></p>'.repeat(40)
    expect(draftEffort({ title: 't', descriptionHtml: heavy, images: 0 })).toBe('low')
  })
})

describe("the runner's answer", () => {
  it('is read from a bare object, a fenced one, and one with prose around it', () => {
    const expected = { title: '로그인 시 500', description: '## 재현\n1. 로그인' }
    const json = JSON.stringify(expected)
    expect(parseDraftReply(json)).toEqual(expected)
    expect(parseDraftReply('```json\n' + json + '\n```')).toEqual(expected)
    expect(parseDraftReply('정리했습니다.\n' + json + '\n확인해 주세요.')).toEqual(expected)
  })

  it('survives a code fence inside the description', () => {
    const expected = { title: 't', description: '```\nstack\n```' }
    expect(parseDraftReply('```json\n' + JSON.stringify(expected) + '\n```')).toEqual(expected)
  })

  it('is refused when it is not the object that was asked for', () => {
    expect(parseDraftReply('잘 모르겠습니다')).toBeNull()
    expect(parseDraftReply('{"title": "", "description": ""}')).toBeNull()
  })
})

describe('the form', () => {
  const runner = { id: 'rnr_claude', kind: 'cli', type: 'claude', name: 'Claude Code', models: [] } as unknown as Runner

  beforeEach(async () => {
    // Spies on the shared transport double would otherwise outlive the test that set them.
    vi.restoreAllMocks()
    setActivePinia(createPinia())
    const { i18n } = await import('@/i18n')
    i18n.global.locale.value = 'ko'
    fake.caps = capabilitiesWith({})
    fake.runners = [runner]
    fake.projectMappings = [mapping({ defaultRunnerId: 'rnr_claude', defaultModel: 'sonnet' })]
    fake.asks.length = 0
    const { useIssueStore } = await import('@/stores/issueStore')
    const { useOrgStore } = await import('@/stores/orgStore')
    useIssueStore().projects = [{ id: 'p1', prefix: 'DEV', name: '개발' }] as never
    useOrgStore().activeOrgId = 'org_1'
  })

  async function draft() {
    const { useIssueDraftAgent } = await import('@/composables/useIssueDraftAgent')
    const form = ref({ title: '로그인 안됨', description: '<p>눌러도 안됨</p>', type: 'bug', projectId: 'p1' })
    const png = new File([new Uint8Array([1, 2, 3])], 'shot.png', { type: 'image/png' })
    const pendingFiles = ref<File[]>([png])
    const agent = useIssueDraftAgent(form, pendingFiles, {
      prepareImage: async (file) => ({ name: file.name, mime: file.type, base64: 'AQID' }),
    })
    return { form, agent }
  }

  it('asks the mapped runner with the image attached, and changes nothing until applied', async () => {
    fake.askAnswer = JSON.stringify({ title: '로그인 버튼 클릭 시 500 오류', description: '## 재현 절차\n1. 로그인 클릭' })
    const stage = vi.spyOn(fake, 'stageDroppedFile').mockResolvedValue('att_1')
    const { form, agent } = await draft()

    await agent.run()

    expect(fake.asks).toHaveLength(1)
    expect(fake.asks[0]).toMatchObject({ runnerId: 'rnr_claude', model: 'sonnet', attachmentIds: ['att_1'] })
    // An image to read: not the lowest effort (RLY-5-112).
    expect(fake.asks[0]!.effort).toBe('medium')
    expect(stage).toHaveBeenCalledWith('shot.png', 'AQID', { mime: 'image/png' })
    expect(agent.proposal.value?.title).toBe('로그인 버튼 클릭 시 500 오류')
    // Rendered, not pasted as markdown. (Asserted on the list: happy-dom's DOMPurify drops heading
    // tags that a browser's keeps, so `<h2>` is not something this environment can show.)
    expect(agent.proposal.value?.descriptionHtml).toContain('<li>로그인 클릭</li>')
    // A proposal is not a change.
    expect(form.value.title).toBe('로그인 안됨')

    agent.apply()
    expect(form.value.title).toBe('로그인 버튼 클릭 시 500 오류')
    expect(form.value.description).toContain('재현 절차')

    agent.undo()
    expect(form.value.title).toBe('로그인 안됨')
    expect(form.value.description).toBe('<p>눌러도 안됨</p>')
  })

  // RLY-5-111. The wait is mostly the model's, and it is said as such — with the images counted on
  // the way there and a clock while it lasts.
  it('says where the run is, and clears it when the run ends', async () => {
    let answer!: (text: string) => void
    vi.spyOn(fake, 'askRunner').mockImplementation(() => new Promise<string>((resolve) => (answer = resolve)))
    vi.spyOn(fake, 'stageDroppedFile').mockResolvedValue('att_1')
    const { agent } = await draft()

    const run = agent.run()
    for (let i = 0; i < 100 && agent.phase.value !== 'asking'; i++) await new Promise((r) => setTimeout(r, 5))

    expect(agent.phase.value).toBe('asking')
    expect(agent.running.value).toBe(true)
    expect([agent.imagesDone.value, agent.imagesTotal.value]).toEqual([1, 1])

    answer(JSON.stringify({ title: 't', description: 'd' }))
    await run
    expect(agent.phase.value).toBeNull()
    expect(agent.running.value).toBe(false)
  })

  it("shows the runner's own refusal and leaves the form alone", async () => {
    fake.askAnswer = new Error('러너가 답 없이 끝났습니다. 러너의 마지막 출력: credit balance is too low')
    vi.spyOn(fake, 'stageDroppedFile').mockResolvedValue('att_1')
    const { form, agent } = await draft()

    await agent.run()

    expect(agent.error.value).toContain('credit balance is too low')
    expect(agent.proposal.value).toBeNull()
    expect(form.value.title).toBe('로그인 안됨')
  })

  it('says there is no runner rather than asking nobody', async () => {
    fake.projectMappings = []
    const { agent } = await draft()

    await agent.run()

    expect(fake.asks).toHaveLength(0)
    expect(agent.error.value).toContain('러너')
  })
})
