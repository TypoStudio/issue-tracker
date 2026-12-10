import { useState } from 'react'
import { useLang } from '@ari/agent-ui'
import { AlertDialog } from '@astryxdesign/core/AlertDialog'
import { Badge } from '@astryxdesign/core/Badge'
import { Button } from '@astryxdesign/core/Button'
import { Card } from '@astryxdesign/core/Card'
import { Collapsible } from '@astryxdesign/core/Collapsible'
import { Heading } from '@astryxdesign/core/Heading'
import { Icon } from '@astryxdesign/core/Icon'
import { NumberInput } from '@astryxdesign/core/NumberInput'
import { ProgressBar } from '@astryxdesign/core/ProgressBar'
import { RadioList, RadioListItem } from '@astryxdesign/core/RadioList'
import { Spinner } from '@astryxdesign/core/Spinner'
import { Text } from '@astryxdesign/core/Text'
import { TextInput } from '@astryxdesign/core/TextInput'
import { Code, Download, ExternalLink, FileUp, FolderOpen, Gauge, HardDrive, Hourglass, History, Play, RefreshCw, RotateCcw, Server, Square, Trash2, X } from 'lucide-react'
import type { AppApi, StandaloneView } from '../platform/api'
import type { StandaloneResourceLevel, StandaloneResources } from '../platform/dto'
import { ErrorNotice, Loading, PageHead, SectionTitle, useAction, useResource, useWords } from '../ui'
export function Standalone({ api }: { api: AppApi }) {
  const w = useWords()
  const lang = useLang()
  const resource = useResource(api.standaloneStatus, 1000)
  const action = useAction()
  const cancelAction = useAction()
  const [remove, setRemove] = useState<'data' | 'package' | null>(null)
  const [path, setPath] = useState('')
  // The button whose request is still out, to spin while the app answers.
  const [pressed, setPressed] = useState<string | null>(null)
  const v = resource.value
  const apply = (key: string, fn: () => Promise<StandaloneView>) =>
    action.run(async () => {
      setPressed(key)
      resource.setValue(await fn())
      await resource.refresh()
    })
  const busy =
    action.busy || !!v?.installing || !!v?.deleting || v?.status.state === 'starting' || v?.status.state === 'stopping'
  const running = v?.status.state === 'running'
  // A debug build may run the server from a source folder, with or without a package installed.
  const startable = !!v?.installed || !!v?.devSource
  const spins = (key: string) => action.busy && pressed === key
  const work = v ? workOf(v, w, lang) : null
  const phase = v?.deleting
    ? w('삭제 중입니다', 'Deleting')
    : v?.installing
      ? w('설치 중입니다', 'Installing')
      : !startable
        ? w('설치되지 않았습니다', 'Not installed')
        : running
          ? w('실행 중입니다', 'Running')
          : v?.status.state === 'starting'
            ? w('시작 중입니다', 'Starting')
            : v?.status.state === 'stopping'
              ? w('정지 중입니다', 'Stopping')
              : v?.status.state === 'failed' || v?.status.state === 'crashed'
                ? w('서버가 멈췄습니다', 'Server stopped unexpectedly')
                : w('정지되어 있습니다', 'Stopped')
  const failure =
    v?.status.state === 'failed' || v?.status.state === 'crashed'
      ? v.status.message
      : v?.lastFailure
        ? { code: v.lastFailure.code, message: v.lastFailure.detail }
        : null
  // A package that cannot start for want of something on this computer names where to get it with an
  // https address in its message (the run contract's `error` event), offered here as a button.
  const failureText = typeof failure === 'string' ? failure : failure?.message
  const link = failureText?.match(/https:\/\/[^\s"'<>]+/)?.[0].replace(/[.,;:!?)\]]+$/, '')
  return (
    <main className="page standalone-page">
      <PageHead
        title={__BRAND__.standaloneLabel[lang]}
        description={w('이 컴퓨터에서 실행하는 번들 서버입니다.', 'The bundled server runs on this computer.')}
      />
      <ErrorNotice
        error={action.error || cancelAction.error || resource.error || failure}
        retry={() => void resource.refresh()}
      />
      {link ? (
        <div className="actions">
          <Button
            label={w('안내 링크 열기', 'Open the link')}
            icon={<Icon icon={ExternalLink} />}
            onClick={() => void action.run(() => api.openLink(link))}
          />
        </div>
      ) : null}
      {resource.loading ? (
        <Loading />
      ) : v ? (
        <>
          <Card>
            <div className="stack">
              <Badge variant={running ? 'success' : 'neutral'} label={phase} />
              {v.devSource ? <Badge variant="warning" label={w('소스 폴더에서 실행 (개발용)', 'Running from source (development)')} /> : null}
              <SectionTitle icon={Server}>{w('단독버전 서버', 'Standalone server')}</SectionTitle>
              {v.status.state === 'running' ? (
                <Text>{v.status.origin}</Text>
              ) : !startable && !work ? (
                <Text>
                  {w(
                    '설치 후 바로 시작할 수 있습니다. 별도의 계정이나 데이터베이스는 필요하지 않습니다.',
                    'Install it, then start. No separate account or database is needed.',
                  )}
                </Text>
              ) : null}
              <Text type="supporting">
                {w('설치 버전', 'Installed version')}: {v.installed ? v.version : '—'}
              </Text>
              {v.devSource ? (
                <Text type="supporting">
                  {w('소스 폴더', 'Source folder')}: {v.devSource}
                </Text>
              ) : null}
              {work ? (
                <div className="stack standalone-work" role="status">
                  <ProgressBar
                    label={work.title}
                    value={work.percent ?? undefined}
                    isIndeterminate={work.percent === null}
                    hasValueLabel={work.percent !== null}
                  />
                  {work.detail ? <Text type="supporting">{work.detail}</Text> : null}
                </div>
              ) : null}
              <div className="actions">
                {!startable ? (
                  <Button
                    label={w('설치', 'Install')}
                    icon={<Icon icon={Download} />}
                    variant="primary"
                    isDisabled={busy || !v.release.compatible || v.release.state === 'noRelease'}
                    isLoading={spins('install')}
                    onClick={() => void apply('install', api.standaloneInstallLatest)}
                  />
                ) : running ? (
                  <>
                    <Button
                      label={w('열기', 'Open')}
                      icon={<Icon icon={ExternalLink} />}
                      variant="primary"
                      onClick={() => void action.run(api.standaloneOpen)}
                    />
                    <Button
                      label={w('정지', 'Stop')}
                      icon={<Icon icon={Square} />}
                      isDisabled={busy}
                      isLoading={spins('stop')}
                      onClick={() => void apply('stop', api.standaloneStop)}
                    />
                  </>
                ) : (
                  <Button
                    label={w('시작', 'Start')}
                    icon={<Icon icon={Play} />}
                    variant="primary"
                    isDisabled={busy}
                    isLoading={spins('start')}
                    onClick={() => void apply('start', api.standaloneStart)}
                  />
                )}
                {v.installing && (
                  <Button
                    label={w('설치 취소', 'Cancel install')}
                    icon={<Icon icon={X} />}
                    isLoading={cancelAction.busy}
                    onClick={() =>
                      void cancelAction.run(async () => {
                        await api.standaloneCancelInstall()
                        await resource.refresh()
                      })
                    }
                  />
                )}
                <Button
                  label={w('업데이트 확인', 'Check for updates')}
                  icon={<Icon icon={RefreshCw} />}
                  isDisabled={busy}
                  isLoading={spins('check')}
                  onClick={() => void apply('check', api.standaloneCheckUpdate)}
                />
                {v.installed && (v.release.state === 'update' || v.release.state === 'available') && (
                  <Button
                    label={w('업데이트 설치', 'Install update')}
                    icon={<Icon icon={Download} />}
                    isDisabled={busy || !v.release.compatible}
                    isLoading={spins('update')}
                    onClick={() => void apply('update', api.standaloneInstallLatest)}
                  />
                )}
                {v.installed && (
                  <Button
                    label={w('단독버전 제거', 'Remove Standalone')}
                    icon={<Icon icon={Trash2} />}
                    variant="ghost"
                    isDisabled={busy}
                    onClick={() => setRemove('package')}
                  />
                )}
              </div>
              {work ? (
                <div className="standalone-wait">
                  <Spinner size="sm" />
                  <Text type="supporting">{work.wait}</Text>
                </div>
              ) : null}
              {v.release.state === 'noRelease' && (
                <Text>{w('아직 배포된 패키지가 없습니다.', 'No package has been published yet.')}</Text>
              )}
              {v.release.state === 'latest' && <Text>{w('최신 버전입니다.', 'You’re up to date.')}</Text>}
              {!v.release.compatible && (
                <Text>{w('이 패키지를 실행하려면 앱을 업데이트하십시오.', 'Update the app to run this package.')}</Text>
              )}
            </div>
          </Card>
          <Performance
            v={v}
            busy={busy}
            restarting={spins('restart')}
            save={(resources) => void apply('resources', () => api.standaloneSetResources(resources))}
            restart={() =>
              void apply('restart', async () => {
                await api.standaloneStop()
                return api.standaloneStart()
              })
            }
          />
          {!!v.release.changelog.length && (
            <section className="stack">
              <SectionTitle icon={History}>{w('변경 사항', 'What changed')}</SectionTitle>
              {v.release.changelog.map((entry) => (
                <Card key={entry.version}>
                  <Heading level={3}>{entry.version}</Heading>
                  <pre className="exact-text">{entry[lang]}</pre>
                </Card>
              ))}
            </section>
          )}
          <section className="stack">
            <SectionTitle icon={HardDrive}>{w('데이터 관리', 'Data')}</SectionTitle>
            <Text type="supporting">
              {w(
                '단독버전을 제거해도 데이터는 남습니다. 데이터 초기화는 되돌릴 수 없습니다.',
                'Removing Standalone keeps your data. Resetting data cannot be undone.',
              )}
            </Text>
            {v.devSource ? (
              <Text type="supporting">
                {w('소스 폴더 실행은 별도의 데이터 폴더를 씁니다', 'A source run uses a data folder of its own')}: {v.dataDir}
              </Text>
            ) : null}
            <div className="actions">
              <Button
                label={w('데이터 폴더 열기', 'Show data folder')}
                icon={<Icon icon={FolderOpen} />}
                onClick={() => void action.run(api.standaloneReveal)}
              />
              <Button
                label={w('데이터 초기화', 'Reset data')}
                icon={<Icon icon={RotateCcw} />}
                isDisabled={busy || !v.dataExists}
                onClick={() => setRemove('data')}
              />
            </div>
          </section>
          {v.devSourceAllowed && (
            <Collapsible
              defaultIsOpen={!!v.devSource}
              trigger={w('소스 폴더로 실행 (개발용)', 'Run from a source folder (development)')}
            >
              <div className="stack">
                <Text type="supporting">
                  {w(
                    '저장소 루트 폴더의 server/start.js 를 이 컴퓨터의 node 로 실행합니다. 데이터는 설치본과 다른 폴더에 저장됩니다. 바꾸면 실행 중인 서버를 먼저 정지합니다.',
                    'Runs server/start.js in a repository root with this computer’s node. Its data is kept apart from the installed package’s. Changing it stops the running server first.',
                  )}
                </Text>
                <Text>
                  <Icon icon={Code} /> {v.devSource ?? w('선택된 폴더가 없습니다 (설치된 패키지로 실행)', 'No folder chosen (runs the installed package)')}
                </Text>
                <div className="actions">
                  <Button
                    label={w('폴더 선택', 'Choose folder')}
                    icon={<Icon icon={FolderOpen} />}
                    isDisabled={busy}
                    isLoading={spins('devSource')}
                    onClick={() => void apply('devSource', api.standalonePickDevSource)}
                  />
                  <Button
                    label={w('해제', 'Clear')}
                    icon={<Icon icon={X} />}
                    variant="ghost"
                    isDisabled={busy || !v.devSource}
                    isLoading={spins('devSourceClear')}
                    onClick={() => void apply('devSourceClear', api.standaloneClearDevSource)}
                  />
                </div>
              </div>
            </Collapsible>
          )}
          {v.localInstall && (
            <Collapsible
              defaultIsOpen={false}
              trigger={w('로컬 패키지 설치 (개발용)', 'Install local package (development)')}
            >
              <div className="stack">
                <TextInput
                  label={w('패키지 파일 경로', 'Package file path')}
                  value={path}
                  onChange={setPath}
                  width="100%"
                />
                <Button
                  label={w('로컬 파일 설치', 'Install local file')}
                  icon={<Icon icon={FileUp} />}
                  isDisabled={busy || !path.trim()}
                  isLoading={spins('local')}
                  onClick={() => void apply('local', () => api.standaloneInstallLocal(path))}
                />
              </div>
            </Collapsible>
          )}
        </>
      ) : null}
      <AlertDialog
        isOpen={remove !== null}
        onOpenChange={(open) => !open && setRemove(null)}
        title={
          remove === 'data'
            ? w('모든 서버 데이터를 지우시겠습니까?', 'Delete all server data?')
            : w('단독버전을 제거하시겠습니까?', 'Remove Standalone?')
        }
        description={
          remove === 'data'
            ? w('서버가 정지되고 데이터가 영구 삭제됩니다.', 'The server stops and its data is permanently deleted.')
            : w(
                '이 컴퓨터에서 단독버전 서버를 지웁니다. 데이터는 보관되며 다시 설치하면 사용할 수 있습니다.',
                'The Standalone server is removed from this computer. Your data stays and will be available after reinstalling.',
              )
        }
        actionLabel={w('계속', 'Continue')}
        cancelLabel={w('취소', 'Cancel')}
        onAction={() => {
          const fn = remove === 'data' ? api.standaloneDeleteData : api.standaloneDeletePackage
          setRemove(null)
          void apply(remove ?? 'data', fn)
        }}
      />
    </main>
  )
}

/** How much of this computer the server may use. Saved at once; a running server takes it on restart. */
function Performance({
  v,
  busy,
  restarting,
  save,
  restart,
}: {
  v: StandaloneView
  busy: boolean
  restarting: boolean
  save: (resources: StandaloneResources) => void
  restart: () => void
}) {
  const w = useWords()
  const r = v.resources
  const applied = v.appliedResources
  const running = v.status.state === 'running'
  const pending =
    running &&
    !!applied &&
    (applied.level !== r.level ||
      (r.level === 'custom' && (applied.connections !== r.connections || applied.cacheMb !== r.cacheMb)))
  return (
    <section className="stack">
      <SectionTitle icon={Gauge}>{w('성능', 'Performance')}</SectionTitle>
      <RadioList
        label={w('단독버전이 쓰는 시스템 자원', 'System resources Standalone uses')}
        isLabelHidden
        value={r.level}
        isDisabled={busy}
        onChange={(level) => save({ ...r, level: level as StandaloneResourceLevel })}
      >
        <RadioListItem
          value="saver"
          label={w('절약', 'Saver')}
          description={w(
            '시스템 자원을 조금만 씁니다. 대신 느려질 수 있습니다.',
            'Uses as little of the system as it can. It may be slower.',
          )}
        />
        <RadioListItem
          value="normal"
          label={w('보통 (권장)', 'Normal (recommended)')}
          description={w(
            '이 컴퓨터의 메모리에 맞춰 자동으로 정합니다.',
            'Set automatically for this computer’s memory.',
          )}
        />
        <RadioListItem
          value="max"
          label={w('최고 성능', 'Best performance')}
          description={w('메모리를 더 써서 빠르게 동작합니다.', 'Uses more memory to run faster.')}
        />
        <RadioListItem
          value="custom"
          label={w('직접 조절', 'Custom')}
          description={w(
            '데이터베이스 연결 수와 캐시 크기를 직접 정합니다.',
            'Set the database connections and cache size yourself.',
          )}
        />
      </RadioList>
      {r.level === 'custom' && (
        <div className="actions">
          <NumberInput
            label={w('최대 연결 수', 'Most connections')}
            description={w('2~10개. 많을수록 동시에 빨리 처리하지만 연결마다 메모리를 씁니다.', '2–10. More handles more at once; each uses memory.')}
            value={r.connections}
            min={2}
            max={10}
            isIntegerOnly
            hasNumberSteppers
            isDisabled={busy}
            onChange={(connections) => save({ ...r, connections })}
          />
          <NumberInput
            label={w('데이터베이스 캐시', 'Database cache')}
            description={w('16~512MB. 클수록 빠르지만 그만큼 메모리를 씁니다.', '16–512 MB. Larger is faster and uses that much memory.')}
            value={r.cacheMb}
            min={16}
            max={512}
            step={16}
            units="MB"
            isIntegerOnly
            hasNumberSteppers
            isDisabled={busy}
            onChange={(cacheMb) => save({ ...r, cacheMb })}
          />
        </div>
      )}
      {running && applied ? (
        <Text type="supporting">
          {w(
            `지금: 연결 최대 ${applied.connections}개 · 데이터베이스 캐시 ${applied.cacheMb}MB`,
            `Now: up to ${applied.connections} connections · ${applied.cacheMb} MB database cache`,
          )}
        </Text>
      ) : null}
      {running && !applied ? (
        <Text type="supporting">
          {w(
            '설치된 단독버전은 이 설정을 아직 쓰지 않습니다. 단독버전을 업데이트하면 적용됩니다.',
            'The installed Standalone does not use this setting yet. Update Standalone to apply it.',
          )}
        </Text>
      ) : null}
      <SectionTitle icon={Hourglass} level={3}>
        {w('사용하지 않을 때', 'When not in use')}
      </SectionTitle>
      <Text type="supporting">
        {w(
          '단독버전 창을 모두 닫고 이 시간이 지나면 서버를 끕니다. 다시 열면 몇 초 안에 켜집니다. 다른 에이전트(MCP)용 API 토큰이 있으면 항상 켜 둡니다.',
          'The server stops once every Standalone window has been closed this long. It starts again in a few seconds when opened. With API tokens for other agents (MCP), it keeps running.',
        )}
      </Text>
      <RadioList
        label={w('사용하지 않을 때', 'When not in use')}
        isLabelHidden
        orientation="horizontal"
        value={String(r.autoStopMinutes)}
        isDisabled={busy}
        onChange={(minutes) => save({ ...r, autoStopMinutes: Number(minutes) })}
      >
        <RadioListItem value="10" label={w('10분 뒤 끄기', 'Stop after 10 min')} />
        <RadioListItem value="30" label={w('30분 뒤 끄기', 'Stop after 30 min')} />
        <RadioListItem value="60" label={w('1시간 뒤 끄기', 'Stop after 1 hour')} />
        <RadioListItem value="0" label={w('항상 켜 두기', 'Keep running')} />
      </RadioList>
      {r.autoStopMinutes !== 0 && (v.clients ?? 0) > 0 ? (
        <Text type="supporting">
          {w(
            `다른 에이전트용 API 토큰이 ${v.clients}개 있어서 항상 켜 둡니다. MCP로 연결한 에이전트는 꺼진 서버를 켤 수 없기 때문입니다. 쓰지 않는 토큰을 지우면 자동으로 꺼집니다.`,
            `${v.clients} API token(s) for other agents exist, so the server keeps running: an agent connected over MCP cannot start a stopped server. Delete unused tokens to let it stop.`,
          )}
        </Text>
      ) : null}
      {pending ? (
        <div className="stack">
          <Text>
            {w(
              '바꾼 설정은 서버를 다시 시작하면 적용됩니다. 열려 있는 단독버전 창은 잠시 연결이 끊깁니다.',
              'The new setting applies when the server restarts. Open Standalone windows lose their connection for a moment.',
            )}
          </Text>
          <div className="actions">
            <Button
              label={w('다시 시작해서 적용', 'Restart to apply')}
              icon={<Icon icon={RotateCcw} />}
              isDisabled={busy}
              isLoading={restarting}
              onClick={restart}
            />
          </div>
        </div>
      ) : null}
    </section>
  )
}

/** What the app is doing for this page, while it does it: the page never looks idle meanwhile. */
interface Work {
  title: string
  /** 0–100, or null when there is nothing to count. */
  percent: number | null
  detail?: string
  /** Why the buttons wait, and what comes next. */
  wait: string
}
const mb = (bytes: number) => `${(bytes / 1_000_000).toFixed(1)} MB`
function workOf(v: StandaloneView, w: (ko: string, en: string) => string, lang: 'ko' | 'en'): Work | null {
  const p = v.progress
  const percent = p && p.total > 0 ? Math.min(100, Math.floor((p.done / p.total) * 100)) : null
  if (v.deleting) {
    return {
      title: w('삭제하는 중입니다', 'Deleting'),
      percent: null,
      wait: w('삭제가 끝날 때까지 기다리십시오.', 'Wait for the deletion to finish.'),
    }
  }
  if (v.installing) {
    const wait = w('설치가 끝나면 서버가 자동으로 시작됩니다.', 'The server starts by itself once installed.')
    // Before the first byte (asking the release) and after the last (putting the package in place).
    if (!p) return { title: w('설치를 준비하는 중입니다', 'Preparing the install'), percent: null, wait }
    const title = {
      downloading: w('내려받는 중입니다', 'Downloading'),
      verifying: w('서명을 확인하는 중입니다', 'Verifying signature'),
      unpacking: w('압축을 푸는 중입니다', 'Unpacking'),
    }[p.phase]
    const detail = p.phase === 'downloading' && p.total > 0 ? `${mb(p.done)} / ${mb(p.total)}` : undefined
    return { title, percent, detail, wait }
  }
  if (v.status.state === 'starting') {
    // The server's own words for its stage: the base cannot know a product's stages.
    const label = v.status.label
    return {
      title: w('서버를 시작하는 중입니다', 'Starting the server'),
      percent: null,
      detail:
        label?.[lang] ?? label?.en ?? label?.ko ?? w('처음 시작할 때는 조금 더 걸립니다.', 'The first start takes a little longer.'),
      wait: w('서버가 준비되면 열 수 있습니다.', 'You can open it once the server is ready.'),
    }
  }
  if (v.status.state === 'stopping') {
    return {
      title: w('정지하는 중입니다', 'Stopping'),
      percent: null,
      wait: w('정지가 끝날 때까지 기다리십시오.', 'Wait for the server to stop.'),
    }
  }
  return null
}
