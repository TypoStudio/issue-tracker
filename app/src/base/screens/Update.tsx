// The update offer's window (`shell::update_offer`): what the automatic check puts in front of the
// user when a newer app is published. It used to be a native message box holding the release changes
// as published — both languages, `###` and `**` and all — and the update address on a line of its
// own. Here it is the app's: a headline, the installed and the new version, the reader's section of
// the changes drawn as a list (`releaseChanges.tsx`), what installing does to the agents, and 나중에 /
// 지금 설치.
//
// It asks the app, not the agent, and only three things (`command_names::UPDATE_OFFER`): the status
// the settings window reads, the install the settings window starts — which claims the update, so
// whichever window asks first installs it — and closing itself. The status is read again every few
// seconds, so an install started elsewhere, one that failed, or a later check that found nothing are
// shown as they are rather than offered.
import { useEffect, useState } from 'react'
import { Button } from '@astryxdesign/core/Button'
import { Heading } from '@astryxdesign/core/Heading'
import { Icon } from '@astryxdesign/core/Icon'
import { Spinner } from '@astryxdesign/core/Spinner'
import { Text } from '@astryxdesign/core/Text'
import { ArrowRight, CircleCheck, Download, RotateCw } from 'lucide-react'
import appIcon from '../../../src-tauri/icons/128x128@2x.png'
import type { AppApi } from '../platform/api'
import type { AppUpdateState } from '../platform/dto'
import { ReleaseChanges, publishedOn } from '../releaseChanges'
import { ErrorNotice, Loading, useAction, useLang, useResource, useWords } from '../ui'

/** How often the window asks again what the last check found. */
const POLL_MS = 3000

type Available = Extract<AppUpdateState, { state: 'available' }>

export function Update({ api }: { api: AppApi }) {
  const w = useWords()
  const lang = useLang()
  const resource = useResource(api.updateOfferStatus, POLL_MS)
  const action = useAction()
  const close = useAction()
  const v = resource.value
  // The offer as it was last seen. An install under way, or one that failed, no longer carries the
  // version and the changes, and the window keeps showing what is being installed.
  const [offer, setOffer] = useState<Available | null>(null)
  useEffect(() => {
    if (v?.app.state === 'available') setOffer(v.app)
  }, [v])
  // Escape is 나중에, wherever the focus is.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        void close.run(() => api.closeUpdateOffer())
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [api, close])

  if (resource.loading) return <main className="update-page"><Loading /></main>
  if (!v) return (
    <main className="update-page">
      <ErrorNotice error={resource.error} retry={() => void resource.refresh()} />
    </main>
  )
  const state = v.app.state
  const installing = state === 'installing'
  const failed = state === 'failed'
  // Shown while it is on offer, being installed, or failed to install: the version is still the one
  // the user was asked about. Anything else means there is nothing to install from here any more.
  const shown = state === 'available' ? v.app : (installing || failed) && offer ? offer : null
  const later = (
    <Button
      label={shown && !failed ? w('나중에', 'Later', '後で') : w('닫기', 'Close', '閉じる')}
      variant={shown && !failed ? 'secondary' : 'primary'}
      isDisabled={close.busy}
      onClick={() => void close.run(() => api.closeUpdateOffer())}
    />
  )
  if (!shown) return (
    <main className="update-page">
      <div className="update-gone" role="status">
        <Icon icon={CircleCheck} size="lg" color="secondary" />
        <Heading level={1}>{w('설치할 업데이트가 없습니다', 'No update to install', 'インストールするアップデートはありません')}</Heading>
        <Text type="supporting">
          {w(
            '이미 설치했거나 확인 결과가 바뀌었습니다. 설정의 업데이트에서 다시 확인할 수 있습니다.',
            'It was installed already, or the last check found something else. You can check again under Updates in Settings.',
            'すでにインストール済みか、確認結果が変わりました。設定の「アップデート」でもう一度確認できます。',
          )}
        </Text>
      </div>
      <ErrorNotice error={close.error} />
      <footer className="update-footer">
        <div className="update-buttons">{later}</div>
      </footer>
    </main>
  )
  const day = publishedOn(shown.date, lang)
  const changes = shown.changes?.trim() ? shown.changes : null
  return (
    <main className="update-page">
      <header className="update-head">
        <img className="update-icon" src={appIcon} alt="" width={56} height={56} draggable={false} />
        <div className="update-title">
          <Heading level={1}>
            {installing
              ? w('업데이트를 설치하는 중입니다', 'Installing the update', 'アップデートをインストールしています')
              : w('새 버전이 나왔습니다', 'A new version is available', '新しいバージョンがあります')}
          </Heading>
          <Text type="supporting">{__BRAND__.productName}</Text>
        </div>
        <div className="update-versions">
          <span className="update-version" aria-label={w('지금 버전', 'Installed version', '現在のバージョン')}>
            {v.appVersion}
          </span>
          <Icon icon={ArrowRight} size="sm" color="secondary" />
          <span className="update-version update-version-new" aria-label={w('새 버전', 'New version', '新しいバージョン')}>
            {shown.version}
          </span>
          {day && <Text type="supporting" size="sm">· {day}</Text>}
        </div>
      </header>
      <section className="update-changes" aria-labelledby="update-changes-title">
        <Text as="h2" weight="semibold" size="sm" color="secondary" id="update-changes-title">
          {w('바뀐 점', 'What’s new', '変更点')}
        </Text>
        <div className="update-changes-body" tabIndex={0}>
          {changes ? (
            <ReleaseChanges text={changes} lang={lang} />
          ) : (
            <Text type="supporting">{w('이번 버전의 변경 내용은 따로 적혀 있지 않습니다.', 'Nothing was written about what changed in this version.', 'このバージョンの変更点は記載されていません。')}</Text>
          )}
        </div>
      </section>
      <ErrorNotice error={action.error || (v.app.state === 'failed' ? v.app.error : null) || close.error} />
      <footer className="update-footer">
        <p className="update-restart">
          {installing ? <Spinner size="sm" /> : <Icon icon={RotateCw} size="sm" color="secondary" />}
          <Text type="supporting" size="sm">
            {installing
              ? w('설치가 끝나면 앱이 다시 시작됩니다.', 'The app restarts when it is done.', '完了するとアプリが再起動します。')
              : w(
                  '설치하면 앱이 다시 시작되고, 실행 중인 에이전트 세션은 모두 끝납니다.',
                  'Installing restarts the app and ends any agent sessions that are running.',
                  'インストールするとアプリが再起動し、実行中のエージェントのセッションはすべて終了します。',
                )}
          </Text>
        </p>
        <div className="update-buttons">
          {later}
          {!failed && (
            <Button
              label={w('지금 설치', 'Install now', '今すぐインストール')}
              icon={<Icon icon={Download} />}
              variant="primary"
              isLoading={action.busy || installing}
              isDisabled={action.busy || installing}
              onClick={() =>
                void action.run(async () => {
                  await api.updateOfferInstall()
                  await resource.refresh()
                })
              }
            />
          )}
        </div>
      </footer>
    </main>
  )
}
