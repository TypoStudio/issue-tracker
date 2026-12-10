<template>
  <!-- A conversation with a runner that can hold a session is the issue work dialog itself. Only
       the toolbar is the palette's: the dialog's own tools are about an issue — its code, its
       checkout, its branch — and a palette conversation has none of those. -->
  <!-- Stays up under the search when search was opened from it (IST-101): going back to search
       from a conversation lays search on top instead of replacing the conversation. -->
  <AgentLiveDialog
    v-if="dialogMode || searchOverChat"
    ref="dialogEl"
    palette
    :session="workSession"
    :show-history="historyOpen"
    :start="startFromDialog"
    :slash="runSlash"
    @close="emit('close')"
  >
    <template #header="{ toggleExpand: toggleDialogExpand, expanded: dialogExpanded }">
      <div class="dp-header-left cmdk-dlg-left">
        <svg class="cmdk-head-icon" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"
             stroke-linejoin="round" viewBox="0 0 24 24" width="16" height="16" v-html="actionIcon('sparkles')"></svg>
        <span class="cmdk-dlg-title">{{ workSession?.title || t('palette.agent.ask') }}</span>
      </div>
      <div class="dp-header-actions cmdk-dlg-actions">
        <button
          type="button"
          class="modal-close"
          :title="t('agentAsk.newChat')"
          :aria-label="t('agentAsk.newChat')"
          @click="newConversation"
        >
          <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"
               stroke-linejoin="round" viewBox="0 0 24 24" width="16" height="16" v-html="actionIcon('plus')"></svg>
        </button>
        <button
          type="button"
          class="modal-close"
          :class="{ 'is-active': historyOpen }"
          :title="historyOpen ? t('agentAsk.backToChat') : t('agentAsk.history')"
          :aria-label="t('agentAsk.history')"
          @click="historyOpen = !historyOpen"
        >
          <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"
               stroke-linejoin="round" viewBox="0 0 24 24" width="16" height="16" v-html="actionIcon('history')"></svg>
        </button>
        <button
          type="button"
          class="modal-close"
          :title="t('agentAsk.backToSearch')"
          :aria-label="t('agentAsk.backToSearch')"
          @click="leaveConversation()"
        >
          <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"
               stroke-linejoin="round" viewBox="0 0 24 24" width="16" height="16" v-html="actionIcon('search')"></svg>
        </button>
        <button
          type="button"
          class="modal-close al-expand-btn"
          :title="dialogExpanded ? t('agent.dialog.shrink') : t('agent.dialog.expand')"
          :aria-label="dialogExpanded ? t('agent.dialog.shrink') : t('agent.dialog.expand')"
          @click="toggleDialogExpand"
        >
          <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"
               stroke-linejoin="round" viewBox="0 0 24 24" width="16" height="16"
               v-html="actionIcon(dialogExpanded ? 'minimize' : 'maximize')"></svg>
        </button>
        <button type="button" class="modal-close" :aria-label="t('common.close')" @click="requestClose">
          <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"
               stroke-linejoin="round" viewBox="0 0 24 24" width="16" height="16" v-html="actionIcon('close')"></svg>
        </button>
      </div>
    </template>
    <template #history>
      <div class="cmdk-history cmdk-history-in-dialog">
        <p v-if="!historySessions.length" class="cmdk-agent-hint">{{ t('agentAsk.historyEmpty') }}</p>
        <!-- Same row as 에이전트 관리 and the trigger queue (AgentRunRow). A quick-loop conversation can be
             read but not continued here; "작업 중" on one was a status nothing could end, so it wears
             its kind instead of a state. -->
        <AgentRunRow
          v-for="s in historySessions"
          :key="s.id"
          class="cmdk-history-row"
          :icon="isWorkSession(s) ? '' : 'search'"
          :code="isWorkSession(s) ? s.issueCode : ''"
          :code-openable="false"
          :title="historyName(s)"
          :tone="s.issueCode ? runTone(historyState(s)) : 'plain'"
          :state-label="s.issueCode ? t(`agent.live.status.${historyState(s)}`) : t('agentAsk.legacyQuick')"
          :current="s.id === agentStore.workSessionId"
          @open="openHistory(s)"
        >
          <template #meta>
            <span>{{ runnerLabel(s.runnerId) }}</span>
            <span>{{ sessionWhen(s) }}</span>
          </template>
        </AgentRunRow>
      </div>
    </template>
    <template #empty="{ fill }">
      <div class="cmdk-guide cmdk-guide-in-dialog">
        <p class="cmdk-agent-hint">{{ t('agentAsk.paletteHint') }}</p>
        <div v-for="g in guideGroups" :key="g.key" class="cmdk-guide-group">
          <span class="cmdk-guide-label">{{ t(`agentAsk.guide.${g.key}`) }}</span>
          <button
            v-for="(ex, i) in g.examples"
            :key="i"
            type="button"
            class="cmdk-guide-chip"
            @click="fill(ex)"
          >{{ ex }}</button>
        </div>
        <p class="cmdk-guide-note">{{ t('agentAsk.guide.approvalNote') }}</p>
      </div>
    </template>
    <!-- Where the runner works, chosen before the first message. A session keeps the folder it
         started in, so once it has started the dialog's own header shows it instead. -->
    <template #composer-extra>
      <ComboSelect
        v-if="!workSession"
        chip
        flat
        icon="folder"
        :model-value="cwdValue"
        :options="cwdOptions"
        :aria-label="t('agentAsk.cwd')"
        @update:model-value="onPickCwd"
      />
    </template>
  </AgentLiveDialog>
  <div v-if="!dialogMode" class="modal-overlay cmdk-overlay" :class="{ 'is-expanded': expanded }" :style="{ zIndex }" @mousedown.self="requestClose">
    <div
      ref="boxEl"
      class="cmdk"
      :class="{ 'is-expanded': expanded }"
      role="dialog"
      data-drag-box
      aria-modal="true"
      :aria-label="t('palette.title')"
      @dragover.prevent
      @dragenter="onDragEnter"
      @dragleave="onDragLeave"
      @drop.prevent="onDrop"
    >
      <!-- Same overlay as the issue form's attachment drop, for the same reason: without it a
           drag over the panel gives no sign that letting go will do anything. -->
      <div v-if="dragOver" class="drop-overlay">
        <svg fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"
             stroke-linejoin="round" viewBox="0 0 24 24" width="28" height="28"
             aria-hidden="true" v-html="actionIcon('upload')"></svg>
        <span>{{ t('agentAsk.dropFiles') }}</span>
      </div>
      <!-- Draggable by its two bars. The directive ignores drags that start on an input or a
           button, so typing and the header controls are unaffected — what is left to grab is the
           icon, the mode pill and the gaps. The footer is the roomier handle of the two, which
           matters once a long conversation makes the window worth moving off what it covers. -->
      <!-- Head and settings are one block: the rule underneath belongs below both, not
           between them, and the pickers read as part of the composer rather than as the
           first thing in the conversation. -->
      <div class="cmdk-top">
        <div class="cmdk-head" v-drag-handle="!expanded">
          <!-- The spinner takes the leading icon's place rather than sitting beside it: one mark
               at the head of the input, either idle or working, instead of two competing for it. -->
          <span v-if="busy" class="cmdk-head-icon cmdk-spinner" aria-hidden="true"></span>
          <svg v-else class="cmdk-head-icon" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="16" height="16" v-html="actionIcon(mode === 'agent' ? 'sparkles' : 'search')"></svg>
          <!-- Not in agent mode: the sparkles icon, the runner/model pickers and the placeholder all
               say so already, and the chip was competing with the input for the row. The other modes
               have no such marker, so they keep it. -->
          <span v-if="mode !== 'all' && mode !== 'agent'" class="pill pill-sm cmdk-mode">{{ t(`palette.mode.${mode}`) }}</span>
          <!-- A textarea rather than an input: a question worth asking an agent often does not fit
               on one line, and pasting one used to silently lose its line breaks. It grows to three
               lines and scrolls after that, so the thread underneath keeps most of the panel. -->
          <textarea
            ref="inputEl"
            v-model="query"
            class="cmdk-input"
            rows="1"
            role="combobox"
            aria-expanded="true"
            aria-controls="cmdk-list"
            :aria-activedescendant="flat[active] ? `cmdk-i-${active}` : undefined"
            :placeholder="mode !== 'agent'
              ? t('palette.placeholder')
              : agentStore.turns.length ? t('palette.agent.placeholder') : t('palette.agent.ask')"
            autocomplete="off"
            spellcheck="false"
            @paste="onPaste"
          ></textarea>
          <!-- Ends the reply in flight, the way the work dialog's 중단 does. The session and its
               context stay, so the next question continues the same conversation. -->
          <button
            v-if="mode === 'agent' && agentStore.busy && agentStore.localSessionId"
            type="button"
            class="modal-close cmdk-stop"
            :title="t('agentAsk.stopTitle')"
            :aria-label="t('agentAsk.stop')"
            @click="agentStore.cancel()"
          >
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"
                 stroke-linejoin="round" viewBox="0 0 24 24" width="16" height="16">
              <rect x="6" y="6" width="12" height="12" rx="2" />
            </svg>
          </button>
          <!-- On the desktop this lists the conversations kept on this machine, each one openable.
               The server's run record — one turn's audit trail — only makes sense where there is
               no local session to open, so the browser keeps that. -->
          <button
            v-if="mode === 'agent' && (hasLocalSessions ? historySessions.length : agentStore.lastTurn?.runId)"
            type="button"
            class="modal-close"
            :class="{ 'is-active': historyOpen }"
            :title="hasLocalSessions ? (historyOpen ? t('agentAsk.backToChat') : t('agentAsk.history')) : t('agentAsk.viewRun')"
            :aria-label="hasLocalSessions ? t('agentAsk.history') : t('agentAsk.viewRun')"
            @click="hasLocalSessions ? (historyOpen = !historyOpen) : openRun()"
          >
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"
                 stroke-linejoin="round" viewBox="0 0 24 24" width="16" height="16"
                 v-html="actionIcon('history')"></svg>
          </button>
          <!-- Icon-only, like the history/expand/close buttons beside them: their labels were the
               widest things on the row, and the row's job is to hold the input. The name survives as
               the tooltip and the accessible label. -->
          <button
            v-if="conversing && agentStore.turns.length"
            type="button"
            class="modal-close"
            :title="t('agentAsk.newChat')"
            :aria-label="t('agentAsk.newChat')"
            @click="newConversation"
          >
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"
                 stroke-linejoin="round" viewBox="0 0 24 24" width="16" height="16"
                 v-html="actionIcon('plus')"></svg>
          </button>
          <button
            v-if="conversing"
            type="button"
            class="modal-close"
            :title="t('agentAsk.backToSearch')"
            :aria-label="t('agentAsk.backToSearch')"
            @click="leaveConversation()"
          >
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"
                 stroke-linejoin="round" viewBox="0 0 24 24" width="16" height="16"
                 v-html="actionIcon('search')"></svg>
          </button>
          <!-- The way into quick chat for whoever has not met Tab or ⌘I. Search goes away, the
               conversation takes its place (IST-101). -->
          <button
            v-if="!conversing && agentStore.configured !== false"
            type="button"
            class="modal-close"
            :title="t('agentAsk.toQuickChat')"
            :aria-label="t('agentAsk.toQuickChat')"
            @click="goToChat"
          >
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"
                 stroke-linejoin="round" viewBox="0 0 24 24" width="16" height="16"
                 v-html="actionIcon('sparkles')"></svg>
          </button>
          <button
            type="button"
            class="modal-close"
            :title="expanded ? t('agent.dialog.shrink') : t('agent.dialog.expand')"
            :aria-label="expanded ? t('agent.dialog.shrink') : t('agent.dialog.expand')"
            @click="toggleExpand"
          >
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"
                 stroke-linejoin="round" viewBox="0 0 24 24" width="16" height="16"
                 v-html="actionIcon(expanded ? 'minimize' : 'maximize')"></svg>
          </button>
          <button type="button" class="modal-close" :aria-label="t('common.close')" @click="requestClose">
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="16" height="16" v-html="actionIcon('close')"></svg>
          </button>
        </div>

        <!-- Under the input, not beside it: three pickers on the same row as the question box left
             it a few characters wide, and these are set once and then ignored while the box is used
             every turn. The action buttons stay in the header, right-aligned. -->
        <div v-if="agentTargeted && agentStore.configured !== false" class="cmdk-controls">
          <!-- Attach. On the desktop the native picker returns absolute paths; on the relay the
             browser's own picker hands over the bytes, uploaded when the question is sent (IST-7). -->
        <button
          v-if="canAttach"
          type="button"
          class="cmdk-attach-btn"
          :title="t('agentAsk.attach')"
          :aria-label="t('agentAsk.attach')"
          @click="onPickFiles"
        >
          <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"
               stroke-linejoin="round" viewBox="0 0 24 24" width="15" height="15"
               aria-hidden="true" v-html="actionIcon('plus')"></svg>
        </button>
        <input ref="fileInputEl" type="file" multiple hidden @change="onFileInput" />
        <!-- Where the runner works (IST-6). Shows the folder the next turn would get anyway, so the
             default is no longer a guess; picking another one starts a new conversation there. -->
        <ComboSelect
          v-if="showCwdPicker"
          chip
          flat
          icon="folder"
          :model-value="cwdValue"
          :options="cwdOptions"
          :disabled="agentStore.busy"
          :aria-label="t('agentAsk.cwd')"
          @update:model-value="onPickCwd"
        />
        <!-- Runner picker. Only rendered in agent mode and only when the active provider actually
             spawns CLIs — the cloud provider has nothing to choose. -->
        <ComboSelect
          v-if="agentStore.runners.length > 1"
          ref="runnerEl"
          chip
          flat
          icon="bot"
          :model-value="agentStore.selectedRunnerId || ''"
          :options="agentStore.runners.map((r) => ({ value: r.id, label: r.label }))"
          :aria-label="t('agentAsk.runner')"
          @update:model-value="agentStore.pickRunner($event)"
        />
        <!-- What answers when there is nothing to pick. An absent picker meant two different
             things — no local runners at all (the server's model answers), or exactly one — and
             neither was distinguishable from a picker that simply failed to render. -->
        <span v-else class="cmdk-runner-static" :title="t('agentAsk.runner')">
          {{ agentStore.runners[0]?.label || t('agentAsk.serverModel') }}
        </span>
        <!-- Only when the runner has a list to choose from. A CLI signed into a subscription
             usually has none, and an empty picker would suggest a choice that is not there. -->
        <ComboSelect
          v-if="agentStore.runnerModels.length"
          v-model="agentStore.selectedModel"
          chip
          flat
          icon="sparkles"
          :options="[
            { value: '', label: t('agentAsk.modelDefault') },
            ...agentStore.runnerModels.map((m) => ({ value: m, label: m })),
          ]"
          :aria-label="t('agentAsk.model')"
        />
        <!-- Thinking effort (IST-111), right after the model it tunes. Only for a runner that takes one. -->
        <ComboSelect
          v-if="agentStore.runnerEfforts.length"
          v-model="agentStore.selectedEffort"
          chip
          flat
          icon="activity"
          :options="[
            { value: '', label: t('agent.effort.default') },
            ...agentStore.runnerEfforts.map((e) => ({ value: e, label: t(`agent.effort.${e}`) })),
          ]"
          :title="t('agent.live.effortTitle')"
          :aria-label="t('agent.live.effortTitle')"
        />
        <!-- What the agent may do without asking. Applied to the running session where the CLI
             supports it, so a refusal can be answered without abandoning the conversation. -->
        <ComboSelect
          v-if="agentStore.usingLocalRunner"
          chip
          flat
          :model-value="agentStore.permissionMode"
          :options="PERMISSION_MODES.map((m) => ({
            value: m,
            label: m ? t(`agent.permission.${m}`) : t('agent.permission.default'),
            icon: PERMISSION_ICON[m],
          }))"
          :aria-label="t('agent.permission.label')"
          @update:model-value="agentStore.pickPermissionMode($event)"
        />
        </div>
        <!-- What is attached to the next question. A thumbnail where there is one: an image is
             recognised at a glance and a file name is not, and the whole point of attaching a
             screenshot is that its contents are the question. Full path in the tooltip. -->
        <div v-if="agentStore.attachments.length" class="cmdk-attachments">
          <span
            v-for="a in agentStore.attachments"
            :key="a.path"
            class="cmdk-attachment"
            :class="{ 'has-preview': !!a.preview }"
            :title="a.file ? a.name : a.path"
          >
            <button
              v-if="a.preview"
              type="button"
              class="cmdk-attachment-thumb"
              :title="t('agent.live.attachPreview')"
              :aria-label="t('agent.live.attachPreview')"
              @click="previewAttachment = a"
            >
              <img class="cmdk-attachment-img" :src="a.preview" :alt="a.name" />
            </button>
            <svg
              v-else
              class="cmdk-attachment-icon"
              fill="none" stroke="currentColor" stroke-width="2"
              stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24"
              width="13" height="13" aria-hidden="true"
              v-html="actionIcon('file')"
            ></svg>
            <span class="cmdk-attachment-name">{{ a.name }}</span>
            <button
              type="button"
              class="cmdk-attachment-x"
              :aria-label="t('common.delete')"
              @click="agentStore.removeAttachment(a.path)"
            >×</button>
          </span>
        </div>
      </div>

      <!-- Agent mode replaces the result list: there is nothing to pick from, the whole line is
           the next thing said. -->
      <div v-if="mode === 'agent'" class="cmdk-agent">
        <p v-if="!canQuickChat || agentStore.configured === false" class="cmdk-agent-hint">
          {{ t('agentAsk.notConfigured') }}
        </p>
        <template v-else>
          <div v-if="slashNote" :class="slashNote.error ? 'cmdk-agent-error' : 'cmdk-slash-note'">
            <p v-for="(line, i) in slashNote.lines" :key="i">{{ line }}</p>
          </div>
          <!-- Every palette conversation on this machine, newest first. A plain list of what was
               asked and when, in place of the run record that read as a log nobody could place. -->
          <div v-if="historyOpen" class="cmdk-history">
            <p v-if="!historySessions.length" class="cmdk-agent-hint">{{ t('agentAsk.historyEmpty') }}</p>
            <!-- Same row as 에이전트 관리 and the trigger queue (AgentRunRow). A quick-loop conversation can be
                 read but not continued here; "작업 중" on one was a status nothing could end, so it wears
                 its kind instead of a state. -->
            <AgentRunRow
              v-for="s in historySessions"
              :key="s.id"
              class="cmdk-history-row"
              :icon="isWorkSession(s) ? '' : 'search'"
              :code="isWorkSession(s) ? s.issueCode : ''"
              :code-openable="false"
              :title="historyName(s)"
              :tone="s.issueCode ? runTone(historyState(s)) : 'plain'"
              :state-label="s.issueCode ? t(`agent.live.status.${historyState(s)}`) : t('agentAsk.legacyQuick')"
              :current="s.id === agentStore.localSessionId"
              @open="openHistory(s)"
            >
              <template #meta>
                <span>{{ runnerLabel(s.runnerId) }}</span>
                <span>{{ sessionWhen(s) }}</span>
              </template>
            </AgentRunRow>
          </div>
          <div v-else-if="agentStore.turns.length" ref="threadEl" class="cmdk-thread">
            <div v-for="{ turn, i } in thread" :key="i" class="cmdk-turn">
              <!-- Newest first inside the turn too: the answer is the last thing that happened,
                   so it belongs next to the input, and the question that produced it reads below
                   it. Tool rows keep their execution order — that sequence is the thing being
                   read, and reversing it would make the collapsed summary describe it backwards. -->
              <!-- The model answers in markdown, so render it rather than printing the tokens. -->
              <div v-if="turn.answer" class="cmdk-turn-a markup-body" v-html="renderMarkup(turn.answer)"></div>
              <!-- What is happening right now, so it sits above the rows it is happening to. Named
                   after the runner's newest activity when there is one — "search_issues 실행 중" says
                   more than "생각하는 중" — with the time the turn has taken beside it. -->
              <p v-if="turn.stopped" class="cmdk-agent-hint">{{ t('agentAsk.stopped') }}</p>
              <p v-else-if="turn.phase" class="cmdk-agent-hint">
                {{ liveStatus(turn) }}…<span v-if="i === agentStore.turns.length - 1 && elapsedLabel"> · {{ elapsedLabel }}</span>
              </p>
              <!-- The runner's own work — its tool calls and thinking, read from the session
                   timeline the work dialog shows. Live while the turn runs; folded into one line
                   once it has settled, like the server-side rows below. -->
              <div v-if="liveRows(turn).length" class="cmdk-steps">
                <button
                  v-if="!turn.phase && liveRows(turn).length >= STEP_GROUP_MIN"
                  type="button"
                  class="cmdk-steps-toggle"
                  :aria-expanded="liveOpen.has(i)"
                  @click="toggleLive(i)"
                >
                  <svg class="cmdk-steps-caret" :class="{ 'is-open': liveOpen.has(i) }" fill="none"
                       stroke="currentColor" stroke-width="2" stroke-linecap="round"
                       stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12"
                       v-html="actionIcon('chevron-right')"></svg>
                  <span>{{ liveSummary(turn) }}</span>
                </button>
                <div
                  v-for="(r, j) in (!turn.phase && liveRows(turn).length >= STEP_GROUP_MIN && !liveOpen.has(i) ? [] : liveRows(turn))"
                  :key="j" class="cmdk-step" :class="liveClass(r)">
                  <span class="cmdk-step-dot"></span>
                  <span class="cmdk-step-name">{{ r.kind === 'thinking' ? t('agent.live.thinking') : r.toolName }}</span>
                  <span v-if="r.text" class="cmdk-step-subject">{{ r.text }}</span>
                  <span v-if="r.kind === 'tool'" class="cmdk-step-state">
                    {{ r.result === undefined ? t('agent.live.toolRunning')
                       : r.resultOk === false ? t('agent.live.toolFailed') : t('agent.live.toolDone') }}
                  </span>
                </div>
              </div>
              <!-- Summarized, the way the work dialog summarizes a run of tool calls: nine rows of
                   `search_issues` say the same thing nine times, and the answer is what the user
                   came for. The rows are one click away for when the answer needs checking. -->
              <div v-if="turn.steps?.length" class="cmdk-steps">
                <!-- Open while the turn runs, like the live rows above: folded, a running command
                     was one line saying only "Bash 실행 중" (IST-7). -->
                <button
                  v-if="!turn.phase && turn.steps.length >= STEP_GROUP_MIN"
                  type="button"
                  class="cmdk-steps-toggle"
                  :aria-expanded="stepsOpen.has(i)"
                  @click="toggleSteps(i)"
                >
                  <svg class="cmdk-steps-caret" :class="{ 'is-open': stepsOpen.has(i) }" fill="none"
                       stroke="currentColor" stroke-width="2" stroke-linecap="round"
                       stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12"
                       v-html="actionIcon('chevron-right')"></svg>
                  <span>{{ stepSummary(turn.steps) }}</span>
                </button>
                <div
                  v-for="(s, j) in (!turn.phase && turn.steps.length >= STEP_GROUP_MIN && !stepsOpen.has(i) ? [] : turn.steps)"
                  :key="j" class="cmdk-step" :class="`is-${s.status}`">
                  <span class="cmdk-step-dot"></span>
                  <span class="cmdk-step-name">{{ s.tool }}</span>
                  <!-- Same reason as the approval rows: ten calls to one tool are ten different
                       things, and the argument that differs is the only useful part of the row. -->
                  <span
                    v-if="stepSubject(s.input)"
                    class="cmdk-step-subject"
                    :title="stepSubject(s.input, 2000)"
                  >{{ stepSubject(s.input, 120) }}</span>
                  <span v-if="s.status === 'failed'" class="cmdk-step-err">{{ s.error }}</span>
                  <!-- A write is only ever previewed here, so its row must not read "완료" — the
                       approval box below is what finishes it, and saying "done" first made that
                       box look like a question about work already carried out. -->
                  <span v-else class="cmdk-step-state">
                    {{ s.status === 'running' ? t('agent.live.toolRunning')
                       : s.status === 'proposed' ? t('agent.live.toolProposed')
                       : s.status === 'rejected' ? t('agent.live.toolRejected')
                       : t('agent.live.toolDone') }}
                  </span>
                </div>
              </div>

              <!-- A turn another tab started. It is rendered, not adopted: the stream is here, the
                   label says whose it is, and nothing in this tab is waiting on it (RLY-5-2). -->
              <!-- What was sent with the question, right above its bubble (IST-7). -->
              <div v-if="turn.attachments?.length" class="cmdk-turn-files">
                <template v-for="(f, fi) in turn.attachments" :key="fi">
                  <button
                    v-if="f.preview"
                    type="button"
                    class="cmdk-turn-thumb"
                    :title="f.name"
                    :aria-label="t('agent.live.attachPreview')"
                    @click="previewAttachment = f"
                  >
                    <img :src="f.preview" :alt="f.name" />
                  </button>
                  <span v-else class="cmdk-turn-file" :title="f.name">
                    <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"
                         stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12"
                         aria-hidden="true" v-html="actionIcon('file')"></svg>
                    {{ f.name }}
                  </span>
                </template>
              </div>
              <p class="cmdk-turn-q" :class="{ 'cmdk-turn-foreign': turn.foreign }">{{ turn.question }}</p>
            </div>
          </div>
          <!-- Empty state. Not a feature list: examples in the words someone would actually type,
               because the useful thing to know is not that `search_issues` exists but that you can
               ask for your unfinished work. Clicking fills the input rather than sending — a
               mis-click would otherwise cost a model turn, and people edit these before asking. -->
          <div v-else class="cmdk-guide">
            <p class="cmdk-agent-hint">{{ t('agentAsk.paletteHint') }}</p>
            <div v-for="g in guideGroups" :key="g.key" class="cmdk-guide-group">
              <span class="cmdk-guide-label">{{ t(`agentAsk.guide.${g.key}`) }}</span>
              <button
                v-for="(ex, i) in g.examples"
                :key="i"
                type="button"
                class="cmdk-guide-chip"
                @click="useExample(ex)"
              >{{ ex }}</button>
            </div>
            <p class="cmdk-guide-note">{{ t('agentAsk.guide.approvalNote') }}</p>
          </div>
          <!-- A runner that asks before acting blocks its turn until answered. The dialog that
               used to be the only place these appeared is not open here, so the request has to
               be answerable from the palette or the conversation simply stalls. -->
          <!-- The agent is blocked until this is answered. Shared with the issue work dialog:
               one prompt, one way of answering it. -->
          <AgentPermissionBox :requests="pendingPermissions" @error="agentStore.error = $event" />

          <!-- A drafted change waits here rather than in a screen the user has to go find. The
               model cannot apply it: the server stored the proposal and only /runs/:id/approve
               applies it, which is not a tool. -->
          <!-- Decided in another tab of this browser, or in another browser approved for the same
               computer. The box cannot be answered any more — the app applied the first decision
               and would refuse this one — so it is replaced by the outcome rather than left up
               (RLY-5-2, design §8 "다른 탭에는 결정 상태를 전달한다"). -->
          <p v-if="agentStore.decidedElsewhere && !pendingProposals.length" class="cmdk-agent-hint">
            {{ t('agentAsk.decidedElsewhere') }}
          </p>
          <div v-if="pendingProposals.length" class="cmdk-propose">
            <p class="cmdk-propose-title">
              {{ t('agentAsk.pendingTitle', { n: pendingProposals.length }) }}
            </p>
            <!-- Named, not typed: eleven rows of the same tool name are eleven decisions the user
                 cannot tell apart. The tool name stays on the title for when it is the question. -->
            <div v-for="(row, i) in proposalRows" :key="i" class="cmdk-propose-row" :title="row.tool">
              <span v-if="row.code" class="cmdk-item-code">{{ row.code }}</span>
              <span class="cmdk-propose-text">{{ row.text }}</span>
              <span v-for="(m, j) in row.meta" :key="j" class="cmdk-propose-meta">{{ m }}</span>
              <span v-if="row.irreversible" class="cmdk-propose-warn">
                {{ t('agentAsk.irreversible') }}
              </span>
            </div>
            <div class="cmdk-propose-actions">
              <!-- Answerable only once the turn is over: approving applies every proposal the run
                   holds, and the loop may still be adding to them. -->
              <button type="button" class="btn btn-sm btn-primary" :disabled="applying || agentStore.busy" @click="approve">
                {{ t('agentAsk.approve') }}
              </button>
              <button type="button" class="btn btn-sm btn-ghost" :disabled="applying || agentStore.busy" @click="reject">
                {{ t('agentAsk.reject') }}
              </button>
            </div>
          </div>

          <p v-if="agentStore.error" class="cmdk-agent-error">{{ agentStore.error }}</p>
        </template>
      </div>

      <div v-else-if="flat.length" id="cmdk-list" ref="listEl" class="cmdk-list" role="listbox">
        <div v-for="sec in sections" :key="sec.key" class="cmdk-section">
          <div class="section-title cmdk-group">{{ t(`palette.group.${sec.key}`) }}</div>
          <button
            v-for="it in sec.items"
            :id="`cmdk-i-${it.index}`"
            :key="it.id"
            type="button"
            role="option"
            :aria-selected="it.index === active"
            class="dropdown-item cmdk-item"
            :class="{ 'is-active': it.index === active }"
            @click="run(it)"
            @mousemove="active = it.index"
          >
            <svg class="cmdk-item-icon" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="it.icon || fallbackIcon"></svg>
            <span v-if="it.code" class="cmdk-item-code">{{ it.code }}</span>
            <span class="cmdk-item-title">{{ it.title }}</span>
            <span v-if="it.subtitle" class="cmdk-item-sub">{{ it.subtitle }}</span>
          </button>
        </div>
      </div>
      <div v-else class="ui-empty cmdk-empty">{{ remoteLoading ? t('palette.searching') : t('palette.empty') }}</div>

      <div class="cmdk-foot" v-drag-handle="!expanded">
        <span class="cmdk-key"><kbd>↑</kbd><kbd>↓</kbd>{{ t('palette.hint.move') }}</span>
        <span class="cmdk-key"><kbd>↵</kbd>{{ t('palette.hint.open') }}</span>
        <!-- The one hint worth noticing: nobody guesses that the agent is one Tab away, and the
             row of grey key hints is exactly where a fourth grey key hint goes unread. -->
        <span v-if="agentStore.configured !== false" class="cmdk-key cmdk-key-accent">
          <template v-if="conversing">
            <kbd>⇧tab</kbd>{{ t('palette.hint.toSearch') }}
          </template>
          <template v-else>
            <kbd>tab</kbd>
            <svg class="cmdk-key-icon" fill="none" stroke="currentColor" stroke-width="2"
                 stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24"
                 width="11" height="11" aria-hidden="true" v-html="actionIcon('sparkles')"></svg>
            {{ t('palette.hint.toAgent') }}
          </template>
        </span>
        <span class="cmdk-key"><kbd>esc</kbd>{{ t('palette.hint.close') }}</span>
        <span class="cmdk-foot-tip">{{ t('palette.hint.tip') }}</span>
      </div>
    </div>
    <ImageLightbox
      v-if="previewAttachment?.preview"
      :src="previewAttachment.preview"
      :file-name="previewAttachment.name"
      @close="previewAttachment = null"
    />
  </div>
</template>

<script setup lang="ts">
/*
 * Global command palette (Cmd/Ctrl+K).
 * The shell, rows and badges use shared classes (modal-overlay, dropdown-item, section-title, pill,
 * ui-empty); the scoped SCSS holds only the palette-specific delta (top alignment, row layout,
 * selection state).
 *
 * Results merge two tiers.
 *   - Local (no network): commands · menus · projects · assignees · releases. Filtered from the
 *     stores loadMeta has already populated.
 *   - Remote (250ms debounce, 2+ characters): issue search + document search. Both endpoints
 *     apply org and permission scoping server-side, so no extra front-end filtering is needed.
 * Issue codes (FON-12) and the q DSL (status:open …) appear as top shortcuts without any network.
 */
import { ref, computed, watch, onMounted, onBeforeUnmount, nextTick, defineAsyncComponent } from 'vue'
import { useI18n } from 'vue-i18n'
import { useResizableDialog } from '@/composables/useResizableDialog'
import { useRoute, useRouter } from 'vue-router'
import { get } from '@/api/client'
import { useIssueStore } from '@/stores/issueStore'
import { useAuthStore } from '@/stores/authStore'
import { useOrgStore } from '@/stores/orgStore'
import { useThemeStore } from '@/stores/themeStore'
import { useModalDismiss } from '@/composables/useModalDismiss'
import { actionIcon, navIcon } from '@/utils/uiIcons'

import { useAgentAskStore, PALETTE_SESSION_CODE, type AgentProposal, type AgentTurn } from '@/stores/agentAskStore'
import { usePaletteRequest, usePaletteQuery } from '@/composables/useCommandPalette'
import { useAgentSessionStore, PERMISSION_MODES, PERMISSION_ICON, type SessionItem, type SentAttachment } from '@/stores/agentSessionStore'
import { pickFiles, pickWorkFolder, stageDroppedFile } from '@/utils/localAgent'
import { agentSupports, useAgentTargetStore } from '@/stores/agentTargetStore'
import { PLUGIN_SESSION_CODE } from '@/plugins-host/agentBrief'

import AgentPermissionBox from '@/components/AgentPermissionBox.vue'
import ComboSelect from '@/components/ComboSelect.vue'
import ImageLightbox from '@/components/ImageLightbox.vue'
import { applyAgentNavigation } from '@/utils/agentNavigate'
import { renderMarkup } from '@/utils/jiraMarkup'
import { describeProposal, stepSubject } from '@/utils/agentProposal'
import { agentErrorMessage } from '@/utils/agentErrorMessage'
import { SLASH_COMMANDS, parseSlash, resolveIssueCode, splitTitle, matchRunner, winAction, CODE_RE, type SlashNote } from '@/utils/quickChatSlash'
import { tileWindows, untileWindows, closeAllWindows, toggleTiles } from '@/utils/dialogWindows'
import AgentRunRow from '@/components/AgentRunRow.vue'
import { runTone } from '@/utils/agentRunTone'

const emit = defineEmits<{ close: []; 'open-run': [runId: string] }>()
const { t } = useI18n()
const router = useRouter()
const route = useRoute()
const agentStore = useAgentAskStore()
const sessionStore = useAgentSessionStore()
const issueStore = useIssueStore()
const authStore = useAuthStore()
const orgStore = useOrgStore()
const themeStore = useThemeStore()

type GroupKey = 'jump' | 'recent' | 'command' | 'issue' | 'docs' | 'project' | 'release' | 'user' | 'nav' | 'agent'

interface Item {
  id: string
  group: GroupKey
  title: string
  subtitle?: string
  code?: string
  /** Inline SVG markup (the output of navIcon/actionIcon) */
  icon?: string
  /** A routing entry. Also what gets stored in the recent list. */
  path?: string
  /** A non-routing action (theme switch, …) */
  act?: () => void
  /** Leaves the palette open after act() — for actions whose result is shown here. */
  keepOpen?: boolean
  score?: number
}

interface FlatItem extends Item { index: number }

const GROUP_ORDER: GroupKey[] = ['jump', 'recent', 'command', 'issue', 'docs', 'project', 'release', 'user', 'nav']
const LOCAL_LIMIT = 5
const REMOTE_LIMIT = 6
// Scoped per organization. A single key per origin outlived the data it named: entries kept
// from an earlier backend on this same origin were still listed and still clickable, so a local
// window offered issues its server has never heard of. The org id is what actually decides
// whether a code like FON-677 resolves.
const RECENT_KEY_BASE = 'it-palette-recent'
const RECENT_MAX = 8

const AgentLiveDialog = defineAsyncComponent(() => import('@/components/AgentLiveDialog.vue'))
const { requestClose, isTop, zIndex, raise: raisePalette } = useModalDismiss({
  // Search laid over a conversation closes back to it; otherwise the palette closes.
  onClose: () => (searchOverChat.value ? goToChat() : emit('close')),
})

const query = usePaletteQuery()
const active = ref(0)
const inputEl = ref<HTMLTextAreaElement | null>(null)

// Height follows the content up to MAX_INPUT_ROWS, then the box scrolls. Reset to auto first —
// scrollHeight never shrinks below the height already set.
const MAX_INPUT_ROWS = 3
function autoGrowInput() {
  const el = inputEl.value
  if (!el) return
  el.style.height = 'auto'
  const line = parseFloat(getComputedStyle(el).lineHeight) || 20
  const max = line * MAX_INPUT_ROWS
  el.style.height = `${Math.min(el.scrollHeight, max)}px`
  el.style.overflowY = el.scrollHeight > max ? 'auto' : 'hidden'
}

// Watches the value rather than listening for input: the guide chips, "back to search" and the
// permission flow all write to `query` in code, and each of those would otherwise leave the box
// the wrong height.
watch(query, () => void nextTick(autoGrowInput), { immediate: true })
const listEl = ref<HTMLElement | null>(null)
const threadEl = ref<HTMLElement | null>(null)

// Newest first. The input sits at the top of the palette, so the turn it just produced belongs
// directly under it — reading downward is reading backwards in time.
//
// The original index rides along rather than being recomputed from the reversed position: it is
// what `stepsOpen` is keyed by, and it is stable (turns are only ever appended), which the
// reversed position is not — keying on that would move an expanded tool list onto a different
// turn the moment the next one arrived.
const thread = computed(() =>
  agentStore.turns.map((turn, i) => ({ turn, i })).reverse(),
)
const runnerEl = ref<InstanceType<typeof ComboSelect> | null>(null)

const withSlug = (p: string) => {
  const slug = orgStore.activeSlug
  return slug ? `/${slug}${p}` : p
}

// Lives in the store, not here: this component unmounts every time the palette closes, which is
// exactly when the flag has to survive. Reopening Cmd+K comes back to the thread.
const conversing = computed({
  get: () => agentStore.conversing,
  set: (v: boolean) => { agentStore.conversing = v },
})

// ── Input modes ── the prefix stays in the input, so backspace naturally clears the mode.
const mode = computed<'all' | 'command' | 'docs' | 'agent'>(() => {
  // Checked first: inside a conversation every line is prose, including one that happens to start
  // with `d ` or `>`.
  if (conversing.value) return 'agent'
  if (query.value.startsWith('>')) return 'command'
  if (/^[wWdD]\s/.test(query.value)) return 'docs'
  // AIW-3-6: the agent shares this input rather than getting a second palette. Same prefix
  // convention as docs, so backspacing out of the prefix drops back to normal search.
  if (query.value.startsWith('?')) return 'agent'
  return 'all'
})

// Declared here, ahead of everything that reads them. `watch(flat, …)` evaluates the result list
// while setup is still running, and that list reaches `workMode` through the past-conversation
// items — declared further down, it was still in its temporal dead zone and the palette failed to
// open with "Cannot access 'workMode' before initialization".
const hasLocalSessions = computed(() => agentSupports('session') !== 'unsupported')

// Palette conversations: the placeholder code a work session is started under, and no code at all —
// which is what a quick chat run on the relay app carries. Leaving the second out is how opening
// one from 이전 대화 used to show nothing.
const paletteSessions = computed(() =>
  sessionStore.list.filter((s) => s.issueCode === PALETTE_SESSION_CODE || !s.issueCode),
)

// The history list also carries issue work conversations (IST-74), so a session started from an
// issue can be found from here too. Plugin build conversations stay out — they belong to the
// plugin editor that started them.
type HistorySession = (typeof sessionStore.list)[number]
const isWorkSession = (s: HistorySession) =>
  !!s.issueCode && s.issueCode !== PALETTE_SESSION_CODE && s.issueCode !== PLUGIN_SESSION_CODE
const historySessions = computed(() =>
  sessionStore.list.filter((s) => s.issueCode !== PLUGIN_SESSION_CODE),
)

// ── The conversation as a work session ──
//
// With a local runner that can hold a session, the conversation is the issue work dialog: the same
// kind of session (the runner's own tools and the tracker's MCP), the same transcript and composer.
// The quick-chat loop kept misbehaving where the dialog did not, and two conversation surfaces meant
// every fix landed in one of them. The quick loop stays for the one case only it serves: no local
// runner, where the server's model answers.
const workMode = computed(
  () =>
    hasLocalSessions.value &&
    !!agentStore.selectedRunnerId &&
    sessionStore.sessionRunners.some((r) => r.runnerId === agentStore.selectedRunnerId),
)
/** The session the dialog shows — by id, from the live map first. */
const workSession = computed(() => {
  const id = agentStore.workSessionId
  if (!id) return null
  return sessionStore.sessions.get(id) ?? sessionStore.list.find((s) => s.id === id) ?? null
})
/** The palette is in a conversation that the work dialog draws. */
const dialogMode = computed(() => mode.value === 'agent' && (workMode.value || !!workSession.value))
const term = computed(() => {
  if (mode.value === 'command') return query.value.slice(1).trim()
  if (mode.value === 'docs') return query.value.replace(/^[wWdD]\s/, '').trim()
  if (mode.value === 'agent') return query.value.replace(/^\?/, '').trim()
  return query.value.trim()
})

// Prefix match > word-boundary match > substring match. A score of 0 excludes the item.
function scoreOf(q: string, ...fields: (string | undefined)[]): number {
  if (!q) return 1
  const k = q.toLowerCase()
  let best = 0
  for (const f of fields) {
    if (!f) continue
    const s = f.toLowerCase()
    const i = s.indexOf(k)
    if (i < 0) continue
    const v = i === 0 ? 100 : /[\s\-_/.]/.test(s[i - 1] ?? '') ? 60 : 30
    if (v > best) best = v
  }
  return best
}

function pick(items: Item[], q: string, limit = LOCAL_LIMIT): Item[] {
  return items
    .map((it) => ({ ...it, score: scoreOf(q, it.title, it.subtitle, it.code) }))
    .filter((it) => (it.score || 0) > 0)
    .sort((a, b) => (b.score || 0) - (a.score || 0))
    .slice(0, limit)
}

// ── Recent items (MRU) ──
// Empty when no organization is active. It used to fall back to an unscoped key, which handed a
// session with no org — public read-only mode — the list an older build had written globally, so
// another organization's issues turned up under "recent".
function recentKey(): string {
  const org = orgStore.activeOrgId
  return org ? `${RECENT_KEY_BASE}:${org}` : ''
}

function loadRecent(): Item[] {
  const key = recentKey()
  if (!key) return []
  try {
    const raw = JSON.parse(localStorage.getItem(key) || '[]')
    return Array.isArray(raw) ? (raw as Item[]).filter((r) => r && r.path && r.title) : []
  } catch {
    return []
  }
}
const recent = ref<Item[]>(loadRecent())
watch(() => orgStore.activeOrgId, () => { recent.value = loadRecent() })

function saveRecent(it: Item) {
  if (!it.path) return
  const key = recentKey()
  if (!key) return
  const entry: Item = { id: it.id, group: 'recent', title: it.title, subtitle: it.subtitle, code: it.code, icon: it.icon, path: it.path }
  const next = [entry, ...recent.value.filter((r) => r.path !== it.path)].slice(0, RECENT_MAX)
  recent.value = next
  try { localStorage.setItem(key, JSON.stringify(next)) } catch { /* quota */ }
}

// ── Local sources ──
const fallbackIcon = actionIcon('chevron-right')

const navSource = computed<Item[]>(() => {
  const out: Item[] = [
    { id: 'nav:dashboard', group: 'nav', title: t('nav.dashboard'), icon: navIcon('dashboard'), path: withSlug('') || '/' },
    { id: 'nav:issues', group: 'nav', title: t('nav.issues'), icon: navIcon('issues'), path: withSlug('/issues') },
    { id: 'nav:gantt', group: 'nav', title: t('nav.timeline'), icon: navIcon('timeline'), path: withSlug('/gantt') },
    { id: 'nav:releases', group: 'nav', title: t('nav.release'), icon: navIcon('release'), path: withSlug('/releases') },
    { id: 'nav:team', group: 'nav', title: t('nav.team'), icon: navIcon('team'), path: withSlug('/team') },
    { id: 'nav:docs', group: 'nav', title: t('nav.docs'), icon: navIcon('docs'), path: withSlug('/docs') },
  ]
  if (authStore.currentUser) {
    out.push({ id: 'nav:profile', group: 'nav', title: t('pages.profile.title'), icon: actionIcon('user'), path: withSlug(`/profile/${authStore.currentUser.userId}`) })
  }
  if (authStore.isAdmin) {
    out.push({ id: 'nav:settings', group: 'nav', title: t('pages.settings.title'), icon: navIcon('settings'), path: withSlug('/settings') })
    out.push({ id: 'nav:users', group: 'nav', title: t('pages.users.title'), icon: actionIcon('user-management'), path: withSlug('/users') })
  }
  return out
})

const commandSource = computed<Item[]>(() => {
  const out: Item[] = [
    { id: 'cmd:new-issue', group: 'command', title: t('palette.cmd.newIssue'), icon: actionIcon('plus'), path: withSlug('/issues/new') },
    { id: 'cmd:my-issues', group: 'command', title: t('palette.cmd.myIssues'), icon: actionIcon('list-checks'), path: withSlug('/issues?q=assignee%3Ame') },
    {
      id: 'cmd:theme',
      group: 'command',
      title: t(themeStore.preferenceLabelKey),
      icon: actionIcon(themeStore.preferenceIcon),
      act: () => themeStore.cycleMode(),
    },
  ]
  for (const m of orgStore.memberships) {
    if (m.orgId === orgStore.activeOrgId) continue
    out.push({
      id: `cmd:org:${m.orgId}`,
      group: 'command',
      title: t('palette.cmd.switchOrg', { name: m.name || m.slug }),
      icon: actionIcon('buildings'),
      act: () => {
        orgStore.setActiveOrgId(m.orgId)
        router.push(`/${m.slug}`)
      },
    })
  }
  return out
})

const projectSource = computed<Item[]>(() =>
  issueStore.userProjects.map((p) => ({
    id: `proj:${p.id}`,
    group: 'project' as const,
    title: p.name,
    code: p.prefix,
    icon: actionIcon('folder'),
    path: `${withSlug('/issues')}?project=${encodeURIComponent(p.prefix || '')}`,
  })),
)

const userSource = computed<Item[]>(() =>
  issueStore.assignees
    .filter((a) => a.active !== false && a.actorType === 'human' && !a.withdrawn)
    .map((a) => ({
      id: `user:${a.id}`,
      group: 'user' as const,
      title: a.name,
      subtitle: issueStore.getTeamName(a.teamId) || undefined,
      icon: actionIcon('user'),
      path: withSlug(`/profile/${a.id}`),
    })),
)

const projectNames = computed(() => new Map<string, string>(issueStore.projects.map((p) => [p.id, p.name])))

const releaseSource = computed<Item[]>(() =>
  issueStore.releases.map((r) => ({
    id: `rel:${r.id}`,
    group: 'release' as const,
    title: r.title || r.code,
    code: r.code,
    subtitle: projectNames.value.get(r.projectId),
    icon: actionIcon('layers'),
    path: `${withSlug('/releases')}?release=${encodeURIComponent(r.code)}`,
  })),
)

// Issue codes (FON-12 / FON-12-3) and the q DSL surface instantly as shortcuts, with no network.
const ISSUE_CODE_RE = /^[A-Za-z]{1,10}-\d+(?:-\d+)*$/
const DSL_RE = /\b(status|assignee|priority|type|tag|release|created|updated|due|blocked|deferred):\S/

const jumpSource = computed<Item[]>(() => {
  const q = term.value
  if (!q || mode.value !== 'all') return []
  const out: Item[] = []
  if (ISSUE_CODE_RE.test(q)) {
    const code = q.toUpperCase()
    out.push({ id: `jump:code:${code}`, group: 'jump', title: t('palette.jump.issue'), code, icon: navIcon('issues'), path: withSlug(`/issues/${code}`) })
  }
  if (DSL_RE.test(q)) {
    out.push({ id: 'jump:dsl', group: 'jump', title: t('palette.jump.dsl'), subtitle: q, icon: actionIcon('search'), path: `${withSlug('/issues')}?q=${encodeURIComponent(q)}` })
  } else if (q.length >= (/^\d+$/.test(q) ? 1 : 2)) {
    out.push({ id: 'jump:keyword', group: 'jump', title: t('palette.jump.keyword', { q }), icon: actionIcon('search'), path: `${withSlug('/issues')}?q=${encodeURIComponent(q)}` })
  }
  return out
})

// ── The agent as a result ──
//
// Typing an instruction should reach the agent without knowing a prefix — that is the entry point
// now that there is no floating button. `?` still works for anyone who learned it.
//
// The rule is word count: **two or more words go to the agent, one word searches.** It replaced an
// ending-based test (해줘 / 뭐야 / ?) that was more precise on paper and wrong in practice — people
// type a half-finished instruction and hit Enter, the ending never arrives, and the palette
// silently searches instead. Waiting for a well-formed sentence loses the case this exists for.
//
// The cost of getting it wrong is not symmetric, but not in the direction it first appears:
//   - term read as instruction — one model call, and the search results are still listed right
//     below the agent row, one arrow key away.
//   - instruction read as term — the user gets a result list they did not ask for and never
//     notices the agent was an option. This is the one that was actually happening.
//
// The known cost: "로그인 버그" is a plausible two-word search and now defaults to the agent.
// Accepted deliberately — see above.
const PROSE_TAIL_KO =
  /(줘|줄래|주세요|해라|하자|할까|일까|인가|인가요|나요|까요|습니까|뭐야|뭔가요|어때|알려|정리해|요약해|만들어|찾아봐|보여)\s*[.?!]?$/
const PROSE_HEAD_EN = /^(what|who|when|where|why|how|show|list|find|create|make|summari[sz]e|explain|tell|give|can you|could you|please)\b/i

function looksLikeProse(q: string): boolean {
  if (q.length < 2) return false
  // Unambiguous lookups, whatever else they contain. An issue code or a `status:open` filter is
  // never a question, however many words surround it.
  if (ISSUE_CODE_RE.test(q) || DSL_RE.test(q)) return false
  if (q.endsWith('?')) return true

  // The rule.
  if (q.split(/\s+/).filter(Boolean).length >= 2) return true

  // One word can still be an instruction — "요약해줘", "summarize". Word count alone would send
  // those to search, and they have nothing to search for.
  return PROSE_TAIL_KO.test(q) || PROSE_HEAD_EN.test(q)
}

const isProse = computed(() => mode.value === 'all' && looksLikeProse(term.value))

// Past conversations, offered where the palette already offers recents. Without this a thread
// was reachable only until it was replaced — "새 대화" was a one-way door.
// The thread on screen counts too. Leaving a conversation — Esc, "검색으로", closing the
// palette — does not end it, and it only reaches the archive when "새 대화" replaces it, so
// without this entry the most recent conversation is the one you cannot get back to.
const conversationSource = computed<Item[]>(() => {
  // In work mode a conversation is a session. The archive below holds quick-loop transcripts, which
  // the work dialog does not draw — reopening one from here gave an empty window while the same
  // conversation opened fine from the dialog's own history. So both lists are now the same list.
  if (workMode.value) {
    return paletteSessions.value.slice(0, 8).map((s) => ({
      id: `agent:sess:${s.id}`,
      group: 'agent' as GroupKey,
      title: s.title || t('palette.agent.ask'),
      subtitle: `${s.issueCode ? t(`agent.live.status.${s.status}`) : t('agentAsk.legacyQuick')} · ${sessionWhen(s)}`,
      icon: actionIcon('message-circle'),
      keepOpen: true,
      act: () => openSession(s.id),
    }))
  }
  const items: Item[] = []
  if (agentStore.turns.length && !agentStore.conversing) {
    items.push({
      id: 'agent:conv:current',
      group: 'agent' as GroupKey,
      title: agentStore.turns[0]!.question,
      subtitle: t('agentAsk.turns', { n: agentStore.turns.length }),
      icon: actionIcon('message-circle'),
      keepOpen: true,
      act: () => { agentStore.conversing = true },
    })
  }
  return items.concat(
    agentStore.archive.map((c: any) => ({
      id: `agent:conv:${c.id}`,
      group: 'agent' as GroupKey,
      title: c.title,
      subtitle: t('agentAsk.turns', { n: c.turns.length }),
      icon: actionIcon('message-circle'),
      keepOpen: true,
      act: () => agentStore.resumeConversation(c.id),
    })),
  )
})

const agentSource = computed<Item[]>(() => {
  const q = term.value
  // configured === null means the check is still in flight; the row appears once it resolves.
  if (mode.value !== 'all' || !q || agentStore.configured === false) return []
  return [
    {
      id: 'agent:ask',
      group: 'agent',
      title: t('palette.agent.ask'),
      subtitle: q,
      icon: actionIcon('sparkles'),
      keepOpen: true,
      act: () => startConversation(q),
    },
  ]
})

// Prose puts the agent above the search results, so Enter goes straight to it; anything else leaves
// it at the bottom, one arrow key away and out of the way.
const groupOrder = computed<GroupKey[]>(() => {
  const order: GroupKey[] = isProse.value ? ['agent', ...GROUP_ORDER] : [...GROUP_ORDER, 'agent']
  const lead = leadGroup.value
  if (!lead) return order
  const rest = order.filter((g) => g !== lead)
  if (!isProse.value) return [lead, ...rest]
  // Prose keeps the agent at the head — a question typed out belongs to the agent whatever the
  // search turned up. The result it found sits directly underneath.
  return ['agent', lead, ...rest.filter((g) => g !== 'agent')]
})

// ── Remote sources ──
const remoteIssues = ref<Item[]>([])
const remoteDocs = ref<Item[]>([])
const remoteLoading = ref(false)
// Set when Enter arrives before the results do; see the watcher next to run().
const pendingEnter = ref(false)

interface CacheEntry { at: number; issues: Item[]; docs: Item[] }
const cache = new Map<string, CacheEntry>()
const CACHE_TTL = 30_000
const CACHE_MAX = 20
let seq = 0
let timer: number | undefined

function toIssueItems(rows: any[]): Item[] {
  return (rows || []).slice(0, REMOTE_LIMIT).map((i: any) => ({
    id: `issue:${i.id}`,
    group: 'issue' as const,
    title: String(i.title || ''),
    code: i.code as string,
    subtitle: projectNames.value.get(i.projectId),
    icon: navIcon('issues'),
    path: withSlug(`/issues/${i.code}`),
  }))
}

function toDocItems(rows: any[]): Item[] {
  return (rows || []).slice(0, REMOTE_LIMIT).map((d: any) => ({
    id: `doc:${d.id}`,
    group: 'docs' as const,
    title: String(d.title || ''),
    code: d.code as string | undefined,
    subtitle: (d.summary || d.snippet || '').replace(/\s+/g, ' ').trim() || undefined,
    icon: navIcon('docs'),
    path: d.code ? withSlug(`/docs/${d.code}`) : withSlug(`/docs/${d.spaceId}/${d.id}`),
  }))
}

async function fetchRemote(q: string, m: 'all' | 'docs') {
  const key = `${m}|${q}`
  const my = ++seq
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < CACHE_TTL) {
    remoteIssues.value = hit.issues
    remoteDocs.value = hit.docs
    remoteLoading.value = false
    return
  }
  const numeric = /^\d+$/.test(q)
  const issueQuery = numeric ? `issueNumber=${encodeURIComponent(q)}` : `keyword=${encodeURIComponent(q)}`
  const [issues, docs] = await Promise.all([
    m === 'docs'
      ? Promise.resolve([])
      : get<{ items: any[] }>(`/manage/issues/search?${issueQuery}&pageSize=${REMOTE_LIMIT}&sortBy=updatedAt&sortOrder=desc`, { silent: true })
          .then((r) => r?.items || [])
          .catch(() => []),
    // One or two digits match nearly every document body, which is pure noise — only search docs for
    // text queries of 2+ characters.
    numeric
      ? Promise.resolve([])
      : get<any[]>(`/documents/docs/search?keyword=${encodeURIComponent(q)}&limit=${REMOTE_LIMIT}`, { silent: true }).catch(() => []),
  ])
  if (my !== seq) return // discard a stale request that arrived late
  const entry: CacheEntry = { at: Date.now(), issues: toIssueItems(issues), docs: toDocItems(docs) }
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string)
  cache.set(key, entry)
  remoteIssues.value = entry.issues
  remoteDocs.value = entry.docs
  remoteLoading.value = false
}

watch([term, mode], () => {
  window.clearTimeout(timer)
  // Kept typing after the Enter: it belonged to the query as it stood, not to this one.
  pendingEnter.value = false
  const q = term.value
  const m = mode.value
  // A purely numeric input reads as intent to search issue codes, so query from 1 character
  // (`1` → SUG-1 …).
  const minLen = /^\d+$/.test(q) ? 1 : 2
  if (m === 'command' || m === 'agent' || q.length < minLen) {
    seq++ // discard the result of any in-flight request
    remoteIssues.value = []
    remoteDocs.value = []
    remoteLoading.value = false
    return
  }
  remoteLoading.value = true
  // A number is an unambiguous, cheap issue-code lookup. Use a much shorter debounce while still
  // coalescing fast multi-digit typing; ordinary text keeps the wider debounce.
  timer = window.setTimeout(() => void fetchRemote(q, m), /^\d+$/.test(q) ? 100 : 250)
})

// ── Result assembly ──
const grouped = computed<Map<GroupKey, Item[]>>(() => {
  const q = term.value
  const byGroup = new Map<GroupKey, Item[]>()
  // The conversation replaces the list entirely — there is nothing to pick from, so nothing to
  // assemble.
  if (mode.value === 'agent') return byGroup
  const put = (key: GroupKey, items: Item[]) => {
    if (items.length) byGroup.set(key, items)
  }

  if (mode.value === 'command') {
    put('command', pick(commandSource.value, q, 10))
    put('nav', pick(navSource.value, q, 10))
  } else if (mode.value === 'docs') {
    put('docs', remoteDocs.value)
  } else if (!q) {
    // Empty input: recents plus actionable entries only. Listing every project and member would be
    // noise, so it's left out.
    put('agent', conversationSource.value)
    put('recent', recent.value)
    put('command', commandSource.value)
    put('nav', navSource.value)
  } else {
    put('jump', jumpSource.value)
    put('issue', remoteIssues.value)
    put('docs', remoteDocs.value)
    put('project', pick(projectSource.value, q))
    put('release', pick(releaseSource.value, q))
    put('user', pick(userSource.value, q))
    put('command', pick(commandSource.value, q))
    put('nav', pick(navSource.value, q))
    put('agent', [...agentSource.value, ...pick(conversationSource.value, q)])
  }
  return byGroup
})

// ── What Enter opens ──
//
// The keyword jump ("… 로 이슈 검색") is the safe default when a query could mean many things, but
// it is the wrong answer twice:
//   - the query turned up exactly one real result — the list the jump opens holds that same row,
//     so it costs a page load and another click to reach what was already found;
//   - the query is a bare number, which reads as an issue code (`12` → FON-12). The search asks
//     the server for exactly that, so its hits are the answer even when several projects share
//     the number, and the first of them is what Enter should open.
// In both cases the group is hoisted above `jump`, which leaves the jump one arrow key below.
//
// Commands and navigation are excluded from the count: they match on their own labels and are
// offered for every query, so they are never "the result the search found".
const RESULT_GROUPS: GroupKey[] = ['issue', 'docs', 'project', 'release', 'user']

const leadGroup = computed<GroupKey | null>(() => {
  const q = term.value
  // Only while the list is settled: mid-fetch the visible rows still belong to the previous
  // keystroke, and hoisting those would point Enter at the wrong issue.
  if (mode.value !== 'all' || !q || remoteLoading.value) return null
  if (/^\d+$/.test(q)) return grouped.value.get('issue')?.length ? 'issue' : null
  let sole: GroupKey | null = null
  let count = 0
  for (const g of RESULT_GROUPS) {
    const n = grouped.value.get(g)?.length || 0
    if (!n) continue
    count += n
    sole = g
  }
  return count === 1 ? sole : null
})

const sections = computed<{ key: GroupKey; items: FlatItem[] }[]>(() => {
  const byGroup = grouped.value
  let index = 0
  return groupOrder.value.filter((g) => byGroup.has(g)).map((g) => ({
    key: g,
    items: (byGroup.get(g) || []).map((it) => ({ ...it, index: index++ })),
  }))
})

const flat = computed<FlatItem[]>(() => sections.value.flatMap((s) => s.items))

watch(flat, () => {
  if (active.value >= flat.value.length) active.value = 0
})

function move(delta: number) {
  const n = flat.value.length
  if (!n) return
  active.value = (active.value + delta + n) % n
  void nextTick(() => {
    listEl.value?.querySelector(`#cmdk-i-${active.value}`)?.scrollIntoView({ block: 'nearest' })
  })
}

function run(it: Item) {
  if (it.path) {
    emit('close')
    saveRecent(it)
    router.push(it.path)
    return
  }
  if (!it.keepOpen) emit('close')
  it.act?.()
}

// Enter pressed while the results are still on the wire. Typing a code and hitting Enter without
// pausing is the normal speed for this, and running the top row as it stands would open the keyword
// search — the fallback the single-result jump exists to replace. Hold the press instead and run
// whatever the list settles on, which is what the user was aiming at.
watch([remoteLoading, flat], () => {
  if (!pendingEnter.value || remoteLoading.value) return
  pendingEnter.value = false
  const it = flat.value[0]
  if (it) run(it)
})

// ── Conversation ──
function askContext() {
  return {
    route: String(route.name || ''),
    projectId: (route.params.projectId as string) || (route.query.project as string) || undefined,
    issueCode: (route.params.code as string) || undefined,
  }
}


/** The dialog's first message: start the session with the palette's choices, then send it. */
function startFromDialog(text: string, files?: File[], shown?: SentAttachment[]): Promise<boolean> {
  historyOpen.value = false
  return agentStore.startWork(text, askContext(), files, shown)
}

function runnerLabel(runnerId: string): string {
  return agentStore.runners.find((r) => r.id === runnerId)?.label || runnerId
}

function submitQuestion(question: string) {
  if (!question) return
  // The agent is blocked on its question until it is answered (IST-22), so a new message would
  // wait behind it with nothing on screen. Say so and keep the text, rather than dropping it on
  // the `busy` check below.
  if (!workMode.value && pendingPermissions.value.length) {
    agentStore.error = t('agentAsk.answerQuestionFirst')
    return
  }
  if (agentStore.busy) return
  historyOpen.value = false
  // Cleared rather than left in place: the next line is a follow-up, not an edit of this one.
  query.value = ''
  if (workMode.value) {
    // Asked from search (the "에이전트에게 묻기" row): start the session; the dialog takes over.
    void agentStore.startWork(question, askContext())
    return
  }
  // Writes on: this is the one surface that shows the approval box, so a drafted change here can
  // actually be answered. Nothing is applied without that answer — the server previews the write
  // and holds it on the run either way.
  void agentStore.ask(question, askContext(), { allowWrites: true })
}

// ── Slash commands ── one handler for both inputs: this one and the work dialog's composer.
const slashNote = ref<SlashNote | null>(null)
// A note answers the line that produced it; typing the next one retires it.
watch(query, (v) => { if (v) slashNote.value = null })

/** The project on screen, as a prefix: the open issue's, else the list's `?project=`. */
function currentPrefix(): string | undefined {
  const code = route.params.code
  if (typeof code === 'string' && CODE_RE.test(code)) return (code.split('-')[0] ?? '').toUpperCase()
  const p = route.query.project
  if (typeof p !== 'string' || !p) return undefined
  const proj = issueStore.projects.find((x) => x.id === p || (x.prefix || '').toUpperCase() === p.toUpperCase())
  return proj?.prefix || undefined
}

function slashGo(path: string) {
  emit('close')
  router.push(path)
}

/**
 * Runs `text` as a slash command. null: not a command, send it as a message. Otherwise it was
 * handled; `note` is what to show, and an error note means the caller keeps the text to fix.
 */
function runSlash(text: string): { note?: SlashNote } | null {
  const parsed = parseSlash(text)
  if (!parsed) return null
  const { cmd, arg } = parsed
  const fail = (line: string) => ({ note: { lines: [line], error: true } })
  switch (cmd) {
    case 'new':
      newConversation()
      return {}
    case 'history':
      historyOpen.value = true
      return {}
    case 'help':
      return {
        note: {
          lines: [
            t('agentAsk.slash.helpTitle'),
            ...SLASH_COMMANDS.map((c) => `${c.usage} — ${t(`agentAsk.slash.desc.${c.cmd}`)}`),
          ],
        },
      }
    case 'issue': {
      const code = resolveIssueCode(arg, currentPrefix())
      if (code === 'needPrefix') return fail(t('agentAsk.slash.needPrefix'))
      if (!code) return fail(t('agentAsk.slash.issueUsage'))
      slashGo(withSlug(`/issues/${code}`))
      return {}
    }
    case 'doc': {
      if (!CODE_RE.test(arg)) return fail(t('agentAsk.slash.docUsage'))
      slashGo(withSlug(`/docs/${arg.toUpperCase()}`))
      return {}
    }
    case 'write': {
      const { title, description } = splitTitle(arg)
      const q = new URLSearchParams()
      const prefix = currentPrefix()
      if (prefix) q.set('project', prefix)
      if (title) q.set('title', title)
      if (description) q.set('description', description)
      const qs = q.toString()
      slashGo(withSlug('/issues/new') + (qs ? `?${qs}` : ''))
      return {}
    }
    case 'runner': {
      const runners = agentStore.runners
      if (!arg) {
        if (!runners.length) return fail(t('agentAsk.slash.runnerNone'))
        return {
          note: {
            lines: [
              t('agentAsk.slash.runnersTitle'),
              ...runners.map((r) => `${r.id === agentStore.selectedRunnerId ? '●' : '○'} ${r.label} (${r.id})`),
            ],
          },
        }
      }
      const r = matchRunner(runners, arg)
      if (!r) return fail(t('agentAsk.slash.runnerNotFound', { name: arg }))
      agentStore.pickRunner(r.id)
      return { note: { lines: [t('agentAsk.slash.runnerPicked', { name: r.label })] } }
    }
    case 'win': {
      const a = winAction(arg)
      if (!a) return fail(t('agentAsk.slash.winUsage'))
      if (a === 'toggle') toggleTiles('grid')
      else if (a === 'off') untileWindows()
      else if (a === 'close') closeAllWindows()
      else tileWindows(a)
      return {}
    }
  }
}

function startConversation(question: string) {
  conversing.value = true
  submitQuestion(question)
}

// Leaves the thread visible in the store. The resident CLI session still holds every turn, so
// clearing the display here would show an empty conversation the model would keep answering into.
function leaveConversation({ keepQuery = false, overChat = true } = {}) {
  // The work dialog has its own composer, so the search box still holds the last search — kept,
  // and laid over the conversation rather than replacing it.
  if (dialogMode.value) {
    keepQuery = true
    if (overChat) {
      searchOverChat.value = true
      raisePalette()
    }
  }
  conversing.value = false
  if (!keepQuery) query.value = ''
  // Coming back from the button leaves focus on the button; searching starts by typing.
  void nextTick(() => inputEl.value?.focus())
}

// ── Search over the conversation (IST-101) ──
// Chat → search lays search on top and leaves the conversation where it was; search → chat takes
// search away. Not a toggle: the two directions do different things.
const searchOverChat = ref(false)
const dialogEl = ref<{ raise: () => void; focus: () => void } | null>(null)

function goToChat() {
  conversing.value = true
  // Whichever input the conversation shows: the dialog's composer, or this one in the quick loop.
  void nextTick(() => (dialogEl.value ? dialogEl.value.focus() : inputEl.value?.focus()))
}

watch(conversing, (v) => {
  if (!v || !searchOverChat.value) return
  searchOverChat.value = false
  // The palette was raised above the dialog; the dialog is the top again, so Esc reaches it.
  dialogEl.value?.raise()
})

function newConversation() {
  // The history list stands in for the transcript; a new conversation is what should be on screen.
  historyOpen.value = false
  void agentStore.newConversation()
  void nextTick(() => inputEl.value?.focus())
}

// The runner picker used to require agent mode, which meant the choice only became reachable
// after the conversation had already started on the default runner — the one moment it is too
// late to make. Shown while the agent row is what Enter would open, too.
const busy = computed(() => remoteLoading.value || agentStore.busy)

const agentTargeted = computed(
  () => mode.value === 'agent' || flat.value[active.value]?.group === 'agent',
)

// Only this conversation's session. Permissions raised by an issue work session belong to the
// dialog that started it, not to whatever the palette happens to be showing.
//
// A relayed 빠른 검색 has no local session: it is addressed by `relayConversationId`, and the
// relay files its prompts under that id. Reading `localSessionId` alone left those prompts off the
// screen, and the turn waited on an answer nobody could give until the prompt expired.
const permissionSessionId = computed(
  () => agentStore.localSessionId || agentStore.relayConversationId || null,
)
const pendingPermissions = computed(() => {
  const sid = permissionSessionId.value
  return sid ? sessionStore.permissionsOf(sid) : []
})
// The "answer first" hint is about the question on screen; once it is answered the hint is stale.
watch(
  () => pendingPermissions.value.length,
  (n) => {
    if (!n && agentStore.error === t('agentAsk.answerQuestionFirst')) agentStore.error = null
  },
)
// A prompt raised before the palette was opened (or before a reload) never reached this tab as an
// event, so it is read from the snapshot when the conversation comes into view.
watch(
  () => agentStore.relayConversationId,
  (id) => {
    if (id) void sessionStore.refreshPermissions(id)
  },
  { immediate: true },
)

// What the agent does, two examples each. Kept short on purpose: a wall of examples is read as
// documentation and skipped, and the point is to get the first question typed.
//
// Handing an issue to a coding agent is only offered where one exists. In a browser there are no
// local runners, so the example would be an instruction that cannot be carried out.
const guideGroups = computed(() => [
  { key: 'find', examples: [t('agentAsk.guide.findEx1'), t('agentAsk.guide.findEx2')] },
  // Moving the page is the quick loop's `navigate_to`; a work session has no such tool, so the
  // guide does not offer what the conversation cannot do.
  ...(workMode.value
    ? []
    : [{ key: 'go', examples: [t('agentAsk.guide.goEx1'), t('agentAsk.guide.goEx2')] }]),
  { key: 'change', examples: [t('agentAsk.guide.changeEx1'), t('agentAsk.guide.changeEx2')] },
  ...(agentStore.usingLocalRunner
    ? [{ key: 'work', examples: [t('agentAsk.guide.workEx1'), t('agentAsk.guide.workEx2')] }]
    : []),
])

function useExample(text: string) {
  query.value = text
  void nextTick(() => inputEl.value?.focus())
}

const applying = ref(false)

// What is waiting for an answer, as early as it is known.
//
// The run record only hands the proposals back when the turn closes, which is why the approval box
// used to appear after a screen full of settled-looking rows — it read as being asked about work
// already carried out. A gated write is known the moment the server answers it, so the box is
// built from the steps until the closed run replaces them with its own copy.
const approvalHandled = ref(false)
watch(() => agentStore.turns.length, () => { approvalHandled.value = false })

const pendingProposals = computed<AgentProposal[]>(() => {
  const turn = agentStore.lastTurn
  if (!turn || approvalHandled.value) return []
  if (turn.proposals.length) return turn.proposals
  return turn.steps
    .filter((s) => s.status === 'proposed')
    .map((s) => ({ tool: s.tool, input: s.input, preview: (s.result || {}) as Record<string, any> }))
})

// One readable line per pending change, so the batch can be judged before it is approved.
const proposalRows = computed(() =>
  pendingProposals.value.map((pr) => ({
    ...describeProposal(pr, t),
    tool: pr.tool,
    irreversible: undoable(pr) === false,
  })),
)

/** Whether this proposal can be taken back, for the warning shown before the click. */
function undoable(pr: any): boolean | null {
  const v = pr?.preview?.reversible
  return typeof v === 'boolean' ? v : agentStore.toolReversible(pr?.tool)
}

async function approve() {
  // Not `runId`: a relay target's proposals are held by the app and decided by their own id, so
  // the store is what knows which of the two this turn produced (RLY-3-6).
  if (!agentStore.lastTurn) return
  applying.value = true
  try {
    await agentStore.approveCurrent()
    // Cleared from the turn so the panel does not keep offering a change that has landed, and the
    // rows that were held for approval now really are done.
    if (agentStore.lastTurn) {
      agentStore.lastTurn.proposals = []
      for (const s of agentStore.lastTurn.steps) if (s.status === 'proposed') s.status = 'done'
    }
    approvalHandled.value = true
  } catch (e: any) {
    // The apply did not happen, so the app released the decision and this box can be pressed
    // again (RLY-5-2). Leaving it up with the reason beside it is the retry; clearing it would
    // hide a change that was never made.
    agentStore.error = e?.message || (typeof e === 'string' ? e : String(e))
  } finally {
    applying.value = false
  }
}

async function reject() {
  if (!agentStore.lastTurn) return
  applying.value = true
  try {
    await agentStore.rejectCurrent()
    if (agentStore.lastTurn) {
      agentStore.lastTurn.proposals = []
      for (const s of agentStore.lastTurn.steps) if (s.status === 'proposed') s.status = 'rejected'
    }
    approvalHandled.value = true
  } catch (e: any) {
    agentStore.error = e?.message || (typeof e === 'string' ? e : String(e))
  } finally {
    applying.value = false
  }
}

// Two is where a list stops being a list of one. Below it the row is more informative than any
// summary of it could be.
const STEP_GROUP_MIN = 2
const stepsOpen = ref<Set<number>>(new Set())

function toggleSteps(turnIndex: number) {
  const next = new Set(stepsOpen.value)
  if (!next.delete(turnIndex)) next.add(turnIndex)
  stepsOpen.value = next
}

/** "도구 9회 · search_issues 5 · summarize_issue 2" — counts, newest intent first by frequency. */
function stepSummary(steps: { tool: string; status: string; input?: Record<string, any> | null }[]): string {
  const running = steps.find((s) => s.status === 'running')
  if (running) {
    const subject = stepSubject(running.input, 60)
    return t('agentAsk.stepsRunning', { tool: subject ? `${running.tool} · ${subject}` : running.tool, n: steps.length })
  }
  const counts = new Map<string, number>()
  for (const s of steps) counts.set(s.tool, (counts.get(s.tool) || 0) + 1)
  const parts = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([tool, n]) => (n > 1 ? `${tool} ${n}` : tool))
  const failed = steps.filter((s) => s.status === 'failed').length
  const head = t('agentAsk.stepsTotal', { n: steps.length })
  const tail = failed ? ` · ${t('agentAsk.stepsFailed', { n: failed })}` : ''
  return `${head} · ${parts.join(' · ')}${tail}`
}

function openRun() {
  const runId = agentStore.lastTurn?.runId
  if (!runId) return
  emit('open-run', runId)
}

// ── Conversation history (a target that keeps conversations) ──
// The list of conversations held on the execution target, each one openable. A target with no
// conversations of its own (the server model) has the server's run record instead — one turn's
// audit trail — which is a different thing and gets the other button.
/**
 * Whether the selected target holds a quick chat at all (RLY-3-6).
 *
 * All three targets answer `direct` today and they answer it for three different arrangements —
 * the relay app runs the loop in the app, the desktop shell runs it in this tab, the server target
 * answers through `/api/agent/ask`. The palette does not care which; it cares that there is one.
 */
const canQuickChat = computed(() => agentSupports('quickChat') !== 'unsupported')
const historyOpen = ref(false)
/** A work conversation opens in its own window, beside the palette; a palette one in the palette. */
function openHistory(s: HistorySession) {
  if (isWorkSession(s)) sessionStore.open(s.id)
  else openSession(s.id)
}
/** The name after the code: the issue's title for work, the first question for a quick chat. */
function historyName(s: HistorySession): string {
  if (!isWorkSession(s)) return s.title || s.id
  return s.issueTitle || s.title || ''
}
/** Chip state: 응답 대기 while a sent prompt has not started, as the work dialog shows it. */
function historyState(s: HistorySession): string {
  return s.status !== 'running' && sessionStore.awaitingReply.has(s.id) ? 'awaiting' : s.status
}
function openSession(id: string) {
  historyOpen.value = false
  // Every palette conversation opens in the work dialog, whichever loop started it — the dialog
  // draws any session's transcript, and there is one conversation surface to keep.
  agentStore.openWorkSession(id)
}
function sessionWhen(s: { lastActivityAt: number; createdAt: number }): string {
  return new Date(s.lastActivityAt || s.createdAt).toLocaleString()
}

// ── Runner activity for a turn ──
//
// The palette used to show only the server-side tool rows. A runner working through the injected
// MCP server, or reading files, produced nothing here but "생각하는 중" for the whole turn — the
// work dialog showed every call while the conversation looked stuck.
function liveRows(turn: AgentTurn): SessionItem[] {
  const sid = turn.liveSessionId
  if (!sid || turn.liveFrom == null) return []
  const tl = sessionStore.timelineOf(sid)
  return tl
    .slice(turn.liveFrom, turn.liveTo ?? tl.length)
    .filter((it) => it.kind === 'tool' || it.kind === 'thinking')
}

function liveClass(r: SessionItem): string {
  if (r.kind !== 'tool') return 'is-thinking'
  if (r.result === undefined) return 'is-running'
  return r.resultOk === false ? 'is-failed' : 'is-done'
}

/** "명령 3개 실행했습니다 · 1개 실패" — the settled turn's activity in one line. */
function liveSummary(turn: AgentTurn): string {
  const tools = liveRows(turn).filter((r) => r.kind === 'tool')
  const failed = tools.filter((r) => r.resultOk === false).length
  const head = t('agent.live.toolGroup', { n: tools.length })
  return failed ? `${head} · ${t('agent.live.toolGroupFailed', { n: failed })}` : head
}

const liveOpen = ref<Set<number>>(new Set())
function toggleLive(turnIndex: number) {
  const next = new Set(liveOpen.value)
  if (!next.delete(turnIndex)) next.add(turnIndex)
  liveOpen.value = next
}

/** The newest thing the runner is doing, else the loop's phase. */
function liveStatus(turn: AgentTurn): string {
  const rows = liveRows(turn)
  const last = rows[rows.length - 1]
  if (last?.kind === 'tool' && last.result === undefined) {
    return t('agent.live.runningTool', { tool: last.toolName })
  }
  if (last?.kind === 'thinking') return t('agent.live.thinking')
  // What the relay app reported it is doing, which beats either generic phrase (RLY-5-25). The
  // newest tool row first, because that is the thing happening right now.
  const step = turn.steps[turn.steps.length - 1]
  if (step) {
    const subject = stepSubject(step.input, 80)
    return subject ? `${step.tool} · ${subject}` : step.tool
  }
  if (turn.thought) return turn.thought
  return turn.phase === 'tool' ? t('agentAsk.phaseTool') : t('agentAsk.phaseAsking')
}

// Elapsed time of the turn in flight, ticking only while there is one.
const now = ref(Date.now())
let ticker: number | undefined
watch(
  () => agentStore.busy,
  (b) => {
    window.clearInterval(ticker)
    ticker = undefined
    if (b) ticker = window.setInterval(() => { now.value = Date.now() }, 1000)
  },
  { immediate: true },
)
onBeforeUnmount(() => window.clearInterval(ticker))
const elapsedLabel = computed(() => {
  const sid = agentStore.localSessionId
  const start = sid ? sessionStore.turnStartOf(sid) : null
  if (!start || !agentStore.busy) return ''
  const sec = Math.max(0, Math.floor((now.value - start) / 1000))
  const m = Math.floor(sec / 60)
  return `${m}:${String(sec % 60).padStart(2, '0')}`
})

// Moves the page behind the palette without closing it, so the answer and the screen it refers to
// are on display together. The palette is an overlay — navigating under it is visible immediately.
async function applyNavigation() {
  const nav = agentStore.consumeNavigation()
  if (!nav) return
  const failure = await applyAgentNavigation(router, nav, {
    orgSlug: route.params.orgSlug,
    currentUserId: authStore.currentUser?.userId,
  })
  if (failure) agentStore.error = failure
  // Focus follows the page across a route change. The palette stayed open on top, so bring the
  // caret back — the next thing typed belongs to the conversation, not to the view underneath.
  if (conversing.value) void nextTick(() => inputEl.value?.focus())
}

// ⌘K 빠른 검색 · ⌘I 빠른 대화. The hotkey decides open/close/switch; what a mode *means* is
// decided here, where the conversation actually lives.
const paletteRequest = usePaletteRequest()

// immediate, because the palette is behind v-if: the press that opened it happened before this
// component existed, and the request is sitting there waiting to be read.
watch(
  paletteRequest,
  (req) => {
    if (!req) return
    // The key for the mode already showing closes it. For search laid over a conversation that
    // means back to the conversation, which requestClose knows (IST-101).
    // A fresh open shows only the asked-for mode, so search from a closed palette is not laid
    // over a conversation remembered from before.
    if (req.mode === 'agent') {
      if (conversing.value && !req.fresh) emit('close')
      // Nothing to converse with — leave the palette on search rather than opening an empty pane.
      else if (!conversing.value && agentStore.configured !== false) goToChat()
    } else if (conversing.value) {
      leaveConversation({ overChat: !req.fresh })
    } else if (!req.fresh) {
      void requestClose()
    }
    // Consumed. Left in place it would re-apply the next time the palette opens, overriding a
    // mode-neutral open (the agent-completion toast) with whichever key was pressed last.
    paletteRequest.value = null
    void nextTick(() => inputEl.value?.focus())
  },
  { immediate: true },
)

// Applied as soon as the agent asks for it. Holding it behind a button made the common case —
// "show me X" — take a second confirmation for a move that is free to undo with the back button.
watch(
  () => agentStore.pendingNavigation,
  (nav) => { if (nav) void applyNavigation() },
)

// Bound to the window rather than to the input. Bound to the input, every shortcut here died the
// moment focus moved — clicking a guide chip, the approve button or the runner picker left Tab,
// the arrows and Enter doing nothing, with no sign of why. The palette is modal, so while it is
// the top of the modal stack the keys are its own.
function onKeydown(e: KeyboardEvent) {
  if (e.isComposing) return
  // A dialog opened from here (the run panel, a confirmation) is above us and owns the keyboard.
  if (!isTop()) return
  const el = e.target as HTMLElement | null
  // Another overlay has focus, so the key is being typed at it, not at us. Belt and braces with
  // the isTop() check above, which covers the case where focus sits on the body instead.
  if (el?.closest?.('.modal-overlay') && !el.closest('.cmdk-overlay')) return
  const onInput = el === inputEl.value
  // A focused control keeps its own activation keys: Enter on the approve button must approve,
  // not open whatever the result list happens to have selected.
  //
  // Only controls *inside* the palette count. `navigate_to` moves the page behind this overlay,
  // and the arriving view leaves focus on one of its own buttons or links — after which Enter was
  // read as "activate that" and the conversation silently stopped accepting anything. The palette
  // is modal: while it is open, a control behind it does not own the keyboard.
  const inPalette = !!el?.closest?.('.cmdk-overlay')
  const onControl =
    !onInput && inPalette && !!el?.closest?.('button, select, a, textarea, [contenteditable="true"]')
  // Esc is not handled here: it falls through to the shared modal handler and closes the palette,
  // in the conversation as anywhere else. Esc meaning "step back one level" made it the only
  // dialog in the app where the key does something other than close.
  // Tab means "the next thing", and what that is depends on where you are.
  //
  //   searching     Tab → talk to the agent instead. The word-count rule guesses which of the two
  //                 the user meant; this is the correction when it guesses wrong. It carries the
  //                 typed text across and does not send — Enter is still a separate press.
  //   conversing    Tab → the runner picker, the only other control in the row.
  //                 Shift+Tab → back to searching, text intact.
  //
  // Shift+Tab is the way back rather than Tab-as-toggle because inside the conversation Tab
  // already has somewhere to go, and one key cannot mean both "next control" and "leave".
  if (e.key === 'Tab' && agentStore.configured !== false) {
    if (!conversing.value && !e.shiftKey) {
      e.preventDefault()
      conversing.value = true
      // Tab is now caught wherever focus is, so the switch has to bring the caret with it.
      void nextTick(() => inputEl.value?.focus())
      return
    }
    if (conversing.value && e.shiftKey) {
      e.preventDefault()
      leaveConversation({ keepQuery: true })
      return
    }
    if (conversing.value && runnerEl.value) {
      e.preventDefault()
      runnerEl.value.focus()
      return
    }
    // Conversing with nothing to pick: let the browser move focus normally rather than trapping
    // it in the input.
  }
  // Typing belongs to the input wherever focus was left. Focusing during keydown lets the
  // character itself land in the input, so nothing is lost on the way.
  if (!onInput && !e.metaKey && !e.ctrlKey && !e.altKey && (e.key.length === 1 || e.key === 'Backspace')) {
    if (!onControl || e.key !== ' ') inputEl.value?.focus()
    return
  }
  if (onControl && (e.key === 'Enter' || e.key === ' ')) return
  if (e.key === 'ArrowDown') { e.preventDefault(); move(1) }
  else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1) }
  else if (e.key === 'Enter') {
    // Shift+Enter is a line break, not a submit — the question box holds three lines, and a
    // multi-line question is exactly what it is for.
    if (e.shiftKey && mode.value === 'agent') return
    e.preventDefault()
    // Agent mode has no result list to pick from — the whole line is the question.
    if (mode.value === 'agent') {
      // `?` is the other way in, and it lands in the same conversation.
      conversing.value = true
      const done = runSlash(term.value)
      if (done) {
        if (!done.note?.error) query.value = ''
        slashNote.value = done.note ?? null
        return
      }
      submitQuestion(term.value)
      return
    }
    const it = flat.value[active.value]
    // Nothing was picked with the arrows and the row under the cursor is only the keyword fallback,
    // so there is nothing to lose by waiting for the results that are already on their way. A code
    // or a `status:open` filter is not a fallback — those resolve without the network and go now.
    if (remoteLoading.value && active.value === 0 && (!it || it.id === 'jump:keyword')) {
      pendingEnter.value = true
      return
    }
    if (it) run(it)
  }
}

// Keep the newest turn in view — the top of the thread, since the newest is rendered first.
// Watching turn count rather than the array itself, so an answer arriving on the existing last
// turn scrolls too.
watch(
  () => [agentStore.turns.length, agentStore.lastTurn?.answer, agentStore.busy],
  () => {
    if (!conversing.value) return
    void nextTick(() => {
      if (threadEl.value) threadEl.value.scrollTop = 0
    })
  },
)

// ── Window size ──
// The palette is closed and reopened all day, so a size dragged once has to survive that or the
// resize handle is decoration. The corner drag writes inline width/height (CSS `resize`), which is
// what gets stored — content-driven height changes leave those empty and are not saved.
const SIZE_KEY = 'cmdk-size'
const EXPAND_KEY = 'cmdk-expanded'
const boxEl = ref<HTMLElement | null>(null)

/**
 * The bottom-right grip (RLY-5-58). The palette is top-aligned but still centred horizontally, so
 * an unpinned width drag moves the corner at half the pointer's speed. Pinning on grab fixes the
 * width; the height was already 1:1 because nothing re-centres it vertically.
 */
useResizableDialog(boxEl, 'it-command-palette-box')
const expanded = ref(localStorage.getItem(EXPAND_KEY) === '1')
let sizeObserver: ResizeObserver | null = null

function toggleExpand() {
  expanded.value = !expanded.value
  localStorage.setItem(EXPAND_KEY, expanded.value ? '1' : '0')
  void nextTick(() => inputEl.value?.focus())
}

function restoreSize() {
  const el = boxEl.value
  if (!el) return
  try {
    const saved = JSON.parse(localStorage.getItem(SIZE_KEY) || 'null')
    if (saved?.w) el.style.width = saved.w
    if (saved?.h) el.style.height = saved.h
  } catch { /* a corrupt entry just means the default size */ }
}

function rememberSize() {
  const el = boxEl.value
  if (!el || expanded.value) return
  if (!el.style.width && !el.style.height) return
  localStorage.setItem(SIZE_KEY, JSON.stringify({ w: el.style.width, h: el.style.height }))
}

let restoreFocus: HTMLElement | null = null

// ---------- working folder (IST-6) ----------
// Wherever a runner on a computer answers: this tab's desktop shell, or a relay app — which is
// handed a `wks_`/`fld_` id, never a path. The server model has no folder to choose.
const showCwdPicker = computed(
  () => agentStore.usingLocalRunner || agentStore.usingRelayQuickChat(),
)
const CWD_PICK = '__pick__'

const cwdValue = computed(() => {
  const pick = agentStore.cwdPick
  if (pick?.path) return `dir:${pick.path}`
  const m = agentStore.pickMapping(agentStore.cwdMappings, askContext())
  return m ? `prj:${m.prefix}` : ''
})

const cwdOptions = computed(() => {
  const opts: { value: string; label: string; icon?: string }[] = agentStore.cwdMappings.map((m) => {
    const name = issueStore.projects.find((p) => p.prefix === m.prefix)?.name
    return { value: `prj:${m.prefix}`, label: name ? `${m.prefix} · ${name}` : m.prefix }
  })
  const pick = agentStore.cwdPick
  if (pick?.path) opts.push({ value: `dir:${pick.path}`, label: pick.label || t('agentAsk.cwdPicked') })
  // Named only when it is what the chip is showing: nothing registered, nothing picked.
  if (!cwdValue.value) opts.unshift({ value: '', label: t('agentAsk.cwdDefault') })
  opts.push({ value: CWD_PICK, label: t('agentAsk.cwdPick'), icon: 'plus' })
  return opts
})

async function onPickCwd(value: string) {
  if (value === CWD_PICK) {
    try {
      const folder = await pickWorkFolder(t('agentAsk.cwdPick'), orgStore.activeOrgId || undefined)
      if (folder) agentStore.pickCwd({ path: folder.id, label: folder.name })
    } catch (e) {
      // A relay answers `native_confirm_required` when nobody chose a folder over there.
      agentStore.error = agentErrorMessage(e) || String(e)
    }
  } else if (value.startsWith('prj:')) {
    agentStore.pickCwd({ prefix: value.slice(4) })
  } else if (value.startsWith('dir:')) {
    agentStore.pickCwd({ path: value.slice(4), label: agentStore.cwdPick?.label })
  } else {
    agentStore.pickCwd(null)
  }
  void nextTick(() => inputEl.value?.focus())
}

watch(showCwdPicker, (v) => { if (v) void agentStore.loadCwdMappings() }, { immediate: true })

// ---------- attachments ----------
const fileInputEl = ref<HTMLInputElement | null>(null)
/** The chip whose image is open full size. */
const previewAttachment = ref<{ name: string; preview?: string } | null>(null)
/** The relay's quick chat takes the browser's own files (IST-7); the desktop takes paths. */
const attachesFiles = computed(() => agentStore.usingRelayQuickChat())

async function onPickFiles() {
  if (attachesFiles.value) {
    fileInputEl.value?.click()
    return
  }
  try {
    agentStore.addAttachments(await pickFiles(t('agentAsk.attach')))
  } catch (e) {
    agentStore.error = String(e)
  }
  void nextTick(() => inputEl.value?.focus())
}

// Dropping onto the palette.
//
// Not Tauri's native drag-drop: the window runs with `dragDropEnabled: false`, because the app's
// own drop zones (issue attachments, the document tree) need the webview's HTML5 events and the
// native handler takes those over. So the drop arrives as bytes with no path, and the runner can
// only open a path — the bytes are staged to a file first, and that path is what gets attached.
const dragOver = ref(false)
/** Attaching means handing the runner a path, and a path only exists where the file does — so
 *  `direct`, not `native`: staging a dropped file is not something a confirmation window can do
 *  for a file that lives on the browser's computer.
 *
 *  `attachmentHandlesArePaths` is the third condition and the newest (RLY-3-5): the quick chat
 *  folds the handles into the question text, which only reads as a file path on the desktop
 *  target. On the relay (IST-7) the chip holds the file itself and `ask` uploads it into the
 *  conversation and sends `attachmentIds`, which the app turns into paths for the runner. */
const canAttach = computed(
  () =>
    agentSupports('attachments') === 'direct' &&
    ((agentStore.usingLocalRunner && useAgentTargetStore().attachmentHandlesArePaths) ||
      attachesFiles.value),
)
/** Beyond this the round trip through the IPC costs more than the attachment is worth. */
const MAX_DROP_BYTES = 25 * 1024 * 1024

// Counted, not a boolean: dragleave fires on every child the pointer crosses, so a plain flag
// switches the overlay off halfway across the panel.
let dragCounter = 0
function onDragEnter(e: DragEvent) {
  if (!canAttach.value) return
  if (!e.dataTransfer?.types?.includes('Files')) return
  dragCounter++
  dragOver.value = true
}
function onDragLeave() {
  dragCounter--
  if (dragCounter <= 0) {
    dragCounter = 0
    dragOver.value = false
  }
}

function onDrop(e: DragEvent) {
  dragCounter = 0
  dragOver.value = false
  void attachFiles(Array.from(e.dataTransfer?.files || []))
}

function onFileInput(e: Event) {
  const input = e.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  // Cleared so picking the same file again still fires `change`.
  input.value = ''
  void attachFiles(files)
  void nextTick(() => inputEl.value?.focus())
}

/** A pasted screenshot. Only file items, so pasting text still types. */
function onPaste(e: ClipboardEvent) {
  if (!canAttach.value || mode.value !== 'agent') return
  const files = Array.from(e.clipboardData?.items ?? [])
    .filter((item) => item.kind === 'file')
    .map((item) => item.getAsFile())
    .filter((file): file is File => !!file)
  if (!files.length) return
  e.preventDefault()
  void attachFiles(files)
}

async function attachFiles(files: File[]) {
  if (!canAttach.value || !files.length) return
  conversing.value = true
  const fits = files.filter((file) => {
    if (file.size <= MAX_DROP_BYTES) return true
    agentStore.error = t('agentAsk.attachTooLarge', { name: file.name })
    return false
  })
  if (attachesFiles.value) {
    agentStore.addFiles(fits)
    return
  }
  for (const file of fits) {
    try {
      const buf = new Uint8Array(await file.arrayBuffer())
      let binary = ''
      // Chunked: String.fromCharCode(...bytes) blows the argument limit on anything sizeable.
      for (let i = 0; i < buf.length; i += 0x8000) {
        binary += String.fromCharCode(...buf.subarray(i, i + 0x8000))
      }
      agentStore.addAttachments([await stageDroppedFile(file.name, btoa(binary))])
    } catch (err) {
      agentStore.error = String(err)
    }
  }
}
onMounted(() => {
  void agentStore.checkConfigured()
  restoreFocus = document.activeElement as HTMLElement | null
  restoreSize()
  sizeObserver = new ResizeObserver(rememberSize)
  if (boxEl.value) sizeObserver.observe(boxEl.value)
  window.addEventListener('keydown', onKeydown)
  void nextTick(() => inputEl.value?.focus())
})
onBeforeUnmount(() => {
  window.clearTimeout(timer)
  window.removeEventListener('keydown', onKeydown)
  sizeObserver?.disconnect()
  restoreFocus?.focus?.()
})
</script>

<style scoped lang="scss">
/* Delta on the shared .modal-overlay — the palette aligns to the top of the screen (spotlight style). */
.cmdk-overlay {
  align-items: flex-start;
  padding-top: 12vh;

  /* Expanded fills the screen, so the spotlight offset would only push it off the bottom — it is
     centred instead, like the work dialog's expand (IST-7). */
  &.is-expanded { align-items: center; padding-top: 0; }
}

.cmdk {
  /* Anchors .drop-overlay, which covers the panel while a file is dragged over it. */
  position: relative;
  width: 640px;
  max-width: 92vw;
  display: flex;
  flex-direction: column;
  /* Height follows the content until the cap — resizing writes an inline height that wins. */
  height: auto;
  max-height: 84vh;
  overflow: hidden;
  background: var(--neutral-0);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-xl);
  box-shadow: var(--shadow-xl);
  /* Bottom-right corner drag, alongside the expand toggle. */
  resize: both;
  min-width: 360px;
  min-height: 200px;

  /* Beats the inline width/height the corner drag leaves behind, the transform a header drag
     leaves behind, and the fixed left/top `useResizableDialog` pins and restores — none belongs
     on a box that fills the screen. Back in the overlay's flow, the overlay centres it (IST-7). */
  &.is-expanded {
    position: relative !important;
    left: auto !important;
    top: auto !important;
    margin: 0 !important;
    width: 92vw !important;
    height: 92vh !important;
    max-width: none;
    max-height: none;
    transform: none !important;
    resize: none;
  }
}

/* The composer: the question box and, under it, what answers it. The rule sits on this block so
   the pickers stay above it — inside the composer rather than on top of the conversation. */
.cmdk-top {
  border-bottom: 1px solid var(--neutral-100);
  flex-shrink: 0;
}
.cmdk-head {
  display: flex;
  /* Top, not centre: the box grows downward as the question does, and icons that drift down with
     it read as though they belong to whichever line happens to be last. */
  align-items: flex-start;
  gap: var(--space-2);
  padding: var(--space-3) var(--space-4) 0;
}
/* Alone in the top block (search, no picker row under it), the head owns the space above the rule
   too — without it the row sat on the line with 12px over it and none under (IST-101). */
.cmdk-head:last-child { padding-bottom: var(--space-3); }

/* Every control in the row is a 28px box — the input's first line (24px line + 2px padding each
   side) — with its content centred in it. Offsets worked out per element (6px for the icon, 2px for
   the buttons) only held while the buttons' padding token stayed 4px, and the row read crooked
   wherever it did not (IST-101). The svg scales into the box and keeps its 16px drawing. */
.cmdk-head-icon { height: 28px; color: var(--neutral-400); flex-shrink: 0; }
.cmdk-head-icon.cmdk-spinner { height: 16px; margin: 6px 0; }

/* Compact: the chip only names the mode, and every pixel it takes comes off the input. */
.cmdk-mode {
  /* Same 14px centre as the rest of the row: an 18px chip starts 5px down. */
  margin-top: 5px;
  flex-shrink: 0;
  background: var(--primary-50);
  color: var(--primary-700);
  font-size: var(--text-xs);
  padding: 0 6px;
  line-height: 18px;
}

/* Icon buttons stay on the first line of the question box as it grows. */
.cmdk-head > .modal-close { height: 28px; align-items: center; }

.cmdk-input {
  /* A floor, not just a share: everything else on this row shrinks first. Without it the pickers
     and the buttons took what they wanted and the input was left a few characters wide. */
  flex: 1 1 auto;
  min-width: 7rem;
  border: none;
  background: transparent;
  color: var(--neutral-900);
  font: inherit;
  font-size: var(--text-md);
  line-height: 24px;
  outline: none;
  /* Height is set from the content by autoGrowInput; this is the one-line starting point. */
  height: 24px;
  padding: 2px 0;
  resize: none;
  overflow-y: hidden;

  &::placeholder { color: var(--neutral-400); }
}

.cmdk-list {
  /* Takes the slack when the box is taller than its content — a resized or expanded palette that
     left the extra space empty under the results would be a window nobody would enlarge twice. */
  flex: 1 1 auto;
  overflow-y: auto;
  padding: var(--space-2);
  min-height: 0;
}

.cmdk-group {
  padding: var(--space-2) var(--space-2) var(--space-1);
}

/* Delta on the shared .dropdown-item — adds only the keyboard selection state and in-row layout. */
.cmdk-item {
  gap: var(--space-2);

  &.is-active { background: var(--primary-50); color: var(--primary-800); }
}

.cmdk-item-icon { color: var(--neutral-400); flex-shrink: 0; }

.cmdk-item-code {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--neutral-500);
  flex-shrink: 0;
}

.cmdk-item-title {
  flex-shrink: 0;
  max-width: 60%;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cmdk-item-sub {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  text-align: right;
  font-size: var(--text-xs);
  color: var(--neutral-400);
}

.cmdk-empty { padding: var(--space-8) var(--space-4); }

.cmdk-foot {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-2) var(--space-4);
  border-top: 1px solid var(--neutral-100);
  font-size: var(--text-xxs);
  color: var(--neutral-400);
  flex-shrink: 0;
}

.cmdk-key {
  display: inline-flex;
  align-items: center;
  gap: 4px;

  kbd {
    font-family: var(--font-mono);
    font-size: var(--text-xxs);
    padding: 1px 5px;
    border: 1px solid var(--neutral-200);
    border-radius: var(--radius-sm);
    background: var(--neutral-25);
    color: var(--neutral-500);
  }
}

/* Pulled out of the grey row — it teaches the palette's one non-obvious move. */
.cmdk-key-accent {
  padding: 2px var(--space-2);
  border-radius: var(--radius-full);
  background: var(--danger-light);
  color: var(--danger-dark);
  font-weight: 600;

  kbd {
    border-color: var(--danger-base);
    background: var(--neutral-0);
    color: var(--danger-dark);
  }
}
.cmdk-key-icon { flex-shrink: 0; }

.cmdk-foot-tip { margin-left: auto; }

@media (max-width: 640px) {
  .cmdk-overlay { padding-top: 6vh; }
  /* No corner drag on touch: the handle is a mis-tap target, and the expand button covers it. */
  .cmdk { width: 100%; max-height: 80vh; resize: none; }
  .cmdk-item-sub { display: none; }
  .cmdk-foot-tip { display: none; }
}

/* Agent mode: a single answer panel in place of the result list. */

/* The settings row. Quieter and smaller than the header: set once, then ignored. */
.cmdk-controls {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  /* Indented past the leading icon so the row lines up with the question box above it. */
  padding: var(--space-2) var(--space-4) var(--space-3) calc(var(--space-4) + 16px + var(--space-2));
  flex-wrap: wrap;
}
/* Attach button. Sits with the pickers and reads like them — quiet until hovered. */
.cmdk-attach-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: none;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--neutral-500);
  cursor: pointer;

  &:hover { background: var(--neutral-100); color: var(--neutral-700); }
}

.cmdk-attachments {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1);
  padding: 0 var(--space-4) var(--space-2) calc(var(--space-4) + 16px + var(--space-2));
}
.cmdk-attachment {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 14rem;
  padding: 2px 4px 2px 6px;
  border-radius: var(--radius-md);
  background: var(--neutral-100);
  color: var(--neutral-700);
  font-size: var(--text-xs);

  /* With a thumbnail the name is the caption, not the subject — it gets less room. */
  &.has-preview .cmdk-attachment-name { max-width: 7rem; }
}
.cmdk-attachment-thumb {
  display: inline-flex;
  flex-shrink: 0;
  padding: 0;
  border: 0;
  background: none;
  cursor: zoom-in;
}
.cmdk-attachment-img {
  width: 28px;
  height: 28px;
  object-fit: cover;
  border-radius: var(--radius-sm);
  background: var(--neutral-0);
  flex-shrink: 0;
}
.cmdk-attachment-icon { flex-shrink: 0; opacity: 0.7; }
.cmdk-attachment-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cmdk-attachment-x {
  border: none;
  background: transparent;
  color: var(--neutral-500);
  cursor: pointer;
  line-height: 1;
  padding: 0 2px;

  &:hover { color: var(--danger-base); }
}

.cmdk-runner-static {
  font-size: var(--text-xs);
  padding: 2px 6px;
  line-height: 20px;
  color: var(--neutral-500);
  max-width: 10rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* Box comes from the shared `field field-sm` shortcuts — 28px, the same height as .btn-sm, which
   is what the buttons beside it use. Only the palette-specific bits stay here; declaring the box
   again is how the two drifted to different heights in the first place. */

/* The palette's toolbar inside the work dialog's header. */
/* One line: the shared `.dp-header-left`/`.dp-header-actions` wrap, which put the icon on one row
   and the title on the next. The doubled class outweighs the shared rule wherever it is declared. */
.cmdk-dlg-left.dp-header-left { display: flex; align-items: center; gap: var(--space-2); min-width: 0; flex: 1; flex-wrap: nowrap; }
.cmdk-dlg-left .cmdk-head-icon { flex-shrink: 0; }
.cmdk-dlg-actions.dp-header-actions { flex-wrap: nowrap; flex-shrink: 0; }
.cmdk-dlg-title {
  min-width: 0;
  font-size: var(--text-sm);
  font-weight: 600;
  color: var(--neutral-800);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cmdk-agent { flex: 1 1 auto; padding: var(--space-3) var(--space-4); min-height: 0; display: flex; flex-direction: column; }
.cmdk-agent-hint { margin: 0; font-size: var(--text-xs); color: var(--neutral-500); }

/* The conversation. Scrolls inside the palette so the input stays put as the thread grows. */
.cmdk-thread {
  /* The scroller, and the part that grows: expanding the window has to mean more conversation,
     not more empty panel. A fixed cap here would have made the expand button pointless. */
  flex: 1 1 auto;
  overflow-y: auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.cmdk-turn { display: flex; flex-direction: column; gap: var(--space-1); }

.cmdk-turn-foreign {
  font-style: italic;
  opacity: 0.75;
}

.cmdk-turn-q {
  margin: 0;
  align-self: flex-end;
  max-width: 85%;
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-lg);
  background: var(--primary-50);
  color: var(--primary-800);
  font-size: var(--text-sm);
  white-space: pre-wrap;
}

.cmdk-turn-files {
  align-self: flex-end;
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--space-2);
  max-width: 85%;
}
.cmdk-turn-thumb {
  display: inline-flex;
  padding: 0;
  border: 1px solid var(--primary-100);
  border-radius: var(--radius-md);
  background: var(--neutral-0);
  overflow: hidden;
  cursor: zoom-in;
  > img { display: block; max-width: 160px; max-height: 120px; object-fit: cover; }
}
.cmdk-turn-file {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 220px;
  padding: 2px 8px;
  border: 1px solid var(--primary-100);
  border-radius: var(--radius-md);
  background: var(--primary-50);
  color: var(--primary-800);
  font-size: var(--text-xs);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cmdk-turn-a {
  font-size: var(--text-sm);
  /* v-html children carry no scope id, so the trailing margin has to be reached through :deep. */
  > :deep(:last-child) { margin-bottom: 0; }
}

/* Tool rows. Deliberately quieter than the answer: they are how you follow the work, not the
   result of it. */
.cmdk-steps {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: var(--space-1) 0;
}

.cmdk-step {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--text-xs);
  color: var(--neutral-500);

  &.is-failed { color: var(--danger); }
  &.is-proposed { color: var(--warning-dark); }
}

.cmdk-step-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
  background: var(--neutral-300);

  .is-running & { background: var(--primary-500); animation: cmdk-pulse 1s ease-in-out infinite; }
  .is-done & { background: var(--success); }
  .is-proposed & { background: var(--warning); }
  .is-rejected & { background: var(--neutral-300); }
  .is-failed & { background: var(--danger); }
}

@keyframes cmdk-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.25; }
}

.cmdk-step-name { font-family: var(--font-mono); color: var(--neutral-700); flex-shrink: 0; }
.cmdk-step.is-thinking .cmdk-step-dot { background: var(--neutral-300); }
.cmdk-step.is-thinking .cmdk-step-name { color: var(--neutral-500); font-family: inherit; }
.cmdk-stop { color: var(--danger); }
.modal-close.is-active { color: var(--primary-500); }

/* Conversation list. Rows the shape of the thread's questions, so the list reads as the thread
   folded up rather than as a different screen. */
.cmdk-history {
  display: flex;
  flex-direction: column;
  gap: 2px;
  overflow-y: auto;
  padding: var(--space-2) 0;
}
/* The rows are AgentRunRow. The dialog paints its history view --neutral-50 (IST-101), which the
   row's own hover would vanish into — one step darker there, so the row under the pointer shows. */
.cmdk-history-in-dialog .cmdk-history-row:hover { background: var(--neutral-100); }
.cmdk-history-in-dialog .cmdk-history-row.is-current:hover { background: var(--primary-100); }
.cmdk-step-state,
.cmdk-step-err {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* Same size and slot as the icon it replaces, so the input does not shift when work starts. */
.cmdk-spinner {
  width: 16px;
  height: 16px;
  border: 2px solid var(--neutral-200);
  border-top-color: var(--primary-500);
  border-radius: 50%;
  animation: cmdk-spin 0.6s linear infinite;
}
@keyframes cmdk-spin { to { transform: rotate(360deg); } }
.cmdk-steps-toggle {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  width: 100%;
  padding: 2px 0;
  border: none;
  background: none;
  color: var(--neutral-500);
  font-size: var(--text-xs);
  font-family: var(--font-mono, monospace);
  text-align: left;
  cursor: pointer;

  &:hover { color: var(--neutral-700); }
}

.cmdk-steps-caret {
  flex-shrink: 0;
  transition: transform 0.12s ease;

  &.is-open { transform: rotate(90deg); }
}

/* An alert, not a line of prose (RLY-5-76). A refusal used to sit under the answer in the same
   shape as the answer itself, so 앞선 질문이 아직 처리 중 read as something the agent had said. */
.cmdk-agent-error {
  flex-shrink: 0;
  margin: var(--space-3) 0 0;
  padding: var(--space-3);
  border: 1px solid var(--danger);
  border-radius: var(--radius-md);
  background: var(--danger-light);
  font-size: var(--text-sm);
  color: var(--danger-dark);
}

/* Slash command output (/help, /runner): a plain list above the thread. */
.cmdk-slash-note {
  flex-shrink: 0;
  margin: 0 0 var(--space-3);
  padding: var(--space-3);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-md);
  background: var(--neutral-25);
  font-size: var(--text-sm);
  color: var(--neutral-700);
}
.cmdk-slash-note p,
.cmdk-agent-error p { margin: 0; }
.cmdk-slash-note p:first-child:not(:only-child) { color: var(--neutral-500); font-size: var(--text-xs); }

/* A pending change: quieter than an error, louder than a tool row. */
.cmdk-propose {
  flex-shrink: 0;
  margin-top: var(--space-3);
  padding: var(--space-3);
  border: 1px solid var(--warning);
  border-radius: var(--radius-md);
  background: var(--warning-light);
}
.cmdk-propose-title { margin: 0 0 var(--space-2); font-size: var(--text-xs); font-weight: 600; color: var(--neutral-800); }
.cmdk-propose-row { display: flex; align-items: baseline; gap: var(--space-2); padding: 2px 0; }
/* The subject carries the row: it takes the space and truncates last. */
.cmdk-propose-text {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-sm);
  color: var(--neutral-800);
}
.cmdk-propose-meta { flex-shrink: 0; font-size: var(--text-xs); color: var(--neutral-500); }
.cmdk-step-subject {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-xs);
  color: var(--neutral-600);
}
.cmdk-propose-warn { flex-shrink: 0; font-size: var(--text-xs); color: var(--warning-dark); }
.cmdk-propose-actions { display: flex; gap: var(--space-2); margin-top: var(--space-2); }

/* Empty-state guide. Reads as suggestions, not as a toolbar. */
.cmdk-guide { display: flex; flex-direction: column; gap: var(--space-2); }
/* In the work dialog's empty transcript: it sits where the conversation will start, not flush
   against the header. */
.cmdk-guide-in-dialog { padding: var(--space-4) var(--space-2); }
.cmdk-guide-group { display: flex; align-items: center; flex-wrap: wrap; gap: var(--space-2); }
.cmdk-guide-label {
  min-width: 3.5rem;
  font-size: var(--text-xs);
  color: var(--neutral-400);
}
.cmdk-guide-chip {
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-xl);
  background: var(--neutral-0);
  padding: 3px var(--space-3);
  font: inherit;
  font-size: var(--text-xs);
  color: var(--neutral-700);
  cursor: pointer;

  &:hover { border-color: var(--primary-400); color: var(--primary-700); }
}
.cmdk-guide-note { margin: var(--space-1) 0 0; font-size: var(--text-xs); color: var(--neutral-400); }
</style>
