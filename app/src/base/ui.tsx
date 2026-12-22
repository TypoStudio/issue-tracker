import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { Banner } from '@astryxdesign/core/Banner'
import { Button } from '@astryxdesign/core/Button'
import { Heading } from '@astryxdesign/core/Heading'
import { Icon, type IconType } from '@astryxdesign/core/Icon'
import { Spinner } from '@astryxdesign/core/Spinner'
import { Text } from '@astryxdesign/core/Text'
import { IconTile, type ArtTone } from './art'
/** Whether this build carries an optional module (scripts/modules.mjs). */
export const hasModule = (name: 'servers' | 'standalone') => __MODULES__.includes(name)
/** The screens' language, set once by `App`. The app's own: the app's screens need no agent package for it. */
export type UiLang = 'ko' | 'en' | 'ja'
const LangContext = createContext<UiLang>('en')
export const LangProvider = LangContext.Provider
export const useLang = () => useContext(LangContext)
/** The screens' language from the OS: Korean, Japanese, English otherwise. */
export function langOf(locale: string): UiLang {
  const l = locale.toLowerCase()
  return l.startsWith('ko') ? 'ko' : l.startsWith('ja') ? 'ja' : 'en'
}
/** Picks the text for `lang`; Japanese falls back to English where a text has none. */
export function pick(lang: UiLang, ko: string, en: string, ja?: string) {
  return lang === 'ko' ? ko : lang === 'ja' ? (ja ?? en) : en
}
export type Words = (ko: string, en: string, ja?: string) => string
export const useWords = (): Words => {
  const lang = useLang()
  return useCallback((ko: string, en: string, ja?: string) => pick(lang, ko, en, ja), [lang])
}
// What an error code says, in Korean, English and Japanese. The app's own screens add theirs (`addErrorTexts`).
type ErrorTexts = [ko: string, en: string, ja?: string]
const known: Record<string, ErrorTexts> = {
  agent_not_connected: [
    '에이전트 연결이 준비되지 않았습니다. 앱 통합 후 다시 시도하십시오.',
    'The agent connection is not ready. Try again after app integration.',
    'エージェントとの接続の準備ができていません。アプリの連携後にもう一度お試しください。',
  ],
  connection_unavailable: ['연결할 수 없습니다. 다시 시도하십시오.', 'Could not connect. Try again.', '接続できません。もう一度お試しください。'],
  SIGNATURE_INVALID: ['패키지 서명을 확인할 수 없습니다.', 'The package signature could not be verified.', 'パッケージの署名を確認できません。'],
  SIGNATURE_MISSING: ['서명이 없어 설치하지 않았습니다.', 'The package is unsigned and was not installed.', '署名がないため、インストールしませんでした。'],
  DOWNGRADE: [
    '설치했던 버전이나 이 앱이 아는 배포 버전보다 오래된 패키지는 설치할 수 없습니다.',
    'A package older than one installed before, or than the release this app knows of, cannot be installed.',
    '以前にインストールしたバージョンや、このアプリが把握しているリリースより古いパッケージはインストールできません。',
  ],
  NO_RELEASE: ['배포된 패키지가 없습니다.', 'No package has been published.', 'リリースされたパッケージはありません。'],
  OFFLINE: ['인터넷에 연결할 수 없습니다.', 'Cannot reach the internet.', 'インターネットに接続できません。'],
  INVALID_UPDATE_ADDRESS: ['올바른 업데이트 주소를 입력하십시오.', 'Enter a valid update address.', '正しいアップデートのアドレスを入力してください。'],
  invalid_url: ['올바른 서버 주소를 입력하십시오.', 'Enter a valid server address.', '正しいサーバーアドレスを入力してください。'],
  runner_required: ['먼저 설정에서 에이전트를 연결하십시오.', 'Set up a runner in Settings first.', '先に設定でエージェントを接続してください。'],
  not_found: ['찾을 수 없습니다. 목록을 새로 고치십시오.', 'It is no longer there. Refresh the list.', '見つかりません。一覧を更新してください。'],
  unavailable: ['저장소를 열 수 없습니다.', 'Storage cannot open.', 'ストレージを開けません。'],
  // A document read for the panel beside a conversation (`conversation_document`).
  document_not_found: ['파일이 그 자리에 없습니다.', 'The file is not there.', 'ファイルがその場所にありません。'],
  document_outside_folder: ['이 대화의 작업 폴더 밖에 있는 파일입니다.', "The file is outside this conversation's work folder.", 'この会話の作業フォルダの外にあるファイルです。'],
  not_a_document: ['Markdown 이나 텍스트 문서가 아닙니다.', 'It is not a Markdown or text document.', 'Markdown またはテキストの文書ではありません。'],
  document_not_text: ['텍스트 파일이 아닙니다.', 'It is not a text file.', 'テキストファイルではありません。'],
  document_unreadable: ['파일을 읽을 수 없습니다.', 'The file cannot be read.', 'ファイルを読み取れません。'],
  document_no_folder: ['이 대화의 작업 폴더를 지금 쓸 수 없습니다.', "This conversation's work folder cannot be used now.", 'この会話の作業フォルダは現在使用できません。'],
  document_no_conversation: ['이 대화를 찾을 수 없습니다.', 'The conversation is not there.', 'この会話が見つかりません。'],
  UNSUPPORTED: ['이 컴퓨터에서는 내장 모델을 쓸 수 없습니다.', 'The built-in model cannot run on this computer.', 'このコンピューターでは内蔵モデルを使用できません。'],
  UNKNOWN_MODEL: ['알 수 없는 모델입니다. 목록을 새로 고치십시오.', 'Unknown model. Refresh the list.', '不明なモデルです。一覧を更新してください。'],
  TOO_LARGE: [
    '이 모델은 이 컴퓨터에는 너무 큽니다.',
    'This model is too large for this computer.',
    'このモデルはこのコンピューターには大きすぎます。',
  ],
  NO_SPACE: ['디스크 공간이 모자랍니다. 공간을 비운 뒤 다시 시도하십시오.', 'Not enough disk space. Free some up and try again.', 'ディスクの空き容量が足りません。空き容量を確保してから、もう一度お試しください。'],
  BUSY: [
    '다른 작업이 진행 중이거나 창이 이미 열려 있습니다. 잠시 뒤 다시 시도하십시오.',
    'Something else is in progress, or a dialog is already open. Try again in a moment.',
    '別の処理が進行中か、ウィンドウがすでに開いています。しばらくしてからもう一度お試しください。',
  ],
  UNUSABLE: [
    '이 모델은 쓸 수 없습니다. 파일이 바뀌었거나 이 앱이 읽지 못하는 모델입니다.',
    'This model cannot be used. The file changed, or this app cannot read it.',
    'このモデルは使用できません。ファイルが変更されたか、このアプリでは読み込めないモデルです。',
  ],
  NOT_GGUF: [
    'AI 모델 파일이 아닙니다.',
    'That is not an AI model file.',
    'AIモデルのファイルではありません。',
  ],
  ONE_FILE: ['파일을 하나만 선택하십시오.', 'Pick exactly one file.', 'ファイルを1つだけ選択してください。'],
  OWN_FOLDER: ['이 앱의 폴더 안에 있는 파일은 선택할 수 없습니다.', 'A file inside this app’s own folder cannot be picked.', 'このアプリのフォルダ内にあるファイルは選択できません。'],
  OLLAMA_TENSORS: [
    'Ollama 전용 형식이라 여기서는 쓸 수 없습니다. Ollama 를 켜 두면 AI 에이전트 목록에 나타납니다.',
    'This is Ollama’s own format, so it cannot be used here. With Ollama running, it appears in the AI agent list.',
    'Ollama 専用の形式のため、ここでは使用できません。Ollama を起動しておくと、AIエージェントの一覧に表示されます。',
  ],
  PROJECTOR: [
    '이미지를 읽는 보조 파일이라 혼자서는 쓸 수 없습니다.',
    'A helper file for reading images; it cannot be used on its own.',
    '画像を読み込むための補助ファイルのため、単独では使用できません。',
  ],
  ADAPTER: [
    '다른 모델에 덧붙이는 파일이라 혼자서는 쓸 수 없습니다.',
    'An add-on for another model; it cannot be used on its own.',
    '別のモデルに追加して使うファイルのため、単独では使用できません。',
  ],
  EMBEDDING: [
    '글을 비교하는 용도의 모델이라 대화에는 쓸 수 없습니다.',
    'Made for comparing texts, so it cannot be used for chat.',
    '文章の比較用のモデルのため、会話には使用できません。',
  ],
  SPLIT: [
    '여러 조각으로 나뉜 파일이라 쓸 수 없습니다.',
    'A file split in parts; it cannot be used.',
    '複数に分割されたファイルのため、使用できません。',
  ],
  NO_TEMPLATE: [
    '대화에 쓸 수 없는 모델입니다.',
    'That model cannot be used for chat.',
    '会話には使用できないモデルです。',
  ],
  SMALL_CONTEXT: [
    '한 번에 읽을 수 있는 글이 너무 짧은 모델입니다.',
    'That model can read too little text at once.',
    '一度に読み込めるテキストが短すぎるモデルです。',
  ],
  FAILED: ['작업을 마치지 못했습니다. 다시 시도하십시오.', 'It could not be finished. Try again.', '処理を完了できませんでした。もう一度お試しください。'],
  EXTERNAL_OFF: [
    '먼저 이 컴퓨터의 에이전트가 기능을 쓰게 하는 설정을 켜십시오.',
    'First turn on the setting that lets agents on this computer use the features.',
    '先に、このコンピューターのエージェントに機能を使わせる設定をオンにしてください。',
  ],
  AGENT_NOT_INSTALLED: [
    '이 컴퓨터에서 그 에이전트를 찾을 수 없습니다. 목록을 새로 고치십시오.',
    'That agent is not on this computer any more. Refresh the list.',
    'このコンピューターでそのエージェントが見つかりません。一覧を更新してください。',
  ],
  AGENT_CONFIG_INVALID: [
    '그 에이전트의 설정 파일을 읽을 수 없어 건드리지 않았습니다. 그 앱에서 설정을 고친 뒤 다시 시도하십시오.',
    'That agent’s settings file could not be read, so it was left as it is. Fix it in that app, then try again.',
    'そのエージェントの設定ファイルを読み込めなかったため、変更しませんでした。そのアプリで設定を修正してから、もう一度お試しください。',
  ],
  AGENT_TIMED_OUT: [
    '에이전트가 너무 오래 답하지 않았습니다. 잠시 뒤 다시 시도하십시오.',
    'The agent took too long to answer. Try again in a moment.',
    'エージェントの応答に時間がかかりすぎました。しばらくしてからもう一度お試しください。',
  ],
  AGENT_FAILED: [
    '에이전트의 설정을 바꾸지 못했습니다. 자세한 내용은 활동 로그에 있습니다.',
    'The agent’s settings could not be changed. The activity log has the details.',
    'エージェントの設定を変更できませんでした。詳細はアクティビティログにあります。',
  ],
  UNKNOWN_AGENT: ['알 수 없는 에이전트입니다.', 'Unknown agent.', '不明なエージェントです。'],
  STORAGE_KEY_LOST: [
    '저장소 키를 찾을 수 없습니다. 저장소 복구 항목을 확인하십시오.',
    'The storage key is missing. See storage recovery.',
    'ストレージのキーが見つかりません。ストレージの復旧の項目を確認してください。',
  ],
}
/** Adds an app screen's error codes and what they say ([Korean, English, Japanese]). */
export function addErrorTexts(texts: Record<string, ErrorTexts>) {
  Object.assign(known, texts)
}
/** `lang` is the screen's language; `true`/`false` (Korean or not) is still accepted. */
export function errorText(error: unknown, lang: UiLang | boolean) {
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === 'object' && error && 'message' in error
        ? String(error.message)
        : String(error)
  const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : raw
  const l: UiLang = lang === true ? 'ko' : lang === false ? 'en' : lang
  const texts = known[code]
  return texts ? pick(l, texts[0], texts[1], texts[2]) : raw
}
export function PageHead({ title, description, action }: { title: string; description?: string; action?: ReactNode }) {
  return (
    <header className="screen-head">
      <div>
        <Heading level={1}>{title}</Heading>
        {description && <Text type="supporting">{description}</Text>}
      </div>
      {action}
    </header>
  )
}
/**
 * A section's heading with its picture: the icon on a small tile of `tone`'s colour (`art.tsx`) —
 * `accent` unless the section is about something else (`warning`, `danger`, a hue to tell sections apart).
 */
export function SectionTitle({
  icon,
  level = 2,
  id,
  tone,
  children,
}: {
  icon: IconType
  level?: 2 | 3
  id?: string
  tone?: ArtTone
  children: ReactNode
}) {
  // A plain icon by default — the rows under a title carry the coloured tiles, so the title stays lighter
  // than them; a tile only when a tone is asked for.
  return (
    <div className="section-title">
      {tone ? (
        <IconTile icon={icon} tone={tone} size={level === 2 ? 'sm' : 'xs'} />
      ) : (
        <span className="section-title-icon" aria-hidden="true">
          <Icon icon={icon} size={level === 2 ? 'md' : 'sm'} color="inherit" />
        </span>
      )}
      <Heading level={level} id={id}>
        {children}
      </Heading>
    </div>
  )
}
export function ErrorNotice({ error, retry }: { error: unknown; retry?: () => void }) {
  const w = useWords()
  const lang = useLang()
  return error ? (
    <div role="alert">
      <Banner
        status="error"
        title={w('요청을 마치지 못했습니다', 'Could not finish', 'リクエストを完了できませんでした')}
        description={errorText(error, lang)}
        endContent={retry ? <Button label={w('다시 시도', 'Try again', '再試行')} onClick={retry} /> : undefined}
      />
    </div>
  ) : null
}
export function Loading() {
  const w = useWords()
  return (
    <div className="loading" role="status">
      <Spinner />
      <Text>{w('불러오는 중입니다…', 'Loading…', '読み込んでいます…')}</Text>
    </div>
  )
}
export function useAction() {
  const lock = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const run = async (action: () => Promise<unknown>) => {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setError(null)
    try {
      await action()
    } catch (e) {
      setError(e)
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  return { busy, error, run }
}
export function useResource<T>(read: () => Promise<T>, pollMs = 0) {
  const [value, setValue] = useState<T | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [loading, setLoading] = useState(true)
  const generation = useRef(0)
  const mounted = useRef(false)
  const inFlight = useRef(0)
  const refresh = useCallback(async () => {
    const id = ++generation.current
    ++inFlight.current
    try {
      const v = await read()
      if (mounted.current && id === generation.current) {
        setValue(v)
        setError(null)
      }
    } catch (e) {
      if (mounted.current && id === generation.current) setError(e)
    } finally {
      --inFlight.current
      if (mounted.current && id === generation.current) setLoading(false)
    }
  }, [read])
  useEffect(() => {
    mounted.current = true
    void refresh()
    const timer = pollMs
      ? setInterval(() => {
          if (document.visibilityState === 'visible' && inFlight.current === 0) void refresh()
        }, pollMs)
      : undefined
    return () => {
      mounted.current = false
      ++generation.current
      clearInterval(timer)
    }
  }, [refresh, pollMs])
  return { value, error, loading, refresh, setValue }
}
