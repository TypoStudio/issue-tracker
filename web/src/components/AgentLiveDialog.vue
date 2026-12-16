<template>
  <!-- `onBackdrop`, not a bare close: a resize drag that ends over the backdrop is not a
       click on the backdrop (RLY-5-58). The pointer left the dialog because the corner it
       was holding could not keep up, and closing on that threw the conversation away. -->
  <div
    v-if="session"
    class="modal-overlay al-bg"
    :class="overlayClass"
    :style="{ zIndex: overlayZ }"
    @click.self="onBackdrop"
    @pointerdown="raiseOnPress(modalStackId, $event)"
  >
    <div class="al-modal it-shell" :class="{ ...boxClass, 'with-side': !!sideIssue || sideLoading, 'with-plugin-side': showPluginSide }" ref="modalEl" @click="onIssueLinkClick">
      <header class="dp-header" v-drag-handle="dragEnabled">
        <!-- 빠른 검색 brings its own toolbar (history, new, back to search, close). The work dialog's
             tools are about an issue — its code, its checkout, its branch — and a palette
             conversation has none of those. -->
        <slot v-if="$slots.header" name="header" :expanded="expanded" :toggle-expand="toggleExpand" />
        <template v-else>
        <div class="dp-header-left">
          <!-- A plugin build conversation has a label, not an issue to open: show its title. -->
          <span v-if="session.issueCode === PLUGIN_SESSION_CODE" class="al-code">{{ session.title || session.issueCode }}</span>
          <!-- Neither has a trigger's job with no issue (an operations check): its title is the trigger's name. -->
          <span v-else-if="!session.issueCode" class="al-code" data-test="live-title-no-issue">{{ session.title || '' }}</span>
          <button v-else type="button" class="al-code" :title="t('agent.dialog.openIssue')" @click="openIssue">
            {{ session.issueCode }}
          </button>
          <span class="al-live" :class="'st-' + (isAwaiting ? 'running' : session.status)" data-test="live-status">
            <span class="al-dot"></span>{{ isAwaiting ? t('agent.live.status.awaiting') : t(`agent.live.status.${session.status}`) }}
          </span>
          <!-- Which computer is answering. The session's own status says what the agent is doing;
               this says whether the machine running it is still reachable at all (design §2). -->
          <!-- `live`: the chip refreshes its 진단 numbers every 30 s while this dialog is on
               screen (RLY-5-6). The dialog is `v-if`-ed, so unmounting it stops the timer. -->
          <AgentTargetStatusChip allow-reconnect live />
          <!-- Which issue this is, in words: the code alone does not say (IST-109). -->
          <span v-if="issueTitle" class="al-title" :title="issueTitle">{{ issueTitle }}</span>
          <span v-if="pendingMode !== null" class="al-chip">
            {{ t('agent.live.modePending', { mode: pendingMode ? t(`agent.permission.${pendingMode}`) : t('agent.permission.default') }) }}
          </span>
          <span v-if="session.pid" class="al-chip" :title="t('agent.chat.pidTitle')">
            {{ t('agent.chat.pidBadge', { pid: session.pid }) }}
          </span>
          <span
            v-if="contextLabel"
            class="al-chip al-ctx"
            :class="contextLevel"
            :title="t('agent.live.contextTitle')"
          >{{ contextLabel }}</span>
          <span
            v-if="session.protocol"
            class="al-protocol"
            :class="session.protocol === 'acp' ? 'al-protocol-ask' : 'al-protocol-report'"
            :title="session.protocol === 'acp'
              ? t('agent.live.protocolAskTitle')
              : t('agent.live.protocolReportTitle')"
          >
            {{ session.protocol === 'acp' ? t('agent.live.protocolAsk') : t('agent.live.protocolReport') }}
          </span>
          <span v-if="session.nativeSessionId" class="al-chip al-session" :title="t('agent.chat.sessionTitle')">
            ⟳ {{ t('agent.chat.sessionLabel', { id: session.nativeSessionId.slice(0, 8) }) }}
          </span>
        </div>
        <div class="dp-header-actions">
          <!-- Same toggle as clicking the issue code: opens or closes the side issue panel. -->
          <button
            v-if="!isPaletteSession && session.issueCode"
            class="header-btn"
            :title="t('agent.dialog.openIssue')"
            @click="openIssue"
          >
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('file-text')"></svg>
            {{ t('agent.dialog.openIssue') }}
          </button>
          <!-- What the agent changed on disk. Reads the mapped checkout, so it works while the
               session is still running and shows uncommitted edits too. A target that cannot scan
               a repo keeps the button and says why — pressing it and getting nothing is worse
               than being told where the scan has to happen (design §3, last paragraph). -->
          <button
            v-if="!isPaletteSession && session.issueCode && gitSupport !== 'unsupported'"
            class="header-btn"
            :disabled="gitSupport !== 'direct'"
            :title="gitSupport === 'direct' ? t('agent.diff.openTitle') : gitNote"
            @click="sourceDiff.open(session.issueCode)"
          >
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('code')"></svg>
            {{ t('agent.diff.open') }}
          </button>
          <span v-if="session.issueCode && gitSupport === 'native'" class="al-gate-note">{{ gitNote }}</span>
          <!-- A plugin build conversation's counterpart of the issue panel: the draft it is working on. -->
          <button
            v-if="pluginSideId"
            class="header-btn"
            :title="t('views.plugins.preview.sideToggle')"
            @click="pluginSideOpen = !pluginSideOpen"
          >
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('eye')"></svg>
            {{ t('views.plugins.preview.side') }}
          </button>
          <button
            v-if="isAlive && session.protocol === 'stream-json'"
            class="header-btn"
            :disabled="isRunning"
            :title="t('agent.live.compactTitle')"
            @click="onCompact"
          >
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('layers')"></svg>
            {{ t('agent.live.compact') }}
          </button>
          <button
            v-if="isAlive"
            class="header-btn header-btn-danger"
            :title="t('agent.live.stopTitle')"
            @click="onStop"
          >
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('stop')"></svg>
            {{ t('agent.live.stop') }}
          </button>
          <button
            type="button"
            class="header-btn al-expand-btn"
            :title="expanded ? t('agent.dialog.shrink') : t('agent.dialog.expand')"
            :aria-label="expanded ? t('agent.dialog.shrink') : t('agent.dialog.expand')"
            @click="toggleExpand"
          >
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon(expanded ? 'minimize' : 'maximize')"></svg>
          </button>
          <button type="button" class="modal-close" :aria-label="t('common.close')" @click="$emit('close')">
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="18" height="18" v-html="actionIcon('close')"></svg>
          </button>
        </div>
        </template>
      </header>

      <div class="al-main">
      <div class="al-col">
      <div class="al-body-wrap" :class="{ 'is-history': showHistory }">
      <div ref="scrollEl" class="al-body" @scroll.passive="onBodyScroll">
        <slot v-if="showHistory" name="history" />
        <template v-else>
        <!-- 빠른 검색 puts its guide here: examples in the words someone would type. `fill` puts one
             in the composer rather than sending it — people edit these before asking. -->
        <slot v-if="!rows.length && $slots.empty" name="empty" :fill="fillDraft" />
        <div v-else-if="!rows.length" class="al-empty muted">{{ t('agent.live.empty') }}</div>
        <template v-for="(it, idx) in rows" :key="idx">
          <div v-if="it.kind === 'result'" class="al-turn-end"></div>
          <button
            v-else-if="it.kind === 'toolGroup'"
            type="button"
            class="al-item al-group"
            @click="toggleGroup(it.groupKey)"
          >
            <svg class="al-caret" :class="{ open: openGroups.has(it.groupKey) }" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="11" height="11">
              <path d="M9 6l6 6-6 6" />
            </svg>
            <span class="al-group-text">{{ groupLabel(it) }}</span>
            <span v-if="it.failed" class="al-tool-badge err">{{ t('agent.live.toolGroupFailed', { n: it.failed }) }}</span>
          </button>
          <template v-else-if="it.kind === 'tool'">
            <button type="button" class="al-item k-tool" :class="{ open: isOpen(it, idx) }" @click="toggle(it, idx)">
              <svg class="al-caret" :class="{ open: isOpen(it, idx) }" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="11" height="11">
                <path d="M9 6l6 6-6 6" />
              </svg>
              <span class="al-tool-name">{{ toolLabel(it.toolName) }}</span>
              <span v-if="it.text" class="al-tool-hint">{{ it.text }}</span>
              <span class="al-tool-badge" :class="{ err: it.resultOk === false, pending: it.result === undefined }">
                {{ it.result === undefined
                  ? t('agent.live.toolRunning')
                  : it.resultOk === false ? t('agent.live.toolFailed') : t('agent.live.toolDone') }}
              </span>
            </button>
            <div v-if="isOpen(it, idx)" class="al-tool-detail">
              <div v-if="it.input" class="al-detail-block">
                <span class="al-detail-label">{{ t('agent.live.toolInput') }}</span>
                <pre class="al-pre">{{ it.input }}</pre>
              </div>
              <div v-if="it.result" class="al-detail-block">
                <span class="al-detail-label">{{ t('agent.live.toolOutput') }}</span>
                <pre class="al-pre">{{ it.result }}</pre>
              </div>
              <p v-if="!it.input && !it.result" class="al-detail-empty muted">{{ t('agent.live.toolNoDetail') }}</p>
            </div>
          </template>
          <div v-else class="al-item" :class="'k-' + it.kind">
            <template v-if="it.kind === 'toolResult'">
              <span class="al-tool-badge" :class="{ err: it.ok === false }">
                {{ it.ok === false ? t('agent.live.toolFailed') : t('agent.live.toolDone') }}
              </span>
              <pre v-if="it.text" class="al-pre">{{ it.text }}</pre>
            </template>
            <template v-else-if="it.kind === 'permission'">
              <span class="al-perm-badge">{{ t('agent.live.permissionDenied') }}</span>
              <span class="al-perm-tool">{{ it.toolName }}</span>
              <span class="al-perm-msg">{{ it.text }}</span>
            </template>
            <template v-else-if="it.kind === 'thinking'">
              <span class="al-think-label">{{ t('agent.live.thinking') }}</span>
              <span class="al-think-text">{{ it.text }}</span>
            </template>
            <div v-else-if="it.kind === 'assistant'" class="al-rendered markup-body" v-html="renderHTML(it.text)"></div>
            <!-- The opening brief is a rendered template and every follow-up may be written the
                 same way, so a prompt carrying markdown is read as markdown here too. Plain text
                 keeps its own bubble below — running `##` and `**` through a renderer that has
                 nothing to render only strips the characters the author typed. -->
            <div
              v-else-if="it.kind === 'user' && hasMarkdownSyntax(it.text)"
              class="al-rendered markup-body"
              v-html="renderHTML(it.text)"
            ></div>
            <!-- Says a hole is a hole. A replay that skipped the middle silently would read as
                 a shorter session than it was. -->
            <div v-else-if="it.kind === 'elided'" class="al-elided">{{ t('agent.live.elided') }}</div>
            <pre v-else-if="it.kind === 'raw'" class="al-pre">{{ it.text }}</pre>
            <!-- user / error already have their own bubble; al-pre here would nest a second box -->
            <span v-else-if="it.kind === 'user'" class="al-plain" v-html="renderPlain(it.text)"></span>
            <span v-else class="al-plain">{{ it.text }}</span>
            <!-- What was sent with the message (IST-7). An image opens full size, like its chip did. -->
            <div v-if="it.kind === 'user' && it.attachments?.length" class="al-sent-files">
              <template v-for="(f, fi) in it.attachments" :key="fi">
                <button
                  v-if="f.preview"
                  type="button"
                  class="al-sent-thumb"
                  :title="f.name"
                  :aria-label="t('agent.live.attachPreview')"
                  @click="previewChip = f"
                >
                  <img :src="f.preview" :alt="f.name" />
                </button>
                <span v-else class="al-sent-file" :title="f.name">
                  <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" aria-hidden="true" v-html="actionIcon('file')"></svg>
                  {{ f.name }}
                </span>
              </template>
            </div>
          </div>
        </template>
        <div v-if="isRunning || isAwaiting" class="al-pulse"></div>
        </template>
      </div>
      <!-- IST-26. Floats over the top rather than sitting in the flow, so showing it does not push
           the conversation down under the reader. -->
      <div v-if="older === 'loading' && !showHistory" class="al-older">
        <LoadingInline :label="t('agent.live.loadingOlder')" />
      </div>
      <!-- Offered rather than taken: the view stays where it was put, and this is how to catch up
           once the reader is done with what they were reading. -->
      <button
        v-if="hasNewBelow"
        type="button"
        class="al-jump"
        :title="t('agent.live.jumpToLatest')"
        @click="scrollBottom"
      >
        <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg>
        {{ t('agent.live.jumpToLatest') }}
      </button>
      </div>

      <!-- Hidden, not removed, while the history list is up: the list takes the composer's room,
           and the textarea keeps what was being typed for when the conversation comes back. -->
      <footer v-show="!showHistory" class="al-foot">
        <div v-if="slashNote" :class="slashNote.error ? 'al-err' : 'al-slash-note'">
          <p v-for="(line, i) in slashNote.lines" :key="i">{{ line }}</p>
        </div>
        <div v-if="errMsg" class="al-err">{{ errMsg }}</div>
        <div v-else-if="isLegacyQuick" class="al-legacy-note">{{ t('agent.live.legacyQuick') }}</div>

        <!-- §2, last row: the app is gone or the approval was revoked. Nothing is thrown away —
             the transcript stays and so does whatever was being typed — but nothing new leaves
             here until the connection is back. -->
        <div v-if="targetStore.offline" class="al-offline">
          <span class="al-offline-badge">{{ t(`agent.target.status.${targetStore.status}`) }}</span>
          <span class="al-offline-msg">{{ t('agent.relay.offline') }}</span>
          <button
            type="button"
            class="btn al-offline-retry btn-primary"
            :disabled="reconnecting"
            @click="onReconnect"
          >
            {{ t('agent.relay.reconnect') }}
          </button>
        </div>

        <!-- ACP: the agent is blocked on this and cannot proceed until answered. The box itself
             is shared with the palette — one prompt, one way of answering it. -->
        <AgentPermissionBox :requests="pendingPermissions" @error="errMsg = $event" />
        <!-- The CLI cannot ask for approval mid-run, so denied calls are recovered by switching
             to a wider mode and telling the agent to try again — in place, or after the running
             turn when the mode needs a relaunch (applyMode). -->
        <div v-if="deniedTools.length" class="al-perm-bar">
          <span class="al-perm-badge">{{ t('agent.live.permissionNeeded') }}</span>
          <span class="al-perm-summary">{{ t('agent.live.permissionSummary', { tools: deniedTools.join(', ') }) }}</span>
          <select class="al-perm-select" v-model="nextPermissionMode">
            <option v-for="m in PERMISSION_MODES" :key="m" :value="m">
              {{ m ? t(`agent.permission.${m}`) : t('agent.permission.default') }}
            </option>
          </select>
          <button
            class="btn al-perm-apply btn-primary"
            :disabled="resuming || !canApplyPermission"
            @click="onApplyPermission"
          >
            {{ resuming ? t('agent.live.resuming') : t('agent.live.permissionApply') }}
          </button>
          <button
            type="button"
            class="al-perm-dismiss"
            :title="t('agent.live.permissionDismiss')"
            :aria-label="t('agent.live.permissionDismiss')"
            @click="ackPermissions"
          >×</button>
        </div>
        <!-- The agent refused to open a session because it is not signed in. Recoverable, so
             it gets a prompt of its own rather than the generic "session ended" line. -->
        <div v-if="authMethods.length" class="al-auth">
          <div class="al-auth-head">
            <span class="al-auth-badge">{{ t('agent.live.authTitle') }}</span>
            <span class="al-auth-msg">{{ session.error || t('agent.live.authHint') }}</span>
          </div>
          <div class="al-auth-actions">
            <button
              v-for="m in authMethods"
              :key="m.id"
              class="btn al-auth-btn btn-primary"
              :disabled="authenticating"
              :title="m.description || ''"
              @click="onAuthenticate(m.id)"
            >{{ m.name || m.id }}</button>
          </div>
        </div>
        <div v-else-if="!isAlive" class="al-ended">
          <span class="muted">{{
            session.revivesOnPrompt ? t('agent.live.endedRevivable')
            : resumable ? t('agent.live.endedResumable') : t('agent.live.ended')
          }}</span>
          <button v-if="resumable" class="btn al-resume-btn btn-primary" :disabled="resuming" @click="onResume">
            {{ resuming ? t('agent.live.resuming') : t('agent.live.resume') }}
          </button>
        </div>
        <!-- One card, as in the desktop composers: files on top, the text, then a toolbar with
             attach on the left and send on the right (IST-7). The whole card is the drop zone. -->
        <div
          class="al-composer"
          :class="{ 'is-drop': attachments.dragOver.value, 'is-disabled': !canPrompt }"
          @dragenter.prevent="attachments.onDragEnter"
          @dragover.prevent
          @dragleave="attachments.onDragLeave"
          @drop.prevent="attachments.onDrop"
        >
          <!-- What is attached to the next message. An image shows itself: a screenshot is
               recognised at a glance and a file name is not, and the whole point of attaching one
               is that its contents are the question. -->
          <div v-if="attachments.chips.value.length" class="al-attachments">
            <span
              v-for="chip in attachments.chips.value"
              :key="chip.key"
              class="al-attachment"
              :class="{ 'is-uploading': chip.state === 'uploading', 'is-failed': chip.state === 'failed' }"
              :title="chip.state === 'failed' ? chip.error : chip.name"
            >
              <!-- A thumbnail is too small to read a screenshot from, so it opens full size (IST-7). -->
              <button
                v-if="chip.preview"
                type="button"
                class="al-attachment-thumb"
                :title="t('agent.live.attachPreview')"
                :aria-label="t('agent.live.attachPreview')"
                @click="previewChip = chip"
              >
                <img class="al-attachment-img" :src="chip.preview" :alt="chip.name" />
              </button>
              <span class="al-attachment-name">{{ chip.name }}</span>
              <span v-if="chip.state === 'uploading'" class="al-attachment-pct">
                {{ Math.floor((chip.sent / Math.max(chip.size, 1)) * 100) }}%
              </span>
              <span v-else-if="chip.state === 'failed'" class="al-attachment-pct">
                {{ t('agent.live.attachFailed') }}
              </span>
              <button
                type="button"
                class="al-attachment-x"
                :aria-label="t('agent.live.attachRemove')"
                @click="attachments.remove(chip.key)"
              >×</button>
              <span v-if="chip.state === 'uploading'" class="al-attachment-bar">
                <span :style="{ width: `${Math.floor((chip.sent / Math.max(chip.size, 1)) * 100)}%` }"></span>
              </span>
            </span>
          </div>
          <textarea
            ref="inputEl"
            class="al-composer-input"
            v-model="draft"
            rows="2"
            :placeholder="runnerSwitchPending
              ? t('agent.live.placeholderRunnerSwitch', { name: composerRunnerName })
              : isRunning ? t('agent.live.placeholderRunning') : t('agent.live.placeholder')"
            :disabled="!canPrompt"
            @keydown.enter.exact.prevent="onSend"
            @keydown.enter.shift.exact="() => {}"
            @paste="attachments.onPaste"
          ></textarea>
          <div class="al-composer-bar">
            <!-- The button beside drop and paste (IST-7): a file that is not on screen has no other way in. -->
            <!-- Before the first message the files wait in the browser and are uploaded into the
                 conversation the message starts. -->
            <template v-if="attachments.canAttach.value">
              <button
                type="button"
                class="al-composer-icon"
                :disabled="!canPrompt"
                :title="t('agentAsk.attach')"
                :aria-label="t('agentAsk.attach')"
                @click="fileInputEl?.click()"
              >
                <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" v-html="actionIcon('plus')"></svg>
              </button>
              <input ref="fileInputEl" type="file" multiple hidden @change="onPickFiles" />
            </template>
            <!-- The host's own chips — 빠른 검색 puts its folder picker here, where it is chosen
                 before the first message. -->
            <slot name="composer-extra" />
            <!-- Model and permission sit with the message they apply to, not in the header. -->
            <!-- Runner (IST-7). A CLI cannot take over another CLI's conversation, so picking one
                 starts a new session for the issue on it; this one stays in the list. -->
            <!-- Same chip pickers and icons as the quick chat's composer, so the two read alike. -->
            <ComboSelect
              v-if="runnerChoices.length > 1"
              chip
              flat
              icon="bot"
              :model-value="composerSession.runnerId"
              :options="runnerChoices.map((r) => ({ value: r.id, label: r.name || r.id }))"
              :disabled="changing"
              :title="t('agent.live.runnerTitle')"
              :aria-label="t('agent.live.runnerTitle')"
              @update:model-value="onRunnerPick"
            />
            <!-- One runner, nothing to pick — but the palette still says which one answers. -->
            <span v-else-if="palette && composerSession.runnerId" class="al-composer-meta" :title="t('agentAsk.runner')">
              {{ composerRunnerName }}
            </span>
              <!-- Editable in place: a session started on a rejected model name would otherwise
                   stay wrong through every resume. -->
              <ComboSelect
                v-if="canSetModel"
                chip
                flat
                icon="sparkles"
                :model-value="composerSession.model || ''"
                :options="[
                  { value: '', label: t('agent.actions.modelDefault') },
                  ...modelChoices.map((m) => ({ value: m, label: m })),
                  { value: '__custom__', label: t('agent.live.modelCustom') },
                ]"
                :disabled="changing"
                :title="t('agent.live.modelTitle')"
                :aria-label="t('agent.live.modelTitle')"
                @update:model-value="onModelPick"
              />
              <span v-else class="al-composer-meta">{{ composerSession.model || t('agent.actions.modelDefault') }}</span>
              <!-- Thinking effort (IST-111), right after the model it tunes. Only where the runner
                   takes one; ACP has no call for it. -->
              <ComboSelect
                v-if="effortChoices.length"
                chip
                flat
                icon="activity"
                :model-value="composerSession.effort || ''"
                :options="[
                  { value: '', label: t('agent.effort.default') },
                  ...effortChoices.map((e) => ({ value: e, label: t(`agent.effort.${e}`) })),
                ]"
                :disabled="changing"
                :title="t('agent.live.effortTitle')"
                :aria-label="t('agent.live.effortTitle')"
                @update:model-value="onEffortPick"
              />
              <!-- ACP names its own modes (no icon of ours fits them, so the shield marks the picker);
                   the launch-flag protocols use our fixed list, one icon per mode. -->
              <ComboSelect
                v-if="canPrompt"
                chip
                flat
                :icon="agentModes.length ? 'shield' : undefined"
                :model-value="composerSession.permissionMode || ''"
                :options="agentModes.length
                  ? agentModes.map((m) => ({ value: m.id, label: m.name || m.id }))
                  : PERMISSION_MODES.map((m) => ({
                    value: m,
                    label: m ? t(`agent.permission.${m}`) : t('agent.permission.default'),
                    icon: PERMISSION_ICON[m],
                  }))"
                :disabled="changing"
                :title="t('agent.permission.badgeTitle')"
                :aria-label="t('agent.permission.badgeTitle')"
                @update:model-value="onModePick"
              />
              <span v-else class="al-composer-meta" :title="t('agent.permission.badgeTitle')">
                {{ composerSession.permissionMode ? t(`agent.permission.${composerSession.permissionMode}`) : t('agent.permission.default') }}
              </span>
            <span class="al-composer-spacer"></span>
            <!-- What the agent is doing, beside the button that acts on it. Three states, not two:
                 a turn blocked on an approval is stopped, waiting for the reader, and a ticking
                 "working" would report the opposite of what is true. -->
            <span
              v-if="isAlive && !authMethods.length"
              class="al-workbar"
              :class="{ busy: isWorking || isAwaiting, blocked: isBlocked }"
              data-test="live-workbar"
            >
              <span v-if="isWorking || isAwaiting" class="al-spin"></span>
              <span v-else-if="isBlocked" class="al-blocked-dot"></span>
              <span class="al-workbar-text">
                {{ isBlocked
                  ? t('agent.live.awaitingAnswer')
                  : isWorking ? (lastActivityLabel || t('agent.live.working'))
                  : isAwaiting ? t('agent.live.awaitingReply')
                  : t('agent.live.waiting') }}
              </span>
              <span v-if="isRunning" class="al-elapsed">{{ elapsedLabel }}</span>
            </span>
            <!-- Send and interrupt are one button: with nothing typed during a turn it stops the
                 turn; with a message it sends (the CLI queues it behind the current turn). -->
            <button
              v-if="stopMode"
              type="button"
              class="al-composer-send is-stop"
              :disabled="targetStore.offline"
              :title="t('agent.live.interruptTitle')"
              :aria-label="t('agent.live.interrupt')"
              @click="onInterrupt"
            >
              <svg fill="currentColor" viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="2" /></svg>
            </button>
            <button
              v-else
              type="button"
              class="al-composer-send"
              :disabled="!canSend"
              :title="t('agent.chat.send')"
              :aria-label="t('agent.chat.send')"
              @click="onSend"
            >
              <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" v-html="actionIcon('send')"></svg>
            </button>
          </div>
        </div>
      </footer>
      </div>
      <ImageLightbox
        v-if="previewChip?.preview"
        :src="previewChip.preview"
        :file-name="previewChip.name"
        @close="previewChip = null"
      />
      <!-- The issue itself, beside the conversation rather than on top of it. Reading the ticket
           is what the reader keeps coming back for, and a popup means dismissing it every time. -->
      <!-- Grab bar, as on the issue list's side panel. Dragging past SIDE_CLOSE_AT closes the panel. -->
      <div
        v-if="sideIssue || showPluginSide"
        class="al-side-resizer"
        :class="{ closing: sideClosing }"
        role="separator"
        :aria-label="t('agent.dialog.resizeSide')"
        :title="t('agent.dialog.resizeSide')"
        @mousedown.prevent="startSideResize"
      >
        <span class="al-side-grip">
          <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('chevron-right')"></svg>
        </span>
      </div>
      <aside
        v-if="sideIssue"
        class="al-side"
        :class="{ closing: sideClosing }"
        :style="{ flexBasis: sideWidth + 'px' }"
      >
        <div class="al-side-head">
          <span class="al-side-code">{{ sideIssue.code }}</span>
          <button type="button" class="al-side-title" :title="t('agent.dialog.popout')" @click="popoutIssue">{{ sideIssue.title }}</button>
          <button type="button" class="header-btn" :title="t('agent.dialog.popout')" :aria-label="t('agent.dialog.popout')" @click="popoutIssue">
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('external-link')"></svg>
          </button>
          <button type="button" class="modal-close" :aria-label="t('common.close')" @click="sideIssue = null">
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="16" height="16" v-html="actionIcon('close')"></svg>
          </button>
        </div>
        <div class="al-side-body">
          <IssueDetailContent :issue="sideIssue" />
          <section class="al-cmts">
            <div class="al-cmts-head">
              {{ t('views.issueDetailModal.comments') }}
              <span class="al-cmts-count">{{ sideComments.length }}</span>
            </div>
            <div v-for="c in sideComments" :key="c.id" class="al-cmt">
              <div class="al-cmt-meta">
                <strong>{{ c.userName }}</strong>
                <span v-if="c.importedMarker" class="pill pill-sm" :title="t('views.issueTransfer.importedTooltip')">{{ t('views.issueTransfer.imported') }}</span>
                <span>{{ new Date(c.createdAt).toLocaleString() }}</span>
              </div>
              <div class="al-cmt-content markup-body" v-html="renderHTML(c.content || '')"></div>
            </div>
          </section>
        </div>
        <!-- The issue view's comment card (`cmt-composer`, main.scss): textarea on top, send below. -->
        <div v-if="!issueStore.readOnly" class="al-cmt-input">
          <div class="cmt-composer">
            <textarea
              v-model="commentDraft"
              class="cmt-composer-input"
              rows="2"
              :placeholder="t('agent.dialog.commentPlaceholder')"
              @keydown.enter.ctrl.exact.prevent="submitComment"
              @keydown.enter.meta.exact.prevent="submitComment"
            ></textarea>
            <div class="cmt-composer-bar">
              <button
                type="button"
                class="cmt-composer-send"
                :title="t('agent.dialog.commentSubmit')"
                :aria-label="t('agent.dialog.commentSubmit')"
                :disabled="!commentDraft.trim() || commentSending"
                @click="submitComment"
              >
                <span v-if="commentSending" class="btn-spin"></span>
                <svg v-else fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="15" height="15" v-html="actionIcon('send')"></svg>
              </button>
            </div>
          </div>
        </div>
      </aside>
      <div v-else-if="sideLoading" class="al-side al-side-loading" :style="{ flexBasis: sideWidth + 'px' }">
        <LoadingInline block />
      </div>
      <aside
        v-else-if="showPluginSide && pluginSideId"
        class="al-side al-side-plugin"
        :class="{ closing: sideClosing }"
        :style="{ flexBasis: sideWidth + 'px' }"
      >
        <div class="al-side-head">
          <span class="al-side-code">{{ t('views.plugins.preview.side') }}</span>
          <span class="al-side-label">{{ pluginSideId }}</span>
          <button type="button" class="header-btn" :title="t('views.plugins.preview.refresh')" :aria-label="t('views.plugins.preview.refresh')" @click="pluginRefresh++">
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('refresh')"></svg>
          </button>
          <button type="button" class="modal-close" :aria-label="t('common.close')" @click="pluginSideOpen = false">
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="16" height="16" v-html="actionIcon('close')"></svg>
          </button>
        </div>
        <div class="al-side-plugin-body">
          <PluginSessionPreview :plugin-id="pluginSideId" :refresh-key="pluginRefresh" />
        </div>
      </aside>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { usePaletteChatDraft } from '@/composables/useCommandPalette'
import { useI18n } from 'vue-i18n'
import { useDialogWindow } from '@/composables/useDialogWindow'
import { marked } from 'marked'
import { sanitizeHtml, hasMarkdownSyntax, linkBareIssueCodes } from '@/utils/jiraMarkup'
import { addCodeCopyButtons, onCodeCopyClick } from '@/utils/codeCopy'
import { raiseOnPress } from '@/utils/modalStack'
import { actionIcon } from '@/utils/uiIcons'
import {
  useAgentSessionStore,
  isResumable,
  asksDuringRun,
  PERMISSION_MODES,
  PERMISSION_ICON,
  effortLevelsFor,
  type AgentSession,
  type SessionItem,
  type PermissionRequest,
  type SentAttachment,
} from '@/stores/agentSessionStore'
import { listRunners, type Runner } from '@/utils/localAgent'
import { useRoute, useRouter } from 'vue-router'
import { useIssueViewStore } from '@/stores/issueViewStore'
import { useIssueStore } from '@/stores/issueStore'
import { useSourceDiffStore } from '@/stores/sourceDiffStore'
import { PALETTE_SESSION_CODE, useAgentAskStore } from '@/stores/agentAskStore'
import { PLUGIN_SESSION_CODE, pluginSessionOf } from '@/plugins-host/agentBrief'
import { get, post } from '@/api/client'
import { useDialog } from '@/stores/dialogStore'
import { useAgentTargetStore } from '@/stores/agentTargetStore'
import { agentErrorMessage } from '@/utils/agentErrorMessage'
import { useAgentAttachments } from '@/composables/useAgentAttachments'
import AgentPermissionBox from '@/components/AgentPermissionBox.vue'
import AgentTargetStatusChip from '@/components/AgentTargetStatusChip.vue'
import ComboSelect from '@/components/ComboSelect.vue'
import IssueDetailContent from '@/components/IssueDetailContent.vue'
import ImageLightbox from '@/components/ImageLightbox.vue'
import LoadingInline from '@/components/LoadingInline.vue'
import PluginSessionPreview from '@/components/plugins/PluginSessionPreview.vue'
import type { SlashNote } from '@/utils/quickChatSlash'

marked.use({ gfm: true, breaks: true })

const { t } = useI18n()
const dialog = useDialog()

const modalEl = ref<HTMLElement | null>(null)
// Shared with AgentChatDialog so both agent dialogs open at the size last chosen.
const EXPAND_KEY = 'agent-dialog-expanded'
// A floating window like the issue popup — stack, window bar, expand, resize grip (IST-119). Its
// registry key stays the same while a runner switch swaps its session.
const { modalStackId, overlayZ, isTop, raise, expanded, toggleExpand, overlayClass, boxClass, dragEnabled, onBackdrop: windowBackdrop } = useDialogWindow({
  el: modalEl,
  prefix: 'live',
  kind: 'chat',
  // 빠른 검색's conversation is one window like the others — only its single instance sets it apart.
  label: () => (props.palette ? t('agent.windows.quickChat') : session.value?.issueCode || session.value?.title || ''),
  close: () => emit('close'),
  placementKey: 'it-agent-live-dialog-box',
  expandKey: EXPAND_KEY,
})

/** Nor the tail of a drag on the issue panel's divider. */
function onBackdrop() {
  if (sideDragging) return
  windowBackdrop()
}

const props = defineProps<{
  /**
   * Absent only for a 빠른 검색 conversation that has not started yet (`palette`): the dialog
   * shows an empty transcript and a composer, and the first message starts the session.
   */
  session?: AgentSession | null
  /** Drawn for 빠른 검색 — the host supplies the header, history and folder through slots. */
  palette?: boolean
  /** Show the host's `history` slot in place of the transcript. */
  showHistory?: boolean
  /**
   * Starts the session with this first message (`palette`, before a session exists). Awaited, so a
   * refusal lands in this dialog's own error line with the message still in the box.
   */
  start?: (text: string, files?: File[], shown?: SentAttachment[]) => Promise<boolean>
  /**
   * Quick chat slash commands (`palette`), run by the host so both of its inputs share one
   * handler. null: not a command, send as usual. An error note keeps the text in the box.
   */
  slash?: (text: string) => { note?: SlashNote } | null
}>()
const emit = defineEmits<{ close: [] }>()
const askStore = useAgentAskStore()
/** A 빠른 검색 conversation before its first message: there is no session to talk to yet. */
/**
 * A conversation the quick-chat loop started (it carries no issue code), opened from history.
 *
 * Readable, not continuable. The relay app hands a message for it to the quick loop, which lives in
 * the app's memory and lets go of a conversation once it is done with it — after that the message
 * is accepted, no turn ever starts, and this dialog waited on "작업 중" with nothing to stop. So a
 * message typed here starts a new work conversation instead, and the composer says so.
 */
const isLegacyQuick = computed(() => !!props.palette && !!props.session && !props.session.issueCode)
/**
 * Another runner was picked for a palette conversation that has started (IST-46). A CLI cannot take
 * over another CLI's conversation, so the next message starts a new one on the picked runner; the
 * current one is left running, like a pick held for an ended session's restart (IST-35).
 */
const runnerSwitchPending = computed(
  () =>
    !!props.palette &&
    !!props.session &&
    !isLegacyQuick.value &&
    !!askStore.selectedRunnerId &&
    askStore.selectedRunnerId !== session.value.runnerId,
)
/**
 * Nothing here to send to: a palette conversation not started yet, a quick-loop transcript, or one
 * whose runner is being switched — the next message starts a new conversation in each case.
 */
const isDraft = computed(
  () => !!props.palette && (!props.session || isLegacyQuick.value || runnerSwitchPending.value),
)

const sessionStore = useAgentSessionStore()
const targetStore = useAgentTargetStore()
const issueViewStore = useIssueViewStore()
const issueStore = useIssueStore()
const sourceDiff = useSourceDiffStore()
/** The palette conversation has no issue and no checkout, so it has no changed source. Neither has a
 *  plugin build conversation (IST-60): no issue backs it and it runs in the relay scratch workspace. */
const isPaletteSession = computed(
  () => session.value.issueCode === PALETTE_SESSION_CODE || session.value.issueCode === PLUGIN_SESSION_CODE,
)
const router = useRouter()
const route = useRoute()

// The palette's composer outlives the dialog: closing and reopening quick chat keeps what was typed (IST-101).
const draft = props.palette ? usePaletteChatDraft() : ref('')
const errMsg = ref('')
const slashNote = ref<SlashNote | null>(null)
// A slash note answers the line that produced it; typing the next one retires it.
watch(draft, (v) => { if (v) slashNote.value = null })
const scrollEl = ref<HTMLDivElement | null>(null)
const inputEl = ref<HTMLTextAreaElement | null>(null)
const allRunners = ref<Runner[]>([])

// props.session is a snapshot; the store holds the live record. Before a palette conversation has
// started, a stand-in carries what the first message will start with — the palette's choices — so
// every chip and label reads the same fields it will read once the session exists.
const session = computed<AgentSession>(() => {
  if (props.session) return sessionStore.sessions.get(props.session.id) || props.session
  return draftSession.value
})
/** What the palette's next message would start with — the palette's own choices. */
const draftSession = computed<AgentSession>(() => {
  const runnerId = askStore.selectedRunnerId || ''
  return {
    id: '',
    issueCode: PALETTE_SESSION_CODE,
    runnerId,
    model: askStore.selectedModel || '',
    effort: askStore.selectedEffort || '',
    permissionMode: askStore.permissionMode || '',
    protocol: sessionStore.sessionRunners.find((r) => r.runnerId === runnerId)?.protocol,
    status: 'idle',
    createdAt: 0,
    lastActivityAt: 0,
  } as AgentSession
})
/** What the composer's pickers apply to: the next message, which starts from the draft until a session holds it. */
const composerSession = computed(() => (isDraft.value ? draftSession.value : session.value))
const items = computed(() => sessionStore.timelineOf(session.value.id))

// Never for a quick-loop transcript: nothing this dialog sends can be running there (see isLegacyQuick).
const isRunning = computed(() => !isLegacyQuick.value && session.value.status === 'running')
/**
 * Sent, and the app has not started the turn yet (RLY-5-127). Shown, not acted on: every rule that
 * waits for a running turn to end still reads `isRunning`, which is the app's own word.
 */
const isAwaiting = computed(
  () => !isLegacyQuick.value && !isRunning.value && sessionStore.awaitingReply.has(session.value.id),
)
const isAlive = computed(
  () => session.value.status !== 'exited' && session.value.status !== 'failed',
)
/** A live session plus a target that can still be reached. The textarea stays enabled either
 *  way — §2 keeps the half-written message, and disabling the box is how it gets lost. */
/** True from the key press until the app has answered, so one message cannot be sent twice. */
const sending = ref(false)
/**
 * An ended relay session still takes a prompt — the app restarts it for that message. So does one
 * whose runner is being switched: the message starts a new conversation rather than reaching it.
 */
const canPrompt = computed(
  () => isAlive.value || !!session.value.revivesOnPrompt || runnerSwitchPending.value,
)
/** A turn is running and nothing is typed: the send button interrupts instead. */
const stopMode = computed(() => isRunning.value && !draft.value.trim())
const canSend = computed(
  () => !!draft.value.trim() && canPrompt.value && !targetStore.offline && !sending.value,
)

/**
 * Files for the next message (RLY-3-5). Dropped or pasted on the composer, uploaded to this
 * conversation, and sent as ids — the browser never holds a path.
 *
 * The chips are `.value`-accessed in the template because the composable returns refs rather than
 * being destructured here; keeping the group under one name is what makes it obvious in the markup
 * that every piece of it belongs to the same feature.
 */
const attachments = useAgentAttachments({
  conversationId: () => session.value.id,
  hold: () => isDraft.value,
  maxBytes: () => attachLimitMb.value * 1024 * 1024,
  onError: (name) => {
    errMsg.value = t('agent.live.attachTooLarge', {
      name,
      mb: Math.floor(attachments.limit.value / (1024 * 1024)),
    })
  },
})

/**
 * The issue's project upload limit, as the issue's own attachments use it (IST-7) — defaulting to
 * 3MB when unset. The palette's conversation has no project, so it keeps the app's ceiling.
 */
const attachLimitMb = computed(() => {
  if (isPaletteSession.value) return 0
  const prefix = (session.value.issueCode || '').split('-')[0]
  const mb = issueStore.projects.find((p) => p.prefix === prefix)?.maxFileSizeMb
  return mb && mb > 0 ? mb : 3
})

const fileInputEl = ref<HTMLInputElement | null>(null)
/** The image open full size — a composer chip or a file on a sent message. */
const previewChip = ref<{ name: string; preview?: string } | null>(null)

function onPickFiles(e: Event) {
  const input = e.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  // Cleared so picking the same file again still fires `change`.
  input.value = ''
  if (files.length) void attachments.add(files)
  void nextTick(() => inputEl.value?.focus())
}

// Scanning a checkout is `git`, and a target that cannot do it says so rather than drawing a
// button that opens an empty panel.
const gitSupport = computed(() => targetStore.supports('git'))
const gitNote = computed(() =>
  gitSupport.value === 'native'
    ? t('agent.target.needsTargetComputer')
    : t('agent.target.unsupported'),
)

const reconnecting = ref(false)

/** §2: the one recovery offered. No automatic switch to another device. */
async function onReconnect() {
  reconnecting.value = true
  errMsg.value = ''
  try {
    await targetStore.refresh()
  } finally {
    reconnecting.value = false
  }
}

// ---------- context usage ----------
// Reported by the agent on each turn, not estimated from character counts: the input side
// of the last turn is exactly what occupies the window going into the next one.
function compactTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`
  if (n >= 1_000) return `${Math.round(n / 1000)}k`
  return String(n)
}

const contextLabel = computed(() => {
  const used = session.value.contextTokens
  if (!used) return ''
  const win = session.value.contextWindow
  return win ? `${compactTokens(used)} / ${compactTokens(win)}` : compactTokens(used)
})

const contextRatio = computed(() => {
  const used = session.value.contextTokens
  const win = session.value.contextWindow
  return used && win ? used / win : 0
})

const contextLevel = computed(() => {
  const r = contextRatio.value
  if (r >= 0.9) return 'high'
  if (r >= 0.7) return 'warn'
  return 'low'
})

/** Asks the agent to compact its own context. The CLI handles the slash command itself. */
async function onCompact() {
  errMsg.value = ''
  try {
    await sessionStore.send(session.value.id, '/compact')
  } catch (e) {
    errMsg.value = agentErrorMessage(e)
  }
}

/** Title fetched for a session whose issue is not in the store yet, keyed by issue code. */
const fetchedIssueTitle = ref<{ code: string; title: string } | null>(null)
/** The issue's own title — never the session's, which may be a prompt line (IST-109). */
const issueTitle = computed(() => {
  if (isPaletteSession.value) return ''
  const code = session.value.issueCode
  return issueStore.issues.find((i: { code?: string }) => i.code === code)?.title
    || (fetchedIssueTitle.value?.code === code ? fetchedIssueTitle.value.title : '')
})
watch(() => session.value.issueCode, async (code) => {
  if (!code || isPaletteSession.value || issueTitle.value) return
  try {
    const issue = await get<{ title?: string }>(`/issues/${encodeURIComponent(code)}`)
    if (session.value.issueCode === code) fetchedIssueTitle.value = { code, title: issue?.title || '' }
  } catch {
    // The header simply goes without a title; the code chip still names the issue.
  }
}, { immediate: true })

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function renderHTML(content: string): string {
  try {
    // The model's output is markdown, and marked passes embedded HTML straight through — so it is
    // untrusted markup by the time it reaches v-html. Same sanitizer the issue bodies use.
    const html = sanitizeHtml(marked.parse(content, { async: false }) as string)
    // After sanitizing, so the link's data attribute is ours and not the model's.
    return addCodeCopyButtons(
      linkBareIssueCodes(html, issueStore.projects.map((p) => p.prefix)),
      t('agent.dialog.copyCode'),
    )
  } catch (_) {
    return `<pre class="al-pre">${escapeHtml(content)}</pre>`
  }
}

/** A plain-text message, escaped, with its issue codes linked. */
function renderPlain(content: string): string {
  return linkBareIssueCodes(escapeHtml(content), issueStore.projects.map((p) => p.prefix))
}

// ---------- open the issue ----------
// In page mode the dialog gets out of the way and navigates; in modal mode it stays put
// and the issue opens on top of it via the app-level host.
/** The issue shown beside the conversation, or null when the panel is closed. */
const sideIssue = ref<any | null>(null)
const sideLoading = ref(false)

/**
 * Opens the issue in the side panel. Deliberately not the app-level modal or the issue page:
 * both take the conversation away, and this is read while the agent works.
 */
async function openIssue() {
  const code = session.value.issueCode
  if (!code || isPaletteSession.value) return
  // Clicking the code again puts the panel away — it is the same control either way.
  if (sideIssue.value?.code === code) {
    sideIssue.value = null
    return
  }
  await loadSideIssue(code)
}

/** Puts the issue with this code in the side panel, from the store when it is there. */
async function loadSideIssue(code: string) {
  const cached = issueStore.issues.find((i: { code?: string }) => i.code === code)
  if (cached) {
    sideIssue.value = cached
    return
  }
  sideIssue.value = null
  sideLoading.value = true
  try {
    const fetched = await get<any>(`/issues/${encodeURIComponent(code)}`)
    // Another conversation may have been opened while this was loading.
    if (session.value.issueCode === code) sideIssue.value = fetched
  } catch (e) {
    errMsg.value = t('agent.dialog.openIssueFailed', { error: String(e) })
  } finally {
    sideLoading.value = false
  }
}

// Opening another conversation (from a notification, say) reuses this dialog. An open side panel
// follows it to that conversation's issue instead of staying on the previous one.
watch(() => session.value.issueCode, (code, prev) => {
  if (code === prev || (!sideIssue.value && !sideLoading.value)) return
  commentDraft.value = ''
  if (!code || isPaletteSession.value) {
    sideIssue.value = null
    return
  }
  loadSideIssue(code)
})

// ---------- side panel width ----------
// Dragged by the grab bar between the conversation and the issue. Capped at 60% of the dialog body
// so the conversation stays usable; released below SIDE_CLOSE_AT it closes the panel instead.
const SIDE_WIDTH_KEY = 'it-agent-side-width'
const SIDE_DEFAULT = 380
const SIDE_MAX_RATIO = 0.6
const SIDE_CLOSE_AT = 160
const SIDE_DRAG_FLOOR = 80
const storedSide = Number(localStorage.getItem(SIDE_WIDTH_KEY))
const sideWidth = ref(storedSide >= SIDE_CLOSE_AT ? storedSide : SIDE_DEFAULT)
const sideClosing = computed(() => sideWidth.value < SIDE_CLOSE_AT)
/** Set while dragging and until the click that follows the release, which may land on the backdrop. */
let sideDragging = false
/** False until the pointer actually moves, so a plain click on the grip reads as "close". */
let sideMoved = false
let dragStartX = 0
let dragStartW = 0
let widthBeforeDrag = SIDE_DEFAULT

function sideMaxWidth(): number {
  const main = modalEl.value?.querySelector('.al-main') as HTMLElement | null
  return Math.round((main?.clientWidth ?? window.innerWidth) * SIDE_MAX_RATIO)
}

function startSideResize(e: MouseEvent) {
  sideDragging = true
  sideMoved = false
  dragStartX = e.clientX
  dragStartW = sideWidth.value
  widthBeforeDrag = sideWidth.value
  document.body.style.userSelect = 'none'
  document.addEventListener('mousemove', onSideResizeMove)
  document.addEventListener('mouseup', onSideResizeUp)
}

function onSideResizeMove(e: MouseEvent) {
  if (Math.abs(dragStartX - e.clientX) > 3) sideMoved = true
  const next = dragStartW + (dragStartX - e.clientX)
  sideWidth.value = Math.min(sideMaxWidth(), Math.max(SIDE_DRAG_FLOOR, next))
}

function onSideResizeUp() {
  document.body.style.userSelect = ''
  document.removeEventListener('mousemove', onSideResizeMove)
  document.removeEventListener('mouseup', onSideResizeUp)
  if (!sideMoved || sideClosing.value) {
    // A click, or a release below the threshold, closes. Reopening comes back at the width it had.
    sideWidth.value = widthBeforeDrag
    if (sideIssue.value) sideIssue.value = null
    else pluginSideOpen.value = false
  } else {
    localStorage.setItem(SIDE_WIDTH_KEY, String(sideWidth.value))
  }
  setTimeout(() => { sideDragging = false }, 0)
}

/** Keeps the stored width inside the cap when the dialog is narrower than when it was set. */
watch(sideIssue, async (v) => {
  if (!v) return
  await nextTick()
  sideWidth.value = Math.min(sideWidth.value, sideMaxWidth())
})

// ---------- plugin draft preview (IST-60) ----------
// A plugin build conversation shows the draft it is working on beside it, open by default. The
// plugin id comes from this browser's record of the sessions it started (pluginSessionOf).
const pluginSideId = computed(() =>
  session.value?.issueCode === PLUGIN_SESSION_CODE ? pluginSessionOf(session.value.id)?.pluginId || null : null,
)
const pluginSideOpen = ref(true)
const showPluginSide = computed(() => !!pluginSideId.value && pluginSideOpen.value && !sideIssue.value && !sideLoading.value)
/** Bumped when the agent's turn ends — a save_plugin_draft would have landed by then. */
const pluginRefresh = ref(0)
watch(() => isRunning.value || isAwaiting.value, (busy, was) => {
  if (was && !busy && pluginSideId.value) pluginRefresh.value++
})
watch(() => session.value?.id, () => { pluginSideOpen.value = true })
// A page needs more room than an issue: open at least ~600px wide, without storing it as the width.
watch(showPluginSide, async (v) => {
  if (!v) return
  await nextTick()
  sideWidth.value = Math.min(Math.max(sideWidth.value, 600), sideMaxWidth())
}, { immediate: true })

/**
 * Edits made inside the panel (status, assignee…) go through issueStore.updateIssue, which swaps in
 * a new object in the store rather than patching the one shown here. Rebind to the store's copy;
 * an issue fetched by code is not in the store at all, so read it again.
 */
watch(() => issueStore.issueMutationCount, async () => {
  const current = sideIssue.value
  if (!current) return
  const cached = issueStore.issues.find((i: { id?: string }) => i.id === current.id)
  if (cached) {
    sideIssue.value = cached
    return
  }
  try {
    const fresh = await get<any>(`/issues/${encodeURIComponent(current.code)}`, { silent: true })
    // The panel may have been closed or switched while the read was in flight.
    if (sideIssue.value?.id === current.id) sideIssue.value = fresh
  } catch {
    // Keep what is on screen; the next change retries.
  }
})

/**
 * Issue codes linked in the messages follow the issue view mode: the page in page mode (the
 * dialog gets out of the way), otherwise the app-level modal on top of the conversation.
 * Modified clicks keep the browser's own handling (new tab, copy address).
 */
async function onIssueLinkClick(e: MouseEvent) {
  if (onCodeCopyClick(e, t('agent.dialog.codeCopied'))) return
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
  const link = (e.target as HTMLElement).closest<HTMLAnchorElement>('a[data-issue-code]')
  const code = link?.dataset.issueCode
  if (!code) return
  e.preventDefault()
  if (issueViewStore.mode === 'page') {
    emit('close')
    router.push({ name: 'issue-detail', params: { orgSlug: route.params.orgSlug, code } })
    return
  }
  try {
    const cached = issueStore.issues.find((i: { code?: string }) => i.code === code)
    await issueViewStore.openIssueByCode(code, cached)
  } catch (err) {
    errMsg.value = t('agent.dialog.openIssueFailed', { error: String(err) })
  }
}

// ---------- side panel: popout & comments ----------
/** Opens the issue in the app-level issue modal, stacked above this dialog. */
async function popoutIssue() {
  const issue = sideIssue.value
  if (!issue?.code) return
  try {
    await issueViewStore.openIssueByCode(issue.code, issue)
  } catch (e) {
    errMsg.value = t('agent.dialog.openIssueFailed', { error: String(e) })
  }
}

// Newest first, like the issue list's side panel.
const sideComments = computed<any[]>(() =>
  [...(sideIssue.value?.comments || [])].sort((a: any, b: any) =>
    String(b.createdAt).localeCompare(String(a.createdAt)),
  ),
)
const commentDraft = ref('')
const commentSending = ref(false)

/**
 * Posts straight to the API rather than through issueStore.addComment: the side issue may have been
 * fetched by code and not be in the store's cache, which addComment requires.
 */
async function submitComment() {
  const issue = sideIssue.value
  const content = commentDraft.value.trim()
  if (!issue || !content || commentSending.value) return
  commentSending.value = true
  errMsg.value = ''
  try {
    const comment = await post<any>(
      `/manage/issues/${issue.projectId}/${issue.id}/comments`,
      { content, attachments: [] },
    )
    issue.comments = [...(issue.comments || []), comment]
    commentDraft.value = ''
  } catch (e) {
    errMsg.value = t('agent.dialog.commentFailed', { error: String(e) })
  } finally {
    commentSending.value = false
  }
}


// ---------- tool call grouping ----------
// A long run of tool calls otherwise pushes the actual answer off screen, so a finished
// run collapses into a single "ran N commands" row. A call that is still running is left
// out of the group and shown on its own, so the user can always see what is happening now.
// Two is enough to be worth summarizing: "파일 1개 편집 · 명령 1개 실행" reads better than two rows
// naming the tools. A single call still shows on its own, where the tool name is the clearest thing
// that can be said.
const GROUP_MIN = 2

/** A row the relay app adds itself after an MCP issue creation (IST-53) reads as what it did. */
function toolLabel(name: string | undefined): string | undefined {
  return name === 'attach_chat_files' ? t('agent.live.toolAttachChatFiles') : name
}

/** What a tool did, for the summary line. Anything unrecognized falls back to a plain count. */
type ToolKind = 'edit' | 'run' | 'read' | 'mcp' | 'other'

function toolKindOf(name: string): ToolKind {
  // MCP tools arrive as mcp__<server>__<tool>; the user thinks of these as "MCP 호출", not as the
  // server's own vocabulary.
  if (name.startsWith('mcp__')) return 'mcp'
  if (/^(Edit|MultiEdit|Write|NotebookEdit)$/.test(name)) return 'edit'
  if (/^(Bash|BashOutput|KillShell|KillBash)$/.test(name)) return 'run'
  if (/^(Read|Grep|Glob|LS|WebFetch|WebSearch)$/.test(name)) return 'read'
  return 'other'
}

/** Display-only row; never produced by normalizeEvent. */
interface ToolGroupRow {
  kind: 'toolGroup'
  groupKey: string
  count: number
  failed: number
  breakdown: Partial<Record<ToolKind, number>>
}

/** "파일 1개 편집 · 명령 2개 실행" — the same shape of summary the desktop agents show. */
function groupLabel(row: ToolGroupRow): string {
  const order: ToolKind[] = ['edit', 'run', 'mcp', 'read', 'other']
  const parts = order
    .filter((k) => row.breakdown[k])
    .map((k) => t(`agent.live.toolKind.${k}`, { n: row.breakdown[k] }))
  return parts.length ? parts.join(' · ') : t('agent.live.toolGroup', { n: row.count })
}
type Row = SessionItem | ToolGroupRow

const openGroups = ref<Set<string>>(new Set())

function toggleGroup(key: string) {
  const next = new Set(openGroups.value)
  if (!next.delete(key)) next.add(key)
  openGroups.value = next
}

const rows = computed<Row[]>(() => {
  const list = items.value
  const out: Row[] = []
  let i = 0
  while (i < list.length) {
    const it = list[i]
    if (!it) {
      i++
      continue
    }
    if (it.kind === 'tool' && it.result !== undefined) {
      const run: SessionItem[] = []
      let j = i
      while (j < list.length) {
        const c = list[j]
        if (!c || c.kind !== 'tool' || c.result === undefined) break
        run.push(c)
        j++
      }
      if (run.length >= GROUP_MIN) {
        // Keyed on the first call so the key stays stable as the run grows.
        const groupKey = run[0]?.toolUseId || `g#${i}`
        const breakdown: Partial<Record<ToolKind, number>> = {}
        for (const r of run) {
          const k = toolKindOf(r.toolName || '')
          breakdown[k] = (breakdown[k] || 0) + 1
        }
        out.push({
          kind: 'toolGroup',
          groupKey,
          count: run.length,
          failed: run.filter((r) => r.resultOk === false).length,
          breakdown,
        })
        if (openGroups.value.has(groupKey)) out.push(...run)
      } else {
        out.push(...run)
      }
      i = j
      continue
    }
    out.push(it)
    i++
  }
  return out
})

// ---------- tool row expansion ----------
const openTools = ref<Set<string>>(new Set())

/** Prefer the tool_use id; fall back to position for rows that arrived without one. */
function toolKey(it: SessionItem, idx: number): string {
  return it.toolUseId || `#${idx}`
}
function isOpen(it: SessionItem, idx: number): boolean {
  return openTools.value.has(toolKey(it, idx))
}
function toggle(it: SessionItem, idx: number) {
  const key = toolKey(it, idx)
  const next = new Set(openTools.value)
  if (!next.delete(key)) next.add(key)
  openTools.value = next
}

// ---------- elapsed time ----------
const now = ref(Date.now())
let ticker: number | undefined

const turnStart = computed(() => sessionStore.turnStartOf(session.value.id))
const elapsedLabel = computed(() => {
  const start = turnStart.value
  if (!start) return ''
  const sec = Math.max(0, Math.floor((now.value - start) / 1000))
  const m = Math.floor(sec / 60)
  const s = sec % 60
  return m >= 60
    ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${m}:${String(s).padStart(2, '0')}`
})

/** What the agent is doing right now — the newest meaningful timeline entry. */
const lastActivityLabel = computed(() => {
  for (let i = items.value.length - 1; i >= 0; i--) {
    const it = items.value[i]
    if (!it) continue
    if (it.kind === 'tool') {
      return it.result === undefined
        ? t('agent.live.runningTool', { tool: it.toolName })
        : ''
    }
    if (it.kind === 'thinking') return t('agent.live.thinking')
    if (it.kind === 'assistant') return ''
  }
  return ''
})

/**
 * Whether the view is parked at the newest output.
 *
 * A few pixels of slack: a scroller sitting at the bottom often reports a fractional gap, and
 * a strict comparison would call that "reading further up" and stop following the agent.
 */
const AT_BOTTOM_SLACK = 40
const atBottom = ref(true)
/** New output arrived while the reader was further up — the only time the button is offered. */
const hasNewBelow = ref(false)

function checkAtBottom() {
  const el = scrollEl.value
  if (!el) return
  atBottom.value = el.scrollHeight - el.scrollTop - el.clientHeight <= AT_BOTTOM_SLACK
  if (atBottom.value) hasNewBelow.value = false
}

function scrollBottom() {
  nextTick(() => {
    const el = scrollEl.value
    if (!el) return
    el.scrollTop = el.scrollHeight
    atBottom.value = true
    hasNewBelow.value = false
  })
}

// Keyed on incoming events, not rows — expanding a group higher up must not
// yank the view to the bottom.
watch(
  () => items.value.length,
  () => {
    // Following only continues while the reader is already at the bottom. Scrolling them away
    // from what they were reading is the agent taking the view off them, and a long tool run
    // does it every second or so.
    if (atBottom.value) {
      scrollBottom()
      return
    }
    // A page of older turns landing on top is not news below.
    if (loadingOlder) return
    hasNewBelow.value = true
  },
  { flush: 'post' },
)

// ---------- older turns (IST-26) ----------
/** How close to the top, in px, counts as "reached the start of what is loaded". */
const OLDER_SLACK = 120
const older = computed(() => sessionStore.olderOf(session.value.id))
let loadingOlder = false
/** The last page failed: the next try waits for the reader to scroll rather than looping. */
let olderFailed = false

function onBodyScroll() {
  checkAtBottom()
  void loadOlderIfNearTop()
}

/**
 * Pages in older turns while the view is near the top, keeping the bubble being read in place.
 *
 * Anchored to the distance from the bottom: a page only adds above, so that distance is what
 * stays put while the content grows. Loops while the view is still near the top, because a page
 * of mostly tool activity can add little or nothing to read, and at `scrollTop = 0` there is no
 * scroll event left to ask for the next one. `auto` is the call made without a scroll — on open
 * and when a page lands — and only fills a view that does not overflow yet; it is also skipped
 * after a failure so a dead connection is not retried in a loop.
 */
async function loadOlderIfNearTop(auto = false) {
  const el = scrollEl.value
  const id = session.value.id
  if (!el || !id || loadingOlder || props.showHistory) return
  if (auto && (olderFailed || el.scrollHeight - el.clientHeight > OLDER_SLACK)) return
  loadingOlder = true
  try {
    while (older.value === true && el.scrollTop <= OLDER_SLACK) {
      const fromBottom = el.scrollHeight - el.scrollTop
      const landed = await sessionStore.loadOlder(id)
      olderFailed = !landed
      await nextTick()
      if (session.value.id !== id || scrollEl.value !== el) return
      el.scrollTop = el.scrollHeight - fromBottom
      if (!landed) return
    }
  } finally {
    loadingOlder = false
  }
}

// On open, and whenever the restore says there is more: a short tail leaves no scrollbar to pull
// the next page with.
watch(
  older,
  (state) => {
    if (state === true) nextTick(() => loadOlderIfNearTop(true))
  },
  { immediate: true },
)

// Switching sessions reuses this component, so the previous conversation's scroll position would
// otherwise carry over and open the new one part-way up with a "jump to latest" already showing.
watch(() => session.value.id, () => {
  atBottom.value = true
  hasNewBelow.value = false
  olderFailed = false
  scrollBottom()
})

async function onSend(e?: KeyboardEvent | MouseEvent) {
  // RLY-5-67. An Enter that closes an IME composition belongs to the composition, not to the
  // message: with a Korean keyboard the key that accepts 한글 is the same key that sends, and the
  // browser reports the accepting one with `isComposing`. Without this the app received the
  // message **twice** — the app took the first and refused the second as a revision conflict, so
  // the screen showed 전송 실패 over a question that had in fact been asked and was being answered.
  if (e && 'isComposing' in e && e.isComposing) return
  const text = draft.value.trim()
  // Ahead of canSend: opening an issue or a new conversation needs no connected runner.
  const done = text && props.slash ? props.slash(text) : null
  if (done) {
    errMsg.value = ''
    slashNote.value = done.note ?? null
    if (!done.note?.error) draft.value = ''
    return
  }
  if (!canSend.value) return
  errMsg.value = ''
  if (isDraft.value) {
    // The host starts the session and sends this as its first message; the transcript takes over
    // once the session arrives as the prop.
    if (!props.start) return
    sending.value = true
    try {
      const { files, shown } = attachments.takeHeld()
      if (await props.start(text, files, shown)) {
        draft.value = ''
        attachments.clear()
      }
      else errMsg.value = askStore.error || t('agent.chat.sendFailed', { error: '' })
    } finally {
      sending.value = false
    }
    return
  }
  // Taken before the await: the composer clears as the message leaves, and a file dropped while
  // the send is in flight belongs to the *next* message rather than to this one.
  const shown = attachments.chips.value
    .filter((c) => c.state === 'ready' && c.handle)
    .map((c) => ({ name: c.name, preview: c.preview || undefined }))
  const attachmentIds = attachments.take()
  // The draft is not cleared until the app has it, so a refusal leaves the message to retry —
  // which is why the flag, rather than the empty box, is what keeps the second press out.
  sending.value = true
  try {
    // Sent even mid-turn — the CLI queues it and answers after the current one.
    await sessionStore.send(session.value.id, text, attachmentIds, shown)
    draft.value = ''
    scrollBottom()
  } catch (e) {
    errMsg.value = t('agent.chat.sendFailed', { error: agentErrorMessage(e) })
  } finally {
    sending.value = false
  }
}

async function onInterrupt() {
  errMsg.value = ''
  try {
    await sessionStore.interrupt(session.value.id)
  } catch (e) {
    errMsg.value = agentErrorMessage(e)
  }
}

async function onStop() {
  errMsg.value = ''
  try {
    await sessionStore.stop(session.value.id)
  } catch (e) {
    errMsg.value = agentErrorMessage(e)
  }
}

// Sign-in methods only appear once the agent says authentication is required, so their
// presence is the signal to prompt rather than to report a dead session.
const authMethods = computed(() => session.value.authMethods ?? [])
const authenticating = ref(false)

async function onAuthenticate(methodId: string) {
  authenticating.value = true
  errMsg.value = ''
  try {
    await sessionStore.authenticate(session.value.id, methodId)
  } catch (e) {
    errMsg.value = agentErrorMessage(e)
  } finally {
    authenticating.value = false
  }
}

const resumable = computed(() => isResumable(session.value))
const resuming = ref(false)

async function onResume() {
  resuming.value = true
  errMsg.value = ''
  try {
    await sessionStore.resume(session.value.id)
  } catch (e) {
    errMsg.value = agentErrorMessage(e)
  } finally {
    resuming.value = false
  }
}

// ---------- changing model / permissions mid-session ----------
// Both were fixed at launch, which meant a session started on a wrong model or too narrow a
// permission stayed that way — and a resume put the original value back, reproducing the
// error the user had already worked around inside the conversation.
const changing = ref(false)

/** Models the runner declares. Free-form entry covers anything not listed. */
const modelChoices = computed(() => {
  const r = allRunners.value.find((x) => x.id === composerSession.value.runnerId)
  const listed = r?.models ?? []
  // A model typed by hand, or one the CLI resolved to a name the runner never declared, still has
  // to have an entry — a <select> bound to a value with no matching option renders blank.
  const current = composerSession.value.model
  return current && !listed.includes(current) ? [...listed, current] : listed
})

/**
 * Claude takes `/model` as a turn; ACP has no standard call for it.
 *
 * A relay conversation carries no `protocol` of its own, so it is read off the runner the session
 * runs on (`sessionRunners`) — without that the picker never appeared over the relay, although the
 * app answers `conversation.set-model` (IST-7).
 *
 * `canPrompt` rather than `isAlive`, for this and the permission picker: an ended relay
 * conversation that a prompt revives takes both for that restart (IST-35).
 */
const canSetModel = computed(
  () =>
    canPrompt.value &&
    (composerSession.value.protocol ?? sessionStore.protocolOf(composerSession.value.runnerId)) ===
      'stream-json',
)

/**
 * Effort levels the session's runner takes (IST-111). Empty hides the picker: an ACP runner, or a
 * session that cannot take a prompt. In the palette, before a conversation starts, it is the
 * palette's own pick.
 * A stored value the list does not name is kept, so the select does not render blank.
 */
const effortChoices = computed(() => {
  if (!canPrompt.value) return []
  const levels = effortLevelsFor(
    composerSession.value.protocol ?? sessionStore.protocolOf(composerSession.value.runnerId),
  )
  const current = composerSession.value.effort
  return levels.length && current && !levels.includes(current) ? [...levels, current] : levels
})

/**
 * Runners a session can move to: the ones that run as a resident session. The current one is kept
 * even when it is not listed, so the select does not render blank. In the palette this is the
 * palette's own pick (IST-46), so the two pickers cannot name different runners.
 */
const runnerChoices = computed(() => {
  const listed = allRunners.value.filter((r) => sessionStore.supportsStreaming(r.id))
  if (listed.some((r) => r.id === composerSession.value.runnerId)) return listed
  const current = allRunners.value.find((r) => r.id === composerSession.value.runnerId)
  return current ? [current, ...listed] : listed
})

/** Shown in place of the picker when there is only one runner to name. */
const composerRunnerName = computed(() => {
  const id = composerSession.value.runnerId
  return allRunners.value.find((r) => r.id === id)?.name || id
})

async function onRunnerPick(runnerId: string) {
  // The picker shows the session's own value, so a cancel or a failure leaves it there by itself.
  if (runnerId === composerSession.value.runnerId) return
  // The palette only records the pick: its next message starts the conversation on it
  // (`runnerSwitchPending`), and a running one is left to finish.
  if (props.palette) {
    askStore.pickRunner(runnerId)
    return
  }
  const runner = allRunners.value.find((r) => r.id === runnerId)
  // In-page dialog: in the app window `window.confirm` returns a Promise, so it never stops here.
  if (!(await dialog.confirm({ message: t('agent.live.runnerSwitchConfirm', { name: runner?.name || runnerId }) }))) return
  changing.value = true
  errMsg.value = ''
  try {
    const protocol = sessionStore.protocolOf(runnerId)
    const next = await sessionStore.start({
      issueCode: session.value.issueCode,
      issueTitle: session.value.issueTitle,
      title: session.value.title,
      runnerId,
      cwd: session.value.cwd || undefined,
      // The launch flag is stream-json's; an agent that asks per call negotiates it itself.
      permissionMode: asksDuringRun(protocol) ? undefined : currentPermissionMode.value || undefined,
    })
    // This window is handed the new session, so the conversation swaps in place.
    sessionStore.open(next.id, { replace: session.value.id })
  } catch (e) {
    errMsg.value = agentErrorMessage(e)
  } finally {
    changing.value = false
  }
}

/** Modes named by the agent (ACP). Empty means the fixed list applies. */
const agentModes = computed(() => composerSession.value.modes ?? [])

async function onModelPick(picked: string) {
  // The picker shows the session's own value, so a cancelled prompt or a failed change leaves it
  // naming the model the session is actually on.
  let model = picked
  if (model === '__custom__') {
    const typed = window.prompt(t('agent.live.modelPrompt'), session.value.model || '')
    if (!typed?.trim()) return
    model = typed.trim()
  }
  if (isDraft.value) {
    askStore.selectedModel = model
    return
  }
  changing.value = true
  errMsg.value = ''
  try {
    // '' is the "default model" entry — the desktop turns it into the CLI's own default.
    await sessionStore.setModel(session.value.id, model)
  } catch (e) {
    errMsg.value = agentErrorMessage(e)
  } finally {
    changing.value = false
  }
}

async function onEffortPick(effort: string) {
  if (effort === (composerSession.value.effort || '')) return
  if (isDraft.value) {
    askStore.selectedEffort = effort
    return
  }
  changing.value = true
  errMsg.value = ''
  try {
    await sessionStore.setEffort(session.value.id, effort)
  } catch (e) {
    errMsg.value = agentErrorMessage(e)
  } finally {
    changing.value = false
  }
}

async function onModePick(modeId: string) {
  if (isDraft.value) {
    askStore.pickPermissionMode(modeId)
    return
  }
  if (modeId === currentPermissionMode.value) {
    // Back to where the session already is: whatever was held is simply dropped.
    pendingMode.value = null
    pendingPrompt.value = null
    return
  }
  changing.value = true
  errMsg.value = ''
  try {
    await applyMode(modeId)
  } catch (e) {
    errMsg.value = agentErrorMessage(e)
  } finally {
    changing.value = false
  }
}

/** A mode that needs a relaunch, held until the turn in flight ends. See `applyMode`. */
const pendingMode = ref<string | null>(null)
/** What to tell the agent once `pendingMode` is applied — set by the denied-tools bar. */
const pendingPrompt = ref<string | null>(null)

/**
 * Switches the permission mode without stopping a turn in flight. Answers whether it took effect
 * now (`false`: held in `pendingMode`).
 *
 * Every transport the relay speaks switches in place — ACP and stream-json say so on the wire,
 * app-server carries the policy on its next `turn/start` — and a running turn finishes under the
 * mode it began with. So the change is attempted first and the answer comes from the transport
 * rather than from a protocol list here: the list was wrong about app-server, which was held and
 * then relaunched, and the relaunch passed no mode at all (`--permission-mode` is stream-json
 * only), so the chip moved and nothing else did.
 *
 * What still has no in-place form is `bypassPermissions` on the desktop shell, which launches the
 * Claude CLI without `--allow-dangerously-skip-permissions`. That needs the child relaunched, and
 * relaunching stops it — so it waits for the turn to end. An idle session is relaunched straight
 * away, since there is nothing to lose and resuming carries the conversation over.
 */
async function applyMode(modeId: string): Promise<boolean> {
  try {
    await sessionStore.setMode(session.value.id, modeId)
    pendingMode.value = null
    return true
  } catch {
    // Falls through to the relaunch below.
  }
  if (isRunning.value) {
    pendingMode.value = modeId
    return false
  }
  pendingMode.value = null
  await restartWithMode(modeId)
  return true
}

// The held change lands as soon as the turn it was waiting on is over.
watch(isRunning, async (running) => {
  if (running || pendingMode.value === null) return
  const modeId = pendingMode.value
  const prompt = pendingPrompt.value
  pendingMode.value = null
  pendingPrompt.value = null
  changing.value = true
  try {
    await restartWithMode(modeId)
    if (prompt) await sessionStore.send(session.value.id, prompt)
  } catch (e) {
    errMsg.value = agentErrorMessage(e)
  } finally {
    changing.value = false
  }
})

// ---------- ACP permission requests ----------
// Unlike the stream-json transport — which denies silently and reports it afterwards —
// ACP agents ask first and wait. Answering is what lets the turn continue.
const pendingPermissions = computed(() => sessionStore.permissionsOf(session.value.id))

/** Running, but stopped on a question only the user can answer. */
const isBlocked = computed(() => isRunning.value && pendingPermissions.value.length > 0)
/**
 * The newest entry is a tool still waiting for its result (IST-78). A turn the CLI started on its
 * own could reach an app that never marked it running, so the card said 실행 중 beside a composer
 * saying 대기 중. Only the last entry counts: an interrupted turn ends with a `result` row, and a
 * dead child is caught by `isAlive`, so a result that never comes cannot hold this on.
 */
const hasPendingTool = computed(() => {
  const last = items.value[items.value.length - 1]
  return !!last && last.kind === 'tool' && last.result === undefined
})
/** Running and actually getting on with it. Display only — stopping still needs `isRunning`. */
const isWorking = computed(
  () =>
    (isRunning.value || (!isLegacyQuick.value && isAlive.value && hasPendingTool.value)) &&
    !isBlocked.value,
)

// ---------- permissions ----------
// The bar is transient: it appears when a call is newly denied and goes away once the user
// acts on it or dismisses it. Denials stay in the timeline as a record either way.
const permissionItems = computed(() => items.value.filter((i) => i.kind === 'permission'))
/** Denials the user has already seen — everything before this index is not re-surfaced. */
const ackedPermissions = ref(0)

const deniedTools = computed(() => {
  const names = new Set<string>()
  for (const it of permissionItems.value.slice(ackedPermissions.value)) {
    if (it.toolName) names.add(it.toolName)
  }
  return Array.from(names)
})

function ackPermissions() {
  ackedPermissions.value = permissionItems.value.length
}

const currentPermissionMode = computed(() => session.value.permissionMode || '')
const nextPermissionMode = ref('')
const canApplyPermission = computed(
  () => nextPermissionMode.value !== currentPermissionMode.value,
)

/** Tools that `acceptEdits` alone is enough to unblock. */
const EDIT_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit']

/**
 * Smallest mode that would actually unblock what was denied.
 *
 * `dontAsk` is deliberately never suggested: it suppresses the prompt and denies the call
 * ("denied because Claude Code is running in don't ask mode"), so offering it here would
 * re-run the session into the same wall — and because the button is disabled while the
 * suggestion equals the current mode, a session already in `dontAsk` had no way out at all.
 * Only `auto` (a classifier decides per call) and `bypassPermissions` (allow everything)
 * can actually grant a non-edit tool, so the ladder steps through those.
 */
const suggestedPermissionMode = computed(() => {
  if (!deniedTools.value.length) return currentPermissionMode.value || 'auto'
  const editsOnly = deniedTools.value.every((n) => EDIT_TOOLS.includes(n))
  if (editsOnly && currentPermissionMode.value !== 'acceptEdits') return 'acceptEdits'
  // Nothing left to grant — keep the suggestion where it is so the button stays disabled
  // rather than proposing a narrower mode than the session already runs under.
  if (currentPermissionMode.value === 'bypassPermissions') return 'bypassPermissions'
  // Already letting the classifier decide and still blocked — nothing short of the full
  // bypass will do.
  return currentPermissionMode.value === 'auto' ? 'bypassPermissions' : 'auto'
})

// Preselect the suggestion so granting access is one click, while leaving the choice open.
watch(
  () => [session.value.id, suggestedPermissionMode.value] as const,
  () => {
    nextPermissionMode.value = suggestedPermissionMode.value
  },
  { immediate: true },
)

/** Waits for the supervisor to report the child as gone before relaunching. */
async function waitUntilStopped(timeoutMs = 8000) {
  const start = Date.now()
  while (isAlive.value && Date.now() - start < timeoutMs) {
    await new Promise((r) => setTimeout(r, 150))
  }
}

/** Relaunches the child under `modeId`. `--resume` keeps the conversation. */
async function restartWithMode(modeId: string) {
  if (isAlive.value) {
    await sessionStore.stop(session.value.id)
    await waitUntilStopped()
  }
  await sessionStore.resume(session.value.id, modeId)
}

async function onApplyPermission() {
  resuming.value = true
  errMsg.value = ''
  // Captured before ack clears it — the prompt below names what was blocked.
  const blocked = deniedTools.value.slice()
  const label = nextPermissionMode.value
    ? t(`agent.permission.${nextPermissionMode.value}`)
    : t('agent.permission.default')
  const prompt = t('agent.live.permissionResumePrompt', { mode: label, tools: blocked.join(', ') })
  try {
    // Same path as the picker, so granting access never stops a turn that is still running.
    const now = await applyMode(nextPermissionMode.value)
    ackPermissions()
    // The agent has to be told why to try again — otherwise granting permission looks like it
    // stalled the session. Sent now when the mode took effect (a running turn queues it as the
    // next one); otherwise it goes out right after the held relaunch.
    if (now) await sessionStore.send(session.value.id, prompt)
    else pendingPrompt.value = prompt
  } catch (e) {
    errMsg.value = agentErrorMessage(e)
  } finally {
    resuming.value = false
  }
}

// The palette's search opens above its conversation and hands the top back when it closes (IST-101).
defineExpose({ raise, focus: () => inputEl.value?.focus() })
// Asked forward from elsewhere — a session opened from the issue list, say, while this dialog
// sits under the issue modal.
watch(() => issueViewStore.frontSeq, () => {
  if (issueViewStore.frontLayer === 'agent' && issueViewStore.frontKey === `session:${session.value.id}`) {
    raise()
  }
})
const onKeydown = (e: KeyboardEvent) => {
  if (e.key !== 'Escape') return
  if (!isTop()) return
  e.stopPropagation()
  emit('close')
}
onMounted(async () => {
  // The app may have been restarted since this page loaded, which leaves the target offline and
  // this screen inert with no way back short of a reload (RLY-5-57).
  await targetStore.recoverIfOffline()
  window.addEventListener('keydown', onKeydown)
  ticker = window.setInterval(() => {
    now.value = Date.now()
  }, 1000)
  await loadSession(session.value.id)
  try {
    allRunners.value = await listRunners()
  } catch (_) { /* ignore */ }
  scrollBottom()
  seedWidgetDraft()
  inputEl.value?.focus()
})

/**
 * Reads what a session already has: its transcript, and any approval it is blocked on.
 *
 * On mount, and again whenever the dialog is pointed at another session — a palette conversation
 * starts with none, and is handed one by its first message or by picking it from history.
 */
async function loadSession(id: string) {
  if (!id) return
  // Live sessions are replayed during store init; this covers ended ones, which are
  // restored lazily. restoreTimeline itself is a no-op if it already ran for this session.
  try {
    await sessionStore.restoreTimeline(id)
  } catch (e) {
    console.warn('세션 타임라인 복원 실패', e)
  }
  // Denials already in the transcript belong to the past; only new ones raise the bar.
  ackPermissions()
  // An ACP agent may be blocked on a request whose event this webview never saw.
  await sessionStore.refreshPermissions(id)
  scrollBottom()
}
watch(
  () => session.value.id,
  (id, prev) => {
    if (id && id !== prev) void loadSession(id)
  },
)

/** Puts text in the composer for the user to edit and send (the host's guide examples). */
function fillDraft(text: string) {
  draft.value = text
  void nextTick(() => inputEl.value?.focus())
}

/** A prompt left for this conversation — by this app's own screens, or a site widget's request the
 *  user accepted (IST-87; nothing from a page reaches here unaccepted). The user sends it. */
function seedWidgetDraft() {
  const seeded = sessionStore.takeWidgetDraft(session.value.id)
  if (seeded === null) return
  draft.value = draft.value.trim() ? `${draft.value.trim()}\n\n${seeded}` : seeded
}

// A second request while the dialog is already open — mounting has been and gone, so the
// pending draft has to be picked up here instead.
watch(() => sessionStore.widgetDraft, (d) => {
  if (!d) return
  seedWidgetDraft()
  nextTick(() => inputEl.value?.focus())
})
onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown)
  if (ticker) window.clearInterval(ticker)
})
</script>

<style lang="scss" scoped>
.al-legacy-note {
  padding: var(--space-2) var(--space-4) 0;
  font-size: var(--text-xs);
  color: var(--neutral-500);
}
.al-modal {
  width: 760px; max-width: 92vw;
  /* The issue panel is added beside the conversation, not carved out of it. */
  &.with-side,
  &.with-plugin-side { width: 1160px; }
  height: 82vh;
  /* The dialog is mounted inside the sidebar panel, which is a dark context with a light
     text color. Reset it here so children that do not set their own color stay readable. */
  color: var(--neutral-900);
  /* Frame, resize grip and expanded size are the shared `.win-box` (main.scss). */
}
.al-code {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: var(--text-sm);
  font-weight: 600;
  color: var(--neutral-900);
  padding: 1px 4px;
  margin-left: -4px;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  cursor: pointer;
  &:hover { background: var(--primary-50); color: var(--primary-700); text-decoration: underline; }
}
/* One line: the title gives way (ellipsis) before the chips wrap or reach the buttons. */
.al-modal > .dp-header { flex-wrap: nowrap; }
.al-modal > .dp-header > .dp-header-left {
  flex: 1 1 auto;
  flex-wrap: nowrap;
  overflow: hidden;
  > * { flex-shrink: 0; }
  > .al-title {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--text-sm);
    color: var(--neutral-700);
  }
}
.al-modal > .dp-header > .dp-header-actions { flex-shrink: 0; flex-wrap: nowrap; }
.al-chip {
  font-size: var(--text-xs);
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  padding: 2px 8px;
  border-radius: var(--radius-full);
  background: var(--neutral-100);
  color: var(--neutral-700);
}
.al-session { background: var(--success-light); color: var(--success-dark); }
.al-ctx {
  font-variant-numeric: tabular-nums;
  &.low { background: var(--neutral-100); color: var(--neutral-600); }
  &.warn { background: var(--warning-light); color: var(--warning-dark); }
  &.high { background: var(--danger-light); color: var(--danger-dark); }
}
.al-live {
  display: inline-flex; align-items: center; gap: 5px;
  font-size: var(--text-xs); font-weight: 600;
  padding: 2px 8px;
  border-radius: var(--radius-full);
  background: var(--neutral-100);
  color: var(--neutral-600);
  &.st-running { background: var(--primary-50); color: var(--primary-700); }
  &.st-idle { background: var(--success-light); color: var(--success-dark); }
  &.st-failed { background: var(--danger-light); color: var(--danger-dark); }
}
.al-dot {
  width: 6px; height: 6px; border-radius: 50%;
  background: currentColor;
}
.st-running .al-dot { animation: al-dot 1.2s ease-in-out infinite; }
@keyframes al-dot {
  0%, 100% { transform: scale(1); opacity: 1; }
  50% { transform: scale(1.5); opacity: 0.5; }
}

/* Header on top, then the conversation and the issue side by side. The input belongs to the
   conversation column, not to the dialog, so it moves with it. */
.al-main { flex: 1; display: flex; min-height: 0; }
.al-col { position: relative; flex: 1; display: flex; flex-direction: column; min-width: 0; min-height: 0; }
.al-side {
  flex: 0 0 380px;
  max-width: 60%;
  /* A flex item will not shrink below its content (a wide prop row, a code block) unless told to,
     which made the dragged width stop well short of the close threshold. */
  min-width: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  min-height: 0;
  border-left: 1px solid var(--neutral-100);
  /* No tint, for the same reason the footer has none: this reaches the modal's bottom-right
     corner, and anything opaque there hides the browser's resize grip. The left border already
     separates it from the conversation. */
}
.al-side-loading { align-items: center; justify-content: center; }
.al-side.closing { opacity: 0.45; }
/* Same divider as the issue modal's `.right-resizer`: zero layout width, with the hit area and the
   pill grip laid over the side panel's border-left. A click without dragging closes the panel. */
.al-side-resizer {
  position: relative;
  width: 0;
  flex-shrink: 0;
  align-self: stretch;
  z-index: 2;
  &::before {
    content: '';
    position: absolute;
    top: 0; bottom: 0;
    left: -5px;
    width: 10px;
    cursor: col-resize;
  }
  &:hover + .al-side { border-left-color: var(--primary-300); }
}
.al-side { transition: border-color 0.15s; }
.al-side-grip {
  position: absolute;
  top: 50%; left: 0;
  transform: translate(-50%, -50%);
  display: flex; align-items: center; justify-content: center;
  width: 14px; height: 56px;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-full);
  background: var(--neutral-0);
  color: var(--neutral-400);
  box-shadow: var(--shadow-xs);
  cursor: col-resize;
  transition: height 0.15s, background 0.15s, border-color 0.15s, color 0.15s;
}
.al-side-resizer:hover .al-side-grip {
  height: 76px;
  border-color: var(--primary-300);
  background: var(--primary-50);
  color: var(--primary-600);
}
.al-side-resizer.closing .al-side-grip {
  border-color: var(--danger-base);
  background: var(--danger-light);
  color: var(--danger-dark);
}
.al-cmts { margin-top: var(--space-4); padding-top: var(--space-3); border-top: 1px solid var(--neutral-100); }
.al-cmts-head { font-size: var(--text-sm); font-weight: 600; color: var(--neutral-800); margin-bottom: var(--space-2); }
.al-cmts-count { margin-left: 4px; font-weight: 400; color: var(--neutral-500); }
.al-cmt { padding: var(--space-2) 0; & + & { border-top: 1px solid var(--neutral-50); } }
.al-cmt-meta {
  display: flex; gap: var(--space-2); align-items: baseline;
  font-size: var(--text-xs); color: var(--neutral-500);
  strong { color: var(--neutral-800); }
}
.al-cmt-content { font-size: var(--text-sm); margin-top: 2px; }
.al-cmt-input {
  flex-shrink: 0;
  display: flex;
  padding: var(--space-2) var(--space-3);
  border-top: 1px solid var(--neutral-100);
  /* Nothing on the left of the bar here (no attachments), so the send button keeps to the right. */
  .cmt-composer-bar { justify-content: flex-end; }
}
.al-side-head {
  display: flex; align-items: center; gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
  border-bottom: 1px solid var(--neutral-100);
  flex-shrink: 0;
}
.al-side-code { font-family: 'JetBrains Mono', ui-monospace, monospace; font-size: var(--text-xs); font-weight: 700; color: var(--primary-700); }
.al-side-title {
  flex: 1; min-width: 0;
  padding: 0; border: none; background: transparent; text-align: left; cursor: pointer;
  &:hover { color: var(--primary-700); text-decoration: underline; }
  font-size: var(--text-xs); color: var(--neutral-700);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.al-side-body { flex: 1; min-height: 0; overflow-y: auto; padding: var(--space-3); }
.al-side-label {
  flex: 1; min-width: 0;
  font-size: var(--text-xs); color: var(--neutral-700);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.al-side-plugin-body { flex: 1; min-height: 0; display: flex; flex-direction: column; }
/* Positions .al-jump against the message area only, so it sits above the input instead of on it. */
.al-body-wrap { position: relative; flex: 1; display: flex; flex-direction: column; min-height: 0; }
/* Floats over the conversation, just above the input. Inside .al-body-wrap so it follows the
   conversation column rather than sitting over the issue panel or the composer. */
.al-jump {
  position: absolute;
  left: 50%;
  bottom: 8px;
  transform: translateX(-50%);
  z-index: 2;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 12px;
  border: 1px solid var(--primary-100);
  border-radius: var(--radius-full);
  background: var(--neutral-0);
  box-shadow: var(--shadow-md, 0 4px 10px -2px rgba(0,0,0,0.12));
  font: inherit;
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--primary-700);
  cursor: pointer;
  &:hover { background: var(--primary-50); }
}
.al-older {
  position: absolute;
  left: 50%;
  top: 8px;
  transform: translateX(-50%);
  z-index: 2;
  padding: 4px 12px;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-full);
  background: var(--neutral-0);
  box-shadow: var(--shadow-sm);
}
.al-body {
  flex: 1; min-height: 0;
  overflow-y: auto;
  padding: var(--space-4);
  display: flex; flex-direction: column; gap: var(--space-2);
  background: var(--neutral-25);
}
/* The history list paints a different ground than the conversation, so it reads as another view. */
.al-body-wrap.is-history .al-body { background: var(--neutral-50); }
.al-empty { padding: var(--space-4); text-align: center; }
.al-item {
  font-size: var(--text-sm);
  line-height: 1.55;
  word-break: break-word;
}
.k-user {
  align-self: flex-end;
  max-width: 85%;
  background: var(--primary-50);
  border: 1px solid var(--primary-100);
  border-radius: var(--radius-lg);
  padding: var(--space-2) var(--space-3);
}
/* Files sent with a message (IST-7): thumbnails a screenshot can be recognised from, names otherwise. */
.al-sent-files {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin-top: var(--space-2);
}
.al-sent-thumb {
  display: inline-flex;
  padding: 0;
  border: 1px solid var(--primary-100);
  border-radius: var(--radius-md);
  background: var(--neutral-0);
  overflow: hidden;
  cursor: zoom-in;
  > img { display: block; max-width: 160px; max-height: 120px; object-fit: cover; }
}
.al-sent-file {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 220px;
  padding: 2px 8px;
  border: 1px solid var(--primary-100);
  border-radius: var(--radius-md);
  background: var(--neutral-0);
  font-size: var(--text-xs);
  color: var(--neutral-700);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.k-assistant {
  align-self: flex-start;
  max-width: 92%;
  background: var(--neutral-0);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-lg);
  padding: var(--space-2) var(--space-3);
}
.k-thinking {
  font-size: var(--text-xs);
  color: var(--neutral-500);
  font-style: italic;
  padding: 0 var(--space-2);
}
.al-think-label {
  font-style: normal;
  font-weight: 600;
  margin-right: 6px;
  text-transform: uppercase;
  font-size: var(--text-xxs);
  letter-spacing: 0.04em;
}
.k-tool {
  display: flex; gap: var(--space-2); align-items: center;
  width: 100%;
  text-align: left;
  font: inherit;
  font-size: var(--text-xs);
  padding: 4px var(--space-2);
  background: var(--neutral-50);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-md);
  cursor: pointer;
  &:hover { background: var(--neutral-100); }
  &.open { border-color: var(--neutral-200); border-bottom-left-radius: 0; border-bottom-right-radius: 0; }
}
.al-group {
  display: flex; gap: var(--space-2); align-items: center;
  width: 100%;
  text-align: left;
  font: inherit;
  font-size: var(--text-xs);
  padding: 4px var(--space-2);
  background: transparent;
  border: 1px dashed var(--neutral-200);
  border-radius: var(--radius-md);
  color: var(--neutral-500);
  cursor: pointer;
  &:hover { background: var(--neutral-50); color: var(--neutral-700); }
}
.al-group-text { flex: 1 1 auto; min-width: 0; }
.al-plain { white-space: pre-wrap; word-break: break-word; }
.al-caret {
  flex: 0 0 auto;
  color: var(--neutral-500);
  transition: transform 0.12s ease;
  &.open { transform: rotate(90deg); }
}
.al-tool-detail {
  border: 1px solid var(--neutral-200);
  border-top: none;
  border-radius: 0 0 var(--radius-md) var(--radius-md);
  background: var(--neutral-0);
  padding: var(--space-2);
  display: flex; flex-direction: column; gap: var(--space-2);
}
.al-detail-block { display: flex; flex-direction: column; gap: 2px; }
.al-detail-label {
  font-size: var(--text-xxs);
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--neutral-500);
}
.al-detail-empty { font-size: var(--text-xs); margin: 0; }
.al-tool-name {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-weight: 600;
  color: var(--primary-700);
  flex: 0 0 auto;
}
.al-tool-hint {
  flex: 1 1 auto; min-width: 0;
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  color: var(--neutral-600);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.k-toolResult { padding: 0 var(--space-2); }
.al-tool-badge {
  flex: 0 0 auto;
  margin-left: auto;
  font-size: var(--text-xxs);
  font-weight: 600;
  padding: 1px 6px;
  border-radius: var(--radius-full);
  background: var(--success-light);
  color: var(--success-dark);
  &.err { background: var(--danger-light); color: var(--danger-dark); }
  &.pending { background: var(--primary-50); color: var(--primary-700); }
}
.k-permission {
  display: flex; gap: var(--space-2); align-items: baseline; flex-wrap: wrap;
  background: var(--warning-light);
  border-radius: var(--radius-md);
  padding: var(--space-2) var(--space-3);
  font-size: var(--text-xs);
  color: var(--warning-dark);
}
.al-perm-badge {
  flex: 0 0 auto;
  font-size: var(--text-xxs);
  font-weight: 700;
  padding: 1px 6px;
  border-radius: var(--radius-full);
  background: var(--warning-dark);
  color: var(--neutral-0);
}
.al-perm-tool {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-weight: 600;
}
.al-perm-msg { flex: 1 1 auto; min-width: 0; }
.al-perm-bar {
  display: flex; align-items: center; gap: var(--space-2);
  flex-wrap: wrap;
  background: var(--warning-light);
  border-radius: var(--radius-md);
  padding: var(--space-2) var(--space-3);
  font-size: var(--text-xs);
  color: var(--warning-dark);
}
.al-perm-summary { flex: 1 1 auto; min-width: 0; }
.al-perm-select {
  font: inherit;
  font-size: var(--text-xs);
  height: 26px;
  padding: 0 6px;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-sm);
  background: var(--neutral-0);
  color: var(--neutral-900);
}
.al-perm-apply { height: 26px; padding: 0 12px; flex: 0 0 auto; }
.al-perm-dismiss {
  flex: 0 0 auto;
  width: 22px; height: 22px;
  line-height: 1;
  font-size: var(--text-sm);
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: inherit;
  opacity: 0.7;
  cursor: pointer;
  &:hover { opacity: 1; background: rgba(0, 0, 0, 0.06); }
}
.k-error {
  background: var(--danger-light);
  color: var(--danger-dark);
  border-radius: var(--radius-md);
  padding: var(--space-2) var(--space-3);
}
.al-pre {
  margin: 4px 0 0;
  padding: var(--space-2);
  background: var(--neutral-50);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-sm);
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: var(--text-xxs);
  line-height: 1.5;
  color: var(--neutral-700);
  white-space: pre-wrap;
  word-break: break-all;
  max-height: 200px;
  overflow: auto;
}
.al-turn-end {
  border-top: 1px dashed var(--neutral-200);
  margin: var(--space-2) 0;
}
/* Typography comes from the global .markup-body — this used to carry a partial copy of it
   (paragraphs, lists, code) which left tables, headings and quotes at browser defaults, so a
   table the agent replied with rendered with no borders at all. */
.al-rendered {
  /* v-html children carry no scope id, so the trailing margin has to be reached through :deep. */
  > :deep(:last-child) { margin-bottom: 0; }
}
.al-pulse {
  height: 4px; width: 80px;
  background: linear-gradient(90deg, var(--primary-300), var(--primary-500), var(--primary-300));
  background-size: 200% 100%;
  border-radius: var(--radius-full);
  animation: al-shimmer 1.2s linear infinite;
}
@keyframes al-shimmer {
  0% { background-position: 200% 0; }
  100% { background-position: -200% 0; }
}

.al-foot {
  padding: var(--space-3) var(--space-4);
  border-top: 1px solid var(--neutral-100);
  display: flex; flex-direction: column; gap: var(--space-2);
  /* Lets the footer give way when prompts pile up (IST-40): the prompt stack scrolls instead,
     and every other row keeps its height so the input never leaves the dialog. */
  min-height: 0;
  > :not(.apb-list) { flex-shrink: 0; }
  /* No background on purpose. It was --neutral-0, the same colour the modal already paints, so
     it showed nothing — but being opaque it covered the corner the browser draws the resize grip
     in, which is why this dialog had none while the palette did. */
}
.al-err {
  font-size: var(--text-xs);
  background: var(--danger-light);
  color: var(--danger-dark);
  padding: 4px 10px;
  border-radius: var(--radius-md);
}
/* Slash command output (/help, /runner) in the palette's dialog. */
.al-slash-note {
  font-size: var(--text-xs);
  background: var(--neutral-25);
  color: var(--neutral-700);
  padding: 4px 10px;
  border-radius: var(--radius-md);
}
.al-slash-note p,
.al-err p { margin: 0; }
/* The connection is gone. Sits above the composer because that is the control it takes away. */
.al-offline {
  display: flex; align-items: center; gap: var(--space-2); flex-wrap: wrap;
  font-size: var(--text-xs);
  background: var(--warning-light);
  color: var(--warning-dark);
  padding: 6px 10px;
  border-radius: var(--radius-md);
}
.al-offline-badge { font-weight: 600; }
.al-offline-msg { flex: 1 1 auto; }
.al-offline-retry { height: 24px; padding: 0 10px; font-size: var(--text-xs); }
/* Beside a control the target cannot drive — says where it has to happen instead. */
.al-gate-note {
  font-size: var(--text-xs);
  color: var(--neutral-500);
  white-space: nowrap;
}
.al-auth {
  display: flex; flex-direction: column; gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--warning-dark);
  border-radius: var(--radius-md);
  background: var(--warning-light);
  color: var(--warning-dark);
}
.al-auth-head { display: flex; align-items: baseline; gap: var(--space-2); flex-wrap: wrap; }
.al-auth-badge {
  flex: 0 0 auto;
  font-size: var(--text-xxs); font-weight: 700;
  padding: 1px 6px; border-radius: var(--radius-full);
  background: var(--warning-dark); color: var(--neutral-0);
}
.al-auth-msg { font-size: var(--text-xs); flex: 1 1 auto; min-width: 0; }
.al-auth-actions { display: flex; gap: var(--space-2); flex-wrap: wrap; }
.al-auth-btn { height: 28px; padding: 0 14px; }
.al-ended {
  display: flex; align-items: center; gap: var(--space-2);
  font-size: var(--text-xs);
}
.al-resume-btn { height: 26px; padding: 0 12px; margin-left: auto; flex: 0 0 auto; }
.al-workbar {
  display: flex; align-items: center; gap: var(--space-2);
  min-width: 0;
  font-size: var(--text-xs);
  color: var(--neutral-500);
  min-height: 20px;
  &.busy { color: var(--primary-700); font-weight: 500; }
  /* Warning, matching the approval box below it: the run is held up on the reader. */
  &.blocked { color: var(--warning-dark); font-weight: 600; }
}
/* Steady, where working spins. The difference is the point — a blocked turn is not making
   progress, and an animation says it is. */
.al-blocked-dot {
  flex: 0 0 auto;
  width: 8px; height: 8px;
  border-radius: 50%;
  background: var(--warning-base);
}
.al-workbar-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.al-elapsed {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-variant-numeric: tabular-nums;
  padding: 1px 6px;
  border-radius: var(--radius-full);
  background: var(--primary-50);
  color: var(--primary-700);
}
.al-spin {
  flex: 0 0 auto;
  width: 11px; height: 11px;
  border: 2px solid var(--primary-100);
  border-top-color: var(--primary-500);
  border-radius: 50%;
  animation: al-spin 0.7s linear infinite;
}
@keyframes al-spin {
  to { transform: rotate(360deg); }
}
.al-composer {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-3) var(--space-3) var(--space-2);
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-xl);
  background: var(--neutral-25);
  transition: border-color 0.15s, box-shadow 0.15s;
  &:focus-within { border-color: var(--primary-400); box-shadow: 0 0 0 3px var(--primary-50); }
  /* Only while a file is over it — an always-on outline around the composer would read as focus. */
  &.is-drop { border-style: dashed; border-color: var(--primary-400); background: var(--primary-50); }
  &.is-disabled { background: var(--neutral-50); }
}
.al-composer-input {
  box-sizing: border-box;
  width: 100%;
  padding: 0 2px;
  border: 0;
  background: transparent;
  color: var(--neutral-900);
  font: inherit;
  font-size: var(--text-sm);
  line-height: 1.5;
  resize: none;
  min-height: 44px;
  max-height: 200px;
  &:focus { outline: none; }
  &::placeholder { color: var(--neutral-400); }
}
.al-composer-bar {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  min-width: 0;
  // Sized by its own width, not the viewport: the dialog is resizable and docks beside the issue.
  container-type: inline-size;
}
// A narrow composer: the pickers keep their icon and drop the label, which otherwise squeezed into
// each other (IST-111). The value stays in the chip's title and in its open menu.
@container (max-width: 640px) {
  .al-composer-bar :deep(.combo-chip-label) { display: none; }
}
.al-composer-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border: 0;
  border-radius: var(--radius-md);
  background: none;
  color: var(--neutral-600);
  cursor: pointer;
  &:hover:not(:disabled) { background: var(--neutral-100); color: var(--neutral-900); }
  &:disabled { opacity: 0.4; cursor: default; }
}
.al-composer-send {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  width: 32px;
  height: 32px;
  border: 0;
  border-radius: 50%;
  background: var(--primary-500);
  color: var(--neutral-0);
  cursor: pointer;
  transition: background 0.15s, opacity 0.15s;
  &:hover:not(:disabled) { background: var(--primary-600); }
  &:disabled { background: var(--neutral-200); color: var(--neutral-400); cursor: default; }
  /* Interrupt: the same button while a turn runs and nothing is typed. */
  &.is-stop { background: var(--neutral-800); color: var(--neutral-0); }
  &.is-stop:hover:not(:disabled) { background: var(--neutral-900); }
}
.al-composer-spacer { flex: 1; }
.al-composer-meta {
  padding: 0 var(--space-2);
  color: var(--neutral-500);
  font-size: var(--text-xs);
  white-space: nowrap;
}

/* Attachment chips (RLY-3-5). An image shows itself; anything else is a name and a progress bar. */
.al-attachments {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}
.al-attachment {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 220px;
  padding: 4px 6px 4px 8px;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  background: var(--neutral-50);
  font-size: var(--text-xs);
  overflow: hidden;
  &.is-failed { border-color: var(--danger); color: var(--danger); }
}
.al-attachment-thumb {
  display: inline-flex;
  flex: 0 0 auto;
  padding: 0;
  border: 0;
  background: none;
  cursor: zoom-in;
}
.al-attachment-img {
  width: 32px;
  height: 32px;
  border-radius: var(--radius-sm);
  object-fit: cover;
}
.al-attachment-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.al-attachment-pct { color: var(--neutral-500); flex: 0 0 auto; }
.al-attachment-x {
  flex: 0 0 auto;
  border: 0;
  background: none;
  color: var(--neutral-500);
  cursor: pointer;
  font-size: var(--text-sm);
  line-height: 1;
  padding: 0 2px;
  &:hover { color: var(--neutral-900); }
}
/* Sits on the chip's own bottom edge rather than taking a row of its own, so a chip does not
   change height when its upload finishes. */
.al-attachment-bar {
  position: absolute;
  left: 0;
  bottom: 0;
  width: 100%;
  height: 2px;
  background: var(--neutral-200);
  > span { display: block; height: 100%; background: var(--primary-500); transition: width 0.1s linear; }
}
.al-input {
  box-sizing: border-box;
  flex: 1;
  padding: 8px 10px;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  background: var(--neutral-0);
  color: var(--neutral-900);
  font: inherit;
  font-size: var(--text-sm);
  line-height: 1.5;
  resize: vertical;
  min-height: 40px;
  max-height: 200px;
  &:focus { outline: none; border-color: var(--primary-400); box-shadow: 0 0 0 3px var(--primary-50); }
  &:disabled { background: var(--neutral-50); }
}
.al-btn-primary { height: 36px; padding: 0 16px; flex: 0 0 auto; }
.muted { color: var(--neutral-500); }

/* AIW-5-1: permission capability differs by protocol, and the difference is invisible while a
   session runs — which is exactly when it matters. */
.al-protocol {
  font-size: var(--text-xs);
  padding: 2px var(--space-2);
  border-radius: var(--radius-sm);
  white-space: nowrap;
}
.al-protocol-ask { color: var(--success-dark); background: var(--success-light); }
.al-protocol-report { color: var(--warning-dark); background: var(--warning-light); }

/* Small screens (IST-55): the whole screen, not a floating box. Same breakpoint as the sidebar
   overlay. `!important` for the same reason as `.expanded` — the inline left/top/size/transform a
   drag or a remembered placement leaves behind must not survive here. */
@media (max-width: 768px) {
  .al-modal,
  .al-modal.expanded,
  .al-modal.with-side {
    position: fixed !important;
    inset: 0 !important;
    margin: 0 !important;
    width: 100vw !important;
    height: 100dvh !important;
    max-width: none;
    max-height: none;
    min-width: 0;
    min-height: 0;
    border-radius: 0;
    box-shadow: none;
    transform: none !important;
    resize: none;
  }
  /* Already full screen. `:deep` so a host's own header (빠른 검색) is covered too. */
  .al-modal :deep(.al-expand-btn) { display: none; }
  /* No room for two columns: the issue panel replaces the conversation, and closing it (the
     panel's own close button) brings the conversation back. */
  .al-modal.with-side .al-col { display: none; }
  .al-side-resizer { display: none; }
  /* The preview would take the conversation's place, which is what is being typed into. */
  .al-side-plugin { display: none; }
  .al-side {
    flex: 1 1 auto !important;
    max-width: none;
    border-left: 0;
  }
  /* Runner/model/permission chips shrank into each other; let them wrap to a second line. */
  .al-composer-bar { flex-wrap: wrap; row-gap: var(--space-1); }
  .al-composer-bar > * { flex-shrink: 0; max-width: 100%; }
  .al-foot { padding-bottom: calc(var(--space-3) + env(safe-area-inset-bottom)); }
  .al-cmt-input { padding-bottom: env(safe-area-inset-bottom); }
}
</style>
