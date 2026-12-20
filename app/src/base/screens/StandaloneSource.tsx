import { useEffect, useState, type ReactNode } from 'react'
import { AlertDialog } from '@astryxdesign/core/AlertDialog'
import { Badge } from '@astryxdesign/core/Badge'
import { Banner } from '@astryxdesign/core/Banner'
import { Button } from '@astryxdesign/core/Button'
import { Card } from '@astryxdesign/core/Card'
import { Collapsible } from '@astryxdesign/core/Collapsible'
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog'
import { Divider } from '@astryxdesign/core/Divider'
import { Layout, LayoutContent, LayoutFooter } from '@astryxdesign/core/Layout'
import { MoreMenu } from '@astryxdesign/core/MoreMenu'
import { Icon } from '@astryxdesign/core/Icon'
import { ProgressBar } from '@astryxdesign/core/ProgressBar'
import { RadioList, RadioListItem } from '@astryxdesign/core/RadioList'
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl'
import { Step, Stepper } from '@astryxdesign/core/Stepper'
import { Switch } from '@astryxdesign/core/Switch'
import { Text } from '@astryxdesign/core/Text'
import { TextInput } from '@astryxdesign/core/TextInput'
import {
  ArrowLeft,
  ArrowRight,
  Bot,
  Check,
  DatabaseBackup,
  Download,
  ExternalLink,
  FolderOpen,
  GitBranch,
  Hammer,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  SquarePen,
  Trash2,
  Undo2,
  X,
} from 'lucide-react'
import type { AppApi, StandaloneView } from '../platform/api'
import type { SourceInspection, SourceJob, SourceRequirements, SourceStep } from '../platform/dto'
import { ErrorNotice, useAction, useWords, type Words } from '../ui'

/** What a source install needs on disk, about: the clone, the toolchain and the dependencies. */
const NEEDED_BYTES = 1_500_000_000
const SIGNUP_URL = 'https://github.com/signup'

const gb = (bytes: number) => `${(bytes / 1_000_000_000).toFixed(1)} GB`
const mb = (bytes: number) => `${(bytes / 1_000_000).toFixed(1)} MB`

function stepLabel(step: SourceStep, w: Words) {
  return {
    clone: w('소스 받기', 'Getting the source', 'ソースを取得'),
    prepare: w('작업 공간 준비', 'Preparing a workspace', '作業場所の準備'),
    node: w('Node 설치', 'Installing Node', 'Node をインストール'),
    yarn: w('yarn 설치', 'Installing yarn', 'yarn をインストール'),
    rootDeps: w('앱·웹 의존성 설치', 'App and web dependencies', 'アプリと Web の依存関係'),
    serverDeps: w('서버 의존성 설치', 'Server dependencies', 'サーバーの依存関係'),
    apiDeps: w('API 의존성 설치', 'API dependencies', 'API の依存関係'),
    web: w('웹 화면 만들기', 'Building the web pages', 'Web 画面をビルド'),
    check: w('실행 준비 확인', 'Checking it can run', '実行の準備を確認'),
  }[step]
}

function reasonLabel(reason: string, w: Words) {
  switch (reason) {
    case 'source':
      return w('소스로 전환 전', 'Before switching to the source', 'ソースへの切り替え前')
    case 'update':
      return w('소스 업데이트 전', 'Before a source update', 'ソース更新の前')
    case 'agent':
      return w('에이전트 작업 전', 'Before an agent job', 'エージェント作業の前')
    case 'restore':
      return w('복원 전', 'Before a restore', '復元の前')
    default:
      return w('직접 만든 백업', 'Made by hand', '手動で作成')
  }
}

/**
 * 소스 설치: the product's own source checked out and built on this computer, the server run from
 * it, and changes made by writing them down for an agent. A part of the Standalone page's server
 * card: what the install is and what can be done with it. The install itself runs in the wizard,
 * which the card's button opens.
 */
export function StandaloneSource({
  api,
  v,
  busy,
  apply,
  refresh,
  wizard,
  closeWizard,
}: {
  api: AppApi
  v: StandaloneView
  busy: boolean
  /** Runs a request that answers the page's state, spinning `key`'s button meanwhile. */
  apply: (key: string, fn: () => Promise<StandaloneView>) => Promise<void>
  refresh: () => Promise<void>
  wizard: boolean
  closeWizard: () => void
}) {
  const w = useWords()
  const action = useAction()
  const [confirm, setConfirm] = useState<'remove' | 'commitUpdate' | 'revert' | null>(null)
  // 작업 브랜치 바꾸기 (고급): the name being typed, while its dialog is open.
  const [branchDraft, setBranchDraft] = useState<string | null>(null)
  const s = v.source
  if (!s?.offered) return null
  const state = s.state
  const job = s.job
  const working = busy || !!job?.running
  const running = v.status.state === 'running'
  const run = (fn: () => Promise<unknown>) =>
    action.run(async () => {
      await fn()
      await refresh()
    })
  // Kept in one place in the tree whatever is shown beside it, so starting the install (which
  // brings the summary in) does not remount the wizard back to its first step.
  const dialog = wizard ? <Wizard api={api} v={v} onClose={closeWizard} refresh={refresh} apply={apply} /> : null
  if (!state && !job) return <>{dialog}{null}</>

  const active = !!state?.active
  const behind = state?.behind ?? 0
  const removeLabel = state?.mode === 'linked' ? w('연결 해제', 'Unlink', '接続を解除') : w('소스 설치 삭제', 'Remove the source install', 'ソースインストールを削除')
  // The rare ones, kept out of the card's row.
  const more = [
    ...(state?.previous ? [{ label: w('업데이트 되돌리기', 'Undo the update', '更新を取り消す'), icon: <Icon icon={Undo2} />, isDisabled: working, onClick: () => setConfirm('revert') }] : []),
    ...(state?.installed ? [{ label: w('작업 브랜치 바꾸기', 'Change the work branch', '作業ブランチを変更'), icon: <Icon icon={GitBranch} />, isDisabled: working, onClick: () => setBranchDraft(state.workBranch) }] : []),
    ...(active ? [{ label: w('패키지로 돌아가기', 'Go back to the package', 'パッケージに戻す'), icon: <Icon icon={ArrowLeft} />, isDisabled: working, onClick: () => void apply('sourceUse', () => api.sourceUse(false)) }] : []),
    { type: 'divider' as const },
    { label: removeLabel, icon: <Icon icon={Trash2} />, variant: 'destructive' as const, isDisabled: working, onClick: () => setConfirm('remove') },
  ]
  return (
    <>
      {dialog}
      <>
      <Divider />
      <div className="stack">
        <div className="actions">
          <Badge
            variant={active ? 'success' : 'neutral'}
            label={state?.installed ? (active ? w('소스로 실행 중', 'Running from the source', 'ソースで実行中') : w('패키지로 실행 중', 'Running the package', 'パッケージで実行中')) : w('소스 설치 중', 'Installing from source', 'ソースからインストール中')}
          />
          {behind > 0 ? <Badge variant="info" label={w(`소스 업데이트 ${behind}개`, `${behind} source update(s)`, `ソースの更新 ${behind} 件`)} /> : null}
        </div>
        <ErrorNotice error={action.error} />
        {s.warning ? <Banner status="warning" title={w('앱 버전과 맞지 않을 수 있습니다', 'It may not match this app version', 'アプリのバージョンと合わない可能性があります')} description={s.warning} /> : null}
        {state ? (
          <>
            <div className="icon-line">
              <Icon icon={FolderOpen} />
              <Text type="supporting">{state.dir}</Text>
            </div>
            <div className="icon-line">
              <Icon icon={GitBranch} />
              <Text type="supporting">
                {w('고친 내용은 원래 소스와 따로 저장됩니다', 'Your changes are kept apart from the original source', '直した内容は元のソースとは別に保存されます')}
                {state.workBranch ? w(` · 작업 브랜치 ${state.workBranch}`, ` · work branch ${state.workBranch}`, ` · 作業ブランチ ${state.workBranch}`) : ''}
                {s.uncommitted ? w(` · 아직 저장 전인 파일 ${s.uncommitted}개`, ` · ${s.uncommitted} file(s) not saved yet`, ` · まだ保存していないファイル ${s.uncommitted} 件`) : ''}
              </Text>
            </div>
          </>
        ) : null}
        {behind > 0 && state ? (
          <Fold defaultIsOpen={false} trigger={w(`공식 소스의 새 변경 ${behind}개`, `${behind} new change(s) in the official source`, `公式のソースの新しい変更 ${behind} 件`)}>
            <ul className="stack">
              {state.behindTitles.map((title, i) => (
                <li key={i}>
                  <Text type="supporting">{title}</Text>
                </li>
              ))}
            </ul>
          </Fold>
        ) : null}
        {job && !wizard ? <JobPanel api={api} job={job} onDone={refresh} plain /> : null}
        {state && !state.installed && !job ? (
          <>
            <Text>{w('설치가 중간에 멈췄습니다. 이어서 하면 남은 단계만 진행합니다.', 'The install stopped part way. Going on runs only the steps left.', 'インストールが途中で止まりました。続けると残りの手順だけを行います。')}</Text>
            <div className="actions">
              <Button label={w('이어서 설치', 'Go on installing', 'インストールを続ける')} icon={<Icon icon={Play} />} variant="primary" isDisabled={working} onClick={() => void apply('sourceResume', api.sourceResume)} />
              <Button label={removeLabel} icon={<Icon icon={Trash2} />} isDisabled={working} onClick={() => setConfirm('remove')} />
            </div>
          </>
        ) : null}
        {state?.installed ? (
          <>
            {!active ? (
              <Text type="supporting">
                {w(
                  '다 만들었습니다. 소스로 전환하면 지금 데이터를 먼저 백업하고 서버를 소스에서 다시 시작합니다.',
                  'The build is done. Switching backs your data up first and restarts the server from the source.',
                  'ビルドが完了しました。ソースに切り替えると、先にデータをバックアップしてからサーバーをソースで再起動します。',
                )}
              </Text>
            ) : null}
            <div className="actions">
              {active ? (
                <Button
                  label={w('작업 시작 해보기', 'Start a change', '作業を始めてみる')}
                  icon={<Icon icon={SquarePen} />}
                  variant="primary"
                  isDisabled={working || !running}
                  onClick={() => void run(api.sourceNewIssue)}
                />
              ) : (
                <Button label={w('소스로 실행', 'Run from the source', 'ソースで実行')} icon={<Icon icon={Play} />} variant="primary" isDisabled={working} onClick={() => void apply('sourceUse', () => api.sourceUse(true))} />
              )}
              <Button
                label={behind > 0 ? w('소스 업데이트', 'Update the source', 'ソースを更新') : w('소스 업데이트 확인', 'Check for source updates', 'ソースの更新を確認')}
                icon={<Icon icon={behind > 0 ? Download : RefreshCw} />}
                isDisabled={working}
                onClick={() =>
                  behind > 0
                    ? s.uncommitted
                      ? setConfirm('commitUpdate')
                      : void apply('sourceUpdate', () => api.sourceUpdate(false))
                    : void apply('sourceUpdateCheck', api.sourceUpdateCheck)
                }
              />
              <Button label={w('폴더 열기', 'Open folder', 'フォルダーを開く')} icon={<Icon icon={FolderOpen} />} onClick={() => void run(api.sourceOpenFolder)} />
              <Button label={w('다시 만들기', 'Rebuild', '再ビルド')} icon={<Icon icon={Hammer} />} isDisabled={working} onClick={() => void apply('sourceResume', api.sourceResume)} />
              <MoreMenu label={w('더보기', 'More', 'その他')} items={more} />
            </div>
            <Switch
              label={w('자동 반영', 'Apply changes automatically', '自動で反映')}
              description={w(
                '소스가 바뀌면(에이전트가 고치면) 웹 화면을 다시 만들고 서버를 다시 시작합니다.',
                'When the source changes (an agent changed it), the web pages are rebuilt and the server restarts.',
                'ソースが変わると（エージェントが直すと）、Web 画面を再ビルドしてサーバーを再起動します。',
              )}
              value={state.autoReflect}
              isDisabled={working}
              onChange={(on) => void apply('sourceAutoReflect', () => api.sourceSetAutoReflect(on))}
            />
          </>
        ) : null}
      </div>
      {branchDraft !== null ? (
        <Dialog isOpen width={460} aria-label={w('작업 브랜치 바꾸기', 'Change the work branch', '作業ブランチを変更')} onOpenChange={(open) => !open && setBranchDraft(null)}>
          <Layout
            header={<DialogHeader title={w('작업 브랜치 바꾸기', 'Change the work branch', '作業ブランチを変更')} onOpenChange={(open) => !open && setBranchDraft(null)} />}
            content={
              <LayoutContent>
                <div className="stack">
                  <TextInput label={w('작업 브랜치', 'Work branch', '作業ブランチ')} value={branchDraft} onChange={setBranchDraft} width="100%" hasAutoFocus />
                  <Text type="supporting">
                    {w(
                      '소스 폴더를 이 브랜치로 바꾸고(git switch), 달라진 부분을 다시 만듭니다. 없는 이름이면 지금 상태에서 새 브랜치를 만들고, 있는 브랜치로는 아직 저장 전인 파일이 없을 때만 바꿉니다. main·develop 은 쓸 수 없고, 바꾸면 지난 업데이트는 되돌릴 수 없습니다.',
                      'The source folder switches to this branch (git switch) and what differs is rebuilt. A new name makes a new branch from where the folder is; a branch that exists is switched to only with nothing unsaved. main and develop cannot be used, and the last update can no longer be undone afterwards.',
                      'ソースフォルダーをこのブランチに切り替え（git switch）、変わった部分を再ビルドします。ない名前なら今の状態から新しいブランチを作り、既存のブランチには保存前のファイルがないときだけ切り替えます。main・develop は使えず、切り替えると前回の更新は取り消せなくなります。',
                    )}
                  </Text>
                </div>
              </LayoutContent>
            }
            footer={
              <LayoutFooter hasDivider>
                <div className="actions">
                  <Button label={w('취소', 'Cancel', 'キャンセル')} variant="ghost" onClick={() => setBranchDraft(null)} />
                  <Button
                    label={w('바꾸기', 'Change', '変更')}
                    icon={<Icon icon={GitBranch} />}
                    variant="primary"
                    isDisabled={!branchDraft.trim() || branchDraft.trim() === state?.workBranch}
                    onClick={() => {
                      const name = branchDraft.trim()
                      setBranchDraft(null)
                      void apply('sourceWorkBranch', () => api.sourceSetWorkBranch(name))
                    }}
                  />
                </div>
              </LayoutFooter>
            }
          />
        </Dialog>
      ) : null}
      <AlertDialog
        isOpen={confirm !== null}
        onOpenChange={(open) => !open && setConfirm(null)}
        title={
          confirm === 'remove'
            ? state?.mode === 'linked'
              ? w('소스 폴더 연결을 해제하시겠습니까?', 'Unlink the source folder?', 'ソースフォルダーの接続を解除しますか？')
              : w('소스 설치를 삭제하시겠습니까?', 'Remove the source install?', 'ソースインストールを削除しますか？')
            : confirm === 'commitUpdate'
              ? w('고치던 내용을 저장하고 업데이트하시겠습니까?', 'Save your changes, then update?', '編集中の内容を保存してから更新しますか？')
              : w('업데이트를 되돌리시겠습니까?', 'Undo the update?', '更新を取り消しますか？')
        }
        description={
          confirm === 'remove'
            ? w(
                `앱이 소스 설치를 잊고 패키지로 돌아갑니다. 폴더(${state?.dir ?? ''})와 그 안에 저장된 변경은 지우지 않습니다. 앱이 받은 Node·yarn 은 지웁니다.`,
                `The app forgets the source install and goes back to the package. The folder (${state?.dir ?? ''}) and the changes saved in it stay. The Node and yarn the app got are deleted.`,
                `アプリはソースインストールを忘れ、パッケージに戻ります。フォルダー（${state?.dir ?? ''}）とその中に保存した変更は削除しません。アプリが取得した Node と yarn は削除します。`,
              )
            : confirm === 'commitUpdate'
              ? w(
                  `아직 저장 전인 파일 ${s.uncommitted ?? 0}개를 먼저 저장한 뒤 공식 소스의 새 변경을 합칩니다.`,
                  `The ${s.uncommitted ?? 0} file(s) not saved yet are saved first, then the official source’s new changes are brought in.`,
                  `まだ保存していないファイル ${s.uncommitted ?? 0} 件を先に保存してから、公式のソースの新しい変更を取り込みます。`,
                )
              : w(
                  '소스를 업데이트 전 상태로 돌리고, 업데이트 전에 만든 백업으로 데이터를 복원한 뒤 다시 만듭니다.',
                  'The source goes back to how it was before the update, the data is restored from the backup made then, and it rebuilds.',
                  'ソースを更新前の状態に戻し、更新前に作ったバックアップでデータを復元してから再ビルドします。',
                )
        }
        actionLabel={w('계속', 'Continue', '続ける')}
        cancelLabel={w('취소', 'Cancel', 'キャンセル')}
        onAction={() => {
          const chosen = confirm
          setConfirm(null)
          if (chosen === 'remove') void apply('sourceRemove', api.sourceRemove)
          else if (chosen === 'commitUpdate') void apply('sourceUpdate', () => api.sourceUpdate(true))
          else if (chosen === 'revert') void apply('sourceUpdateRevert', api.sourceUpdateRevert)
        }}
      />
      </>
    </>
  )
}

/** The backups a source install made of the data, for the 데이터 관리 card: each can be put back. */
export function SourceBackups({ api, v, busy, apply }: { api: AppApi; v: StandaloneView; busy: boolean; apply: (key: string, fn: () => Promise<StandaloneView>) => Promise<void> }) {
  const w = useWords()
  const [restore, setRestore] = useState<string | null>(null)
  const backups = v.source?.backups ?? []
  if (!backups.length) return null
  const working = busy || !!v.source?.job?.running
  return (
    <>
      <Fold defaultIsOpen={false} trigger={w(`데이터 백업 ${backups.length}개`, `${backups.length} data backup(s)`, `データのバックアップ ${backups.length} 件`)}>
        <div className="stack">
          <Text type="supporting">
            {w(
              '소스로 전환할 때, 소스를 업데이트할 때, 에이전트가 작업을 시작할 때 데이터를 백업합니다. 최근 몇 개만 남깁니다.',
              'Your data is backed up when switching to the source, on each source update and before each agent job. Only the last few are kept.',
              'ソースへの切り替え時、ソースの更新時、エージェントの作業開始時にデータをバックアップします。直近のいくつかだけを残します。',
            )}
          </Text>
          {backups.map((b) => (
            <div key={b.id} className="icon-line">
              <Icon icon={DatabaseBackup} />
              <Text>
                {new Date(b.createdAt).toLocaleString()} · {reasonLabel(b.reason, w)} · {mb(b.bytes)}
              </Text>
              <Button label={w('복원', 'Restore', '復元')} icon={<Icon icon={RotateCcw} />} size="sm" variant="ghost" isDisabled={working} onClick={() => setRestore(b.id)} />
            </div>
          ))}
        </div>
      </Fold>
      <AlertDialog
        isOpen={restore !== null}
        onOpenChange={(open) => !open && setRestore(null)}
        title={w('이 백업으로 복원하시겠습니까?', 'Restore this backup?', 'このバックアップから復元しますか？')}
        description={w(
          '서버를 멈추고 데이터 폴더를 이 백업으로 바꿉니다. 지금 데이터는 따로 백업해 둡니다.',
          'The server stops and the data folder is replaced by this backup. The data there now is backed up first.',
          'サーバーを停止し、データフォルダーをこのバックアップに置き換えます。現在のデータは別にバックアップします。',
        )}
        actionLabel={w('계속', 'Continue', '続ける')}
        cancelLabel={w('취소', 'Cancel', 'キャンセル')}
        onAction={() => {
          const id = restore
          setRestore(null)
          if (id) void apply('sourceRestore', () => api.sourceRestore(id))
        }}
      />
    </>
  )
}

/** A long job (install, update, rebuild): its steps, its log, and what to do when it stops. */
/** `plain`: inside a card already, so no card of its own. `buttons: false`: the caller (a dialog's
 * footer) has them. */
function JobPanel({ api, job, onDone, plain, buttons = true }: { api: AppApi; job: SourceJob; onDone: () => Promise<void>; plain?: boolean; buttons?: boolean }) {
  const w = useWords()
  const action = useAction()
  const total = job.steps.length
  const percent = total ? Math.floor((job.done.filter((s) => job.steps.includes(s)).length / total) * 100) : null
  // The step being worked on, else the first not done; past the end once all are. A failed step
  // is passed over, since the stepper draws its error mark only on a step behind the current one.
  const pending = job.steps.findIndex((s) => !job.done.includes(s))
  const at = job.step ? job.steps.indexOf(job.step) : pending < 0 ? total : pending
  const failed = job.error && !job.running && at < total ? at : -1
  const active = failed >= 0 ? failed + 1 : at
  const title = {
    install: w('받기와 만들기', 'Getting and building', '取得とビルド'),
    update: w('소스 업데이트', 'Updating the source', 'ソースの更新'),
    rebuild: w('다시 만들기', 'Rebuilding', '再ビルド'),
    revert: w('업데이트 되돌리기', 'Undoing the update', '更新の取り消し'),
    git: w('git 설치', 'Installing git', 'git のインストール'),
    restore: w('백업 복원', 'Restoring a backup', 'バックアップの復元'),
    remove: w('소스 설치 삭제', 'Removing the source install', 'ソースインストールの削除'),
  }[job.kind] ?? job.kind
  const run = (fn: () => Promise<unknown>) =>
    action.run(async () => {
      await fn()
      await onDone()
    })
  const panel = (
    <div className="stack standalone-work" role="status">
      {total ? (
        <Text weight="bold">{job.running && percent !== null ? `${title} · ${percent}%` : title}</Text>
      ) : (
        <ProgressBar label={title} value={job.running ? undefined : 100} isIndeterminate={job.running} />
      )}
      {job.progress && job.progress[1] > 0 ? <Text type="supporting">{`${mb(job.progress[0])} / ${mb(job.progress[1])}`}</Text> : null}
      {total ? (
        <Stepper
          activeStep={active}
          label={title}
          density="compact"
          indicatorPosition="on-track"
          horizontalOptions={{ minimumStepWidth: 96, collapsedVariant: 'withLabel' }}
        >
          {job.steps.map((step, i) => (
            <Step key={step} step={i} label={stepLabel(step, w)} status={i === failed ? 'error' : undefined} />
          ))}
        </Stepper>
      ) : null}
      {job.log.length ? (
        <Fold defaultIsOpen={!!job.error} trigger={w('작업 기록', 'Log', '作業ログ')}>
          <pre className="exact-text source-log">{job.log.slice(-200).join('\n')}</pre>
        </Fold>
      ) : null}
      {job.error ? <ErrorNotice error={{ code: job.error.code, message: job.error.detail }} /> : null}
      <ErrorNotice error={action.error} />
      {job.conflict ? (
        <Banner
          status="warning"
          title={w('업데이트가 충돌해서 되돌렸습니다', 'The update conflicted, so it was taken back', '更新が競合したため取り消しました')}
          description={w(
            '공식 소스의 변경과 이 폴더의 변경이 같은 곳을 고쳤습니다. 이 폴더는 업데이트 전 그대로입니다. 에이전트에게 겹친 곳을 정리하게 할 수 있습니다.',
            'The official changes and this folder’s changes touch the same lines. This folder is as it was before the update. An agent can sort out where they overlap.',
            '公式の変更とこのフォルダーの変更が同じ箇所を直しています。このフォルダーは更新前のままです。重なった箇所をエージェントに整理させることができます。',
          )}
        />
      ) : null}
      {buttons ? (
      <div className="actions">
        {job.running ? (
          <Button label={w('중지', 'Stop', '中止')} icon={<Icon icon={X} />} isLoading={action.busy} onClick={() => void run(api.sourceCancel)} />
        ) : (
          <>
            {job.conflict ? (
              <Button label={w('에이전트에게 충돌 해결 맡기기', 'Have an agent resolve it', 'エージェントに競合の解決を任せる')} icon={<Icon icon={Bot} />} variant="primary" isLoading={action.busy} onClick={() => void run(api.sourceConflictToAgent)} />
            ) : null}
            {job.error && !job.conflict && ['install', 'rebuild'].includes(job.kind) ? (
              <Button label={w('다시 시도', 'Try again', '再試行')} icon={<Icon icon={RotateCcw} />} isLoading={action.busy} onClick={() => void run(api.sourceResume)} />
            ) : null}
            <Button label={w('닫기', 'Close', '閉じる')} icon={<Icon icon={X} />} onClick={() => void run(api.sourceDismiss)} />
          </>
        )}
      </div>
      ) : null}
    </div>
  )
  return plain ? panel : <Card>{panel}</Card>
}

type WizardStep = 'check' | 'github' | 'place' | 'build'

/** A fold on a surface of its own, so its bar reads as one on a white card or dialog. */
function Fold({ trigger, defaultIsOpen = false, children }: { trigger: ReactNode; defaultIsOpen?: boolean; children?: ReactNode }) {
  return (
    <Card variant="muted" padding={3}>
      <Collapsible defaultIsOpen={defaultIsOpen} trigger={trigger}>
        {children}
      </Collapsible>
    </Card>
  )
}

/** 준비물 확인 → GitHub 계정 → 위치 → 받기와 만들기 → 실행 전환. */
function Wizard({
  api,
  v,
  onClose,
  refresh,
  apply,
}: {
  api: AppApi
  v: StandaloneView
  onClose: () => void
  refresh: () => Promise<void>
  apply: (key: string, fn: () => Promise<StandaloneView>) => Promise<void>
}) {
  const w = useWords()
  const action = useAction()
  const [step, setStep] = useState<WizardStep>('check')
  const [req, setReq] = useState<SourceRequirements | null>(null)
  const [github, setGithub] = useState<'yes' | 'no' | ''>('')
  const [mode, setMode] = useState<'cloned' | 'linked'>('cloned')
  const [dir, setDir] = useState(v.source.defaultDir)
  const [inspection, setInspection] = useState<SourceInspection | null>(null)
  const [checking, setChecking] = useState(false)
  const [recheck, setRecheck] = useState(0)
  // 고급: a work branch of the user's own; empty lets the app pick (my/work, or the folder's own).
  const [workBranch, setWorkBranch] = useState('')
  const check = () => action.run(async () => setReq(await api.sourceCheck()))
  useEffect(() => {
    void check()
    // Asked once on opening; the button asks again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // The folder is looked at on its own whenever it or the mode changes, so the next button never
  // waits on a check the user has to know to ask for.
  useEffect(() => {
    setInspection(null)
    if (step !== 'place' || !dir.trim()) return
    let live = true
    const timer = setTimeout(() => {
      setChecking(true)
      api
        .sourceInspect(mode, dir)
        .then(
          (found) => live && setInspection(found),
          (e: unknown) => live && setInspection(unusable(dir, e instanceof Error ? e.message : String(e))),
        )
        .finally(() => live && setChecking(false))
    }, 400)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [api, step, mode, dir, recheck])
  const job = v.source.job
  const state = v.source.state
  const title = w('기능 수정 가능하게 설치', 'Install so features can be changed', '機能を直せるようにインストール')
  const close = () => {
    if (!action.busy) onClose()
  }
  const stepNames: Record<WizardStep, string> = {
    check: w('준비물 확인', 'What it needs', '必要なものの確認'),
    github: w('GitHub 계정', 'GitHub account', 'GitHub アカウント'),
    place: w('위치', 'Location', '場所'),
    build: w('받기와 만들기', 'Get and build', '取得とビルド'),
  }
  const order: WizardStep[] = ['check', 'github', 'place', 'build']
  // The wizard's own steps, then 완료 once the build is through.
  const finished = step === 'build' && !!state?.installed && !job?.running
  const at = finished ? order.length : order.indexOf(step)
  const enoughSpace = req?.freeBytes == null || req.freeBytes >= NEEDED_BYTES
  const back = (to: WizardStep) => <Button label={w('이전', 'Back', '戻る')} icon={<Icon icon={ArrowLeft} />} variant="ghost" isDisabled={action.busy} onClick={() => setStep(to)} />
  const next = (to: WizardStep, isDisabled: boolean) => (
    <Button label={w('다음', 'Next', '次へ')} icon={<Icon icon={ArrowRight} />} variant="primary" isDisabled={isDisabled} onClick={() => setStep(to)} />
  )
  const footer =
    step === 'check' ? (
      <div className="actions">
        {req && !req.git && req.gitInstall !== 'manual' ? (
          <Button label={w('git 설치', 'Install git', 'git をインストール')} icon={<Icon icon={Download} />} isLoading={action.busy} onClick={() => void action.run(async () => { await api.sourceInstallGit(); await refresh() })} />
        ) : null}
        <Button label={w('다시 확인', 'Check again', 'もう一度確認')} icon={<Icon icon={RefreshCw} />} variant="ghost" isLoading={action.busy} onClick={() => void check()} />
        {next('github', !req?.git || !enoughSpace || action.busy)}
      </div>
    ) : step === 'github' ? (
      <div className="actions">
        {github === 'no' ? (
          <Button label={w('GitHub 가입 페이지 열기', 'Open GitHub sign-up', 'GitHub の登録ページを開く')} icon={<Icon icon={ExternalLink} />} variant="ghost" onClick={() => void action.run(() => api.openLink(SIGNUP_URL))} />
        ) : null}
        {back('check')}
        {next('place', !github)}
      </div>
    ) : step === 'place' ? (
      <div className="actions">
        {back('github')}
        <Button
          label={mode === 'cloned' ? w('받고 만들기', 'Get and build', '取得してビルド') : w('만들기', 'Build', 'ビルド')}
          icon={<Icon icon={Hammer} />}
          variant="primary"
          isDisabled={!inspection?.ok || checking || action.busy}
          isLoading={action.busy}
          onClick={() =>
            void action.run(async () => {
              await api.sourceBegin({ mode, dir: inspection?.dir ?? dir, github: github === '' ? null : github === 'yes', workBranch: workBranch.trim() || null })
              await refresh()
              setStep('build')
            })
          }
        />
      </div>
    ) : job?.running ? (
      <div className="actions">
        <Button label={w('중지', 'Stop', '中止')} icon={<Icon icon={X} />} isLoading={action.busy} onClick={() => void action.run(async () => { await api.sourceCancel(); await refresh() })} />
        <Button label={w('닫기', 'Close', '閉じる')} onClick={onClose} />
      </div>
    ) : state?.installed ? (
      <div className="actions">
        <Button
          label={w('소스로 실행 전환', 'Switch to the source', 'ソースでの実行に切り替え')}
          icon={<Icon icon={Play} />}
          variant="primary"
          isLoading={action.busy}
          onClick={() =>
            void action.run(async () => {
              await api.sourceDismiss()
              await apply('sourceUse', () => api.sourceUse(true))
              onClose()
            })
          }
        />
        <Button label={w('닫기', 'Close', '閉じる')} onClick={() => void action.run(async () => { await api.sourceDismiss(); await refresh(); onClose() })} />
      </div>
    ) : (
      <div className="actions">
        {job?.error ? (
          <Button label={w('다시 시도', 'Try again', '再試行')} icon={<Icon icon={RotateCcw} />} variant="primary" isLoading={action.busy} onClick={() => void action.run(async () => { await api.sourceResume(); await refresh() })} />
        ) : null}
        <Button label={w('닫기', 'Close', '閉じる')} onClick={onClose} />
      </div>
    )
  return (
    <Dialog isOpen width={620} maxHeight="calc(100dvh - 48px)" aria-label={title} onOpenChange={(open) => !open && close()}>
      <Layout
        header={
          <div className="wizard-head">
            <DialogHeader title={title} onOpenChange={(open) => !open && close()} />
            <Stepper activeStep={at} label={title} density="compact" indicatorPosition="on-track" horizontalOptions={{ minimumStepWidth: 88, collapsedVariant: 'withLabel' }}>
              {order.map((s, i) => (
                <Step key={s} step={i} label={stepNames[s]} />
              ))}
              <Step step={order.length} label={w('완료', 'Done', '完了')} />
            </Stepper>
          </div>
        }
        content={
          <LayoutContent>
            <div className="stack">
              <ErrorNotice error={action.error} />
              {step === 'check' ? (
                <>
                  <Text>
                    {req?.git
                      ? w(`git ${req.gitVersion ?? ''} 이 있습니다.`, `git ${req.gitVersion ?? ''} is here.`, `git ${req.gitVersion ?? ''} があります。`)
                      : req
                        ? w('git 이 없습니다. 소스를 받으려면 git 이 필요합니다.', 'There is no git. Getting the source needs git.', 'git がありません。ソースの取得には git が必要です。')
                        : w('확인하는 중입니다…', 'Checking…', '確認しています…')}
                  </Text>
                  {req && !req.git ? (
                    <Text type="supporting">
                      {req.gitInstall === 'xcode'
                        ? w('macOS 의 명령줄 도구(Command Line Tools)를 설치하면 git 이 함께 설치됩니다. 설치 창이 뜨면 끝까지 진행한 뒤 다시 확인하세요.', 'Installing macOS’s Command Line Tools brings git. Finish the installer that opens, then check again.', 'macOS のコマンドラインツールをインストールすると git も入ります。開いたインストーラーを最後まで進めてから、もう一度確認してください。')
                        : req.gitInstall === 'mingit'
                          ? w('앱이 MinGit(공식 Git for Windows 의 휴대용 판)을 받아 이 앱 전용으로 설치합니다.', 'The app downloads MinGit (the portable Git for Windows) for its own use.', 'アプリが MinGit（Git for Windows のポータブル版）をこのアプリ専用にダウンロードします。')
                          : w('배포판의 패키지 관리자로 git 을 설치한 뒤 다시 확인하세요.', 'Install git with your distribution’s package manager, then check again.', 'ディストリビューションのパッケージマネージャーで git をインストールしてから、もう一度確認してください。')}
                    </Text>
                  ) : null}
                  {req?.freeBytes != null ? (
                    <Text type={enoughSpace ? 'supporting' : undefined}>
                      {w(`남은 공간 ${gb(req.freeBytes)} (필요한 공간 약 ${gb(NEEDED_BYTES)})`, `${gb(req.freeBytes)} free (about ${gb(NEEDED_BYTES)} needed)`, `空き容量 ${gb(req.freeBytes)}（必要な容量 約 ${gb(NEEDED_BYTES)}）`)}
                    </Text>
                  ) : null}
                  <Text type="supporting">
                    {w(
                      'Node 와 yarn 은 앱이 공식 배포처에서 받아 이 앱 전용 폴더에 둡니다. 이 컴퓨터에 따로 설치할 필요가 없습니다.',
                      'The app gets Node and yarn from their official sources and keeps them in its own folder. Nothing else needs installing.',
                      'Node と yarn はアプリが公式の配布元から取得し、このアプリ専用のフォルダーに置きます。別途インストールする必要はありません。',
                    )}
                  </Text>
                  {job?.kind === 'git' ? <JobPanel api={api} job={job} onDone={refresh} /> : null}
                </>
              ) : null}
              {step === 'github' ? (
                <>
                  <Text>
                    {w(
                      'GitHub 계정이 있나요? 설치에는 필요 없습니다. 나중에 고친 기능을 다른 사람과 나누거나 공식 소스에 제안할 때 씁니다.',
                      'Do you have a GitHub account? The install does not need one. It is for sharing what you changed, or proposing it to the official source, later.',
                      'GitHub アカウントはありますか？インストールには不要です。後で直した機能を共有したり、公式のソースに提案したりするときに使います。',
                    )}
                  </Text>
                  <RadioList label={w('GitHub 계정', 'GitHub account', 'GitHub アカウント')} isLabelHidden value={github} onChange={(value) => setGithub(value as 'yes' | 'no')}>
                    <RadioListItem value="yes" label={w('있습니다', 'Yes', 'あります')} />
                    <RadioListItem value="no" label={w('없습니다', 'No', 'ありません')} description={w('지금 가입하지 않아도 됩니다.', 'No need to sign up now.', '今は登録しなくてもかまいません。')} />
                  </RadioList>
                </>
              ) : null}
              {step === 'place' ? (
                <>
                  <SegmentedControl
                    label={w('소스 위치', 'Where the source is', 'ソースの場所')}
                    value={mode}
                    onChange={(value) => {
                      const m = value as 'cloned' | 'linked'
                      setMode(m)
                      setDir(m === 'cloned' ? v.source.defaultDir : '')
                    }}
                  >
                    <SegmentedControlItem value="cloned" label={w('새로 받기', 'Get it new', '新しく取得')} icon={<Icon icon={Download} />} />
                    <SegmentedControlItem value="linked" label={w('이미 받아 둔 소스 쓰기', 'Use source I already have', '取得済みのソースを使う')} icon={<Icon icon={FolderOpen} />} />
                  </SegmentedControl>
                  <Text type="supporting">
                    {mode === 'cloned'
                      ? w(
                          '이 폴더에 앱의 소스를 새로 받습니다. 빈 폴더이거나 아직 없는 폴더여야 합니다.',
                          'The app’s source is downloaded into this folder. It must be empty or not exist yet.',
                          'このフォルダーにアプリのソースを新しく取得します。空のフォルダーか、まだ存在しないフォルダーである必要があります。',
                        )
                      : w(
                          '이미 받아 둔 이 앱의 소스 폴더를 씁니다. 폴더에 있던 내용과 설정은 그대로 두고, 만드는 데 모자란 것만 채웁니다.',
                          'Uses a folder of this app’s source you already have. What is in it and how it is set up stay as they are; only what the build lacks is added.',
                          '取得済みのこのアプリのソースフォルダーを使います。フォルダーの内容と設定はそのままにし、ビルドに足りないものだけを補います。',
                        )}
                  </Text>
                  <TextInput label={w('폴더', 'Folder', 'フォルダー')} value={dir} onChange={setDir} width="100%" />
                  <div className="actions">
                    <Button
                      label={w('폴더 선택', 'Choose folder', 'フォルダーを選択')}
                      icon={<Icon icon={FolderOpen} />}
                      isDisabled={action.busy}
                      onClick={() =>
                        void action.run(async () => {
                          const picked = await api.sourcePickFolder()
                          if (picked) setDir(picked)
                        })
                      }
                    />
                    <Button label={w('다시 검사', 'Check again', 'もう一度確認')} icon={<Icon icon={Search} />} variant="ghost" isDisabled={!dir.trim() || checking} onClick={() => setRecheck((n) => n + 1)} />
                  </div>
                  {checking ? (
                    <Text type="supporting">{w('폴더를 살펴보는 중입니다…', 'Looking at the folder…', 'フォルダーを確認しています…')}</Text>
                  ) : inspection ? (
                    <InspectionView inspection={inspection} mode={mode} />
                  ) : !dir.trim() ? (
                    <Text type="supporting">{w('폴더를 고르거나 경로를 적어 주세요.', 'Choose a folder or type its path.', 'フォルダーを選ぶか、パスを入力してください。')}</Text>
                  ) : null}
                  <Fold defaultIsOpen={!!workBranch} trigger={w('고급', 'Advanced', '詳細設定')}>
                    <TextInput
                      label={w('작업 브랜치', 'Work branch', '作業ブランチ')}
                      description={w(
                        '고친 내용이 저장될 git 브랜치입니다. 비워 두면 앱이 정합니다. 없는 이름이면 새로 만들고, main·develop 은 쓸 수 없습니다.',
                        'The git branch your changes are saved on. Leave it empty and the app picks one. A new name is made as a new branch; main and develop cannot be used.',
                        '直した内容を保存する git ブランチです。空欄ならアプリが決めます。ない名前なら新しく作り、main・develop は使えません。',
                      )}
                      value={workBranch}
                      onChange={setWorkBranch}
                      placeholder={(mode === 'linked' ? inspection?.workBranch : null) ?? 'my/work'}
                      isOptional
                      width="100%"
                    />
                  </Fold>
                </>
              ) : null}
              {step === 'build' ? (
                <>
                  {job ? <JobPanel api={api} job={job} onDone={refresh} plain buttons={false} /> : null}
                  {state?.installed && !job?.running ? (
                    <Banner
                      status="success"
                      title={w('다 만들었습니다', 'The build is done', 'ビルドが完了しました')}
                      description={w(
                        '소스로 실행하면 지금 데이터를 먼저 백업하고, 서버를 이 소스에서 다시 시작합니다. 언제든 패키지로 돌아갈 수 있습니다.',
                        'Running from the source backs your data up first and restarts the server from it. You can go back to the package at any time.',
                        'ソースで実行すると、先にデータをバックアップしてから、サーバーをこのソースで再起動します。いつでもパッケージに戻せます。',
                      )}
                    />
                  ) : (
                    job?.running ? (
                      <Text type="supporting">
                        {w('창을 닫아도 설치는 계속됩니다. 단독버전 화면에서 진행 상황을 볼 수 있습니다.', 'The install goes on if you close this. The Standalone page shows how it is going.', 'このウィンドウを閉じてもインストールは続きます。スタンドアロン版の画面で進捗を確認できます。')}
                      </Text>
                    ) : null
                  )}
                </>
              ) : null}
            </div>
          </LayoutContent>
        }
        footer={<LayoutFooter hasDivider>{footer}</LayoutFooter>}
      />
    </Dialog>
  )
}

/** A folder the inspection could not even ask about, shown the way one it refused is. */
function unusable(dir: string, problem: string): SourceInspection {
  return { dir, ok: false, problem, branch: null, protectedBranch: false, workBranch: null, newWorkBranch: false, uncommitted: 0, officialRemote: null, addRemote: null, missing: [] }
}

function InspectionView({ inspection, mode }: { inspection: SourceInspection; mode: 'cloned' | 'linked' }) {
  const w = useWords()
  if (!inspection.ok) {
    return <Banner status="error" title={w('이 폴더는 쓸 수 없습니다', 'This folder cannot be used', 'このフォルダーは使えません')} description={inspection.problem ?? ''} />
  }
  if (mode === 'cloned') {
    return (
      <div className="icon-line">
        <Icon icon={Check} />
        <Text type="supporting">{w(`${inspection.dir} 에 받습니다.`, `It goes into ${inspection.dir}.`, `${inspection.dir} に取得します。`)}</Text>
      </div>
    )
  }
  const steps = inspection.missing.length
  return (
    <div className="stack">
      <div className="icon-line">
        <Icon icon={Check} />
        <Text type="supporting">
          {steps
            ? w(`이 앱의 소스 폴더입니다. 만들 것이 ${steps}단계 남았습니다.`, `This is this app’s source. ${steps} build step(s) to go.`, `このアプリのソースフォルダーです。ビルドする手順が ${steps} 件あります。`)
            : w('이 앱의 소스 폴더입니다. 더 만들 것이 없습니다.', 'This is this app’s source. Nothing left to build.', 'このアプリのソースフォルダーです。ビルドするものはありません。')}
        </Text>
      </div>
      <Text type="supporting">
        {inspection.newWorkBranch
          ? w(
              '앞으로 고친 내용은 원래 소스와 따로 저장됩니다. 받아 둔 폴더의 내용은 그대로 둡니다.',
              'What you change from now on is kept apart from the original source. What is in the folder now stays as it is.',
              'これから直した内容は元のソースとは別に保存されます。フォルダーの今の内容はそのままにします。',
            )
          : w(
              '이 폴더에서 하던 작업에 이어서, 고친 내용을 따로 저장합니다. 받아 둔 폴더의 내용은 그대로 둡니다.',
              'Changes carry on from the work already going on in this folder, kept apart from the original. What is in the folder now stays as it is.',
              'このフォルダーで進めていた作業に続けて、直した内容を別に保存します。フォルダーの今の内容はそのままにします。',
            )}
        {inspection.uncommitted
          ? w(` 고치던 파일 ${inspection.uncommitted}개도 그대로 둡니다.`, ` The ${inspection.uncommitted} file(s) being changed stay as they are too.`, ` 編集中のファイル ${inspection.uncommitted} 件もそのままです。`)
          : ''}
      </Text>
      <Fold defaultIsOpen={false} trigger={w('자세히', 'Details', '詳細')}>
        <div className="stack">
          <div className="icon-line">
            <Icon icon={GitBranch} />
            <Text type="supporting">
              {inspection.newWorkBranch
                ? w(
                    `지금 ${inspection.branch ?? 'detached HEAD'} → 작업 브랜치 ${inspection.workBranch ?? ''} 로 바꿉니다 (git switch). 에이전트는 main·develop 에 커밋하지 않습니다.`,
                    `Now on ${inspection.branch ?? 'a detached HEAD'} → work goes on the ${inspection.workBranch ?? ''} branch (git switch). Agents never commit to main or develop.`,
                    `現在 ${inspection.branch ?? 'detached HEAD'} → 作業ブランチ ${inspection.workBranch ?? ''} に切り替えます (git switch)。エージェントは main・develop にコミットしません。`,
                  )
                : w(`작업 브랜치: ${inspection.workBranch ?? ''} (지금 브랜치 그대로)`, `Work branch: ${inspection.workBranch ?? ''} (the current one)`, `作業ブランチ: ${inspection.workBranch ?? ''}（現在のまま）`)}
            </Text>
          </div>
          {inspection.officialRemote || inspection.addRemote ? (
            <Text type="supporting">
              {inspection.officialRemote
                ? w(`공식 저장소 원격: ${inspection.officialRemote}`, `Official repository remote: ${inspection.officialRemote}`, `公式リポジトリのリモート: ${inspection.officialRemote}`)
                : w(`공식 저장소를 "${inspection.addRemote}" 원격으로 추가합니다. 있던 원격은 바꾸지 않습니다.`, `The official repository is added as the "${inspection.addRemote}" remote. Existing remotes stay as they are.`, `公式リポジトリを「${inspection.addRemote}」リモートとして追加します。既存のリモートは変更しません。`)}
            </Text>
          ) : null}
        </div>
      </Fold>
    </div>
  )
}
