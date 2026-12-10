<template>
  <!-- In a browser the desktop shell's own settings are out of reach, but the relay app is not:
       RLY-2-4's "이 컴퓨터 연결" is exactly the browser's way in (design §6 step 1). Shown only
       when the server advertises the relay (D6). This is the whole screen for a browser user, so it
       is laid out as a settings card like the desktop branch below — not as an empty state. -->
  <!-- IST-86-4: a window of the desktop app is connected to this computer by the app itself, so
       there is nothing to pair. What it can show is whether that worked, and if not, why. -->
  <div v-if="!canConfigure && targetStore.isAppWindow" class="la-page-wrap la-page-narrow">
    <section class="card la-section la-browser" data-test="app-window-agent">
      <div class="card-head la-section-head">
        <span class="card-title la-section-title">
          <svg class="card-title-icon la-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('bot')"></svg>
          {{ t('agent.appWindow.title') }}
        </span>
      </div>
      <p class="card-desc la-browser-desc">{{ t('agent.appWindow.intro') }}</p>
      <div v-if="targetStore.appWindowReason" class="la-browser-notice" data-test="app-window-reason">
        <p class="la-browser-notice-text">{{ t(`agent.appWindow.reason.${targetStore.appWindowReason}`) }}</p>
      </div>
      <div class="la-browser-actions">
        <button type="button" class="btn btn-sm btn-ghost" :disabled="appWindowRetrying" @click="retryAppWindow">
          {{ appWindowReconnectable ? t('agent.relay.connect') : t('agent.relay.recheck') }}
        </button>
      </div>
    </section>
  </div>

  <div v-else-if="!canConfigure" class="la-page-wrap la-page-narrow">
    <section class="card la-section la-browser">
      <div class="card-head la-section-head">
        <span class="card-title la-section-title">
          <svg class="card-title-icon la-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('bot')"></svg>
          {{ relayStore.available ? t('agent.relay.title') : t('agent.section.title') }}
        </span>
        <span
          v-if="relayStore.available"
          class="la-status"
          :class="`is-${relayStore.appState}`"
          data-test="relay-app-state"
        >
          <span class="la-status-dot" aria-hidden="true"></span>
          {{ appStateLabel }}
        </span>
      </div>

      <template v-if="relayStore.available">
        <p class="card-desc la-browser-desc">{{ t('agent.relay.intro') }}</p>

        <!-- No WebCrypto: nothing here can work, and the button would fail at the first step every
             time. This is the address's fault, not the app's, so it is said before the app state. -->
        <div v-if="!browserCanEncrypt" class="la-browser-notice" data-test="relay-no-crypto">
          <p class="la-browser-notice-text">
            {{ t('agent.relay.unsupportedEnvironment')
            }}{{ t('agent.relay.errorEnvironmentInsecure', { origin: pageOrigin }) }}
          </p>
        </div>

        <!-- Not running: say so, and offer the two things that fix it. Connecting is not offered
             here — the user asked for the message instead of a button that would open a dialog
             and wait on an app that is not there. -->
        <div v-else-if="relayStore.appState === 'stopped'" class="la-browser-notice" data-test="relay-app-stopped">
          <p class="la-browser-notice-text">{{ t('agent.relay.appNotRunningHint') }}</p>
          <div class="la-browser-actions">
            <button type="button" class="btn btn-sm btn-ghost" @click="relayStore.checkApp()">
              {{ t('agent.relay.recheck') }}
            </button>
            <RouterLink :to="downloadsLink" class="btn btn-sm btn-ghost">{{ t('agent.relay.download') }}</RouterLink>
          </div>
        </div>

        <!-- Everything that is not a known-stopped app (RLY-5-93). Listing the states that *do* get
             the button is how this card lost it twice: `forgotten` was added in RLY-5-52 and reached
             neither this branch (RLY-5-86) nor the badge's colour (RLY-5-88), and `checking` never
             had one at all — so a card whose whole job is to offer connecting offered nothing.
             Connecting is the way forward from every one of these states; only an app that is not
             running has a different answer, and that is the branch above. -->
        <template v-else>
          <!-- A registration the app had stopped honouring has just been discarded (RLY-5-46), so
               the button below reads 이 컴퓨터 연결 rather than 다시 연결. Said once, because a record
               vanishing with no explanation is its own kind of confusing — and because the screen
               used to claim 연결됨 in exactly this state: the badge above is a `/v1/health` probe
               that any running app answers, and `연결된 컴퓨터` below is the *server's* list, which
               cannot see what the app on this machine holds in its own registry. -->
          <div v-if="relayStore.staleCleared" class="la-browser-notice" data-test="relay-stale-cleared">
            <p class="la-browser-notice-text">{{ t('agent.relay.staleCleared') }}</p>
          </div>
          <!-- The app says it does not know this server, and no stale record was cleared to explain
               why (the registration was ended on the app's side, or from another tab). Without a
               line here the empty 연결된 컴퓨터 list below is the only hint, and it is about the
               *server's* list rather than about this browser. -->
          <div
            v-else-if="relayStore.appState === 'forgotten'"
            class="la-browser-notice"
            data-test="relay-app-forgotten"
          >
            <p class="la-browser-notice-text">{{ t('agent.relay.appForgot') }}</p>
          </div>

          <div class="la-browser-actions">
            <button type="button" class="btn btn-sm btn-primary" @click="relayDialogOpen = true">
              {{ relayStore.paired ? t('agent.relay.reconnect') : t('agent.relay.connect') }}
            </button>
            <button v-if="relayStore.paired" type="button" class="btn btn-sm btn-ghost" @click="relayStore.forget()">
              {{ t('agent.relay.forget') }}
            </button>
          </div>
        </template>
      </template>
    </section>

    <RelayDeviceList />

    <section v-if="!relayStore.available" class="card la-section la-browser">
      <!-- Without the relay the old sentence is still true: the desktop app is the only way in. -->
      <p class="card-desc la-browser-desc">{{ t('agent.settings.browserHint') }}</p>
    </section>

    <RelayConnectDialog v-if="relayDialogOpen" @close="relayDialogOpen = false" />
  </div>

  <div v-else class="la-page-wrap">
    <div class="la-page-grid">
    <div class="la-page-main">
      <!-- The sentence says "press 이 컴퓨터 연결 below", so the button has to be below it —
           on this layout too (RLY-5-95). It only ever lived on the pairing screen, and a browser
           whose approval was revoked does not land there: the server still lists the computer, so
           a relayed target is still selected and its remembered feature table still draws this
           whole page. The message then pointed at a button that was on another screen. -->
      <div v-if="error" class="la-err">
        <p class="la-err-text">{{ error }}</p>
        <div v-if="needsConnect && !targetStore.isAppWindow" class="la-err-actions">
          <button type="button" class="btn btn-sm btn-primary" data-test="err-connect" @click="relayDialogOpen = true">
            {{ relayStore.paired ? t('agent.relay.reconnect') : t('agent.relay.connect') }}
          </button>
        </div>
      </div>

      <!-- IST-122 T3: a window of a server the app trusts through its tracker feature is connected
           under the signed-in account; the person can end that here (이 서버 연결 해제). -->
      <section v-if="targetStore.appWindowDisconnectable" class="card la-section la-browser" data-test="app-window-connected">
        <div class="card-head la-section-head">
          <span class="card-title la-section-title">
            <svg class="card-title-icon la-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('bot')"></svg>
            {{ t('agent.appWindow.title') }}
          </span>
          <button
            type="button"
            class="btn btn-sm btn-ghost"
            :disabled="appWindowDisconnecting"
            data-test="app-window-disconnect"
            @click="disconnectAppWindow"
          >
            {{ t('agent.appWindow.disconnect') }}
          </button>
        </div>
        <p class="card-desc la-browser-desc">{{ t('agent.appWindow.connectedHint') }}</p>
        <p v-if="appWindowDisconnectError" class="la-help-sm" data-test="app-window-disconnect-error">{{ appWindowDisconnectError }}</p>
        <!-- IST-122 R3: 원격 접근 and the browsers `sitk://pair` approved as this account. -->
        <template v-if="remoteState">
          <label class="la-check" data-test="app-window-remote-access">
            <input
              type="checkbox"
              :checked="remoteState.remoteAccess"
              :disabled="remoteBusy || !remoteState.connected"
              @change="toggleRemoteAccess(($event.target as HTMLInputElement).checked)"
            />
            {{ t('agent.appWindow.remoteAccess') }}
          </label>
          <p class="la-help-sm">{{ t('agent.appWindow.remoteAccessHint') }}</p>
          <div class="la-help-sm">{{ t('agent.appWindow.browsers') }}</div>
          <p v-if="!remoteState.browsers.length" class="la-help-sm" data-test="app-window-browsers-empty">{{ t('agent.appWindow.browsersEmpty') }}</p>
          <ul v-else class="la-browser-list" data-test="app-window-browsers">
            <li v-for="browser in remoteState.browsers" :key="browser.browserKeyId" :class="{ 'is-revoked': !!browser.revokedAt }">
              <code>{{ browser.browserKeyId }}</code>
              <span class="la-help-sm">{{ browser.revokedAt ? t('agent.appWindow.browserRevoked') : browser.canReadRecords ? t('agent.appWindow.browserReadsRecords') : t('agent.appWindow.browserNoRecords') }}</span>
              <button
                v-if="!browser.revokedAt"
                type="button"
                class="btn btn-sm btn-ghost"
                :disabled="remoteBusy"
                data-test="app-window-revoke-browser"
                @click="revokeBrowser(browser.browserKeyId)"
              >
                {{ t('agent.appWindow.revokeBrowser') }}
              </button>
            </li>
          </ul>
        </template>
        <p v-if="remoteError" class="la-help-sm" data-test="app-window-remote-error">{{ remoteError }}</p>
      </section>

      <!-- The same list as on the connect screen (RLY-5-29), and first: which computer is being
           configured comes before how it is configured. The runners, mappings and templates below
           all belong to the machine the picker is pointed at. -->
      <RelayDeviceList />

      <!-- Runners (registered list) -->
      <section v-if="canListRunners" class="card la-section" :class="{ 'sec-collapsed': isSecCollapsed('runners') }">
        <div class="card-head la-section-head sec-head">
          <span class="card-title la-section-title sec-toggle" @click="toggleSec('runners')"><svg class="card-title-icon la-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('circle-dot')"></svg>{{ t('agent.settings.runners.title') }}<svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></span>
          <button class="btn btn-sm btn-ghost" :disabled="!canEditRunners" :title="canEditRunners ? '' : nativeNote" @click="openAddDialog">{{ t('agent.settings.runners.manualAdd') }}</button>
        </div>
        <!-- Two different sentences. Without `canEditRunners` the target has no runner commands at
             all and the buttons are dead; with it, the form works and the only thing worth saying
             is where the confirmation will appear (RLY-3-1). -->
        <p v-if="!canEditRunners" class="la-help-sm">{{ nativeNote }}</p>
        <p v-else-if="runnerNativeNote" class="la-help-sm">{{ runnerNativeNote }}</p>

        <div v-if="runners.length" class="la-runner-list">
          <div v-for="r in runners" :key="r.id" class="la-runner">
            <div class="la-runner-main">
              <div class="la-runner-head">
                <span class="la-kind" :class="'kind-' + r.kind">{{ r.kind === 'cli' ? 'CLI' : 'HTTP' }}</span>
                <span class="la-runner-name">{{ r.name }}</span>
                <span class="la-cand-type">{{ r.type }}</span>
                <span v-if="r.id === defaultRunnerId" class="la-default-badge">
                  {{ t('agent.settings.runners.defaultBadge') }}
                </span>
              </div>
              <div class="la-runner-meta la-mono" :title="r.kind === 'cli' ? r.binary : r.baseUrl">
                <template v-if="r.kind === 'cli'">{{ r.binary }}</template>
                <template v-else>{{ r.baseUrl }}</template>
              </div>
              <div class="la-runner-sub">
                <span v-if="r.models.length" class="la-runner-models">
                  {{ t('agent.settings.runners.modelsCount', { n: r.models.length }) }} · <span class="la-mono">{{ r.models.slice(0, 4).join(', ') }}{{ r.models.length > 4 ? ' …' : '' }}</span>
                </span>
                <span v-else class="la-runner-models muted">{{ t('agent.settings.runners.modelsNone') }}</span>
                <span v-if="r.kind === 'cli'" class="la-runner-env">
                  · {{ t('agent.settings.runners.envCount', { n: envCount(r) }) }}
                </span>
                <!-- 설정됨, never the value: on a relay target the key is on that computer and
                     this is the only thing said about it (README §3.2). -->
                <span v-if="hasApiKey(r)" class="la-runner-env">
                  · {{ t('agent.settings.runners.apiKeySet') }}
                </span>
              </div>
              <!-- title carries the untruncated text: a proxy can answer with dozens of models and
                   a connection error can be a paragraph, and neither should decide the card's height. -->
              <div
                v-if="testResults[r.id]"
                class="la-test la-test-inline"
                :class="testResults[r.id]?.ok ? 'ok' : 'fail'"
                :title="testResults[r.id]?.detail"
              >
                {{ testResults[r.id]?.detail }}
              </div>
            </div>
            <div class="la-runner-actions">
              <button
                v-if="canEditSessionSettings"
                class="btn btn-xs"
                :class="r.id === defaultRunnerId ? 'btn-primary' : 'btn-ghost'"
                :title="t('agent.settings.runners.defaultHint')"
                @click="setDefaultRunner(r)"
              >{{ t('agent.settings.runners.defaultBtn') }}</button>
              <button class="btn btn-xs btn-ghost" :disabled="!canEditRunners" :title="canEditRunners ? '' : nativeNote" @click="onTest(r)">{{ t('agent.settings.runners.test') }}</button>
              <button class="btn btn-xs btn-ghost" :disabled="!canEditRunners" :title="canEditRunners ? '' : nativeNote" @click="openModelEditor(r)">{{ t('agent.settings.runners.modelBtn') }}<span v-if="r.models.length">·{{ r.models.length }}</span></button>
              <button
                v-if="r.kind === 'cli'"
                class="btn btn-xs btn-ghost"
                :disabled="!canEditRunners"
                :title="canEditRunners ? '' : nativeNote"
                @click="openEnvEditor(r)"
              >{{ t('agent.settings.runners.envBtn') }}<span v-if="envCount(r) > 0">·{{ envCount(r) }}</span></button>
              <button
                class="btn btn-xs la-btn-xs-danger"
                :class="{ 'is-confirming': confirmingRunnerIds.has(r.id) }"
                :disabled="!canEditRunners"
                :title="canEditRunners ? '' : nativeNote"
                @click="onRemove(r)"
              >{{ confirmingRunnerIds.has(r.id) ? t('agent.settings.runners.deleteConfirming') : t('agent.settings.runners.delete') }}</button>
            </div>
          </div>
        </div>
        <!-- Still on its way (RLY-5-123): over a slow relay "none" would be a claim nobody checked. -->
        <LoadingInline v-else-if="runnersLoading" block :label="t('agent.settings.loadingList')" data-test="runners-loading" />
        <!-- "There are none" is a claim about the target machine, and a disconnected browser did
             not get to ask (RLY-5-95). The banner above already says what happened. -->
        <p v-else-if="!needsConnect" class="la-empty-text">{{ t('agent.settings.runners.empty') }}</p>
      </section>

    <!-- Project mappings -->
    <section v-if="canEditProjects" class="card la-section" :class="{ 'sec-collapsed': isSecCollapsed('mapping') }">
      <div class="card-head la-section-head sec-head">
        <span class="card-title la-section-title sec-toggle" @click="toggleSec('mapping')"><svg class="card-title-icon la-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('link')"></svg>{{ t('agent.settings.mapping.title') }}<svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></span>
        <button class="btn btn-sm btn-ghost" :disabled="!availableProjects.length" @click="addMapping">{{ t('agent.settings.mapping.add') }}</button>
      </div>
      <p class="la-help-sm">{{ t('agent.settings.mapping.help') }}</p>

      <LoadingInline v-if="mappingsLoading && !visibleMappings.length" block :label="t('agent.settings.loadingList')" data-test="mappings-loading" />
      <p v-else-if="!visibleMappings.length" class="la-empty-text">{{ t('agent.settings.mapping.empty') }}</p>

      <div v-for="m in visibleMappings" :key="mappingKey(m)" class="la-mapping">
        <div class="la-mapping-row">
          <select v-if="!m.savedPrefix" class="la-input la-input-sm" v-model="m.prefix">
            <option value="">{{ t('agent.settings.mapping.selectProject') }}</option>
            <option v-for="p in availableProjectsFor(m)" :key="p.id" :value="p.prefix">
              {{ p.prefix }} · {{ p.name }}
            </option>
          </select>
          <span class="la-project-cell" v-else>
            <span
              class="la-project-chip"
              :style="{ background: projectColor(m.prefix) }"
              :title="projectName(m.prefix) || t('agent.settings.mapping.otherOrg')"
            >
              {{ m.prefix }}<template v-if="projectName(m.prefix)"> · {{ projectName(m.prefix) }}</template>
            </span>
            <span v-if="m.orgName" class="la-org-tag" :class="{ foreign: !isActiveOrg(m) }" :title="orgTagTitle(m)">
              {{ m.orgName }}
            </span>
          </span>

          <!-- Read-only on purpose: the root only ever comes out of the native picker, so a typed
               path would be refused on save. Clicking the field opens it.
               Over the relay there is no path to show — `workspace.list` answers `hasRoot` and the
               directory stays on that computer (RLY-5-53) — so the field says that instead of
               sitting empty as though nothing had happened. -->
          <input class="la-input la-input-grow" readonly :title="browseHint(m) || rootLabel(m)"
                 :placeholder="t('agent.settings.mapping.sourcePathPlaceholder')"
                 :value="rootLabel(m)" @click="canPickProjectRoot && m.prefix && browseFolder(m)" />
          <button
            type="button"
            class="btn btn-sm btn-ghost la-browse"
            :disabled="!canPickProjectRoot || !m.prefix || !!picking"
            :title="browseHint(m)"
            @click="browseFolder(m)"
          >
            <LoadingInline v-if="picking === pickKey(m)" :label="t('agent.settings.picking')" />
            <template v-else>
              <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"
                   stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14"
                   v-html="actionIcon('folder')"></svg>
              {{ t('agent.settings.mapping.browse') }}
            </template>
          </button>
        </div>
        <!-- What a conversation here starts with, on a line of its own (IST-111). -->
        <div class="la-mapping-row">
          <select class="la-input la-input-sm" v-model="m.defaultRunnerId" @change="dropForeignModel(m); dropForeignEffort(m)">
            <option value="">{{ t('agent.settings.mapping.defaultRunner') }}</option>
            <option v-for="r in runners" :key="r.id" :value="r.id">{{ r.name }}</option>
          </select>

          <!-- The runner's own models, the ones its model editor loaded and saved (RLY-5-105). -->
          <select class="la-input la-input-sm la-input-grow" v-model="m.defaultModel" data-test="mapping-model">
            <option value="">{{ t('agent.settings.mapping.defaultModel') }}</option>
            <option v-for="model in mappingModels(m)" :key="model" :value="model">{{ model }}</option>
          </select>

          <!-- IST-111 — the project's starting effort, over the runner's own default. -->
          <select
            v-if="mappingEfforts(m).length"
            class="la-input la-input-sm"
            v-model="m.defaultEffort"
            :title="t('agent.settings.mapping.effortHint')"
            data-test="mapping-effort"
          >
            <option :value="undefined">{{ t('agent.settings.mapping.defaultEffort') }}</option>
            <option v-for="e in mappingEfforts(m)" :key="e" :value="e">{{ t(`agent.effort.${e}`) }}</option>
          </select>
        </div>
        <textarea
          class="la-input la-textarea"
          rows="3"
          :placeholder="t('agent.settings.mapping.extraPromptPlaceholder')"
          v-model="m.extraPrompt"
        ></textarea>
        <!-- Beside the control that caused it (RLY-5-54). A folder that could not be registered is
             about this row, and a banner at the top of a long settings page is both far away and
             indistinguishable from a failure of the page itself. -->
        <p v-if="mappingErrors.get(mappingKey(m))" class="la-mapping-error" role="alert">
          {{ mappingErrors.get(mappingKey(m)) }}
        </p>
        <div class="la-mapping-actions">
          <div class="la-mapping-actions-left">
            <button class="btn btn-xs btn-primary" :disabled="savingMappings.has(mappingKey(m))" @click="saveMapping(m)">
              <LoadingInline v-if="savingMappings.has(mappingKey(m))" :label="t('agent.settings.mapping.save')" />
              <template v-else>{{ t('agent.settings.mapping.save') }}</template>
            </button>
            <span v-if="m.prefix && savedMappingPrefixes.has(m.prefix)" class="la-saved-flash">{{ t('agent.settings.mapping.saved') }}</span>
          </div>
          <button
            class="btn btn-xs la-btn-xs-danger"
            :class="{ 'is-confirming': confirmingMappingIds.has(indexOfMapping(m)) }"
            @click="deleteMapping(m)"
          >{{ confirmingMappingIds.has(indexOfMapping(m)) ? t('agent.settings.runners.deleteConfirming') : t('agent.settings.mapping.delete') }}</button>
        </div>
      </div>
    </section>

    <!-- Live session -->
    <section v-if="canEditSessionSettings" class="card la-section" :class="{ 'sec-collapsed': isSecCollapsed('session') }">
      <div class="card-head la-section-head sec-head">
        <span class="card-title la-section-title sec-toggle" @click="toggleSec('session')"><svg class="card-title-icon la-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('message')"></svg>{{ t('agent.settings.session.title') }}<svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></span>
      </div>
      <p class="la-help-sm">{{ t('agent.settings.session.help') }}</p>
      <label class="la-session-row">
        <span>{{ t('agent.settings.session.idleTimeout') }}</span>
        <input
          class="la-input la-session-input"
          type="number"
          min="0"
          max="1440"
          v-model.number="idleTimeoutMin"
          @change="saveSessionSettings"
        />
        <span class="la-help-sm">{{ t('agent.settings.session.idleTimeoutUnit') }}</span>
      </label>
      <p class="la-help-sm">{{ t('agent.settings.session.idleTimeoutHint') }}</p>
      <label class="la-session-row">
        <input type="checkbox" v-model="connectMcp" @change="saveSessionSettings" />
        <span>{{ t('agent.settings.session.connectMcp') }}</span>
      </label>
      <p class="la-help-sm">{{ t('agent.settings.session.connectMcpHint') }}</p>
      <!-- RLY-3-8. On a relay target the credential is the target computer's, not this page's. -->
      <p v-if="isRelayTarget" class="la-help-sm" data-test="mcp-target-note">
        {{ t('agent.settings.session.mcpOnTargetComputer') }}
      </p>
      <p v-if="isRelayTarget" class="la-help-sm" data-test="mcp-status">
        {{ mcpStatusNote }}
      </p>
      <label class="la-session-row la-session-row-wrap">
        <span>{{ t('agent.settings.session.defaultCwd') }}</span>
        <!-- Same rule as a project source: picked, not typed. -->
        <input
          class="la-input la-input-grow"
          type="text"
          readonly
          :value="defaultCwd"
          :title="canPickDefaultCwd ? defaultCwd : nativeNote"
          :placeholder="t('agent.settings.session.defaultCwdPlaceholder')"
          @click="canPickDefaultCwd && browseDefaultCwd()"
        />
        <button
          type="button"
          class="btn btn-sm btn-ghost la-browse"
          data-test="default-cwd-browse"
          :disabled="!canPickDefaultCwd || !!picking"
          :title="canPickDefaultCwd ? '' : nativeNote"
          @click="browseDefaultCwd"
        >
          <LoadingInline v-if="picking === 'cwd'" :label="t('agent.settings.picking')" />
          <template v-else>
            <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"
                 stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14"
                 v-html="actionIcon('folder')"></svg>
            {{ t('agent.settings.mapping.browse') }}
          </template>
        </button>
        <button v-if="defaultCwd" type="button" class="btn btn-sm btn-ghost" data-test="default-cwd-clear" :disabled="!!picking" @click="clearDefaultCwd">
          {{ t('common.clear') }}
        </button>
      </label>
      <p class="la-help-sm">{{ t('agent.settings.session.defaultCwdHint') }}</p>
      <span v-if="sessionSavedFlash" class="la-saved-flash">{{ t('agent.settings.session.saved') }}</span>
      <p v-if="sessionMsg" class="la-help-sm">{{ sessionMsg }}</p>
    </section>

    <!-- Templates -->
    <section v-if="canEditTemplates" class="card la-section" :class="{ 'sec-collapsed': isSecCollapsed('templates') }">
      <div class="card-head la-section-head sec-head">
        <span class="card-title la-section-title sec-toggle" @click="toggleSec('templates')"><svg class="card-title-icon la-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('file-text')"></svg>{{ t('agent.settings.templates.title') }}<svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></span>
        <!-- Loads into the editor rather than saving: an edited template is only replaced once
             the user presses save, so a misclick costs nothing. -->
        <button class="btn btn-xs btn-ghost" @click="loadDefaultTemplate">{{ t('agent.settings.templates.loadDefault') }}</button>
      </div>
      <textarea
        class="la-input la-textarea la-mono"
        rows="14"
        v-model="activeTemplateText"
        :placeholder="t('agent.settings.templates.placeholder')"
      ></textarea>
      <div class="la-template-foot">
        <button class="btn btn-xs btn-primary" :disabled="!activeTemplateText" @click="saveTemplate">{{ t('agent.settings.templates.save') }}</button>
        <span v-if="templateSavedFlash" class="la-saved-flash">{{ t('agent.settings.templates.saved') }}</span>
        <p v-if="templateMsg" class="la-help-sm la-template-msg">{{ templateMsg }}</p>
      </div>
    </section>

    <!-- What counts as deployed (IST-115-4): branches the user names, or the issue status. -->
    <section v-if="canRunSessions" class="card la-section" :class="{ 'sec-collapsed': isSecCollapsed('deployRule') }" data-test="deploy-rule">
      <div class="card-head la-section-head sec-head">
        <span class="card-title la-section-title sec-toggle" @click="toggleSec('deployRule')"><svg class="card-title-icon la-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('git-branch')"></svg>{{ t('agent.deployRule.title') }}<svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></span>
      </div>
      <p class="la-help-sm">{{ t('agent.deployRule.help') }}</p>
      <ul class="la-help-sm la-deploy-legend">
        <li><b>{{ t('agent.deployRule.byGit') }}</b> — {{ t('agent.deployRule.byGitHint') }}. {{ t('agent.deployRule.branchesHelp') }}</li>
        <li><b>{{ t('agent.deployRule.byStatus') }}</b> — {{ t('agent.deployRule.byStatusHint') }}</li>
      </ul>
      <!-- One row for the default, then one per project; a project left on 기본값 follows the first row. -->
      <div class="la-deploy-grid" data-test="deploy-grid">
        <span class="la-deploy-head">{{ t('agent.deployRule.project') }}</span>
        <span class="la-deploy-head">{{ t('agent.deployRule.rule') }}</span>
        <span class="la-deploy-head">{{ t('agent.deployRule.branches') }}</span>

        <span class="la-deploy-name">{{ t('agent.deployRule.default') }}</span>
        <select v-model="deployDefault.by" class="la-input la-input-sm" data-test="deploy-by-default">
          <option value="git">{{ t('agent.deployRule.byGit') }}</option>
          <option value="status">{{ t('agent.deployRule.byStatus') }}</option>
        </select>
        <input
          v-if="deployDefault.by === 'git'"
          v-model="deployDefault.branches"
          class="la-input la-mono"
          :placeholder="t('agent.deployRule.branchesPlaceholder')"
          :aria-label="t('agent.deployRule.branches')"
          data-test="deploy-branches-default"
        />
        <span v-else></span>

        <template v-for="{ p, row } in deployRows" :key="p.id">
          <span class="la-deploy-name" :title="p.name">{{ p.prefix }} · {{ p.name }}</span>
          <select v-model="row.mode" class="la-input la-input-sm" :data-test="'deploy-by-' + p.prefix">
            <option value="inherit">{{ t('agent.deployRule.inherit') }}</option>
            <option value="git">{{ t('agent.deployRule.byGit') }}</option>
            <option value="status">{{ t('agent.deployRule.byStatus') }}</option>
          </select>
          <input
            v-if="row.mode === 'git'"
            v-model="row.branches"
            class="la-input la-mono"
            :placeholder="t('agent.deployRule.branchesPlaceholder')"
            :aria-label="t('agent.deployRule.branches')"
            :data-test="'deploy-branches-' + p.prefix"
          />
          <span v-else></span>
        </template>
      </div>
      <p v-if="deployRuleState.branchesUnsupported" class="la-help-sm la-warn">{{ t('agent.deployRule.unsupported') }}</p>
      <div class="la-template-foot">
        <button class="btn btn-xs btn-primary" data-test="deploy-rule-save" @click="saveDeploy">{{ t('agent.deployRule.save') }}</button>
        <span v-if="deploySavedFlash" class="la-saved-flash">{{ t('agent.deployRule.saved') }}</span>
      </div>
    </section>

    <!-- What 에이전트 관리's next-step buttons send (IST-115-2). Kept in this browser, not on the
         app: the app's template store only holds the execute brief. -->
    <section v-if="canRunSessions" class="card la-section" :class="{ 'sec-collapsed': isSecCollapsed('nextSteps') }" data-test="next-step-templates">
      <div class="card-head la-section-head sec-head">
        <span class="card-title la-section-title sec-toggle" @click="toggleSec('nextSteps')"><svg class="card-title-icon la-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('file-text')"></svg>{{ t('agent.next.settings.title') }}<svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></span>
        <button class="btn btn-xs btn-ghost" @click="loadDefaultNextSteps">{{ t('agent.next.settings.loadDefault') }}</button>
      </div>
      <p class="la-help-sm">{{ t('agent.next.settings.help', { code: '{code}' }) }}</p>
      <label v-for="step in NEXT_STEPS" :key="step" class="la-next-step">
        <span class="la-next-step-label">{{ t('agent.next.step.' + step) }}</span>
        <textarea v-model="nextStepText[step]" class="la-input la-textarea" rows="3" :data-step="step"></textarea>
      </label>
      <div class="la-template-foot">
        <button class="btn btn-xs btn-primary" @click="saveNextSteps">{{ t('agent.next.settings.save') }}</button>
        <span v-if="nextStepsSavedFlash" class="la-saved-flash">{{ t('agent.next.settings.saved') }}</span>
      </div>
    </section>
    </div>

    <!-- right auto-detect column -->
    <aside v-if="canProbeRunners" class="card la-page-side" :class="{ 'sec-collapsed': isSecCollapsed('detected') }">
      <div class="card-head la-section-head sec-head">
        <span class="card-title la-section-title sec-toggle" @click="toggleSec('detected')"><svg class="card-title-icon la-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('search')"></svg>{{ t('agent.settings.runners.detected') }}<svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></span>
        <button class="btn btn-xs btn-ghost la-refresh" :disabled="probing" @click="onProbe" :title="t('agent.settings.runners.probe')">
          <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" :class="{ 'la-spin': probing }" v-html="actionIcon('refresh')"></svg>
        </button>
      </div>
      <p v-if="probing && !newCandidates.length" class="la-empty-text">{{ t('agent.settings.runners.probing') }}</p>
      <div v-else-if="newCandidates.length" class="la-candidates la-candidates-side">
        <div v-for="c in newCandidates" :key="`${c.kind}:${c.type}`" class="la-candidate">
          <div class="la-cand-head">
            <span class="la-kind" :class="'kind-' + c.kind">{{ c.kind === 'cli' ? 'CLI' : 'HTTP' }}</span>
            <span class="la-cand-name">{{ c.displayName }}</span>
            <span class="la-cand-type">{{ c.type }}</span>
          </div>
          <div class="la-cand-meta la-mono" :title="c.kind === 'cli' ? c.binaryPath : c.baseUrl">
            <template v-if="c.kind === 'cli'">{{ c.binaryPath }}</template>
            <template v-else>{{ c.baseUrl }}</template>
          </div>
          <div v-if="c.kind === 'cli' && c.versionOutput" class="la-cand-version">{{ c.versionOutput }}</div>
          <div v-else-if="c.kind === 'http'" class="la-cand-models">
            <span v-if="!c.models.length" class="la-cand-models-empty">{{ t('agent.settings.runners.modelsNone') }}</span>
            <template v-else>
              <span class="la-cand-models-count">{{ t('agent.settings.runners.modelsCount', { n: c.models.length }) }}</span>
              <span class="la-cand-models-preview">
                <span v-for="model in c.models.slice(0, 3)" :key="model" style="display: block;">{{ model }}</span>
                <span v-if="c.models.length > 3"> …</span>
              </span>
            </template>
          </div>
          <button class="btn btn-xs btn-primary" @click="adoptCandidate(c)">{{ t('agent.settings.runners.adopt') }}</button>
        </div>
      </div>
      <!-- Found, but already registered (RLY-5-99). Said rather than left blank: an empty panel
           after a scan reads as "nothing on this computer", which is the opposite of the truth. -->
      <p v-else-if="probedCandidates.length" class="la-empty-text">{{ t('agent.settings.runners.allRegistered') }}</p>
      <!-- A scan finished and found nothing, so the next step is installing one. -->
      <p v-else-if="scannedEmpty" class="la-empty-text" data-test="install-guide">
        {{ t('agent.settings.runners.installGuide.hint') }}
      </p>
      <p v-else-if="!needsConnect" class="la-empty-text">{{ t('agent.settings.runners.empty') }}</p>
      <!-- Always last, whatever the scan says: more agents can be installed next to the ones found,
           and the docs search needs no connection to this computer. A search rather than a
           document address, because guide pages can be edited, moved or deleted. -->
      <p class="la-help-sm">
        <RouterLink :to="AGENT_INSTALL_DOCS_SEARCH" class="la-install-link" data-test="install-guide-link">{{ t('agent.settings.runners.installGuide.link') }}</RouterLink>
      </p>
    </aside>
    </div>


    <!-- Manual add modal. -->
    <BaseModal
      v-if="showAdd"
      :title="t('agent.settings.manualModal.title')"
      :body-class="LA_MODAL_BODY"
      @close="showAdd = false"
    >
      <div class="la-radio-row">
        <label><input type="radio" v-model="manualKind" value="cli" /> {{ t('agent.settings.manualModal.cli') }}</label>
        <label><input type="radio" v-model="manualKind" value="http" /> {{ t('agent.settings.manualModal.http') }}</label>
      </div>
      <input class="la-input" v-model="manualName" :placeholder="t('agent.settings.manualModal.namePlaceholder')" />
      <select class="la-input" v-model="manualType">
        <option v-for="opt in manualTypeOptions" :key="opt" :value="opt">{{ opt }}</option>
      </select>
      <template v-if="manualKind === 'cli'">
        <input class="la-input la-mono" v-model="manualBinary" :placeholder="t('agent.settings.manualModal.binaryPlaceholder')" />
      </template>
      <template v-else>
        <input class="la-input la-mono" v-model="manualBaseUrl" :placeholder="t('agent.settings.manualModal.baseUrlPlaceholder')" />
        <input class="la-input la-mono" v-model="manualApiKey" :placeholder="t('agent.settings.manualModal.apiKeyPlaceholder')" />
      </template>
      <input class="la-input" v-model="manualModels" :placeholder="t('agent.settings.manualModal.modelsPlaceholder')" />
      <template v-if="manualKind === 'cli'">
        <label class="la-field-label">{{ t('agent.settings.manualModal.envLabel') }}</label>
        <textarea
          class="la-input la-textarea la-mono"
          rows="4"
          v-model="manualEnv"
          :placeholder="t('agent.settings.manualModal.envPlaceholder')"
        ></textarea>
      </template>

      <template #footer="{ close }">
        <button class="btn btn-sm btn-ghost" @click="close()">{{ t('agent.settings.manualModal.cancel') }}</button>
        <button class="btn btn-sm btn-primary" :disabled="!manualName" @click="submitManual">{{ t('agent.settings.manualModal.add') }}</button>
      </template>
    </BaseModal>

    <!-- Env editor modal (per CLI runner) -->
    <BaseModal
      v-if="envEditing"
      :title="t('agent.settings.envModal.title', { name: envEditing.name })"
      :body-class="LA_MODAL_BODY"
      @close="closeEnvEditor"
    >
      <p class="la-help-sm">{{ t('agent.settings.envModal.help') }}</p>
      <textarea
        class="la-input la-textarea la-mono"
        rows="10"
        v-model="envEditingText"
        :placeholder="t('agent.settings.envModal.placeholder')"
      ></textarea>

      <template #footer="{ close }">
        <button class="btn btn-sm btn-ghost" @click="close()">{{ t('agent.settings.envModal.cancel') }}</button>
        <button class="btn btn-sm btn-primary" @click="saveEnvEditor">{{ t('agent.settings.envModal.save') }}</button>
      </template>
    </BaseModal>

    <!-- Model editor modal (per runner) -->
    <BaseModal
      v-if="modelEditing"
      :title="t('agent.settings.modelModal.title', { name: modelEditing.name })"
      :body-class="LA_MODAL_BODY"
      @close="closeModelEditor"
    >
      <p class="la-help-sm">
        <template v-if="appRunsServer(modelEditing)">{{ t('agent.settings.modelModal.helpAppRun') }}</template>
        <template v-else>{{ t('agent.settings.modelModal.help') }}<template v-if="modelEditing.kind === 'http'">{{ t('agent.settings.modelModal.helpHttp') }}</template></template>
      </p>

      <!-- The list, not a text box (RLY-5-73). What an endpoint offers is knowable, and typing a
           model id from memory is how a runner ends up dispatching to a name that does not exist. -->
      <div v-if="modelAvailable.length" class="la-model-list">
        <label v-for="model in modelAvailable" :key="model" class="la-model-row">
          <input type="checkbox" :checked="modelChosen.has(model)" :disabled="appRunsServer(modelEditing)" @change="toggleModel(model)" />
          <span class="la-mono la-model-name">{{ model }}</span>
        </label>
      </div>
      <p v-else class="la-empty-text">
        {{ modelReloading ? t('agent.settings.modelModal.reloading') : t('agent.settings.modelModal.noneKnown') }}
      </p>
      <p v-if="modelNote" class="la-help-sm">{{ modelNote }}</p>
      <p v-if="!appRunsServer(modelEditing)" class="la-help-sm">{{ t('agent.settings.modelModal.chosenCount', { n: modelChosen.size }) }}</p>

      <!-- IST-111 — where a new conversation on this runner starts; a project's own effort wins. -->
      <label v-if="runnerEfforts(modelEditing).length" class="la-model-effort">
        <span>{{ t('agent.settings.modelModal.effortLabel') }}</span>
        <select class="la-input la-input-sm" v-model="modelEffort" data-test="runner-effort">
          <option value="">{{ t('agent.settings.runners.effortDefault') }}</option>
          <option v-for="e in runnerEfforts(modelEditing)" :key="e" :value="e">{{ t(`agent.effort.${e}`) }}</option>
        </select>
      </label>
      <p v-if="runnerEfforts(modelEditing).length" class="la-help-sm">{{ t('agent.settings.runners.effortHint') }}</p>

      <!-- IST-111 — the permission a new conversation starts in when none is picked for it. Our
           mode names are the launch-flag protocols'; an ACP agent names its own, so none here. -->
      <label v-if="runnerTakesModes(modelEditing)" class="la-model-effort">
        <span>{{ t('agent.settings.modelModal.modeLabel') }}</span>
        <select class="la-input la-input-sm" v-model="modelMode" data-test="runner-mode">
          <option v-for="m in PERMISSION_MODES" :key="m" :value="m">
            {{ m ? t(`agent.permission.${m}`) : t('agent.settings.runners.effortDefault') }}
          </option>
        </select>
      </label>
      <p v-if="runnerTakesModes(modelEditing)" class="la-help-sm">{{ t('agent.settings.modelModal.modeHint') }}</p>

      <!-- A proxy that lists nothing, and every CLI but claude, still need a way in. -->
      <div v-if="!appRunsServer(modelEditing)" class="la-model-custom">
        <input
          class="la-input la-input-sm la-mono la-input-grow"
          v-model="modelCustom"
          :placeholder="t('agent.settings.modelModal.customPlaceholder')"
          @keydown.enter.prevent="addCustomModel"
        />
        <button class="btn btn-sm btn-ghost" :disabled="!modelCustom.trim()" @click="addCustomModel">
          {{ t('agent.settings.modelModal.customAdd') }}
        </button>
      </div>

      <template #footer="{ close }">
        <button class="btn btn-sm btn-ghost" :disabled="modelReloading" @click="reloadHttpModels">
          {{ modelReloading ? t('agent.settings.modelModal.reloading') : t('agent.settings.modelModal.reloadHttp') }}
        </button>
        <button class="btn btn-sm btn-ghost" @click="close()">{{ t('agent.settings.modelModal.cancel') }}</button>
        <button v-if="!appRunsServer(modelEditing)" class="btn btn-sm btn-primary" @click="saveModelEditor">{{ t('agent.settings.modelModal.save') }}</button>
      </template>
    </BaseModal>

    <!-- Same dialog as on the pairing screen. Both layouts can now ask for a connection, so both
         have to be able to open it (RLY-5-95). -->
    <RelayConnectDialog v-if="relayDialogOpen" @close="onConnectDialogClose" />
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { actionIcon } from '@/utils/uiIcons'
import { invoke as tauriInvoke, isTauri } from '@/utils/tauri'
import { useAgentTargetStore } from '@/stores/agentTargetStore'
import { useGitGraphStore } from '@/stores/gitGraphStore'
import BaseModal from '@/components/BaseModal.vue'
import LoadingInline from '@/components/LoadingInline.vue'
import { get } from '@/api/client'
import RelayConnectDialog from '@/components/RelayConnectDialog.vue'
import RelayDeviceList from '@/components/RelayDeviceList.vue'
import { useRelayPairingStore } from '@/stores/relayPairingStore'
import { useDialog } from '@/stores/dialogStore'
import {
  AppWindowError,
  RECONNECTABLE_REASONS,
  readRemoteState,
  revokePairedBrowser,
  setRemoteAccess,
  type AppWindowReason,
  type AppWindowRemoteState,
} from '@/agent/relay/appWindow'
import { agentErrorMessage } from '@/utils/agentErrorMessage'

// The body layout the three settings modals share (BaseModal's body sits outside this file's style scope).
const LA_MODAL_BODY = 'overflow-y-auto flex flex-col gap-3 pt-4 px-5 pb-5'

const { t } = useI18n()
import { useIssueStore } from '@/stores/issueStore'
import { useOrgStore } from '@/stores/orgStore'
import { useAgentAskStore } from '@/stores/agentAskStore'
import { useAgentNotifyStore } from '@/stores/agentNotifyStore'
import { openPalette, paletteHotkeyLabel } from '@/composables/useCommandPalette'
import type { Project } from '@/types/issue'
import {
  type Candidate,
  type Runner,
  type CliRunner,
  type HttpRunner,
  type ProjectMapping,
  type TestResult,
  type CliType,
  type HttpType,
  listRunners,
  addRunner,
  updateRunner,
  removeRunner,
  testRunner,
  listRunnerModels,
  listProjectMappings,
  setProjectMapping,
  removeProjectMapping,
  readTemplate,
  readDefaultTemplate,
  writeTemplate,
  CLI_PRESET_DEFAULTS,
  CLI_MODEL_SUGGESTIONS,
  HTTP_PRESET_DEFAULTS,
  parseEnvText,
  stringifyEnv,
  probeCache,
  refreshProbeCache,
  ensureProbeCache,
  getSessionSettings,
  setSessionSettings,
  pickFolder,
  pickDefaultCwd,
  registerProjectRoot,
} from '@/utils/localAgent'
import { useCollapsibleSections } from '@/composables/useCollapsibleSections'
import { effortLevelsFor, PERMISSION_MODES } from '@/stores/agentSessionStore'
import { NEXT_STEPS, readNextStepTemplates, writeNextStepTemplates, type NextStep } from '@/utils/agentNextStep'
import { deploySettings, deployRuleState, parseBranches, saveDeploySettings, type DeployBy, type DeploySettings } from '@/utils/deployRule'

// Sections fold away like the other settings pages (styles: main.scss).
const { isSecCollapsed, toggleSec } = useCollapsibleSections('local-agent-collapsed')

interface PendingMapping extends ProjectMapping {
  savedPrefix?: boolean
}

/**
 * What this page may configure, read off the chosen execution target (RLY-2-10).
 *
 * `isTauri()` used to gate the whole screen, which conflated two questions: whether an agent is
 * reachable at all, and whether *this window* is the one allowed to perform a native action. The
 * first is `supports(feature)`. The second is still a shell question — a `native` feature is one
 * only the target computer's own window may perform, and a browser paired to the relay app is not
 * that window; the relay app's own settings window is (design §3, README §3.2).
 */
const targetStore = useAgentTargetStore()
const onTargetComputer = computed(
  () => isTauri() && targetStore.selected?.kind === 'tauri',
)
function nativeReady(feature: Parameters<typeof targetStore.supports>[0]): boolean {
  const support = targetStore.supports(feature)
  return support === 'direct' || (support === 'native' && onTargetComputer.value)
}
const canListRunners = computed(() => targetStore.supports('runners') !== 'unsupported')
/**
 * Registering and editing a runner (RLY-3-1).
 *
 * This used to be `nativeReady('runnerSecrets')`, which meant "only in the target computer's own
 * window". That was true before `runners.add`/`update` existed; it is not now. The commands are
 * `direct` to *call*, and the native confirmation happens **inside** the call, on the target
 * computer, for the definitions that need one — a custom command line, an environment variable
 * that is not credential shaped, an unfamiliar base URL. So the form is usable from a browser and
 * the user is told in advance where the question will appear (`runnerNativeNote`).
 */
const canEditRunners = computed(() => targetStore.supports('runners') === 'direct')
/** Discovery reads the target machine (`runners.probe`); its answer carries no paths. */
const canProbeRunners = computed(() => nativeReady('runnerDiscovery'))
/**
 * The chooser this window can put up itself, and hand a path to.
 *
 * Still `nativeReady`: only a shell that owns the disk can answer with a directory. The default
 * working folder needs exactly that — `settings.put` carries no `defaultCwd` (design §5 keeps
 * absolute paths off the protocol), so there is no relay road for it and a button offered over one
 * would fail on click.
 */
const canPickFolder = computed(() => nativeReady('folderPick'))
/**
 * Giving a project mapping its checkout, which is a different question (RLY-5-53).
 *
 * The dialog belongs to the target computer either way; what changed is that the browser may now
 * *ask* for it (`workspace.register-root` carries no path, so asking grants nothing). Gated on the
 * target being this machine: a remote one would open a dialog where nobody is sitting, so it keeps
 * the note that says where to finish the job.
 */
const canPickProjectRoot = computed(
  () =>
    canPickFolder.value ||
    (targetStore.selected?.kind === 'relay-local' &&
      targetStore.supports('folderPick') !== 'unsupported'),
)
/**
 * The default working folder (RLY-5-122) — the same question as a project's checkout: a folder
 * dialog on this machine, put up by this window or asked of the app (`settings.pick-default-cwd`).
 * It used to be `canPickFolder` alone, which left the button dead on every relay target even though
 * the dialog would open right here.
 */
const canPickDefaultCwd = computed(() => canPickProjectRoot.value)
const canEditProjects = computed(() => targetStore.supports('projects') === 'direct')
/**
 * Session defaults are their own capability now (RLY-3-1). They used to be read off `projects`,
 * which hid the whole card on a relay target that has `settings.get` but no project mappings.
 */
const canEditSessionSettings = computed(() => targetStore.supports('settings') === 'direct')
const canRunSessions = computed(() => targetStore.supports('session') !== 'unsupported')
const canEditTemplates = computed(() => targetStore.supports('templates') === 'direct')
/** Anything to show at all. With nothing configurable the page is the pairing screen. */
const canConfigure = computed(
  () => canListRunners.value || canEditTemplates.value || canEditProjects.value,
)

const nativeNote = computed(() => t('agent.target.needsTargetComputer'))
/**
 * A target that is another computer reached over the relay (RLY-3-8).
 *
 * `relay-local` is a relay on this same machine; it is still the relay's own credential store and
 * its own login, so the MCP note applies there too. What it is *not* is the desktop shell
 * (`tauri`), whose MCP token this page's own login already produced.
 */
const isRelayTarget = computed(() => targetStore.selected?.kind === 'relay-local')
/** 설정됨 / 로그인 필요 / 확인 중 — the three honest answers, never a silent blank. */
const mcpStatusNote = computed(() => {
  if (mcpConfigured.value === null) return t('agent.settings.session.mcpUnknown')
  return mcpConfigured.value
    ? t('agent.settings.session.mcpConfigured')
    : t('agent.settings.session.mcpNeedsLogin')
})
/**
 * Shown above the runner form on a target whose secrets are somebody else's window.
 *
 * Not a refusal — the form works. It is where the question will appear, said before the user
 * presses save rather than after a dialog they cannot see swallows the request.
 */
const runnerNativeNote = computed(() =>
  canEditRunners.value && targetStore.supports('runnerSecrets') === 'native' && !onTargetComputer.value
    ? t('agent.settings.runners.nativeConfirmNote')
    : '',
)

const issueStore = useIssueStore()
const orgStore = useOrgStore()

const runners = ref<Runner[]>([])
const mappings = ref<PendingMapping[]>([])
/**
 * RLY-5-123 — the lists are still on their way. Over a relay the answer can take seconds, and an
 * empty list meanwhile says "none registered", which nobody checked.
 *
 * Up from the start, not from when the lists are asked for: the screen first asks the target what
 * it supports (`targetStore.refresh`, a relay round trip of its own), and the cards are already
 * drawn from the last answer while it waits. `onMounted` takes them down however that ends.
 */
const runnersLoading = ref(true)
const mappingsLoading = ref(true)
/**
 * Which folder chooser has been asked for and not answered yet: `'cwd'` or `pickKey(m)`.
 *
 * Over a relay the dialog opens on the target computer and can take seconds to appear. A second
 * click meanwhile queued a second dialog behind the first, and the first answer to come back landed
 * on whichever row asked last. So one at a time: every browse control waits for the one in flight,
 * and the one that was clicked says what it is waiting for.
 */
const picking = ref<string | null>(null)
/** Rows whose save has been sent and not answered, by `mappingKey`. */
const savingMappings = ref<Set<string>>(new Set())
const _cache = probeCache()
const probedCandidates = _cache.items
const probing = _cache.loading
const testResults = ref<Record<string, TestResult>>({})
const error = ref('')

// One template now — the design/execute split is gone, so the tabs that chose between them are too.
const activeTemplateText = ref('')
const templateMsg = ref('')
let templateLoaded = false

/** Puts the shipped template in the editor. Nothing is written until save is pressed. */
async function loadDefaultTemplate() {
  templateMsg.value = ''
  try {
    activeTemplateText.value = await readDefaultTemplate()
    templateMsg.value = t('agent.settings.templates.defaultLoaded')
  } catch (e) {
    templateMsg.value = t('agent.settings.templates.loadFailed', { error: String(e) })
  }
}

async function ensureTemplateLoaded() {
  if (templateLoaded) return
  try {
    activeTemplateText.value = await readTemplate()
    templateLoaded = true
  } catch (e) {
    templateMsg.value = t('agent.settings.templates.loadFailed', { error: String(e) })
  }
}

const showAdd = ref(false)
const manualKind = ref<'cli' | 'http'>('cli')
const manualType = ref<string>('claude')
const manualName = ref('')
const manualBinary = ref('')
const manualBaseUrl = ref('')
const manualApiKey = ref('')
const manualModels = ref('')
const manualEnv = ref('')

const envEditing = ref<CliRunner | null>(null)
const envEditingText = ref('')

const modelEditing = ref<Runner | null>(null)
/** The runner's default thinking effort as edited in the model popup (IST-111). '' = CLI default. */
const modelEffort = ref('')
/** The runner's default permission mode as edited in the model popup (IST-111). '' = CLI default. */
const modelMode = ref('')
/** Every model this runner could be given, discovered where that is possible (RLY-5-73). */
const modelAvailable = ref<string[]>([])
/** The ones that will be offered in the dispatch picker — a subset of the list above. */
const modelChosen = ref<Set<string>>(new Set())
/** One model id typed by hand, for a proxy that lists none and a CLI nobody documents. */
const modelCustom = ref('')
const modelReloading = ref(false)
const modelNote = ref('')

const manualTypeOptions = computed<string[]>(() =>
  manualKind.value === 'cli'
    ? (Object.keys(CLI_PRESET_DEFAULTS) as string[])
    : (Object.keys(HTTP_PRESET_DEFAULTS) as string[]),
)

/**
 * Prefixes already mapped *in the active org*.
 *
 * The picker only ever offers this org's projects, so a mapping belonging to another org
 * must not exclude anything here — two organizations can each have a DEV project, and each
 * deserves its own mapping.
 */
function usedPrefixes(exclude?: PendingMapping): Set<string> {
  return new Set(
    mappings.value
      .filter((m) => m !== exclude && isActiveOrg(m))
      .map((m) => m.prefix)
      .filter(Boolean),
  )
}

const availableProjects = computed<Project[]>(() => {
  const used = usedPrefixes()
  return issueStore.projects.filter((p) => !used.has(p.prefix))
})

function availableProjectsFor(current: PendingMapping): Project[] {
  const used = usedPrefixes(current)
  return issueStore.projects.filter((p) => !used.has(p.prefix))
}

/**
 * Display name for a mapped prefix, or '' when it cannot be resolved.
 *
 * Mappings are local settings and list every project the machine has ever mapped, while
 * issueStore.projects only holds the active org's. A prefix from another org therefore has
 * no name here — returning the prefix instead would render as "FON · FON".
 */
function projectName(prefix: string): string {
  const name = issueStore.projects.find((p) => p.prefix === prefix)?.name
  return name && name !== prefix ? name : ''
}
/** Whether a mapping belongs to the org currently in context. */
function isActiveOrg(m: PendingMapping): boolean {
  // Strict. A mapping with no org does not belong to this one — it belongs to none, and treating
  // "unknown" as "mine" is what made the setup check pass while the list showed rows the
  // organization had never registered.
  return m.orgId === orgStore.activeOrgId
}

/**
 * Only this organization's mappings are listed.
 *
 * The full set is kept in `mappings` — another org's rows still exist on this machine and are
 * still what that org resolves against, so they are hidden rather than dropped. Showing them all
 * meant a settings screen for one organization listing checkouts belonging to another, with no
 * action available for them.
 *
 * A mapping with no org at all is not shown either: it belongs to no organization, so there is no
 * screen it belongs on. Re-adding it here stamps it with the current one.
 */
const visibleMappings = computed(() => mappings.value.filter(isActiveOrg))

/** Index in the full list. The rendered list is filtered, so its own index means nothing. */
function indexOfMapping(m: PendingMapping): number {
  return mappings.value.findIndex((x) => x === m)
}

// Prefix alone is not unique across orgs, and an unsaved row has none.
let mappingKeySeq = 0
const mappingKeys = new WeakMap<object, string>()
function mappingKey(m: PendingMapping): string {
  let k = mappingKeys.get(m)
  if (!k) {
    k = `m${++mappingKeySeq}`
    mappingKeys.set(m, k)
  }
  return k
}

function orgTagTitle(m: PendingMapping): string {
  return isActiveOrg(m)
    ? t('agent.settings.mapping.orgCurrent', { org: m.orgName })
    : t('agent.settings.mapping.orgOther', { org: m.orgName })
}

function projectColor(prefix: string): string {
  return issueStore.projects.find((p) => p.prefix === prefix)?.color ?? 'var(--neutral-200)'
}

async function loadAll() {
  // Both flags up front: the mappings are asked for only after the runners answer, and until then
  // their card would say "매핑이 없습니다" about a list nobody has asked for yet.
  mappingsLoading.value = canEditProjects.value
  runnersLoading.value = canListRunners.value
  if (canListRunners.value) {
    try {
      runners.value = await listRunners()
    } catch (e) {
      error.value = String(e)
    } finally {
      runnersLoading.value = false
    }
  }
  // Asked for separately: `listProjectMappings` throws on a target that has no such command, and
  // one shared try block let that take the runner list down with it.
  if (!canEditProjects.value) return
  mappingsLoading.value = true
  try {
    const loaded = await listProjectMappings()
    mappings.value = loaded.map((m) => ({ ...m, savedPrefix: true }))
  } catch (e) {
    error.value = String(e)
  } finally {
    mappingsLoading.value = false
  }
}

async function onProbe() {
  error.value = ''
  try {
    await refreshProbeCache()
  } catch (e) {
    error.value = probeError(e)
  }
}

/**
 * Why the discovery could not run (RLY-5-90).
 *
 * Two bugs met on this line. The key `agent.settings.errors.probeFailed` **did not exist**, so the
 * screen printed the key itself; and even translated, "찾지 못했습니다: RelayError…" says
 * nothing a user can act on. The usual reason is not a failure to look — it is that this browser's
 * registration is gone (revoked in the app), and `agentErrorMessage` already turns that into the
 * sentence that says so. The generic line stays for anything it does not recognise.
 */
function probeError(e: unknown): string {
  if (relayStore.appState === 'forgotten') {
    return t('agent.relay.error.CONNECTION_REVOKED')
  }
  // The app's own word beats the transport's code (RLY-5-94). A revoked browser's call can fail as
  // `DISCONNECTED`, whose sentence sends the user to check whether the app is running — and the app
  // is running, it just does not know this browser any more. `forgotten` is that answer, and when
  // we have it the sentence should be the one about connecting again.
  const mapped = agentErrorMessage(e)
  return mapped && mapped !== String(e)
    ? mapped
    : t('agent.settings.errors.probeFailed', { error: String(e) })
}

// Shown once, the first time a runner exists to talk to.
//
// Registering a runner is the whole prerequisite for the agent conversation, and nothing on this
// screen says where that conversation lives — it is behind a keystroke in a palette, with no
// button of its own since the floating one was removed. Someone who finishes here and closes the
// screen has no way to find out.
const AGENT_INTRO_KEY = 'it-agent-intro-seen'
// Testing allowance: seeing it once means one chance to catch anything wrong with it. Set back
// to 1 when the flow is settled — a tip that keeps returning reads as a bug.
const AGENT_INTRO_MAX = 2

async function offerConversationOnce() {
  const shown = Number(localStorage.getItem(AGENT_INTRO_KEY) || 0)
  if (shown >= AGENT_INTRO_MAX) return
  const agent = useAgentAskStore()
  // The runner just registered is not in the cached answer, and an HTTP runner cannot host a
  // conversation at all — so ask rather than assume the addition changed anything.
  await agent.recheckConfigured()
  if (!agent.runners.length) return
  localStorage.setItem(AGENT_INTRO_KEY, String(shown + 1))
  // A card rather than a modal: finishing setup is not the moment to take the screen away, and
  // this is an offer, not a question. It waits until it is opened or dismissed.
  useAgentNotifyStore().notice({
    source: 'palette',
    title: t('agent.settings.introDialog.title'),
    body: t('agent.settings.introDialog.message', { key: paletteHotkeyLabel() }),
    action: () => {
      agent.beginConversation()
      openPalette()
    },
  })
}

async function adoptCandidate(c: Candidate) {
  try {
    const r: Runner =
      c.kind === 'cli'
        ? { ...CLI_PRESET_DEFAULTS[c.type], id: '', name: c.displayName, binary: c.binaryPath, env: {} }
        : { ...HTTP_PRESET_DEFAULTS[c.type], id: '', name: c.displayName, baseUrl: c.baseUrl, models: c.models }
    const added = await addRunner(r)
    runners.value = [...runners.value, added]
    // The cache is what the probe found on this computer, and adopting does not change that
    // (RLY-5-100). It used to be edited here, which made the panel's picture drift from the
    // machine: delete the runner again and its candidate stayed gone until a re-probe, and after
    // deleting every runner but one the panel claimed everything found was registered. `runners`
    // decides what is offered now, so the list is right the moment either side changes.
    await offerConversationOnce()
  } catch (e) {
    const mapped = agentErrorMessage(e)
    error.value =
      mapped && mapped !== String(e)
        ? mapped
        : t('agent.settings.errors.adoptFailed', { error: String(e) })
  }
}

function openAddDialog() {
  showAdd.value = true
  manualKind.value = 'cli'
  manualType.value = 'claude'
  manualName.value = ''
  manualBinary.value = ''
  manualBaseUrl.value = ''
  manualApiKey.value = ''
  manualModels.value = ''
  manualEnv.value = ''
}

function envCount(r: Runner): number {
  if (r.kind !== 'cli') return 0
  // A relay target sends the count, not the map: environment key names do not cross the protocol
  // (README §3.2). `env` is authoritative when it is there, which is the desktop shell's case.
  if (r.env) return Object.keys(r.env).length
  return r.envCount ?? 0
}

/**
 * Whether a credential is configured — never which one.
 *
 * `hasApiKey` is what a relay target answers; the desktop shell hands back the stored runner with
 * the secret replaced by a placeholder, so a non-empty `apiKey` means the same thing there.
 */
function hasApiKey(r: Runner): boolean {
  if (r.hasApiKey === true) return true
  return r.kind === 'http' && !!r.apiKey
}

function openEnvEditor(r: CliRunner) {
  envEditing.value = r
  envEditingText.value = stringifyEnv(r.env)
}

function closeEnvEditor() {
  envEditing.value = null
  envEditingText.value = ''
}

async function saveEnvEditor() {
  if (!envEditing.value) return
  const target = envEditing.value
  const env = parseEnvText(envEditingText.value)
  try {
    const updated = await updateRunner(target.id, { ...target, env })
    const idx = runners.value.findIndex((x) => x.id === target.id)
    if (idx >= 0) runners.value.splice(idx, 1, updated)
    closeEnvEditor()
  } catch (e) {
    error.value = t('agent.settings.envModal.saveFailed', { error: String(e) })
  }
}

/**
 * The models a runner could be given, without asking anything (RLY-5-73).
 *
 * An HTTP runner's endpoint is the authority and the probe is what reads it — on a relay target the
 * endpoint is `localhost` **on the other computer**, so the browser cannot ask it and the app must.
 * The preset's own list is added for the one vendor whose models are fixed and published
 * (`anthropic`), and a CLI runner has `CLI_MODEL_SUGGESTIONS` — the documented aliases, which is
 * every list that exists for those.
 */
/**
 * What discovery found that is not registered yet (RLY-5-99).
 *
 * Adding an already-registered runner is now answered with the registration that exists, so the
 * 등록 button on a row like that would do nothing visible — and before that it wrote a second,
 * byte-identical row, which is how the picker came to offer "Claude Code" twice with no way to
 * tell them apart. Offering only what is new is the honest list.
 *
 * What "already registered" means depends on what travelled (RLY-5-101). Over the relay **no path
 * does** — design §5 keeps the machine's paths off the wire in both directions, so a candidate's
 * `binaryPath` and a runner's `binary` are both `''` there, and the only identity is the type. The
 * first version of this compared the two paths, and `'' === ''` made every candidate look like the
 * one registered runner: delete all but one and the panel said everything was registered. Where a
 * path is present on both sides (the desktop shell) it still decides, so two installs of one CLI at
 * different paths are still two rows — that is a setup people really have. A runner registered by
 * bare name (`claude`, typed into the manual dialog) is the install discovery found on PATH.
 */
const newCandidates = computed<Candidate[]>(() =>
  (probedCandidates.value || []).filter((c) => !registeredAlready(c)),
)

function registeredAlready(c: Candidate): boolean {
  if (c.kind === 'http') {
    return runners.value.some((r) => r.kind === 'http' && sameBaseUrl(r.baseUrl, c.baseUrl))
  }
  return runners.value.some(
    (r) => r.kind === 'cli' && r.type === c.type && sameInstall(r.binary, c.binaryPath),
  )
}

/** Same install, given whatever the two sides know about where it is. */
function sameInstall(registered: string, found: string): boolean {
  if (!registered || !found) return true
  if (registered === found) return true
  const base = (p: string) => p.split(/[\\/]/).pop() ?? p
  return !registered.includes('/') && !registered.includes('\\') && registered === base(found)
}

function knownModelsFor(r: Runner): string[] {
  if (r.kind === 'cli') return CLI_MODEL_SUGGESTIONS[r.type] ?? []
  const preset = HTTP_PRESET_DEFAULTS[r.type]?.models ?? []
  const sameEndpoint = (probedCandidates.value || []).filter(
    (c) => c.kind === 'http' && sameBaseUrl(c.baseUrl, r.baseUrl),
  ) as { models: string[] }[]
  return [...preset, ...sameEndpoint.flatMap((c) => c.models)]
}

/** `http://x:1/v1` and `http://x:1/v1/` are one endpoint; a trailing slash is not a difference. */
function sameBaseUrl(a: string, b: string): boolean {
  return a.replace(/\/$/, '') === b.replace(/\/$/, '')
}

/** Sorted, deduplicated, and with what the runner already has kept even if nothing offers it now. */
/**
 * The models a project mapping can default to (RLY-5-105).
 *
 * Those of the runner the row names — or, when it names none, of the runner a session would start
 * on — as that runner's model editor saved them. A CLI runner nobody has edited offers its
 * documented aliases, the same stand-in the model editor and the palette use. A model the row
 * already holds stays listed even if the runner no longer declares it, so opening the page does
 * not silently change a saved mapping.
 */
function mappingModels(m: PendingMapping): string[] {
  const list = runnerModelsOf(m.defaultRunnerId || defaultRunnerId.value)
  return m.defaultModel && !list.includes(m.defaultModel) ? [...list, m.defaultModel] : list
}

function runnerModelsOf(runnerId: string): string[] {
  const runner = runners.value.find((r) => r.id === runnerId)
  if (!runner) return []
  if (runner.models.length) return runner.models
  return runner.kind === 'cli' ? (CLI_MODEL_SUGGESTIONS[runner.type] ?? []) : []
}

/** Whether a runner takes our permission mode names (IST-111) — the launch-flag protocols do. */
function runnerTakesModes(r: Runner): boolean {
  return r.kind === 'cli' && (r.protocol === 'stream-json' || r.protocol === 'app-server')
}

/** Efforts a runner takes (IST-111), from the protocol the target computer reports for it. */
function runnerEfforts(r: Runner): string[] {
  return effortLevelsFor(r.kind === 'cli' ? r.protocol : null)
}

/** Efforts the runner a project's conversations would start on takes. A held value stays listed. */
function mappingEfforts(m: PendingMapping): string[] {
  const runner = runners.value.find((r) => r.id === (m.defaultRunnerId || defaultRunnerId.value))
  const list = runner ? runnerEfforts(runner) : []
  return list.length && m.defaultEffort && !list.includes(m.defaultEffort) ? [...list, m.defaultEffort] : list
}

/** Like `dropForeignModel`: a level the newly picked runner does not take is cleared. */
function dropForeignEffort(m: PendingMapping) {
  const runner = runners.value.find((r) => r.id === (m.defaultRunnerId || defaultRunnerId.value))
  if (m.defaultEffort && !(runner ? runnerEfforts(runner) : []).includes(m.defaultEffort)) {
    m.defaultEffort = undefined
  }
}

/** A model belongs to its runner: switching the runner clears one the new runner does not have. */
function dropForeignModel(m: PendingMapping) {
  if (m.defaultModel && !runnerModelsOf(m.defaultRunnerId || defaultRunnerId.value).includes(m.defaultModel)) {
    m.defaultModel = ''
  }
}

function mergeModels(...lists: string[][]): string[] {
  const seen = new Set<string>()
  for (const list of lists) {
    for (const model of list) {
      const name = model.trim()
      if (name) seen.add(name)
    }
  }
  // A proxy in front of several vendors answers in whatever order its upstreams did. Sorted, the
  // families group together; `numeric` so gpt-5.4 sorts before gpt-5.10 rather than after it.
  return [...seen].sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }))
}

/** The placeholder address of a runner whose server the app itself runs (`managed_http`). */
const APP_RUN_BASE_URL = 'http://127.0.0.1:9/v1'

/**
 * A runner whose server the app starts and stops — the built-in model. Its address is a placeholder
 * that answers nothing, and only the app writes its record: the models are the ones added in the
 * app's own settings window, so this screen shows them and does not edit them.
 */
function appRunsServer(r: Runner): boolean {
  return r.kind === 'http' && ((r.type as string) === 'localmodel' || sameBaseUrl(r.baseUrl, APP_RUN_BASE_URL))
}

/**
 * The models of an app-run runner, read again from the app.
 *
 * The runner list is read again first: models added in the app after this page loaded are in the
 * record there, not in the copy this page holds. `runners.models` answers the same list on apps
 * that support it for this kind; an app that answers nothing (or does not know the command) leaves
 * the record's list as the answer.
 */
async function askAppRunModels(r: Runner) {
  modelReloading.value = true
  modelNote.value = ''
  try {
    let record = r
    try {
      const fresh = await listRunners()
      runners.value = fresh
      record = fresh.find((x) => x.id === r.id) ?? r
    } catch {
      // The copy this page holds is still the best answer there is.
    }
    let answered: string[] = []
    try {
      answered = await listRunnerModels(r.id)
    } catch {
      // An app without the command for this kind: the record's list stands.
    }
    if (modelEditing.value?.id !== r.id) return
    const models = mergeModels(record.models, answered)
    modelAvailable.value = models
    modelChosen.value = new Set(models)
    if (!models.length) modelNote.value = t('agent.settings.modelModal.noneAppRun')
  } finally {
    if (modelEditing.value?.id === r.id) modelReloading.value = false
  }
}

function openModelEditor(r: Runner) {
  modelEditing.value = r
  modelNote.value = ''
  modelCustom.value = ''
  // Chosen is what the runner holds today; available is that plus everything we can discover, so a
  // model the endpoint has stopped offering is still visible as a *checked* row rather than
  // disappearing from a list the user is about to save.
  modelChosen.value = new Set(r.models)
  modelAvailable.value = mergeModels(r.models, knownModelsFor(r))
  modelEffort.value = (r.kind === 'cli' && r.defaultEffort) || ''
  modelMode.value = (r.kind === 'cli' && r.defaultMode) || ''
  if (appRunsServer(r)) {
    modelAvailable.value = mergeModels(r.models)
    void askAppRunModels(r)
    return
  }
  // A CLI runner may be able to answer for itself (RLY-5-74) — codex does. Asked every time the
  // editor opens, because the catalogue is the account's and changes without this app noticing.
  if (r.kind === 'cli') {
    void askRunnerModels(r)
    return
  }
  // The probe may never have run in this window, and its answer is the endpoint's list. `ensure`
  // rather than `refresh` so opening the editor does not rescan every port each time; the button
  // in the footer is the way to force a fresh read.
  void ensureProbeCache()
    .then(() => {
      if (modelEditing.value?.id === r.id) {
        modelAvailable.value = mergeModels(modelAvailable.value, knownModelsFor(r))
      }
    })
    .catch(() => {
      // A probe that cannot run says nothing about the models; the list stays as it was and the
      // reload button is still there.
    })
}

function closeModelEditor() {
  modelEditing.value = null
  modelAvailable.value = []
  modelChosen.value = new Set()
  modelCustom.value = ''
  modelNote.value = ''
  modelReloading.value = false
}

function toggleModel(model: string) {
  const next = new Set(modelChosen.value)
  if (!next.delete(model)) next.add(model)
  modelChosen.value = next
}

/** Adds a model nothing offered. Checked straight away — typing it is the choosing. */
function addCustomModel() {
  const name = modelCustom.value.trim()
  if (!name) return
  modelAvailable.value = mergeModels(modelAvailable.value, [name])
  modelChosen.value = new Set([...modelChosen.value, name])
  modelCustom.value = ''
}

async function saveModelEditor() {
  if (!modelEditing.value || appRunsServer(modelEditing.value)) return
  const target = modelEditing.value
  // In the order shown, so the dispatch picker lists them the way this screen did.
  const models = modelAvailable.value.filter((m) => modelChosen.value.has(m))
  try {
    const updated = await updateRunner(
      target.id,
      target.kind === 'cli'
        ? { ...target, models, defaultEffort: modelEffort.value || undefined, defaultMode: modelMode.value || undefined }
        : { ...target, models },
    )
    const idx = runners.value.findIndex((x) => x.id === target.id)
    if (idx >= 0) runners.value.splice(idx, 1, updated)
    closeModelEditor()
  } catch (e) {
    error.value = t('agent.settings.modelModal.saveFailed', { error: String(e) })
  }
}

/**
 * Re-reads what the endpoint offers, and **the app is asked first** (RLY-5-73).
 *
 * `runners.probe` runs on the computer the runner is on, which is the only place a `localhost`
 * endpoint means anything. The direct fetch below is the fallback for an endpoint the probe does
 * not scan — a custom base URL — and it can only work when the browser can reach it itself.
 */
/** The runner's own answer, for the CLI kinds that have one. Silent when it has none. */
async function askRunnerModels(r: Runner) {
  modelReloading.value = true
  try {
    const answered = await listRunnerModels(r.id)
    if (modelEditing.value?.id !== r.id) return
    modelAvailable.value = mergeModels(modelAvailable.value, answered)
    if (!answered.length && !modelAvailable.value.length) {
      modelNote.value = t('agent.settings.modelModal.noneFound')
    }
  } catch (e) {
    // A target with no such command (the desktop shell, an older app) is not a failure to report:
    // the list stays as it was and the manual entry below is the way through.
    if ((e as { feature?: string })?.feature === undefined) {
      modelNote.value = t('agent.settings.modelModal.noneFound')
    }
  } finally {
    if (modelEditing.value?.id === r.id) modelReloading.value = false
  }
}

async function reloadHttpModels() {
  if (!modelEditing.value) return
  if (modelEditing.value.kind === 'cli') return askRunnerModels(modelEditing.value)
  if (appRunsServer(modelEditing.value)) return askAppRunModels(modelEditing.value)
  const target = modelEditing.value
  modelReloading.value = true
  modelNote.value = ''
  try {
    await refreshProbeCache()
    let found = knownModelsFor(target)
    if (!found.length) found = await fetchModelsDirectly(target)
    modelAvailable.value = mergeModels(modelAvailable.value, found)
    if (!found.length) modelNote.value = t('agent.settings.modelModal.noneFound')
  } catch (e) {
    error.value = t('agent.settings.modelModal.reloadFailed', { error: String(e) })
  } finally {
    modelReloading.value = false
  }
}

/** `GET <baseUrl>/models`, from this browser. Both answer shapes the local servers use. */
async function fetchModelsDirectly(target: HttpRunner): Promise<string[]> {
  const url = `${target.baseUrl.replace(/\/$/, '')}/models`
  const headers: Record<string, string> = {}
  if (target.apiKey) headers.Authorization = `Bearer ${target.apiKey}`
  const res = await fetch(url, { headers })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const body = await res.json()
  return Array.isArray(body?.data)
    ? body.data.map((m: any) => m.id).filter((s: any) => typeof s === 'string')
    : Array.isArray(body?.models)
      ? body.models.map((m: any) => m.name || m.id).filter((s: any) => typeof s === 'string')
      : []
}

async function submitManual() {
  try {
    const models = manualModels.value.split(',').map((s) => s.trim()).filter(Boolean)
    let r: Runner
    if (manualKind.value === 'cli') {
      const preset = CLI_PRESET_DEFAULTS[manualType.value as CliType] || CLI_PRESET_DEFAULTS.custom
      r = {
        ...preset,
        id: '',
        name: manualName.value,
        binary: manualBinary.value || preset.binary,
        models,
        env: parseEnvText(manualEnv.value),
      }
    } else {
      const preset = HTTP_PRESET_DEFAULTS[manualType.value as HttpType] || HTTP_PRESET_DEFAULTS['openai-compat']
      r = { ...preset, id: '', name: manualName.value, baseUrl: manualBaseUrl.value || preset.baseUrl, apiKey: manualApiKey.value || undefined, models }
    }
    const added = await addRunner(r)
    runners.value = [...runners.value, added]
    showAdd.value = false
    await offerConversationOnce()
  } catch (e) {
    error.value = t('agent.settings.manualModal.addFailed', { error: String(e) })
  }
}

async function onTest(r: Runner) {
  try {
    testResults.value = { ...testResults.value, [r.id]: { ok: false, detail: t('agent.settings.runners.testing') } }
    const res = await testRunner(r.id)
    testResults.value = { ...testResults.value, [r.id]: res }
  } catch (e) {
    testResults.value = { ...testResults.value, [r.id]: { ok: false, detail: String(e) } }
  }
}

const confirmingRunnerIds = ref<Set<string>>(new Set())
const confirmingMappingIds = ref<Set<number>>(new Set())
const savedMappingPrefixes = ref<Set<string>>(new Set())
const savedMappingTimers = new Map<string, number>()
const confirmTimers = new Map<string, number>()

function armConfirm(key: string, clear: () => void) {
  const existing = confirmTimers.get(key)
  if (existing) window.clearTimeout(existing)
  const t = window.setTimeout(() => {
    clear()
    confirmTimers.delete(key)
  }, 3000)
  confirmTimers.set(key, t)
}

async function onRemove(r: Runner) {
  if (!confirmingRunnerIds.value.has(r.id)) {
    confirmingRunnerIds.value.add(r.id)
    armConfirm(`runner:${r.id}`, () => {
      confirmingRunnerIds.value.delete(r.id)
    })
    return
  }
  confirmingRunnerIds.value.delete(r.id)
  try {
    await removeRunner(r.id)
    runners.value = runners.value.filter((x) => x.id !== r.id)
  } catch (e) {
    error.value = t('common.deleteFailed', { error: String(e) })
  }
}

function addMapping() {
  const next: PendingMapping = {
    prefix: '',
    // Stamped now, not on save. The list shows only this organization's rows, so a new row with
    // no org would be filtered out the moment it was created — the button appeared to do nothing.
    orgId: orgStore.activeOrgId ?? undefined,
    orgName: orgStore.activeOrgName ?? undefined,
    sourcePath: '',
    defaultRunnerId: '',
    defaultModel: '',
    extraPrompt: '',
    savedPrefix: false,
  }
  mappings.value = [...mappings.value, next]
}

async function saveMapping(m: PendingMapping) {
  const key = mappingKey(m)
  if (savingMappings.value.has(key)) return
  savingMappings.value = new Set([...savingMappings.value, key])
  try {
    await saveMappingNow(m)
  } finally {
    const next = new Set(savingMappings.value)
    next.delete(key)
    savingMappings.value = next
  }
}

async function saveMappingNow(m: PendingMapping) {
  const prefix = (m.prefix || '').trim()
  if (!prefix) {
    error.value = t('agent.settings.mapping.needProject')
    return
  }
  // The shell is the only target whose mapping names a folder; a relay target has `hasRoot` instead
  // and chooses the folder in its own dialog (RLY-3-11), so an absent `sourcePath` is not "empty".
  const sourcePath = (m.sourcePath ?? '').trim()
  if (!sourcePath && !m.hasRoot) {
    error.value = t('agent.settings.mapping.needSourcePath')
    return
  }
  try {
    const saved = await setProjectMapping({
      prefix,
      // Stamped from the active org: a prefix alone cannot say which organization it came
      // from, and this list shows mappings from every org the machine has used.
      // An existing row keeps its own org rather than being reassigned to the current one.
      orgId: m.orgId ?? orgStore.activeOrgId ?? undefined,
      orgName: m.orgName ?? orgStore.activeOrgName ?? undefined,
      sourcePath: sourcePath || undefined,
      workspaceId: m.workspaceId,
      defaultRunnerId: m.defaultRunnerId || undefined,
      defaultModel: m.defaultModel || undefined,
      extraPrompt: m.extraPrompt || undefined,
      defaultEffort: m.defaultEffort || undefined,
    })
    const idx = mappings.value.findIndex((x) => x === m)
    if (idx >= 0) {
      mappings.value.splice(idx, 1, { ...saved, savedPrefix: true })
    }
    error.value = ''
    flashMappingSaved(prefix)
    // The sidebar's Git graph buttons follow the mapping list (IST-43).
    void useGitGraphStore().loadMappings()
  } catch (e) {
    error.value = t('agent.settings.mapping.saveFailed', { error: String(e) })
  }
}

function flashMappingSaved(prefix: string) {
  savedMappingPrefixes.value = new Set([...savedMappingPrefixes.value, prefix])
  const existing = savedMappingTimers.get(prefix)
  if (existing) window.clearTimeout(existing)
  const handle = window.setTimeout(() => {
    const next = new Set(savedMappingPrefixes.value)
    next.delete(prefix)
    savedMappingPrefixes.value = next
    savedMappingTimers.delete(prefix)
  }, 2000)
  savedMappingTimers.set(prefix, handle)
}

/**
 * Gives this row a checkout. Cancel leaves it alone.
 *
 * On the target computer's own shell the dialog opens here and the path lands in the field. Over
 * the relay the dialog opens **on that computer** and the path never comes back — `hasRoot` does
 * (RLY-5-53), which is what the field then reflects.
 */
/**
 * What the path field shows. The directory when this window can see one, and otherwise the fact
 * that there is one — which is all the relay reports (RLY-5-53).
 */
/** Per-row failures, keyed the same way the rows are. */
const mappingErrors = reactive(new Map<string, string>())

/** The tooltip on the browse control: why it cannot be pressed, or nothing when it can. */
function browseHint(m: PendingMapping): string {
  if (!canPickProjectRoot.value) return nativeNote.value
  return m.prefix ? '' : t('agent.settings.mapping.pickProjectFirst')
}

function rootLabel(m: PendingMapping): string {
  if (m.sourcePath) return m.sourcePath
  return m.hasRoot ? t('agent.settings.mapping.rootOnTarget') : ''
}

/** The `picking` key of one mapping row's chooser. */
function pickKey(m: PendingMapping): string {
  return `mapping:${mappingKey(m)}`
}

/** Runs one chooser at a time; a click while another is open is ignored (see `picking`). */
async function onePick(key: string, run: () => Promise<void>): Promise<void> {
  if (picking.value) return
  picking.value = key
  try {
    await run()
  } finally {
    picking.value = null
  }
}

function browseFolder(m: PendingMapping) {
  return onePick(pickKey(m), () => browseFolderNow(m))
}

async function browseFolderNow(m: PendingMapping) {
  // Without a project there is nothing to register the folder *to*, and sending anyway came back as
  // the app's own words — `prefix는 필수입니다`, wrapped in a class name — at the top of the page
  // (RLY-5-54). The button is disabled for this, so this is the click-through-the-field path.
  if (!m.prefix) {
    mappingErrors.set(mappingKey(m), t('agent.settings.mapping.pickProjectFirst'))
    return
  }
  mappingErrors.delete(mappingKey(m))
  try {
    const updated = await registerProjectRoot({
      prefix: m.prefix,
      orgId: m.orgId,
      workspaceId: m.workspaceId,
    })
    if (!updated) return
    Object.assign(m, updated)
    // A first registration creates the workspace, so the row is now a saved one.
    if (updated.hasRoot || updated.sourcePath) m.savedPrefix = true
    void useGitGraphStore().loadMappings()
    // Re-read the list: the registration may have created the workspace, and the row's own copy is
    // the only place that knows it until the app is asked again.
    await loadAll()
  } catch (e) {
    // Closing the chooser answers `native_confirm_required` — the same code as "no dialog could be
    // shown", because the app cannot tell them apart. On this computer it is a cancel, and a cancel
    // is not a failure to report.
    if ((e as { rejectionCode?: string })?.rejectionCode === 'native_confirm_required') return
    mappingErrors.set(mappingKey(m), t('agent.settings.mapping.rootFailed'))
  }
}

/** Same picker for the fallback working directory. Cancel leaves the current value. */
function browseDefaultCwd() {
  return onePick('cwd', browseDefaultCwdNow)
}

async function browseDefaultCwdNow() {
  try {
    // A relay target: the dialog is on that computer and the app saves what was chosen, because
    // `settings.put` cannot carry a path (RLY-5-122).
    if (!canPickFolder.value) {
      const updated = await pickDefaultCwd()
      if (updated) defaultCwd.value = updated.defaultCwd || ''
      return
    }
    const picked = await pickFolder(t('agent.settings.session.defaultCwd'))
    if (!picked) return
    defaultCwd.value = picked
    await saveSessionSettings()
  } catch (e) {
    // Closing the chooser is `native_confirm_required`, as for a project's folder — a cancel, not
    // a failure to report.
    if ((e as { rejectionCode?: string })?.rejectionCode === 'native_confirm_required') return
    sessionMsg.value = String(e)
  }
}

/** Back to the app's own scratch directory. Clearing needs no pick. */
function clearDefaultCwd() {
  return onePick('cwd', clearDefaultCwdNow)
}

async function clearDefaultCwdNow() {
  const prev = defaultCwd.value
  defaultCwd.value = ''
  if (!canPickFolder.value) {
    try {
      await pickDefaultCwd({ clear: true })
    } catch (e) {
      defaultCwd.value = prev
      sessionMsg.value = String(e)
    }
    return
  }
  if (!(await saveSessionSettings())) defaultCwd.value = prev
}

async function deleteMapping(m: PendingMapping) {
  const idx = indexOfMapping(m)
  if (idx < 0) return
  // saved mappings use 2-step confirmation. unsaved rows (empty, no prefix) are deleted immediately.
  if (m.prefix && !confirmingMappingIds.value.has(idx)) {
    confirmingMappingIds.value.add(idx)
    armConfirm(`mapping:${idx}`, () => {
      confirmingMappingIds.value.delete(idx)
    })
    return
  }
  confirmingMappingIds.value.delete(idx)
  if (m.prefix) {
    try {
      await removeProjectMapping(m.prefix, m.orgId)
    } catch (e) {
      error.value = t('agent.settings.mapping.deleteFailed', { error: String(e) })
      return
    }
  }
  mappings.value.splice(idx, 1)
  void useGitGraphStore().loadMappings()
}

// ---------- deploy rule (IST-115-4) ----------
type DeployMode = 'inherit' | DeployBy
/** Projects that can carry agent work — CRM tickets have no branches and no sessions. */
const deployProjectList = computed(() => issueStore.projects.filter((p) => p.template !== 'crm'))
const deployDefault = reactive({ by: 'git' as DeployBy, branches: '' })
const deployProjects = reactive<Record<string, { mode: DeployMode; branches: string }>>({})
/** Fills the form from what is saved; a project without a row of its own shows 기본값. */
function loadDeployForm() {
  deployDefault.by = deploySettings.default.by
  deployDefault.branches = deploySettings.default.releaseBranches.join(', ')
  for (const p of deployProjectList.value) {
    const own = deploySettings.projects[p.id]
    deployProjects[p.id] = own
      ? { mode: own.by, branches: own.releaseBranches.join(', ') }
      : (deployProjects[p.id] ?? { mode: 'inherit', branches: '' })
  }
}
// Projects load after this screen can open, so the rows are filled as they arrive.
watch(deployProjectList, loadDeployForm, { immediate: true })
const deployRows = computed(() =>
  deployProjectList.value.flatMap((p) => (deployProjects[p.id] ? [{ p, row: deployProjects[p.id]! }] : [])),
)
const deploySavedFlash = ref(false)
function saveDeploy() {
  const projects: DeploySettings['projects'] = {}
  for (const [id, row] of Object.entries(deployProjects)) {
    if (row.mode !== 'inherit') projects[id] = { by: row.mode, releaseBranches: parseBranches(row.branches) }
  }
  saveDeploySettings({
    default: { by: deployDefault.by, releaseBranches: parseBranches(deployDefault.branches) },
    projects,
  })
  loadDeployForm()
  deploySavedFlash.value = true
  window.setTimeout(() => (deploySavedFlash.value = false), 2000)
}

// ---------- next-step instructions (IST-115-2) ----------
function defaultNextStep(step: NextStep): string {
  // `{code}` is handed back as itself so the placeholder survives into the editor.
  return t('agent.next.template.' + step, { code: '{code}' })
}
const savedNextSteps = readNextStepTemplates()
const nextStepText = reactive(
  Object.fromEntries(NEXT_STEPS.map((s) => [s, savedNextSteps[s] || defaultNextStep(s)])) as Record<NextStep, string>,
)
const nextStepsSavedFlash = ref(false)
function loadDefaultNextSteps() {
  for (const s of NEXT_STEPS) nextStepText[s] = defaultNextStep(s)
}
function saveNextSteps() {
  // A step left as the built-in text is not stored, so a later change to the default reaches it.
  writeNextStepTemplates(
    Object.fromEntries(NEXT_STEPS.map((s) => [s, nextStepText[s] === defaultNextStep(s) ? '' : nextStepText[s]])),
  )
  nextStepsSavedFlash.value = true
  window.setTimeout(() => (nextStepsSavedFlash.value = false), 2000)
}

const templateSavedFlash = ref(false)
let templateSavedTimer: number | undefined

async function saveTemplate() {
  try {
    await writeTemplate('execute', activeTemplateText.value)
    templateMsg.value = ''
    templateSavedFlash.value = true
    if (templateSavedTimer) window.clearTimeout(templateSavedTimer)
    templateSavedTimer = window.setTimeout(() => {
      templateSavedFlash.value = false
    }, 2000)
  } catch (e) {
    templateMsg.value = t('agent.settings.templates.saveFailed', { error: String(e) })
  }
}

// ---------- live session settings ----------
const idleTimeoutMin = ref(30)
const connectMcp = ref(true)
/**
 * Whether the target computer holds a credential for this server (RLY-3-8).
 *
 * Read-only and read off `settings.get`. A page cannot grant one — the login is a device-code flow
 * that finishes in the target computer's own browser — so this is a status line, not a control.
 * `null` until the settings have been read once.
 */
const mcpConfigured = ref<boolean | null>(null)
// Where a conversation runs when it has no project to borrow a folder from. Empty means the
// app's own scratch directory, which is all a conversation needs — its tools run on the server.
const defaultCwd = ref('')
// Which runner every agent entry point reaches for first. Lives in the same settings file, so it
// has to be read back on mount — saving the section would otherwise write undefined over it.
const defaultRunnerId = ref('')
const sessionMsg = ref('')
const sessionSavedFlash = ref(false)
let sessionSavedTimer: number | undefined

// Toggle rather than a one-way set: clearing the default has to stay reachable, and the only
// honest way to say "no preference" is to press the one that is on.
async function setDefaultRunner(r: Runner) {
  const prev = defaultRunnerId.value
  defaultRunnerId.value = prev === r.id ? '' : r.id
  // The whole section is written at once, so a rejected save (an out-of-range idle timeout, or a
  // failed write) must put the badge back — otherwise the card claims a default that is not stored.
  if (!(await saveSessionSettings())) defaultRunnerId.value = prev
}

/** @returns whether the settings were actually written. */
async function saveSessionSettings(): Promise<boolean> {
  const n = Number(idleTimeoutMin.value)
  if (!Number.isFinite(n) || n < 0 || n > 1440) {
    sessionMsg.value = t('agent.settings.session.rangeError')
    return false
  }
  try {
    await setSessionSettings({
      idleTimeoutMin: Math.floor(n),
      connectMcp: connectMcp.value,
      defaultCwd: defaultCwd.value.trim() || undefined,
      defaultRunnerId: defaultRunnerId.value || undefined,
    })
    sessionMsg.value = ''
    sessionSavedFlash.value = true
    if (sessionSavedTimer) window.clearTimeout(sessionSavedTimer)
    sessionSavedTimer = window.setTimeout(() => {
      sessionSavedFlash.value = false
    }, 2000)
    return true
  } catch (e) {
    sessionMsg.value = t('agent.settings.session.saveFailed', { error: String(e) })
    return false
  }
}

// RLY-2-4: whether this server offers a direct connection at all, and whether this browser is
// already registered for it. Fetched in both shells — the desktop one shows the same status.
const relayStore = useRelayPairingStore()
const relayDialogOpen = ref(false)

/**
 * This browser has no working connection to the app on this machine (RLY-5-95).
 *
 * `forgotten` is the app's own word for it — running, and no registration for this server. The
 * page can be in that state on either layout: the configuration one keeps drawing as long as a
 * target is selected and a remembered feature table exists, which is exactly what a revoked
 * browser sees. Wherever the error sentence says to press 이 컴퓨터 연결, this puts the button there.
 *
 * Not gated on `relayStore.available` as well: both of these states only come from talking to a
 * relay in the first place, and one more precondition is how this button kept disappearing
 * (RLY-5-86, -88, -93).
 */
/** A reason the person's own connect lifts (`agent_window_retry`), rather than one to check again. */
const appWindowReconnectable = computed(
  () => !!targetStore.appWindowReason && RECONNECTABLE_REASONS.includes(targetStore.appWindowReason as AppWindowReason),
)

/** IST-122 T3: 이 서버 연결 해제, after the person confirms. */
const appWindowDisconnecting = ref(false)
const appWindowDisconnectError = ref('')
async function disconnectAppWindow(): Promise<void> {
  // In-page dialog: in the app window `window.confirm` returns a Promise (see RelayDeviceList).
  if (!(await useDialog().confirm({ message: t('agent.appWindow.disconnectConfirm'), danger: true }))) return
  appWindowDisconnecting.value = true
  appWindowDisconnectError.value = ''
  try {
    const answer = await targetStore.disconnectAppWindow()
    if (!answer.revoked) appWindowDisconnectError.value = t('agent.appWindow.disconnectLocalOnly')
  } catch (e) {
    const reason = e instanceof AppWindowError ? e.reason : 'unknown'
    appWindowDisconnectError.value = t('agent.appWindow.disconnectFailed', { reason: t(`agent.appWindow.reason.${reason}`) })
  } finally {
    appWindowDisconnecting.value = false
  }
}

/** IST-122 R3: the window account's 원격 접근 and paired browsers, read when the section shows. */
const remoteState = ref<AppWindowRemoteState | null>(null)
const remoteBusy = ref(false)
const remoteError = ref('')
async function remoteAction(run: () => Promise<AppWindowRemoteState>): Promise<void> {
  remoteBusy.value = true
  remoteError.value = ''
  try {
    remoteState.value = await run()
  } catch (e) {
    const reason = e instanceof AppWindowError ? e.reason : 'unknown'
    remoteError.value = t('agent.appWindow.remoteFailed', { reason: t(`agent.appWindow.reason.${reason}`) })
  } finally {
    remoteBusy.value = false
  }
}
watch(
  () => targetStore.appWindowDisconnectable,
  (shown) => {
    if (shown) void remoteAction(() => readRemoteState(tauriInvoke))
    else remoteState.value = null
  },
  { immediate: true },
)
async function toggleRemoteAccess(enabled: boolean): Promise<void> {
  await remoteAction(() => setRemoteAccess(tauriInvoke, enabled))
}
async function revokeBrowser(browserKeyId: string): Promise<void> {
  if (!(await useDialog().confirm({ message: t('agent.appWindow.revokeBrowserConfirm'), danger: true }))) return
  await remoteAction(() => revokePairedBrowser(tauriInvoke, browserKeyId))
}

/** IST-86-4: asks the app again — after signing in, or once the reason shown has been dealt with. */
const appWindowRetrying = ref(false)
async function retryAppWindow(): Promise<void> {
  appWindowRetrying.value = true
  try {
    if (appWindowReconnectable.value) {
      await targetStore.retryAppWindowEnrollment()
      return
    }
    await targetStore.recoverIfOffline()
    await targetStore.refresh()
  } finally {
    appWindowRetrying.value = false
  }
}

const needsConnect = computed(
  () => relayStore.appState === 'forgotten' || targetStore.status === 'needsReauth',
)

/** A scan really ran to the end and came back with nothing, as opposed to not having run or failed. */
const scannedEmpty = computed(
  () =>
    _cache.loaded.value &&
    !_cache.failed.value &&
    !needsConnect.value &&
    !probedCandidates.value.length,
)

// A product name on purpose: the guide docs are seeded in Korean or English by org language, the
// page cannot tell which, and docs search matches the title and body text. So this must stay words
// the install section has in both languages and in every version shipped (seedGuideDocs.js,
// seedGuideDocsEn.js), and no other guide page has.
const AGENT_INSTALL_DOCS_SEARCH = { path: '/docs', query: { q: 'OpenAI Codex CLI' } }

/**
 * Connecting fixes the very thing the page was complaining about, so the page re-reads itself
 * rather than leaving a red banner over a connection that now works.
 */
async function onConnectDialogClose(): Promise<void> {
  relayDialogOpen.value = false
  if (!relayStore.paired) return
  error.value = ''
  await targetStore.refresh()
  await loadAll()
  if (canProbeRunners.value) await refreshProbeCache().catch(() => {})
}

/**
 * Whether this page has the cryptography the relay needs. Only a secure context gets
 * `crypto.subtle`, and over http that means localhost alone — so an app reached at a LAN name
 * cannot be paired with no matter what the app does.
 */
const browserCanEncrypt = computed(() => typeof globalThis.crypto?.subtle !== 'undefined')
const pageOrigin = computed(() => window.location.origin)

const appStateLabel = computed(() => {
  switch (relayStore.appState) {
    case 'running':
      return t('agent.relay.appRunning')
    case 'stopped':
      return t('agent.relay.appNotRunning')
    case 'forgotten':
      // Running, and it says it has no registration for this deployment — which the card already
      // explains in full once the stale record is cleared.
      return t('agent.relay.appRunning')
    default:
      return t('agent.relay.appChecking')
  }
})
const downloadsLink = computed(() =>
  orgStore.activeSlug ? `/${orgStore.activeSlug}/downloads` : '/downloads',
)

// The browser card's whole question is whether the app is up, and the likeliest thing a user does
// after reading "실행 안 됨" is start the app and come back to this tab — so coming back re-asks.
// Only in a browser: the desktop shell never shows that card.
async function recheckOnReturn(): Promise<void> {
  if (document.visibilityState !== 'visible' || !relayStore.available) return
  await relayStore.checkApp()
  // The recovery itself is the store's (RLY-5-57) — an app restart leaves every screen offline, not
  // just this one, so keeping a copy of the rule here would have fixed one of them.
  await targetStore.recoverIfOffline()
}

onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', recheckOnReturn)
  window.removeEventListener('focus', recheckOnReturn)
})

onMounted(async () => {
  // Gated on the shell, not on `canConfigure`: that one settles only after the target refresh
  // below, and a badge that waited for it could sit on "확인 중" for good.
  const manifest = relayStore.loadManifest()
  if (!isTauri()) {
    void manifest.then(() => {
      if (relayStore.available) void relayStore.checkApp()
    })
    document.addEventListener('visibilitychange', recheckOnReturn)
    window.addEventListener('focus', recheckOnReturn)
  }
  // A relay target answers for its own capabilities, and every gate below reads them.
  try {
    await targetStore.refresh()
    await loadAll()
  } finally {
    // However that ended, the lists are no longer on their way — a failed refresh must not leave
    // a spinner that never stops.
    runnersLoading.value = false
    mappingsLoading.value = false
  }
  // Three independent reads, each behind its own capability. They used to share one `isTauri()`
  // block, which meant a target that has templates but no session settings loaded neither.
  if (canEditSessionSettings.value) {
    try {
      const s = await getSessionSettings()
      idleTimeoutMin.value = s.idleTimeoutMin
      connectMcp.value = s.connectMcp !== false
      mcpConfigured.value = s.mcpConfigured ?? null
      defaultCwd.value = s.defaultCwd || ''
      defaultRunnerId.value = s.defaultRunnerId || ''
    } catch (e) {
      sessionMsg.value = t('agent.settings.session.loadFailed', { error: String(e) })
    }
  }
  if (canEditTemplates.value) await ensureTemplateLoaded()
  // Discovery reads the target machine; on a relay target it is `runners.probe` and the answer
  // carries no binary paths (RLY-3-1).
  if (canProbeRunners.value) {
    ensureProbeCache()
      .then(() => {
        // Before claiming there is nothing left to register, look again (RLY-5-101).
        //
        // The cache is module-level and survives moving around the app, so it can be older than
        // the catalogue — and once the list is filtered by what is registered, a stale cache does
        // not show up as a stale row but as **"모두 등록되어 있습니다"**, which is a statement about
        // this computer that nothing checked. One re-read settles it.
        if (probedCandidates.value.length && !newCandidates.value.length) {
          return refreshProbeCache().then(() => undefined)
        }
        return undefined
      })
      .catch((e) => {
        error.value = probeError(e)
      })
  }
})
</script>

<style lang="scss" scoped>
.la { display: flex; flex-direction: column; gap: var(--space-4); }

/* .card / .card-head / .card-title / .card-title-icon come from the global stylesheet (main.scss). Only this screen's delta lives below. */
.la-session-row {
  display: flex; align-items: center; gap: var(--space-2);
  font-size: var(--text-sm);
  color: var(--neutral-800);
}
/* label + path + two buttons: wraps rather than pushing the buttons out of the card (IST-16) */
.la-session-row-wrap { flex-wrap: wrap; }
.la-session-input { width: 96px; }
.la-section {
  display: flex; flex-direction: column; gap: var(--space-3);
}
.la-section-head {
  gap: var(--space-3);
  min-height: 28px;
}
.la-section-title {
  font-family: 'Outfit', 'Pretendard', sans-serif;
  margin: 0;
}
.la-title-icon { color: var(--primary-500); }
.la-field-label {
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--neutral-500);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  margin-top: var(--space-1);
}
.la-help { color: var(--neutral-600); font-size: var(--text-sm); margin: 0; line-height: 1.5; }
.la-help-sm { color: var(--neutral-500); font-size: var(--text-xs); margin: var(--space-1) 0 0; }
.la-empty-text { color: var(--neutral-500); font-size: var(--text-sm); margin: var(--space-2) 0 0; }

.la-err {
  background: var(--danger-light);
  color: var(--danger-dark);
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-md);
  font-size: var(--text-xs);
}
.la-err-text { margin: 0; }
.la-err-actions { margin-top: var(--space-2); }

/* Sections — match up-settings-section pattern */
.la-block { display: flex; flex-direction: column; gap: var(--space-3); }
.la-block-head {
  display: flex; align-items: center; justify-content: space-between;
  gap: var(--space-3);
  min-height: 24px;
}
.la-block-label {
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--neutral-500);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.la-actions { display: inline-flex; gap: var(--space-2); flex-wrap: wrap; align-items: center; }

/* Tabs — DESIGN.md §4 Pills base, radio group */
.la-tabs {
  display: inline-flex;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  background: var(--neutral-50);
  padding: 2px;
  height: 28px;
  box-sizing: border-box;
}
.la-tab {
  height: 24px;
  padding: 0 12px;
  border: none;
  background: transparent;
  font: inherit;
  font-size: var(--text-xs);
  font-weight: 500;
  color: var(--neutral-600);
  cursor: pointer;
  border-radius: var(--radius-sm);
  transition: background 0.1s, color 0.1s;
  &:hover:not(.active) { color: var(--neutral-800); }
  &.active {
    background: var(--neutral-0);
    color: var(--primary-700);
    box-shadow: var(--shadow-xs, 0 1px 2px rgba(26,29,36,0.05));
  }
}

/* Inputs — match up-pw-field, 28px height matches buttons */
.la-input {
  box-sizing: border-box;
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  background: var(--neutral-0);
  color: var(--neutral-900);
  font: inherit;
  font-size: var(--text-sm);
  line-height: 1.4;
  outline: none;
  &:focus { border-color: var(--primary-400); box-shadow: 0 0 0 3px var(--primary-50); }
  &::placeholder { color: var(--neutral-400); }
}
.la-input-sm { width: 180px; flex: 0 0 auto; }
.la-input-grow { flex: 1 1 220px; min-width: 200px; }
.la-textarea {
  width: 100%;
  height: auto;
  min-height: 64px;
  padding: 8px 10px;
  resize: vertical;
}
.la-deploy-legend { margin: 0; padding-left: var(--space-4); }
.la-deploy-grid {
  display: grid;
  grid-template-columns: minmax(8rem, max-content) max-content minmax(12rem, 1fr);
  gap: var(--space-2) var(--space-3);
  align-items: center;
}
.la-deploy-head { font-size: var(--text-xs); font-weight: 600; color: var(--neutral-500); }
.la-deploy-name { font-size: var(--text-sm); color: var(--neutral-700); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.la-warn { color: var(--warning-dark); }
.la-next-step { display: flex; flex-direction: column; gap: var(--space-1); }
.la-next-step-label { font-size: var(--text-xs); font-weight: 600; color: var(--neutral-700); }
.la-mono { font-family: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace; font-size: var(--text-xs); }

/* The model picker (RLY-5-73). A proxy can answer with dozens, so the list scrolls inside the
   modal rather than pushing the footer buttons off the bottom. */
.la-model-list {
  display: flex;
  flex-direction: column;
  max-height: 260px;
  overflow-y: auto;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  background: var(--neutral-0);
}
.la-model-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: 6px var(--space-3);
  cursor: pointer;

  & + & { border-top: 1px solid var(--neutral-100); }
  &:hover { background: var(--neutral-50); }
}
.la-model-name { flex: 1 1 auto; word-break: break-all; }
.la-model-custom { display: flex; gap: var(--space-2); align-items: center; }
select.la-input {
  appearance: auto;
  padding-right: 24px;
  cursor: pointer;
}

.la-mapping-error {
  margin: 0;
  color: var(--danger-dark);
  font-size: var(--text-xs);
  line-height: 1.6;
}
.la-mapping-actions {
  display: flex; gap: var(--space-2); justify-content: space-between; align-items: center;
}
.la-mapping-actions-left {
  display: flex; gap: var(--space-2); align-items: center;
}
.la-template-foot {
  display: flex; gap: var(--space-2); align-items: center;
}
.la-template-msg { margin: 0; }
.la-saved-flash {
  font-size: var(--text-xs);
  color: var(--success-dark);
  background: var(--success-light);
  padding: 2px var(--space-2);
  border-radius: var(--radius-md);
  animation: la-saved-fade 2s ease;
}
@keyframes la-saved-fade {
  0% { opacity: 0; transform: translateY(-2px); }
  10% { opacity: 1; transform: translateY(0); }
  80% { opacity: 1; }
  100% { opacity: 0; }
}

/* The base button box comes from the global .btn/.btn-xs/.btn-sm/.btn-primary/.btn-ghost shortcuts.
   danger 톤만 이 화면 고유(전역 .btn-danger 와 달리 옅은 배경 + 확인중 펄스 애니메이션). */
.la-btn-xs-danger {
  background: var(--danger-light);
  color: var(--danger-dark);
  border-color: transparent;
  &:hover { background: var(--danger-base); color: #fff; }
  &.is-confirming {
    background: var(--danger-base);
    color: #fff;
    animation: la-confirm-pulse 1s ease-in-out infinite;
  }
}
@keyframes la-confirm-pulse {
  0%, 100% { box-shadow: 0 0 0 0 rgba(229, 53, 53, 0.5); }
  50% { box-shadow: 0 0 0 5px transparent; }
}

/* Candidates — light card grid */
.la-candidates {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: var(--space-2);
}
.la-candidates-side {
  grid-template-columns: 1fr;
}

/* full-page 2-column grid: left main (Runner+mappings+templates), right auto-detect sidebar.
   Breaks on the page's own width (`.lav` in LocalAgentSettingsView is the size container), not the
   viewport: the app sidebar and settings panel take a few hundred pixels, so a viewport query kept
   two columns on a half-width window and squeezed the main column under its rows (IST-16). */
.la-page-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 320px;
  gap: var(--space-4);
  align-items: start;
}
/* Top level on purpose: Sass bubbles a nested @media but leaves @container nested in the rule. */
@container (max-width: 900px) {
  .la-page-grid { grid-template-columns: 1fr; }
  /* Stacked under the main column, a sticky, height-capped sidebar only adds a second scroller. */
  .la-page-grid .la-page-side { position: static; max-height: none; overflow-y: visible; }
}
/* The column both branches live in. It had no styles at all, so the cards stacked with no gap and
   no shared width — and because only the connect card carried a `max-width`, the two cards on the
   same screen ended up different widths (RLY-5-34).
   The width lives here rather than on each card so anything added to the column matches, including
   `RelayDeviceList`, which is a child component and cannot be reached by a card-level rule. */
.la-page-wrap { display: flex; flex-direction: column; gap: var(--space-4); }
.la-page-narrow { max-width: 760px; }
.la-browser .card-head { margin-bottom: 0; }
.la-browser-desc { margin: 0; line-height: 1.6; }
.la-browser-notice {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4);
  border-radius: var(--radius-md);
  background: var(--warning-light);
}
.la-browser-notice-text { margin: 0; color: var(--warning-dark); font-size: var(--text-sm); line-height: 1.6; }
.la-browser-actions { display: flex; align-items: center; gap: var(--space-2); flex-wrap: wrap; }

.la-status {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  padding: 2px var(--space-2);
  border-radius: var(--radius-full);
  font-size: var(--text-xs);
  font-weight: 500;
  white-space: nowrap;
}
.la-status-dot { width: 6px; height: 6px; border-radius: var(--radius-full); background: currentColor; }
/* Green means the app answered (RLY-5-88). `forgotten` is on this line because it carries the
   *same words* — 앱 실행 중 — and it was on none of them, so the badge fell back to plain text while
   `running` beside it was green. Whether this server is registered is the card's business, not the
   badge's: the badge answers "is the app up". */
.la-status.is-running,
.la-status.is-forgotten { background: var(--success-light); color: var(--success-dark); }
.la-status.is-stopped { background: var(--warning-light); color: var(--warning-dark); }
.la-status.is-unknown,
.la-status.is-checking { background: var(--neutral-50); color: var(--neutral-500); }

.la-page-main {
  display: flex; flex-direction: column; gap: var(--space-4);
  min-width: 0;
}
.la-page-side {
  /* .card is global. Only the right sidebar's own bits (sticky and scrolling) live here. */
  display: flex; flex-direction: column; gap: var(--space-3);
  position: sticky;
  top: 0;
  min-width: 0;
  max-height: calc(100vh - var(--space-4, 16px));
  overflow-y: auto;
}
.la-refresh {
  width: 28px !important;
  height: 28px !important;
  padding: 0 !important;
  justify-content: center;
}
.la-spin { animation: la-spin 1s linear infinite; }
@keyframes la-spin { to { transform: rotate(360deg); } }
.la-candidate {
  border: 1px dashed var(--neutral-300);
  border-radius: var(--radius-md);
  padding: var(--space-2) var(--space-3);
  background: var(--neutral-25);
  display: flex; flex-direction: column; gap: 4px;
  min-width: 0;
}
.la-cand-head {
  display: flex; gap: var(--space-2); align-items: center;
  flex-wrap: wrap;
  min-width: 0;
}
.la-cand-head .la-cand-name {
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  min-width: 0; flex: 1;
}
.la-kind {
  font-size: var(--text-xxs);
  font-weight: 700;
  border-radius: var(--radius-sm);
  padding: 2px 6px;
  letter-spacing: 0.02em;
  &.kind-cli { background: var(--primary-50); color: var(--primary-700); }
  &.kind-http { background: var(--purple-light, #f0e8ff); color: var(--purple-dark, #5a35b8); }
}
.la-cand-name {
  font-weight: 600;
  font-size: var(--text-sm);
  color: var(--neutral-900);
  flex: 1;
  min-width: 0;
}
.la-cand-type {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: var(--text-xs);
  color: var(--neutral-500);
  background: var(--neutral-100);
  padding: 1px 6px;
  border-radius: var(--radius-sm);
}
.la-default-badge {
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--primary-700);
  background: var(--primary-50);
  border: 1px solid var(--primary-200);
  padding: 0 6px;
  border-radius: var(--radius-sm);
}
.la-cand-meta {
  font-size: var(--text-xs);
  color: var(--neutral-500);
  word-break: break-all;
  line-height: 1.4;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.la-cand-version {
  font-size: var(--text-xs);
  color: var(--neutral-600);
  font-family: 'JetBrains Mono', ui-monospace, monospace;
}
.la-cand-models {
  display: flex; gap: var(--space-2); align-items: baseline;
  font-size: var(--text-xs);
}
.la-cand-models-count {
  background: var(--success-light);
  color: var(--success-dark);
  padding: 1px 6px;
  border-radius: var(--radius-sm);
  font-weight: 500;
}
.la-cand-models-empty { color: var(--neutral-500); font-style: italic; }
.la-cand-models-preview { color: var(--neutral-600); }
.la-candidate .la-btn-xs-primary { align-self: flex-start; margin-top: var(--space-1); }

/* Runner list — horizontal card per row */
.la-runner-list { display: flex; flex-direction: column; gap: var(--space-2); }
.la-runner {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: var(--space-3);
  padding: var(--space-3);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-lg);
  background: var(--neutral-25);
  transition: border-color 0.1s, background 0.1s;
  &:hover { border-color: var(--neutral-200); background: var(--neutral-0); }
}
.la-runner-main { flex: 1 1 260px; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.la-runner-head {
  display: flex; gap: var(--space-2); align-items: center; flex-wrap: wrap;
}
.la-runner-name {
  font-weight: 600;
  font-size: var(--text-sm);
  color: var(--neutral-900);
  min-width: 0;
}
.la-runner-meta {
  font-size: var(--text-xs);
  color: var(--neutral-500);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  line-height: 1.5;
}
.la-runner-sub {
  font-size: var(--text-xs);
  color: var(--neutral-600);
  line-height: 1.5;
  .muted { color: var(--neutral-500); font-style: italic; }
  .la-runner-env { color: var(--neutral-500); }
}
.la-runner-actions {
  display: inline-flex;
  gap: var(--space-1);
  align-items: center;
  flex: 0 1 auto;
  margin-left: auto;
  flex-wrap: wrap;
  justify-content: flex-end;
}
.la-test {
  font-size: var(--text-xs);
  padding: 2px 8px;
  border-radius: var(--radius-full);
  font-weight: 500;
}
.la-test.ok { background: var(--success-light); color: var(--success-dark); }
.la-test.fail { background: var(--danger-light); color: var(--danger-dark); }
/* Inline it is a note, not a pill: the pill radius on a message that wrapped to eight lines
   produced a lozenge the size of the card. Clamped to two lines, full text in the title. */
.la-test-inline {
  align-self: flex-start;
  margin-top: 2px;
  max-width: 100%;
  border-radius: var(--radius-md);
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  overflow: hidden;
}

/* Mapping rows — list pattern */
.la-mapping {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-3);
  background: var(--neutral-25);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-lg);
}
.la-mapping-row { display: flex; flex-wrap: wrap; gap: var(--space-2); align-items: center; }
.la-model-effort {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-top: var(--space-3);
  font-size: var(--text-sm);
  .la-input { width: auto; }
}
.la-project-cell { display: inline-flex; align-items: center; gap: var(--space-1); flex: 0 0 auto; }
.la-org-tag {
  font-size: var(--text-xxs);
  font-weight: 600;
  padding: 2px 7px;
  border-radius: var(--radius-full);
  background: var(--neutral-100);
  color: var(--neutral-600);
  white-space: nowrap;
  /* A mapping from another org still applies — it is just not the context on screen. */
  &.foreign { background: var(--warning-light); color: var(--warning-dark); }
}
.la-project-chip {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: var(--text-xs);
  font-weight: 600;
  color: #fff;
  padding: 4px 10px;
  border-radius: var(--radius-full);
  white-space: nowrap;
  display: inline-flex; align-items: center; gap: var(--space-1);
}

/* The three settings modals use the shared BaseModal shell; only the body layout is passed in (LA_MODAL_BODY). */
.la-radio-row {
  display: flex; gap: var(--space-4);
  font-size: var(--text-sm);
  color: var(--neutral-700);
  label { display: inline-flex; gap: var(--space-1); align-items: center; cursor: pointer; }
}

/* Dark mode flips */
:global([data-theme="dark"]) {
  .la-input { background: var(--neutral-100); color: var(--neutral-800); }
  .la-candidate,
  .la-mapping { background: rgba(255,255,255,0.02); }
}
.la-browse { flex: 0 0 auto; gap: var(--space-1); }
.la-install-link { color: var(--neutral-700); text-decoration: underline; }
.la-check {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-top: var(--space-3);
}
.la-browser-list {
  list-style: none;
  margin: var(--space-1) 0 0;
  padding: 0;
}
.la-browser-list li {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.la-browser-list li.is-revoked {
  opacity: 0.6;
}
</style>
